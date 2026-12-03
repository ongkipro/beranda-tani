/**
 * "Sudah diproses CS": a customer-service mark that says someone has handled
 * this order (confirmed it with the buyer, packed it, sent it by any courier).
 * It is the store's own record and independent of Mengantar: marking an order
 * does not push, dispatch or change its shipping or payment status (Paduka,
 * 2026-12-03, from OrderOnline's Mark As Processing).
 *
 * It lives in `orders.confirmed_at`, which already meant "this order was
 * confirmed" — Mengantar dispatch and a CS lead conversion set it, and the Ops
 * API publishes it — so a shipped order reads processed without anyone marking
 * it, and no migration is needed.
 * lazy: no "marked by" column; add one (a product migration) if the owner
 * needs to know which CS marked it.
 */

export const CS_PROCESSED_FILTERS = ["all", "yes", "no"] as const;
export type CsProcessedFilter = (typeof CS_PROCESSED_FILTERS)[number];

/** Unqualified `orders` columns, for the list filter. */
export function csProcessedPredicate(filter: string): string | null {
  if (filter === "yes") return "confirmed_at IS NOT NULL";
  if (filter === "no") return "confirmed_at IS NULL";
  return null;
}

/**
 * One statement for 1-100 orders. Marking keeps an earlier mark's time
 * (COALESCE) and never marks a void order or a lead; clearing never touches
 * an order already handed to a courier, whose mark the shipment itself set.
 * RETURNING gives the rows really changed: D1's `meta.changes` also counts
 * the `updated_at` trigger (order-lifecycle.ts, audit 2026-10-31 M1).
 */
export function markCsProcessedStatement(orderIds: readonly number[], processed: boolean) {
  const placeholders = orderIds.map(() => "?").join(", ");
  const sql = processed
    ? `UPDATE orders SET confirmed_at = COALESCE(confirmed_at, ?)
       WHERE id IN (${placeholders})
         AND shipping_status NOT IN ('abandoned', 'cancelled', 'returned')
         AND stock_restored_at IS NULL
         AND payment_status NOT IN ('cancelled', 'refunded', 'failed')
       RETURNING id, confirmed_at`
    : `UPDATE orders SET confirmed_at = NULL
       WHERE id IN (${placeholders})
         AND shipping_status = 'pending'
         AND provider_order_id IS NULL
       RETURNING id, confirmed_at`;
  const params: Array<string | number> = processed
    ? [new Date().toISOString(), ...orderIds]
    : [...orderIds];
  return { sql, params };
}

export function parseCsProcessedRequest(body: unknown):
  | { ok: true; orderIds: number[]; processed: boolean }
  | { ok: false; error: string } {
  const payload = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (typeof payload.processed !== "boolean") return { ok: false, error: "Pilih sudah atau belum diproses." };
  const raw = Array.isArray(payload.order_ids) ? payload.order_ids : [];
  if (raw.some((id) => !/^\d{1,12}$/.test(String(id)))) return { ok: false, error: "ID order tidak valid." };
  const orderIds = Array.from(new Set(raw.map(Number))).filter((id) => id > 0);
  if (orderIds.length === 0 || orderIds.length > 100) return { ok: false, error: "Pilih 1 sampai 100 order." };
  return { ok: true, orderIds, processed: payload.processed };
}
