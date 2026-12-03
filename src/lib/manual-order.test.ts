import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { parseManualOrder } from "./manual-order.ts";
import { splitMigrationStatements } from "./schema-version.ts";

// Routes import their siblings without an extension, as Astro allows.
const resolver = registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".") || /\.[a-z0-9]+$/i.test(specifier)) throw error;
      return nextResolve(`${specifier}.ts`, context);
    }
  },
});
const { POST: manualRoute } = await import("../pages/api/admin/orders/manual.ts");
resolver.deregister();

type Value = null | number | string;

function openDatabase() {
  const sqlite = new DatabaseSync(":memory:");
  const directory = new URL("../db/migrations/", import.meta.url);
  for (const name of readdirSync(directory).filter((file) => file.endsWith(".sql")).sort()) {
    for (const statement of splitMigrationStatements(readFileSync(new URL(name, directory), "utf8"))) sqlite.exec(statement);
  }
  sqlite.exec(`
    INSERT INTO stores (id, name, slug, created_at, cod_fee_bearer, mengantar_api_key, mengantar_base_url)
    VALUES (1, 'Toko Uji', 'toko-uji', '2026-12-03', 'buyer', 'qa-key', 'https://mengantar.example.test');
    INSERT INTO warehouses (id, store_id, name, origin_area_id, pickup_address_id, address, city, province, is_primary, is_active)
    VALUES (1, 1, 'Gudang', 'origin-1', 'pickup-1', 'Jl. Gudang 1', 'Surabaya', 'ID-JI', 1, 1);
    INSERT INTO products (id, store_id, title, slug, created_at, is_active) VALUES (10001, 1, 'Bensu', 'bensu', '2026-12-03', 1);
    INSERT INTO product_variants (id, product_id, sku, title, price, weight_grams) VALUES (20001, 10001, 'BENSU-1L', '1 Liter', 150000, 1100);
    INSERT INTO courier_rules (store_id, courier_code, is_enabled, is_cod_enabled) VALUES (1, 'SiCepat', 1, 1);
    INSERT INTO seller_bank_accounts (id, store_id, bank_code, account_holder, account_number, is_active, created_at, updated_at)
    VALUES (1, 1, 'BCA', 'Toko Uji', '1234567890', 1, '2026-12-03', '2026-12-03');
  `);
  const statement = (sql: string, values: Value[] = []) => ({
    bind: (...next: Value[]) => statement(sql, next.map((value) => value ?? null)),
    async first<T>() { return (sqlite.prepare(sql).get(...values) as T | undefined) ?? null; },
    async all<T>() { return { results: sqlite.prepare(sql).all(...values) as T[] }; },
    async run() {
      const result = sqlite.prepare(sql).run(...values);
      return { success: true, results: [], meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } };
    },
    execute() {
      const prepared = sqlite.prepare(sql);
      if (/^\s*(SELECT|WITH)/i.test(sql) || /RETURNING/i.test(sql)) return { success: true, results: prepared.all(...values), meta: { changes: 0 } };
      const result = prepared.run(...values);
      return { success: true, results: [], meta: { changes: Number(result.changes) } };
    },
  });
  const d1 = {
    prepare: (sql: string) => statement(sql),
    async batch(statements: Array<ReturnType<typeof statement>>) { return statements.map((item) => item.execute()); },
  } as unknown as D1Database;
  return { sqlite, d1 };
}

const body = (over: Record<string, unknown> = {}) => ({
  submit_token: "manual-token-0001",
  customer_name: "Budi Santoso",
  customer_phone: "081234567890",
  address: "Jl. Melati No. 10 RT 02",
  district: "Wonokromo",
  city: "Surabaya",
  province: "ID-JI",
  destination_area_id: "area-wonokromo",
  variant_id: 20001,
  quantity: 2,
  courier_code: "SiCepat",
  courier_service_id: 1,
  payment_method: "cod",
  ...over,
});

async function post(d1: D1Database, payload: unknown) {
  const request = new Request("https://admin.test/api/admin/orders/manual", { method: "POST", body: JSON.stringify(payload) });
  const response = await manualRoute({ request, locals: { runtimeEnv: { OMS_DB: d1 }, admin: { username: "cs", role: "customer_service" } } } as never);
  return { status: response.status, payload: (await response.json()) as { success: boolean; error?: string; message?: string; data?: Record<string, unknown> } };
}

function quoteProvider(t: { after: (fn: () => void) => void }) {
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).includes("graph.facebook.com")) throw new Error("no meta in tests");
    return Response.json({ success: true, data: { SiCepat: { price: 18_000, estimate_delivery: "2" } } });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = real; });
}

test("a COD manual order is priced from D1 and the live quote, lands pending, and is not pushed", async (t) => {
  quoteProvider(t);
  const { sqlite, d1 } = openDatabase();
  const { status, payload } = await post(d1, body({ price: 1, shipping_cost: 0 }));
  assert.equal(status, 200, payload.error);
  const row = sqlite.prepare("SELECT * FROM orders WHERE order_number = ?").get(String(payload.data?.order_number)) as Record<string, unknown>;
  // 2 × 150.000 + 18.000 = 318.000; COD fee 9.540 + 1.050 on top for the buyer.
  assert.equal(row.shipping_cost, 18_000, "the typed price and shipping are ignored");
  assert.equal(row.total_amount, 318_000 + 9_540 + 1_050);
  assert.equal(row.shipping_status, "pending");
  assert.equal(row.payment_status, "unpaid");
  assert.equal(row.provider_order_id, null);
  assert.equal(row.customer_phone, "6281234567890");
  assert.equal(row.source_page_path, "/admin/orders/manual");
  assert.match(String(row.order_number), /^INV-/);
});

test("an agreed amount becomes the discount, OrderOnline style, on COD and on a manual transfer", async (t) => {
  quoteProvider(t);
  const { sqlite, d1 } = openDatabase();
  const full = 318_000 + 9_540 + 1_050;
  const cod = await post(d1, body({ agreed_total: full - 13_000 }));
  assert.equal(cod.status, 200, cod.payload.error);
  const codRow = sqlite.prepare("SELECT total_amount, discount_amount, cod_service_fee FROM orders WHERE order_number = ?").get(String(cod.payload.data?.order_number)) as Record<string, number>;
  assert.deepEqual({ ...codRow }, { total_amount: full - 13_000, discount_amount: 13_000, cod_service_fee: 9_540 });

  const transfer = await post(d1, body({
    submit_token: "manual-token-0002", customer_phone: "081234567891",
    payment_method: "manual_transfer", seller_bank_account_id: 1, agreed_total: 300_000,
  }));
  assert.equal(transfer.status, 200, transfer.payload.error);
  const row = sqlite.prepare("SELECT payment_method, payment_status, total_amount, discount_amount, seller_bank_code FROM orders WHERE order_number = ?")
    .get(String(transfer.payload.data?.order_number)) as Record<string, unknown>;
  assert.deepEqual({ ...row }, {
    payment_method: "manual_transfer", payment_status: "pending", total_amount: 300_000, discount_amount: 18_000, seller_bank_code: "BCA",
  });
});

test("the same form sent twice makes one order", async (t) => {
  quoteProvider(t);
  const { sqlite, d1 } = openDatabase();
  assert.equal((await post(d1, body())).status, 200);
  const again = await post(d1, body());
  assert.equal(again.status, 409);
  assert.equal(Number((sqlite.prepare("SELECT COUNT(*) AS n FROM orders").get() as { n: number }).n), 1);
});

test("refusals: no bank for a transfer, a bad phone, a missing district, and a courier the quote no longer offers", async (t) => {
  quoteProvider(t);
  const { sqlite, d1 } = openDatabase();
  assert.equal((await post(d1, body({ payment_method: "manual_transfer" }))).status, 422);
  assert.equal((await post(d1, body({ customer_phone: "12345" }))).status, 422);
  assert.equal((await post(d1, body({ destination_area_id: "" }))).status, 422);
  assert.equal((await post(d1, body({ courier_code: "JNE" }))).status, 409);
  assert.equal((await post(d1, body({ submit_token: "x" }))).status, 400);
  assert.equal(Number((sqlite.prepare("SELECT COUNT(*) AS n FROM orders").get() as { n: number }).n), 0);
});

test("parse: QRIS is not offered here, and the first problem names its field", () => {
  const qris = parseManualOrder(body({ payment_method: "qris" }));
  assert.equal(qris.ok, false);
  assert.equal(!qris.ok && qris.field, "payment");
  const noName = parseManualOrder(body({ customer_name: "B" }));
  assert.equal(!noName.ok && noName.field, "name");
});

test("a COD manual order reaches Meta as a chat Purchase, never as a website one", async (t) => {
  const sent: Array<Record<string, unknown>> = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes("graph.facebook.com")) {
      const body = JSON.parse(String(init?.body)) as { data: Array<Record<string, unknown>> };
      sent.push(body.data[0]);
      return Response.json({ events_received: 1 });
    }
    return Response.json({ success: true, data: { SiCepat: { price: 18_000, estimate_delivery: "2" } } });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = real; });
  const { sqlite, d1 } = openDatabase();
  sqlite.exec("UPDATE stores SET meta_pixel_id = '864827328016064', meta_capi_token = 'test-token'");
  const tasks: Promise<unknown>[] = [];
  const request = new Request("https://admin.test/api/admin/orders/manual", { method: "POST", body: JSON.stringify(body()) });
  const response = await manualRoute({
    request,
    locals: {
      runtimeEnv: { OMS_DB: d1 },
      admin: { username: "cs", role: "customer_service" },
      tenant: { siteUrl: "https://toko.test" },
      cfContext: { waitUntil: (task: Promise<unknown>) => tasks.push(task) },
    },
  } as never);
  assert.equal(response.status, 200);
  await Promise.allSettled(tasks);
  const purchase = sent.find((event) => event.event_name === "Purchase");
  assert.ok(purchase, "the Purchase was sent");
  assert.equal(purchase.action_source, "chat");
  assert.equal(purchase.event_source_url, undefined, "a chat sale has no page URL");
  assert.equal((purchase.custom_data as { value: number }).value, 300_000, "value stays the goods");
  const row = sqlite.prepare("SELECT payload FROM capi_event_outbox WHERE event_name = 'Purchase'").get() as { payload: string };
  assert.equal(JSON.parse(row.payload).actionSource, "chat", "the outbox keeps it for a retry");
});
