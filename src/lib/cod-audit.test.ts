import assert from "node:assert/strict";
import test from "node:test";
import { auditCodOrder, summarizeCodAudit, type CodAuditRow } from "./cod-audit.ts";
import { calculateCodFeeBreakdown } from "./payment-fee-policy.ts";

/** A COD order: fee on goods + shipping, the discount off what the buyer pays. */
function row(over: Partial<CodAuditRow> = {}): CodAuditRow {
  const goods = over.goods === undefined ? 275_000 : over.goods;
  const shipping = over.shipping_cost ?? 0;
  const discount = over.discount_amount ?? 0;
  const fee = calculateCodFeeBreakdown(Number(goods ?? 0) + shipping);
  return {
    id: 1,
    order_number: "INV-12125",
    created_at: "2026-12-02T10:00:00.000Z",
    customer_name: "Pembeli",
    shipping_status: "pending",
    payment_status: "unpaid",
    total_amount: Number(goods ?? 0) - discount + shipping + fee.serviceFee + fee.vat,
    shipping_cost: shipping,
    discount_amount: discount,
    cod_service_fee: fee.serviceFee,
    cod_service_fee_vat: fee.vat,
    cod_fee_bearer: "buyer",
    ...over,
    goods,
  };
}

test("a real beranda-tani bill rebuilds exactly (INV-12125: 275,000 + 8,250 + 908)", () => {
  const line = auditCodOrder(row());
  assert.equal(line.codFee, 8_250);
  assert.equal(line.codFeeVat, 908);
  assert.equal(line.expectedTotal, 284_158);
  assert.equal(line.storedTotal, 284_158);
  assert.equal(line.verdict, "match");
});

test("shipping and discount move the fee base; a seller-borne fee is not billed", () => {
  assert.equal(auditCodOrder(row({ shipping_cost: 64_000, discount_amount: 10_000 })).verdict, "match");
  const seller = row({ cod_fee_bearer: "seller" });
  seller.total_amount = 275_000;
  assert.equal(auditCodOrder(seller).verdict, "match");
});

test("a stored total off by a rupiah, a fee off the policy, and an order with no lines are flagged", () => {
  const off = row();
  off.total_amount += 1;
  const total = auditCodOrder(off);
  assert.equal(total.verdict, "total-mismatch");
  assert.equal(total.difference, 1);

  const fee = row();
  fee.cod_service_fee += 100;
  fee.total_amount += 100;
  assert.equal(auditCodOrder(fee).verdict, "fee-mismatch");

  assert.equal(auditCodOrder(row({ goods: null })).verdict, "no-items");
});

test("the summary separates billed, delivered and void money and never calls it collected", () => {
  const delivered = row({ shipping_status: "delivered" });
  const cancelled = row({ shipping_status: "cancelled" });
  const refunded = row({ payment_status: "refunded" });
  const pending = row();
  const summary = summarizeCodAudit([delivered, cancelled, refunded, pending].map(auditCodOrder));
  assert.equal(summary.orders, 4);
  assert.equal(summary.matched, 4);
  assert.equal(summary.billed, 4 * 284_158);
  assert.equal(summary.billedDelivered, 284_158);
  assert.equal(summary.billedVoid, 2 * 284_158);
  assert.equal(summary.codFees, 4 * (8_250 + 908));
  assert.ok(!("collected" in summary), "no settlement is recorded, so none is claimed");
});

test("a discount lowers the bill, not the fee: a fee recomputed on the discounted base is flagged", () => {
  const good = row({ discount_amount: 13_000 });
  assert.equal(auditCodOrder(good).verdict, "match");
  const wrongFee = calculateCodFeeBreakdown(275_000 - 13_000);
  const recomputed = row({ discount_amount: 13_000 });
  recomputed.cod_service_fee = wrongFee.serviceFee;
  recomputed.cod_service_fee_vat = wrongFee.vat;
  recomputed.total_amount = 275_000 - 13_000 + wrongFee.totalFee;
  assert.equal(auditCodOrder(recomputed).verdict, "fee-mismatch");
});
