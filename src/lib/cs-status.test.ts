import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { applyMark, markMessage } from "./cs-mark.ts";
import { csStatusOf, csStatusPredicate, explainMark, parseMarkRequest, parseMarkTarget, paymentMark } from "./cs-status.ts";
import { orderListFilter } from "./order-list-filter.ts";
import { splitMigrationStatements } from "./schema-version.ts";

/** The real migration chain, wrapped as the D1 surface applyMark uses. */
function database() {
  const sqlite = new DatabaseSync(":memory:");
  const directory = new URL("../db/migrations/", import.meta.url);
  for (const name of readdirSync(directory).filter((file) => file.endsWith(".sql")).sort()) {
    for (const statement of splitMigrationStatements(readFileSync(new URL(name, directory), "utf8"))) sqlite.exec(statement);
  }
  sqlite.exec(`INSERT INTO stores (id, name, slug, created_at) VALUES (1, 'Toko', 'toko', '2026-12-01T00:00:00.000Z');`);
  const prepare = (sql: string) => {
    let values: unknown[] = [];
    const statement = {
      bind: (...next: unknown[]) => ((values = next), statement),
      run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...(values as never[])).changes) } }),
      all: async <T>() => ({ results: sqlite.prepare(sql).all(...(values as never[])) as T[] }),
      first: async <T>() => (sqlite.prepare(sql).get(...(values as never[])) ?? null) as T | null,
      sql,
      values: () => values,
    };
    return statement;
  };
  const d1 = {
    prepare,
    batch: async (statements: Array<ReturnType<typeof prepare>>) => {
      sqlite.exec("BEGIN");
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  } as unknown as D1Database;
  return { sqlite, d1 };
}

function insert(sqlite: DatabaseSync, number: string, columns: Record<string, string | null> = {}) {
  const row = {
    payment_method: "cod",
    payment_status: "unpaid",
    shipping_status: "pending",
    provider_order_id: null,
    stock_restored_at: null,
    ...columns,
  };
  return Number(sqlite.prepare(
    `INSERT INTO orders (order_number, store_id, customer_name, customer_phone, address, province, city, district,
       total_amount, payment_method, payment_status, shipping_status, provider_order_id, stock_restored_at, created_at)
     VALUES (?, 1, 'B', '628123', 'Jl', 'ID-JI', 'K', 'D', 100000, ?, ?, ?, ?, ?, '2026-12-03')`,
  ).run(number, row.payment_method, row.payment_status, row.shipping_status, row.provider_order_id, row.stock_restored_at).lastInsertRowid);
}

const state = (sqlite: DatabaseSync, id: number) =>
  ({ ...(sqlite.prepare(
    "SELECT cs_status, shipping_status, payment_status, provider_order_id, stock_restored_at IS NOT NULL AS void FROM orders WHERE id = ?",
  ).get(id) as Record<string, unknown>) });
const locals = {} as App.Locals;
const mark = (d1: D1Database, ids: number[], value: string) => {
  const target = parseMarkTarget(value);
  assert.ok(target);
  return applyMark(d1, locals, ids, target);
};

test("Processing and Complete change only the CS status: no resi needed, shipping and Mengantar untouched", async () => {
  const { sqlite, d1 } = database();
  const id = insert(sqlite, "INV-1");
  for (const value of ["processing", "complete", "pending"]) {
    const result = await mark(d1, [id], value);
    assert.equal(result.changed.length, 1, value);
    assert.deepEqual(state(sqlite, id), {
      cs_status: value, shipping_status: "pending", payment_status: "unpaid", provider_order_id: null, void: 0,
    });
  }
});

test("Cancel cancels a waiting order through the lifecycle; one with a courier keeps its shipment", async () => {
  const { sqlite, d1 } = database();
  const waiting = insert(sqlite, "INV-1");
  const couriered = insert(sqlite, "INV-2", { shipping_status: "processing", provider_order_id: "external:JNE" });
  const result = await mark(d1, [waiting, couriered], "cancelled");
  assert.equal(result.changed.length, 2);
  assert.deepEqual(state(sqlite, waiting), {
    cs_status: "cancelled", shipping_status: "cancelled", payment_status: "unpaid", provider_order_id: null, void: 1,
  });
  assert.equal(state(sqlite, couriered).shipping_status, "processing");
  assert.equal(state(sqlite, couriered).cs_status, "cancelled");
});

test("a void order is never marked back to work; only Cancel is accepted", async () => {
  const { sqlite, d1 } = database();
  const id = insert(sqlite, "INV-1", { shipping_status: "cancelled", stock_restored_at: "2026-12-03" });
  const result = await mark(d1, [id], "processing");
  assert.equal(result.changed.length, 0);
  assert.match(result.skipped[0].reason, /hanya bisa ditandai Cancel/);
  assert.equal((await mark(d1, [id], "cancelled")).changed.length, 1);
});

test("Paid and Unpaid: COD and manual transfer only, QRIS/VA and void orders refused, each order judged alone", async () => {
  const { sqlite, d1 } = database();
  const cod = insert(sqlite, "INV-1");
  const transfer = insert(sqlite, "INV-2", { payment_method: "manual_transfer", payment_status: "pending" });
  const qris = insert(sqlite, "INV-3", { payment_method: "qris", payment_status: "pending" });
  const voided = insert(sqlite, "INV-4", { shipping_status: "cancelled", stock_restored_at: "x" });
  const result = await mark(d1, [cod, transfer, qris, voided], "paid");
  assert.deepEqual(result.changed.map((row) => Number(row.id)).sort(), [cod, transfer]);
  assert.equal(state(sqlite, cod).payment_status, "paid");
  assert.equal(state(sqlite, transfer).payment_status, "paid");
  assert.equal(state(sqlite, qris).payment_status, "pending");
  assert.match(markMessage(parseMarkTarget("paid")!, result), /2 order ditandai Paid\. 2 dilewati/);
  // A paid notification is recorded once per order.
  assert.equal(Number((sqlite.prepare("SELECT COUNT(*) AS n FROM notifications WHERE type = 'payment'").get() as { n: number }).n), 2);

  assert.equal((await mark(d1, [cod], "unpaid")).changed.length, 1);
  assert.equal(state(sqlite, cod).payment_status, "unpaid");
  assert.match((await mark(d1, [cod], "unpaid")).skipped[0].reason, /Sudah belum dibayar/);
});

test("a lead is never marked, and an unknown id is reported, not thrown", async () => {
  const { sqlite, d1 } = database();
  const lead = insert(sqlite, "ABN-1", { shipping_status: "abandoned" });
  const result = await mark(d1, [lead, 99_999], "complete");
  assert.equal(result.changed.length, 0);
  assert.equal(result.skipped.length, 2);
  assert.equal(state(sqlite, lead).cs_status, null);
});

test("the pure rules: labels, filters, request parsing and the confirmations", () => {
  assert.equal(csStatusOf(null), "pending");
  assert.equal(csStatusOf("complete"), "complete");
  assert.equal(csStatusOf("bogus"), "pending");
  assert.equal(csStatusOf(null, "cancelled"), "cancelled", "a void order reads Cancel");
  assert.equal(csStatusOf("complete", "returned"), "cancelled");
  assert.equal(csStatusPredicate("all"), null);
  const filtered = orderListFilter(new URLSearchParams("cs_status=complete"));
  assert.ok(filtered.ok && filtered.params.includes("complete"));
  assert.equal(orderListFilter(new URLSearchParams("cs_status=maybe")).ok, false);

  assert.deepEqual(parseMarkRequest({ mark: "complete", order_ids: ["3", "3", "4"] }), {
    ok: true, orderIds: [3, 4], target: { kind: "cs", status: "complete" },
  });
  assert.equal(parseMarkRequest({ mark: "refund", order_ids: ["3"] }).ok, false);
  assert.equal(parseMarkRequest({ mark: "paid", order_ids: ["3; DROP"] }).ok, false);
  assert.equal(parseMarkRequest({ mark: "paid", order_ids: [] }).ok, false);

  assert.equal(paymentMark({ payment_method: "qris", payment_status: "pending", shipping_status: "pending", stock_restored_at: null }, true).ok, false);
  assert.equal(explainMark({ kind: "cs", status: "complete" }, 1), null, "Complete needs no confirmation");
  assert.equal(explainMark({ kind: "cs", status: "cancelled" }, 2)?.tone, "destructive");
  assert.match(String(explainMark({ kind: "payment", paid: true }, 3)?.title), /3 order Paid/);
});

test("the list filter counts a void order under Cancel and an unmarked live one under Pending", () => {
  const { sqlite } = database();
  const live = insert(sqlite, "INV-1");
  const voided = insert(sqlite, "INV-2", { shipping_status: "pending", stock_restored_at: "x" });
  const returned = insert(sqlite, "INV-3", { shipping_status: "returned" });
  const marked = insert(sqlite, "INV-4");
  sqlite.prepare("UPDATE orders SET cs_status = 'complete' WHERE id = ?").run(marked);
  const ids = (status: string) => {
    const predicate = csStatusPredicate(status)!;
    return (sqlite.prepare(`SELECT id FROM orders WHERE ${predicate.sql} ORDER BY id`).all(...predicate.params) as Array<{ id: number }>).map((row) => row.id);
  };
  assert.deepEqual(ids("pending"), [live]);
  assert.deepEqual(ids("cancelled"), [voided, returned]);
  assert.deepEqual(ids("complete"), [marked]);
});
