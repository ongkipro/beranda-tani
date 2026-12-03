import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { csProcessedPredicate, markCsProcessedStatement, parseCsProcessedRequest } from "./cs-processed.ts";
import { orderListFilter } from "./order-list-filter.ts";
import { splitMigrationStatements } from "./schema-version.ts";

function database() {
  const sqlite = new DatabaseSync(":memory:");
  const directory = new URL("../db/migrations/", import.meta.url);
  for (const name of readdirSync(directory).filter((file) => file.endsWith(".sql")).sort()) {
    for (const statement of splitMigrationStatements(readFileSync(new URL(name, directory), "utf8"))) sqlite.exec(statement);
  }
  sqlite.exec(`INSERT INTO stores (id, name, slug, created_at) VALUES (1, 'Toko', 'toko', '2026-12-01T00:00:00.000Z');`);
  return sqlite;
}

function insert(sqlite: DatabaseSync, number: string, columns: Record<string, string | null> = {}) {
  const row = { shipping_status: "pending", provider_order_id: null, stock_restored_at: null, confirmed_at: null, ...columns };
  return Number(sqlite.prepare(
    `INSERT INTO orders (order_number, store_id, customer_name, customer_phone, address, province, city, district,
       total_amount, payment_method, payment_status, shipping_status, provider_order_id, stock_restored_at, confirmed_at, created_at)
     VALUES (?, 1, 'B', '628123', 'Jl', 'ID-JI', 'K', 'D', 100000, 'cod', 'unpaid', ?, ?, ?, ?, '2026-12-03')`,
  ).run(number, row.shipping_status, row.provider_order_id, row.stock_restored_at, row.confirmed_at).lastInsertRowid);
}

const run = (sqlite: DatabaseSync, ids: number[], processed: boolean) => {
  const { sql, params } = markCsProcessedStatement(ids, processed);
  return sqlite.prepare(sql).all(...params) as Array<{ id: number; confirmed_at: string | null }>;
};
const state = (sqlite: DatabaseSync, id: number) =>
  sqlite.prepare("SELECT shipping_status, payment_status, provider_order_id, confirmed_at FROM orders WHERE id = ?").get(id) as Record<string, string | null>;

test("marking changes only the CS mark: shipping, payment and Mengantar fields stay as they were", () => {
  const sqlite = database();
  const id = insert(sqlite, "INV-1");
  const before = state(sqlite, id);
  assert.equal(run(sqlite, [id], true).length, 1);
  const after = state(sqlite, id);
  assert.ok(after.confirmed_at);
  assert.deepEqual({ ...after, confirmed_at: null }, { ...before, confirmed_at: null });
});

test("a second mark keeps the first time; a void order and a lead are never marked", () => {
  const sqlite = database();
  const marked = insert(sqlite, "INV-1", { confirmed_at: "2026-12-01T00:00:00.000Z" });
  const voided = insert(sqlite, "INV-2", { stock_restored_at: "2026-12-02T00:00:00.000Z" });
  const lead = insert(sqlite, "ABN-3", { shipping_status: "abandoned" });
  const cancelled = insert(sqlite, "INV-4", { shipping_status: "cancelled" });
  const changed = run(sqlite, [marked, voided, lead, cancelled], true);
  assert.deepEqual(changed.map((row) => row.id), [marked]);
  assert.equal(state(sqlite, marked).confirmed_at, "2026-12-01T00:00:00.000Z");
  assert.equal(state(sqlite, voided).confirmed_at, null);
  assert.equal(state(sqlite, lead).confirmed_at, null);
  assert.equal(state(sqlite, cancelled).confirmed_at, null);
});

test("clearing a mark never touches an order already with a courier", () => {
  const sqlite = database();
  const waiting = insert(sqlite, "INV-1", { confirmed_at: "t" });
  const external = insert(sqlite, "INV-2", { confirmed_at: "t", provider_order_id: "external:JNE", shipping_status: "processing" });
  assert.deepEqual(run(sqlite, [waiting, external], false).map((row) => row.id), [waiting]);
  assert.equal(state(sqlite, waiting).confirmed_at, null);
  assert.equal(state(sqlite, external).confirmed_at, "t");
});

test("the list filter reads the same column, and an unknown value is refused", () => {
  assert.equal(csProcessedPredicate("yes"), "confirmed_at IS NOT NULL");
  assert.equal(csProcessedPredicate("no"), "confirmed_at IS NULL");
  assert.equal(csProcessedPredicate("all"), null);
  const yes = orderListFilter(new URLSearchParams("cs_processed=yes"));
  assert.ok(yes.ok && yes.parts.includes("confirmed_at IS NOT NULL"));
  const bad = orderListFilter(new URLSearchParams("cs_processed=maybe"));
  assert.equal(bad.ok, false);
});

test("request parsing: a boolean choice and 1-100 numeric ids", () => {
  assert.deepEqual(parseCsProcessedRequest({ processed: true, order_ids: ["3", "3", "4"] }), { ok: true, orderIds: [3, 4], processed: true });
  assert.equal(parseCsProcessedRequest({ processed: "yes", order_ids: ["3"] }).ok, false);
  assert.equal(parseCsProcessedRequest({ processed: true, order_ids: ["3; DROP"] }).ok, false);
  assert.equal(parseCsProcessedRequest({ processed: true, order_ids: [] }).ok, false);
  assert.equal(parseCsProcessedRequest({ processed: true, order_ids: Array.from({ length: 101 }, (_, i) => String(i + 1)) }).ok, false);
});
