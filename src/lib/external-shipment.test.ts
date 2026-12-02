import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  EXTERNAL_PROVIDER_PREFIX,
  externalShipmentRefusal,
  isExternalShipment,
  parseExternalShipment,
  RECORD_EXTERNAL_SHIPMENT_SQL,
  type ExternalShipmentOrder,
} from "./external-shipment.ts";
import { resolveAdminOrderTransition } from "./order-lifecycle.ts";
import { splitMigrationStatements } from "./schema-version.ts";
import { matchesShippingQueue } from "./shipping-queue.ts";

function database() {
  const sqlite = new DatabaseSync(":memory:");
  const directory = new URL("../db/migrations/", import.meta.url);
  for (const name of readdirSync(directory).filter((file) => file.endsWith(".sql")).sort()) {
    for (const statement of splitMigrationStatements(readFileSync(new URL(name, directory), "utf8"))) {
      sqlite.exec(statement);
    }
  }
  sqlite.exec(`INSERT INTO stores (id, name, slug, created_at) VALUES (1, 'Toko', 'toko', '2026-12-01T00:00:00.000Z');`);
  return sqlite;
}

function insertOrder(sqlite: DatabaseSync, over: Record<string, string | number | null> = {}) {
  const row = {
    order_number: "INV-30001",
    payment_method: "cod",
    payment_status: "unpaid",
    shipping_status: "pending",
    provider_order_id: null,
    provider_dispatch_claimed_at: null,
    stock_restored_at: null,
    ...over,
  };
  const result = sqlite
    .prepare(
      `INSERT INTO orders (order_number, store_id, customer_name, customer_phone, address, province, city, district,
         total_amount, payment_method, payment_status, shipping_status, provider_order_id,
         provider_dispatch_claimed_at, stock_restored_at, created_at)
       VALUES (?, 1, 'Pembeli', '628123456789', 'Jl. Uji', 'ID-JI', 'Surabaya', 'Wonokromo', 100000, ?, ?, ?, ?, ?, ?, '2026-12-02T00:00:00.000Z')`,
    )
    .run(row.order_number, row.payment_method, row.payment_status, row.shipping_status, row.provider_order_id, row.provider_dispatch_claimed_at, row.stock_restored_at);
  return Number(result.lastInsertRowid);
}

const record = (sqlite: DatabaseSync, id: number, courier = "J&T", resi = "JT1234567890") => {
  const parsed = parseExternalShipment({ courier, resi });
  assert.ok(parsed.ok);
  return Number(sqlite.prepare(RECORD_EXTERNAL_SHIPMENT_SQL).run(parsed.providerOrderId, parsed.courier, parsed.resi, "2026-12-03T00:00:00.000Z", id).changes);
};

const read = (sqlite: DatabaseSync, id: number) =>
  sqlite.prepare("SELECT * FROM orders WHERE id = ?").get(id) as Record<string, string | null>;

test("courier and resi are normalised and validated", () => {
  const ok = parseExternalShipment({ courier: " j&t  express ", resi: "jt-1234567890 " });
  assert.deepEqual(ok, { ok: true, courier: "J&T EXPRESS", resi: "JT-1234567890", providerOrderId: "external:J&T EXPRESS" });
  assert.equal(parseExternalShipment({ courier: "J", resi: "JT1234567890" }).ok, false);
  assert.equal(parseExternalShipment({ courier: "JNE", resi: "12345" }).ok, false);
  assert.equal(parseExternalShipment({ courier: "JNE", resi: "JT 123 456" }).ok, false);
  assert.equal(parseExternalShipment({ courier: "<script>", resi: "JT1234567890" }).ok, false);
});

test("a pending COD order takes a resi, moves to processing, and stays unpaid", () => {
  const sqlite = database();
  const id = insertOrder(sqlite);
  assert.equal(record(sqlite, id), 1);
  const row = read(sqlite, id);
  assert.equal(row.shipping_status, "processing");
  assert.equal(row.payment_status, "unpaid", "a resi never marks the order paid");
  assert.equal(row.cnote_no, "JT1234567890");
  assert.equal(row.courier_code, "J&T");
  assert.ok(isExternalShipment(row.provider_order_id));

  // It now satisfies the lifecycle rule for "shipped" with real values, and
  // can be corrected to another external resi while still processing.
  const transition = resolveAdminOrderTransition(
    { ...row, payment_method: "cod", payment_status: "unpaid", shipping_status: "processing" } as never,
    { shippingStatus: "shipped" },
  );
  assert.equal(transition.shippingStatus, "shipped");
  assert.equal(record(sqlite, id, "SiCepat", "SC0000111122"), 1);
  assert.equal(read(sqlite, id).cnote_no, "SC0000111122");
});

test("a Mengantar push after an external resi cannot create a second parcel", () => {
  const sqlite = database();
  const id = insertOrder(sqlite);
  record(sqlite, id);
  // Every dispatch path claims with this guard (mengantar-dispatch.ts).
  const claimed = sqlite
    .prepare("UPDATE orders SET provider_dispatch_claimed_at = 'now' WHERE id = ? AND provider_order_id IS NULL")
    .run(id).changes;
  assert.equal(Number(claimed), 0);
});

test("refusals are enforced by the write itself, not only by the read check", () => {
  const sqlite = database();
  const cases: Array<[Record<string, string | null>, string]> = [
    [{ provider_order_id: "65f0c0ffee" }, "Mengantar"],
    [{ provider_order_id: null, provider_dispatch_claimed_at: "2026-12-03T00:00:00.000Z" }, "di-push"],
    [{ stock_restored_at: "2026-12-02T00:00:00.000Z", shipping_status: "cancelled" }, "batal"],
    [{ shipping_status: "delivered", provider_order_id: "external:JNE" }, "menunggu atau diproses"],
    [{ payment_method: "qris", payment_status: "pending" }, "belum lunas"],
    [{ shipping_status: "abandoned", order_number: "ABN-30009" }, "tertinggal"],
  ];
  for (const [index, [over, reason]] of cases.entries()) {
    const id = insertOrder(sqlite, { order_number: `INV-3010${index}`, ...over });
    const order = read(sqlite, id) as unknown as ExternalShipmentOrder;
    assert.match(String(externalShipmentRefusal(order)), new RegExp(reason), JSON.stringify(over));
    assert.equal(record(sqlite, id), 0, `the guarded UPDATE refuses ${JSON.stringify(over)}`);
  }
  // A paid prepaid order is allowed.
  const paid = insertOrder(sqlite, { order_number: "INV-30200", payment_method: "manual_transfer", payment_status: "paid" });
  assert.equal(externalShipmentRefusal(read(sqlite, paid) as unknown as ExternalShipmentOrder), null);
  assert.equal(record(sqlite, paid), 1);
});

test("an external parcel is never queued for a Mengantar pickup or counter", () => {
  const shipment = {
    shippingStatus: "processing",
    cnoteNo: "JT1234567890",
    providerOrderId: `${EXTERNAL_PROVIDER_PREFIX}J&T`,
    pickupScheduleId: null,
    handover: null,
  };
  assert.equal(matchesShippingQueue(shipment, "needs_pickup"), false);
  assert.equal(matchesShippingQueue({ ...shipment, handover: "drop_off" }, "needs_drop_off"), false);
  assert.equal(matchesShippingQueue(shipment, "all"), true);
  assert.equal(matchesShippingQueue({ ...shipment, providerOrderId: "65f0c0ffee" }, "needs_pickup"), true);
});
