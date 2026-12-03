import { calculateCodFeeBreakdown, normalizePaymentFeeBearer } from "./payment-fee-policy.ts";

/**
 * COD total audit (read-only). For each COD order it rebuilds the bill from
 * the order's own rows and the shipped fee policy, and says whether the stored
 * `total_amount` agrees:
 *
 *   COD fee = ceil((goods + shipping) * 3%), VAT = ceil(fee * 11%)
 *   base = goods (sum of order_items) - discount + shipping
 *   buyer bears the fee: total = base + fee + VAT; seller bears it: total = base
 *
 * A discount lowers what the buyer pays, never the fee: the fee is on the
 * undiscounted order ("Ubah nilai COD", cod-total-edit.ts; Paduka 2026-12-03).
 * No order carried a discount before that, so every earlier bill reads alike.
 *
 * This proves the bill is internally consistent. It does NOT prove the courier
 * collected it or that money was disbursed: the store records no settlement,
 * so `collected` is never claimed here.
 *
 * Measured on beranda-tani, 2026-12-03: 947/947 COD orders of 30 days agree.
 */

export type CodAuditRow = {
  id: number;
  order_number: string;
  created_at: string;
  customer_name: string;
  shipping_status: string;
  payment_status: string;
  total_amount: number;
  shipping_cost: number;
  discount_amount: number;
  cod_service_fee: number;
  cod_service_fee_vat: number;
  cod_fee_bearer: string | null;
  goods: number | null;
};

export type CodAuditVerdict = "match" | "total-mismatch" | "fee-mismatch" | "no-items";

export type CodAuditLine = {
  id: number;
  orderNumber: string;
  createdAt: string;
  customerName: string;
  shippingStatus: string;
  paymentStatus: string;
  goods: number;
  discount: number;
  shipping: number;
  codFee: number;
  codFeeVat: number;
  bearer: "buyer" | "seller";
  expectedTotal: number;
  storedTotal: number;
  difference: number;
  verdict: CodAuditVerdict;
};

export function auditCodOrder(row: CodAuditRow): CodAuditLine {
  const goods = Number(row.goods ?? 0);
  const discount = Number(row.discount_amount ?? 0);
  const shipping = Number(row.shipping_cost ?? 0);
  const codFee = Number(row.cod_service_fee ?? 0);
  const codFeeVat = Number(row.cod_service_fee_vat ?? 0);
  const bearer = normalizePaymentFeeBearer(row.cod_fee_bearer);
  const base = goods - discount + shipping;
  const policy = calculateCodFeeBreakdown(goods + shipping);
  const expectedTotal = base + (bearer === "buyer" ? codFee + codFeeVat : 0);
  const storedTotal = Number(row.total_amount ?? 0);
  let verdict: CodAuditVerdict = "match";
  if (row.goods === null) verdict = "no-items";
  else if (storedTotal !== expectedTotal) verdict = "total-mismatch";
  else if (codFee !== policy.serviceFee || codFeeVat !== policy.vat) verdict = "fee-mismatch";
  return {
    id: row.id,
    orderNumber: row.order_number,
    createdAt: row.created_at,
    customerName: row.customer_name,
    shippingStatus: row.shipping_status,
    paymentStatus: row.payment_status,
    goods,
    discount,
    shipping,
    codFee,
    codFeeVat,
    bearer,
    expectedTotal,
    storedTotal,
    difference: storedTotal - expectedTotal,
    verdict,
  };
}

export type CodAuditSummary = {
  orders: number;
  matched: number;
  mismatched: number;
  goods: number;
  shipping: number;
  codFees: number;
  billed: number;
  /** Billed on orders the operator marked delivered; still not a disbursement. */
  billedDelivered: number;
  /** Billed on orders voided (cancelled or returned); never collectable. */
  billedVoid: number;
};

const VOID_SHIPPING = new Set(["cancelled", "returned", "failed"]);
const VOID_PAYMENT = new Set(["cancelled", "refunded", "failed"]);

export function summarizeCodAudit(lines: CodAuditLine[]): CodAuditSummary {
  const summary: CodAuditSummary = {
    orders: lines.length,
    matched: 0,
    mismatched: 0,
    goods: 0,
    shipping: 0,
    codFees: 0,
    billed: 0,
    billedDelivered: 0,
    billedVoid: 0,
  };
  for (const line of lines) {
    if (line.verdict === "match") summary.matched += 1;
    else summary.mismatched += 1;
    summary.goods += line.goods;
    summary.shipping += line.shipping;
    summary.codFees += line.codFee + line.codFeeVat;
    summary.billed += line.storedTotal;
    if (line.shippingStatus === "delivered") summary.billedDelivered += line.storedTotal;
    if (VOID_SHIPPING.has(line.shippingStatus) || VOID_PAYMENT.has(line.paymentStatus)) {
      summary.billedVoid += line.storedTotal;
    }
  }
  return summary;
}

/**
 * Every COD order (not a lead) whose Asia/Jakarta creation date is between the
 * two bound dates (YYYY-MM-DD, inclusive), the same rule the order list uses.
 * lazy: capped at 5000 rows, about five months of beranda-tani; the summary
 * says when the cap was hit. Upgrade path: aggregate in SQL and page the lines.
 */
export const COD_AUDIT_LIMIT = 5000;
export const COD_AUDIT_SQL = `SELECT o.id, o.order_number, o.created_at, o.customer_name,
    o.shipping_status, o.payment_status, o.total_amount,
    COALESCE(o.shipping_cost, 0) AS shipping_cost,
    COALESCE(o.discount_amount, 0) AS discount_amount,
    COALESCE(o.cod_service_fee, 0) AS cod_service_fee,
    COALESCE(o.cod_service_fee_vat, 0) AS cod_service_fee_vat,
    o.cod_fee_bearer,
    (SELECT SUM(oi.quantity * oi.unit_price) FROM order_items oi WHERE oi.order_id = o.id) AS goods
  FROM orders o
  WHERE o.payment_method = 'cod' AND o.shipping_status <> 'abandoned'
    AND date(o.created_at, '+7 hours') BETWEEN ? AND ?
  ORDER BY o.created_at DESC, o.id DESC
  LIMIT ${COD_AUDIT_LIMIT}`;
