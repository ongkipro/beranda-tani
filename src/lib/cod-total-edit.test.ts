import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { auditCodOrder } from "./cod-audit.ts";
import { codTotalEditRefusal, orderValueEditRefusal, planCodTotal, SET_COD_TOTAL_SQL, SET_TRANSFER_TOTAL_SQL } from "./cod-total-edit.ts";
import { calculateCodCustomerTotal, calculateCodFeeBreakdown } from "./payment-fee-policy.ts";
import { splitMigrationStatements } from "./schema-version.ts";

test("Paduka's example: 100.000 set to 87.000 records a 13.000 discount, exactly", () => {
  // goods 80.000 + shipping 16.774 + fee 3.224 = 99.998 to the buyer.
  const before = 80_000 + 16_774 + calculateCodFeeBreakdown(96_774).totalFee;
  assert.equal(before, 99_998);
  for (const bearer of ["buyer", "seller"] as const) {
    const undiscounted = 80_000 + 16_774 + (bearer === "buyer" ? calculateCodFeeBreakdown(96_774).totalFee : 0);
    const plan = planCodTotal({ goods: 80_000, shipping: 16_774, bearer, target: undiscounted - 13_000 });
    assert.ok(plan.ok);
    assert.equal(plan.discount, 13_000, bearer);
    assert.equal(plan.total, undiscounted - 13_000);
  }
});

test("the fee stays on the undiscounted order, so the discount is the whole difference", () => {
  const fee = calculateCodFeeBreakdown(275_000);
  const plan = planCodTotal({ goods: 275_000, shipping: 0, bearer: "buyer", target: 250_000 });
  assert.ok(plan.ok);
  assert.equal(plan.serviceFee, fee.serviceFee);
  assert.equal(plan.vat, fee.vat);
  assert.equal(plan.discount, 275_000 + fee.totalFee - 250_000);
  assert.equal(275_000 - plan.discount + plan.serviceFee + plan.vat, 250_000);
});

test("every edited bill reads 'match' in the COD audit", () => {
  for (const [goods, shipping, target, bearer] of [
    [275_000, 0, 250_000, "buyer"],
    [190_000, 22_000, 152_000, "buyer"],
    [150_000, 10_000, 100_000, "seller"],
  ] as const) {
    const plan = planCodTotal({ goods, shipping, bearer, target });
    assert.ok(plan.ok);
    assert.equal(plan.total, target, "any whole-rupiah target in range is reached exactly");
    const line = auditCodOrder({
      id: 1, order_number: "INV-1", created_at: "", customer_name: "", shipping_status: "pending",
      payment_status: "unpaid", total_amount: plan.total, shipping_cost: shipping,
      discount_amount: plan.discount, cod_service_fee: plan.serviceFee,
      cod_service_fee_vat: plan.vat, cod_fee_bearer: bearer, goods,
    });
    assert.equal(line.verdict, "match", `${goods}/${shipping}/${target}/${bearer}`);
  }
});

test("solved, not stacked: entering the undiscounted total clears the discount", () => {
  const full = calculateCodCustomerTotal(275_000, "buyer");
  const plan = planCodTotal({ goods: 275_000, shipping: 0, bearer: "buyer", target: full });
  assert.ok(plan.ok);
  assert.equal(plan.discount, 0);
});

test("above the undiscounted total, a discount beyond the goods, and non-integer targets are refused", () => {
  assert.equal(planCodTotal({ goods: 100_000, shipping: 0, bearer: "seller", target: 100_001 }).ok, false);
  assert.equal(planCodTotal({ goods: 100_000, shipping: 20_000, bearer: "seller", target: 19_999 }).ok, false);
  assert.equal(planCodTotal({ goods: 100_000, shipping: 20_000, bearer: "seller", target: 20_000 }).ok, true);
  assert.equal(planCodTotal({ goods: 100_000, shipping: 0, bearer: "seller", target: 1.5 }).ok, false);
  assert.equal(planCodTotal({ goods: 100_000, shipping: 0, bearer: "seller", target: 0 }).ok, false);
});

test("refusals: online payment, void, dispatched, external resi, and a claimed or unknown push", () => {
  const ok = {
    payment_method: "cod", shipping_status: "pending", provider_order_id: null,
    provider_dispatch_claimed_at: null, provider_dispatch_error: null, stock_restored_at: null, payment_status: "unpaid",
  };
  assert.equal(codTotalEditRefusal(ok), null);
  assert.match(String(codTotalEditRefusal({ ...ok, payment_method: "qris" })), /COD/);
  assert.match(String(codTotalEditRefusal({ ...ok, stock_restored_at: "x" })), /batal/);
  assert.match(String(codTotalEditRefusal({ ...ok, shipping_status: "processing" })), /sebelum paket/);
  assert.match(String(codTotalEditRefusal({ ...ok, provider_order_id: "external:JNE" })), /sebelum paket/);
  assert.match(String(codTotalEditRefusal({ ...ok, provider_dispatch_claimed_at: "now" })), /Mengantar/);
  assert.match(String(codTotalEditRefusal({ ...ok, provider_dispatch_error: "DISPATCH_UNKNOWN: x" })), /Mengantar/);
});

function database() {
  const sqlite = new DatabaseSync(":memory:");
  const directory = new URL("../db/migrations/", import.meta.url);
  for (const name of readdirSync(directory).filter((file) => file.endsWith(".sql")).sort()) {
    for (const statement of splitMigrationStatements(readFileSync(new URL(name, directory), "utf8"))) sqlite.exec(statement);
  }
  sqlite.exec(`INSERT INTO stores (id, name, slug, created_at) VALUES (1, 'Toko', 'toko', '2026-12-01T00:00:00.000Z');`);
  return sqlite;
}

test("the guarded write runs on the real schema and refuses a stale or dispatched order", () => {
  const sqlite = database();
  const insert = (number: string, over = "") =>
    Number(sqlite.prepare(
      `INSERT INTO orders (order_number, store_id, customer_name, customer_phone, address, province, city, district,
         total_amount, shipping_cost, payment_method, payment_status, shipping_status, created_at${over ? ", provider_order_id" : ""})
       VALUES (?, 1, 'B', '628123', 'Jl', 'ID-JI', 'K', 'D', 100000, 15000, 'cod', 'unpaid', 'pending', '2026-12-03'${over ? ", ?" : ""})`,
    ).run(...(over ? [number, over] : [number])).lastInsertRowid);
  const write = (id: number, expectedTotal = 100_000, expectedShipping = 15_000) =>
    Number(sqlite.prepare(SET_COD_TOTAL_SQL).run(13_000, 0, 0, 87_000, id, expectedTotal, expectedShipping).changes);

  const open = insert("INV-1");
  assert.equal(write(open, 99_999), 0, "a total that moved since it was read is not overwritten");
  assert.equal(write(open), 1);
  const row = sqlite.prepare("SELECT discount_amount, total_amount FROM orders WHERE id = ?").get(open) as Record<string, number>;
  assert.deepEqual({ ...row }, { discount_amount: 13_000, total_amount: 87_000 });

  assert.equal(write(insert("INV-2", "external:JNE")), 0, "an order already with a courier keeps its bill");
});

test("a manual transfer is edited like COD with no fee; QRIS/VA and a paid transfer are refused", () => {
  const plan = planCodTotal({ goods: 100_000, shipping: 15_000, bearer: "none", target: 102_000 });
  assert.ok(plan.ok);
  assert.equal(plan.discount, 13_000);
  assert.equal(plan.serviceFee + plan.vat, 0);
  const base = {
    payment_method: "manual_transfer", shipping_status: "pending", provider_order_id: null,
    provider_dispatch_claimed_at: null, provider_dispatch_error: null, stock_restored_at: null, payment_status: "pending",
  };
  assert.equal(orderValueEditRefusal(base), null);
  assert.match(String(orderValueEditRefusal({ ...base, payment_status: "paid" })), /lunas/);
  assert.match(String(orderValueEditRefusal({ ...base, payment_method: "bank_transfer" })), /AutoLaris/);
  assert.match(String(orderValueEditRefusal({ ...base, payment_method: "qris" })), /AutoLaris/);
  assert.equal(orderValueEditRefusal({ ...base, payment_method: "cod", payment_status: "unpaid" }), null);
});

test("the transfer write refuses a paid, couriered or QRIS order on the real schema", () => {
  const sqlite = database();
  const insert = (number: string, method: string, status: string) =>
    Number(sqlite.prepare(
      `INSERT INTO orders (order_number, store_id, customer_name, customer_phone, address, province, city, district,
         total_amount, shipping_cost, payment_method, payment_status, shipping_status, created_at)
       VALUES (?, 1, 'B', '628123', 'Jl', 'ID-JI', 'K', 'D', 115000, 15000, ?, ?, 'pending', '2026-12-03')`,
    ).run(number, method, status).lastInsertRowid);
  const write = (id: number) => Number(sqlite.prepare(SET_TRANSFER_TOTAL_SQL).run(13_000, 102_000, id, 115_000, 15_000).changes);
  assert.equal(write(insert("INV-1", "manual_transfer", "pending")), 1);
  assert.equal(write(insert("INV-2", "manual_transfer", "paid")), 0);
  assert.equal(write(insert("INV-3", "qris", "pending")), 0);
});
