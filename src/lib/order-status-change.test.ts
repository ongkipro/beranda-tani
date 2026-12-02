import assert from "node:assert/strict";
import test from "node:test";
import { explainShippingStatusChange } from "./order-status-change.ts";

const base = { current: "processing", paymentMethod: "cod", paymentStatus: "unpaid" };

test("delivered never claims a COD order is paid", () => {
  const delivered = explainShippingStatusChange({ ...base, target: "delivered" });
  assert.equal(delivered.title, "Ubah Diproses Mengantar → Selesai?");
  assert.match(delivered.description, /pembayaran tidak berubah/);
  assert.match(delivered.description, /pencairan dari kurir dicatat terpisah/);
  assert.doesNotMatch(delivered.description, /lunas/i);
  assert.equal(delivered.tone, "default");
});

test("cancel and RTS are destructive, and say what they do not undo", () => {
  const cancel = explainShippingStatusChange({ ...base, current: "pending", target: "cancelled" });
  assert.equal(cancel.tone, "destructive");
  assert.match(cancel.description, /tidak bisa dikirim atau diaktifkan lagi/);
  assert.match(cancel.description, /Purchase yang sudah terkirim ke Meta tidak ditarik/);

  const paidCancel = explainShippingStatusChange({ ...base, paymentMethod: "manual_transfer", paymentStatus: "paid", target: "cancelled" });
  assert.match(paidCancel.description, /pengembalian dana dilakukan di luar sistem/);

  const rts = explainShippingStatusChange({ ...base, current: "shipped", target: "returned" });
  assert.equal(rts.tone, "destructive");
  assert.match(rts.description, /COD tidak tertagih/);
  assert.doesNotMatch(
    explainShippingStatusChange({ ...base, paymentMethod: "qris", current: "shipped", target: "returned" }).description,
    /COD/,
  );
});

test("a bulk change with no single order context still reads correctly", () => {
  const bulk = explainShippingStatusChange({ current: "", target: "delivered", paymentMethod: "", paymentStatus: "" });
  assert.equal(bulk.title, "Ubah ke Selesai?");
  assert.match(bulk.description, /untuk COD, pencairan dari kurir dicatat terpisah/);
});

test("an order sent outside Mengantar never reads as being with Mengantar", async () => {
  const { orderShippingStatusLabel } = await import("./shipping-status.ts");
  assert.equal(orderShippingStatusLabel("processing", "external:J&T"), "Diproses (kurir lain)");
  assert.equal(orderShippingStatusLabel("processing", "65f0c0ffee"), "Diproses Mengantar");
  assert.equal(orderShippingStatusLabel("shipped", "external:J&T"), "Dikirim");
  const change = explainShippingStatusChange({ ...base, providerOrderId: "external:J&T", target: "shipped" });
  assert.equal(change.title, "Ubah Diproses (kurir lain) → Dikirim?");
});
