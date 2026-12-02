/**
 * A shipment sent outside Mengantar (own courier, another aggregator, a
 * marketplace label), recorded so the order can move on: the operator types
 * the courier and the resi, the way OrderOnline's "Upload Receipt Numbers"
 * lets an AWB from elsewhere into the order list.
 *
 * Stored in the same columns a Mengantar dispatch fills, with one marker:
 * `provider_order_id = 'external:<COURIER>'`. Mengantar never issues an id
 * with that prefix, so:
 *
 * - every dispatch path, which claims `WHERE provider_order_id IS NULL`, sees
 *   the order as already shipped and cannot create a second parcel;
 * - the lifecycle rule "shipped needs a shipment, a courier and a resi"
 *   (`resolveAdminOrderTransition`) is met by real values, not bypassed;
 * - provider sync (`/api/admin/shipping`) must skip it: the resi is not a
 *   Mengantar tracking id. `isExternalShipment` is that test.
 *
 * Recording a resi never marks the order paid or delivered. It moves a
 * `pending` order to `processing` (with the courier), nothing else.
 *
 * lazy: no migration, so no `external_shipments` table, audit row or label;
 * the resi edit is final unless the order is voided. Upgrade path: a product
 * migration with a shipment table, once a second store needs this.
 */

export const EXTERNAL_PROVIDER_PREFIX = "external:";

export function isExternalShipment(providerOrderId: string | null | undefined): boolean {
  return typeof providerOrderId === "string" && providerOrderId.startsWith(EXTERNAL_PROVIDER_PREFIX);
}

export type ExternalShipmentInput = { courier: string; resi: string };

export type ExternalShipmentParse =
  | { ok: true; courier: string; resi: string; providerOrderId: string }
  | { ok: false; error: string };

/** Courier: letters, digits, space, & . - (e.g. "J&T", "SiCepat", "Kurir Toko"). Resi: 6-40 of A-Z 0-9 - _. */
export function parseExternalShipment(input: Partial<ExternalShipmentInput>): ExternalShipmentParse {
  const courier = String(input.courier ?? "").trim().replace(/\s+/g, " ").toUpperCase();
  const resi = String(input.resi ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9 &.\-]{1,29}$/.test(courier)) {
    return { ok: false, error: "Nama kurir 2-30 karakter (huruf, angka, spasi, & . -)." };
  }
  if (!/^[A-Z0-9][A-Z0-9_\-]{5,39}$/.test(resi)) {
    return { ok: false, error: "Nomor resi 6-40 karakter: huruf, angka, - atau _." };
  }
  return { ok: true, courier, resi, providerOrderId: `${EXTERNAL_PROVIDER_PREFIX}${courier}` };
}

export type ExternalShipmentOrder = {
  id: number;
  payment_method: string;
  payment_status: string;
  shipping_status: string;
  provider_order_id: string | null;
  provider_dispatch_claimed_at?: string | null;
  stock_restored_at: string | null;
};

const PAID = new Set(["paid", "settled", "success"]);

/** Why this order cannot take an external resi, or null when it can. */
export function externalShipmentRefusal(order: ExternalShipmentOrder): string | null {
  if (order.stock_restored_at) return "Order sudah batal; resi tidak dapat dicatat.";
  if (order.shipping_status === "abandoned") return "Pesanan tertinggal harus diubah menjadi order dulu.";
  if (order.provider_order_id && !isExternalShipment(order.provider_order_id)) {
    return "Order sudah dikirim lewat Mengantar; resinya dari Mengantar.";
  }
  if (order.provider_dispatch_claimed_at && !order.provider_order_id) {
    return "Order sedang di-push ke Mengantar. Tunggu hasilnya sebelum mencatat resi lain.";
  }
  if (order.shipping_status !== "pending" && order.shipping_status !== "processing") {
    return "Resi hanya dapat dicatat untuk order yang menunggu atau diproses.";
  }
  if (order.payment_method !== "cod" && !PAID.has(order.payment_status)) {
    return "Pembayaran belum lunas; jangan kirim paket sebelum dibayar.";
  }
  return null;
}

/**
 * The guarded write. The WHERE repeats every refusal so a concurrent push,
 * cancel or payment switch between read and write leaves the row untouched
 * (`meta.changes` 0), never half-applied.
 */
export const RECORD_EXTERNAL_SHIPMENT_SQL = `UPDATE orders
  SET provider_order_id = ?, courier_code = ?, courier_service = 'EXTERNAL', cnote_no = ?,
      shipping_status = 'processing', provider_dispatched_at = COALESCE(provider_dispatched_at, ?),
      provider_dispatch_error = NULL
  WHERE id = ?
    AND stock_restored_at IS NULL
    AND shipping_status IN ('pending', 'processing')
    AND (provider_order_id IS NULL OR provider_order_id LIKE '${EXTERNAL_PROVIDER_PREFIX}%')
    AND (provider_order_id IS NOT NULL OR provider_dispatch_claimed_at IS NULL)
    AND (payment_method = 'cod' OR payment_status IN ('paid', 'settled', 'success'))`;
