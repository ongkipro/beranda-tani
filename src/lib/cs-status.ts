/**
 * "Tandai sebagai" — the customer-service work status of an order, modelled on
 * OrderOnline's Mark As (Paduka, 2026-12-03: "status mirip sama orderonline").
 *
 *   Pending, Processing, Complete, Cancel   -> orders.cs_status (migration 0081)
 *   Paid, Unpaid                            -> orders.payment_status, COD and
 *                                              manual transfer only
 *
 * The work status is the store's own record and belongs to CS. It is kept
 * apart from `shipping_status`, which belongs to the courier: marking an order
 * Complete does not need a resi, does not dispatch, and does not tell Mengantar
 * anything. Cancel is the exception, as in OrderOnline: it cancels the order
 * through the lifecycle (shipping Batal, released, never dispatched again),
 * because a CS "cancel" that left the order in the Mengantar queue would ship it.
 *
 * Paid/Unpaid goes through the order lifecycle like "Transfer Diterima" does.
 * QRIS/VA is paid only by AutoLaris reconciliation, never by hand (the
 * lifecycle refuses it), and a void order is never marked paid.
 */

export const CS_STATUSES = ["pending", "processing", "complete", "cancelled"] as const;
export type CsStatus = (typeof CS_STATUSES)[number];

export const CS_STATUS_LABELS: Record<CsStatus, string> = {
  pending: "Pending",
  processing: "Processing",
  complete: "Complete",
  cancelled: "Cancel",
};

/**
 * An order never marked is Pending, as OrderOnline lists a new order; a void
 * order (cancelled, returned, released) is Cancel whatever was marked, since
 * it cannot be worked on. `shippingStatus` is the list's status, which already
 * reads a released pending order as cancelled.
 */
export function csStatusOf(value: string | null | undefined, shippingStatus?: string | null): CsStatus {
  if (shippingStatus === "cancelled" || shippingStatus === "returned") return "cancelled";
  return (CS_STATUSES as readonly string[]).includes(String(value)) ? (value as CsStatus) : "pending";
}

/** The same rule in SQL, over unqualified `orders` columns. */
const CS_STATUS_SQL = `(CASE
  WHEN shipping_status IN ('cancelled', 'returned') OR stock_restored_at IS NOT NULL
    OR payment_status IN ('cancelled', 'refunded', 'failed') THEN 'cancelled'
  ELSE COALESCE(cs_status, 'pending') END)`;

export const CS_STATUS_FILTERS = ["all", ...CS_STATUSES] as const;

/** Unqualified `orders` columns, for the list filter. */
export function csStatusPredicate(filter: string): { sql: string; params: string[] } | null {
  if ((CS_STATUSES as readonly string[]).includes(filter)) return { sql: `${CS_STATUS_SQL} = ?`, params: [filter] };
  return null;
}

/**
 * One statement for 1-100 orders. A lead is never marked, and nothing else on
 * the order changes. RETURNING gives the rows really changed: D1's
 * `meta.changes` also counts the `updated_at` trigger (audit 2026-10-31 M1).
 */
export function setCsStatusStatement(orderIds: readonly number[], status: CsStatus) {
  const placeholders = orderIds.map(() => "?").join(", ");
  // A void order only ever reads Cancel: it cannot be worked on again.
  const live = status === "cancelled"
    ? ""
    : `
        AND stock_restored_at IS NULL
        AND shipping_status NOT IN ('cancelled', 'returned')
        AND payment_status NOT IN ('cancelled', 'refunded', 'failed')`;
  return {
    sql: `UPDATE orders SET cs_status = ?, cs_status_at = ?
      WHERE id IN (${placeholders})
        AND shipping_status <> 'abandoned'${live}
      RETURNING id, cs_status, cs_status_at`,
    params: [status, new Date().toISOString(), ...orderIds] as Array<string | number>,
  };
}

export type MarkTarget = { kind: "cs"; status: CsStatus } | { kind: "payment"; paid: boolean };

export function parseMarkTarget(value: unknown): MarkTarget | null {
  const raw = String(value ?? "").trim().toLowerCase();
  if ((CS_STATUSES as readonly string[]).includes(raw)) return { kind: "cs", status: raw as CsStatus };
  if (raw === "paid") return { kind: "payment", paid: true };
  if (raw === "unpaid") return { kind: "payment", paid: false };
  return null;
}

export function parseMarkRequest(body: unknown):
  | { ok: true; orderIds: number[]; target: MarkTarget }
  | { ok: false; error: string } {
  const payload = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const target = parseMarkTarget(payload.mark);
  if (!target) return { ok: false, error: "Pilihan Tandai sebagai tidak valid." };
  const raw = Array.isArray(payload.order_ids) ? payload.order_ids : [];
  if (raw.some((id) => !/^\d{1,12}$/.test(String(id)))) return { ok: false, error: "ID order tidak valid." };
  const orderIds = Array.from(new Set(raw.map(Number))).filter((id) => id > 0);
  if (orderIds.length === 0 || orderIds.length > 100) return { ok: false, error: "Pilih 1 sampai 100 order." };
  return { ok: true, orderIds, target };
}

const PAID = new Set(["paid", "settled", "success"]);
const VOID_PAYMENT = new Set(["cancelled", "refunded", "failed"]);

export type PaymentMarkOrder = {
  payment_method: string;
  payment_status: string;
  shipping_status: string;
  stock_restored_at: string | null;
};

/**
 * The payment status a Paid/Unpaid mark writes, or why it cannot. COD is
 * collected by the courier and a manual transfer lands in the seller's own
 * account, so only CS can see either; QRIS/VA belongs to AutoLaris.
 */
export function paymentMark(order: PaymentMarkOrder, paid: boolean):
  | { ok: true; paymentStatus: string; changed: boolean }
  | { ok: false; error: string } {
  if (order.payment_method !== "cod" && order.payment_method !== "manual_transfer") {
    return { ok: false, error: "Pembayaran QRIS/VA hanya ditandai lunas otomatis oleh AutoLaris." };
  }
  if (order.stock_restored_at || VOID_PAYMENT.has(order.payment_status) || ["cancelled", "returned"].includes(order.shipping_status)) {
    return { ok: false, error: "Order batal atau RTS tidak bisa ditandai lunas atau belum lunas." };
  }
  if (order.shipping_status === "abandoned") return { ok: false, error: "Lead belum menjadi order." };
  const isPaid = PAID.has(order.payment_status);
  if (paid) return { ok: true, paymentStatus: "paid", changed: !isPaid };
  return { ok: true, paymentStatus: "unpaid", changed: isPaid };
}

/** What a mark does, said before CS confirms it (paid/unpaid and Cancel only). */
export function explainMark(target: MarkTarget, count: number): {
  title: string;
  description: string;
  confirmLabel: string;
  tone: "default" | "destructive";
} | null {
  const subject = count === 1 ? "order ini" : `${count} order`;
  if (target.kind === "payment") {
    return target.paid
      ? {
          title: `Tandai ${subject} Paid?`,
          description:
            "Status pembayaran jadi Lunas. Hanya untuk COD yang uangnya sudah diterima dan transfer manual yang sudah masuk rekening; QRIS/VA dilewati. Transfer manual yang ditandai lunas mengirim Purchase ke Meta.",
          confirmLabel: "Tandai Paid",
          tone: "default",
        }
      : {
          title: `Tandai ${subject} Unpaid?`,
          description:
            "Status pembayaran kembali Belum dibayar. Purchase yang sudah terkirim ke Meta tidak ditarik. QRIS/VA dilewati.",
          confirmLabel: "Tandai Unpaid",
          tone: "destructive",
        };
  }
  if (target.status === "cancelled") {
    return {
      title: `Tandai ${subject} Cancel?`,
      description:
        "Order dibatalkan: status pengiriman jadi Batal, tidak bisa dikirim atau diaktifkan lagi. Purchase yang sudah terkirim ke Meta tidak ditarik. Paket yang sudah di kurir tidak ikut dibatalkan di Mengantar.",
      confirmLabel: "Tandai Cancel",
      tone: "destructive",
    };
  }
  return null;
}
