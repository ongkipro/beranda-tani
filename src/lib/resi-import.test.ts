import assert from "node:assert/strict";
import test from "node:test";
import { readCsv } from "./csv-read.ts";
import { previewResiImport } from "./resi-import.ts";

const order = (number: string, over: Record<string, unknown> = {}) => ({
  id: Number(number.slice(4)),
  order_number: number,
  payment_method: "cod",
  payment_status: "unpaid",
  shipping_status: "pending",
  provider_order_id: null,
  provider_dispatch_claimed_at: null,
  stock_restored_at: null,
  ...over,
});

const ORDERS = [
  order("INV-10001"),
  order("INV-10002"),
  order("INV-10003", { provider_order_id: "65f0c0ffee", shipping_status: "processing" }),
  order("INV-10004", { stock_restored_at: "2026-12-01T00:00:00Z", shipping_status: "cancelled" }),
  order("INV-10005", { payment_method: "qris", payment_status: "pending" }),
];
const lookup = async (numbers: string[]) => ORDERS.filter((row) => numbers.includes(row.order_number));

test("the reader handles Excel's semicolons, quotes, BOM, CRLF and the injection guard", () => {
  const read = readCsv('\uFEFForder;kurir;resi\r\n"INV-10001";"J&T";\'=JT1234567890\r\n\r\n');
  assert.ok(read.ok);
  assert.deepEqual(read.ok && read.table, { header: ["order", "kurir", "resi"], rows: [["INV-10001", "J&T", "=JT1234567890"]] });
  assert.equal(readCsv("order,kurir,resi\n").ok, false, "a header alone is not an upload");
  assert.equal(readCsv('a,b\n"open,x\n').ok, false);
  assert.equal(readCsv("order,kurir,resi\n" + "INV-1,J,1\n".repeat(1001)).ok, false);
});

test("every row is judged, duplicates and bad orders are refused, nothing about payment is read", async () => {
  const csv = [
    "invoice,courier,awb,payment_status",
    "INV-10001,J&T,JT0000000001,paid",
    "inv-10002,sicepat,sc0000000002,paid",
    "INV-10001,JNE,JN0000000003,",
    "INV-10003,JNE,JN0000000004,",
    "INV-10004,JNE,JN0000000005,",
    "INV-10005,JNE,JN0000000006,",
    "INV-99999,JNE,JN0000000007,",
    "INV-10002X,JNE,JN0000000008,",
    "INV-10006,JNE,JT0000000001,",
  ].join("\n");
  const preview = await previewResiImport(csv, lookup);
  assert.ok(preview.ok);
  if (!preview.ok) return;
  const byLine = Object.fromEntries(preview.rows.map((row) => [row.line, row]));
  assert.equal(byLine[2].status, "ready");
  assert.equal(byLine[3].status, "ready");
  assert.equal(byLine[3].courier, "SICEPAT");
  assert.equal(byLine[3].resi, "SC0000000002");
  assert.match(String(byLine[4].reason), /baris 2/);
  assert.match(String(byLine[5].reason), /Mengantar/);
  assert.match(String(byLine[6].reason), /batal/);
  assert.match(String(byLine[7].reason), /belum lunas/);
  assert.match(String(byLine[8].reason), /tidak ditemukan/);
  assert.match(String(byLine[9].reason), /INV-12345/);
  assert.match(String(byLine[10].reason), /Resi ini sudah dipakai di baris 2/);
  assert.equal(preview.ready, 2);
  assert.equal(preview.refused, 7);
  assert.ok(preview.rows.every((row) => !("paymentStatus" in row)), "a payment column is ignored");
});

test("a file without the required columns is refused whole", async () => {
  const preview = await previewResiImport("order,resi\nINV-10001,JT0000000001\n", lookup);
  assert.equal(preview.ok, false);
});
