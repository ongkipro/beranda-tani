import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { auditCodOrder } from "./cod-audit.ts";
import { codTotalEditRefusal, planCodTotal, SET_COD_TOTAL_SQL } from "./cod-total-edit.ts";
import { calculateCodCustomerTotal } from "./payment-fee-policy.ts";
import { splitMigrationStatements } from "./schema-version.ts";

test("Paduka's example: a 100.000 bill set to 87.000 records the 13.000 as discount on the bill", () => {
  // Seller-borne fee: the bill is goods - discount + shipping, so the
  // difference is the discount exactly.
  const seller = planCodTotal({ goods: 85_000, shipping: 15_000, bearer: "seller", target: 87_000 });
  assert.ok(seller.ok);
  assert.equal(seller.total, 87_000);
  assert.equal(seller.discount, 13_000);
  assert.equal(seller.exact, true);
});

test("a buyer-borne fee is recomputed on the discounted base and the total lands on the target", () => {
  const plan = planCodTotal({ goods: 275_000, shipping: 0, bearer: "buyer", target: 250_000 });
  assert.ok(plan.ok);
  assert.equal(plan.total, 250_000);
  assert.equal(plan.exact, true);
  assert.equal(plan.base + plan.serviceFee + plan.vat, plan.total);
  assert.equal(calculateCodCustomerTotal(plan.base, "buyer"), plan.total);
  // The discount is off the goods; shipping stays billed.
  assert.equal(plan.discount, 275_000 - plan.base);
});

test("the plan always satisfies the COD audit, so an edited bill reads 'match'", () => {
  for (const [goods, shipping, target, bearer] of [
    [275_000, 0, 250_000, "buyer"],
    [190_000, 22_000, 199_999, "buyer"],
    [150_000, 10_000, 100_000, "seller"],
  ] as const) {
    const plan = planCodTotal({ goods, shipping, bearer, target });
    assert.ok(plan.ok);
    const line = auditCodOrder({
      id: 1, order_number: "INV-1", created_at: "", customer_name: "", shipping_status: "pending",
      payment_status: "unpaid", total_amount: plan.total, shipping_cost: shipping,
      discount_amount: plan.discount, cod_service_fee: plan.serviceFee,
      cod_service_fee_vat: plan.vat, cod_fee_bearer: bearer, goods,
    });
    assert.equal(line.verdict, "match", `${goods}/${shipping}/${target}/${bearer}`);
  }
});

test("an unreachable total takes the nearest one below, never above, and says so", () => {
  // No base bills exactly 152.000 with a buyer-borne fee (two round-ups):
  // 147.100 bills 151.999 and 147.101 bills 152.001.
  const plan = planCodTotal({ goods: 200_000, shipping: 0, bearer: "buyer", target: 152_000 });
  assert.ok(plan.ok);
  assert.equal(plan.exact, false);
  assert.equal(plan.total, 151_999);
});

test("the target is solved, not stacked: entering the undiscounted total clears the discount", () => {
  const full = calculateCodCustomerTotal(275_000, "buyer");
  const plan = planCodTotal({ goods: 275_000, shipping: 0, bearer: "buyer", target: full });
  assert.ok(plan.ok);
  assert.equal(plan.discount, 0);
  assert.equal(plan.total, full);
});

test("above the undiscounted total, below shipping-only, and non-integer targets are refused", () => {
  assert.equal(planCodTotal({ goods: 100_000, shipping: 0, bearer: "seller", target: 100_001 }).ok, false);
  assert.equal(planCodTotal({ goods: 100_000, shipping: 20_000, bearer: "seller", target: 19_999 }).ok, false);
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
