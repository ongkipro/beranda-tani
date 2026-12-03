import { applyOrderLifecycleMutation, OrderLifecycleError, type OrderLifecycleState } from "./order-lifecycle.ts";
import { buildPaymentNotification, recordNotification } from "./notifications.ts";
import { enqueuePurchaseForPaidOrder, manualTransferBecamePaid } from "./paid-order-purchase.ts";
import { paymentMark, setCsStatusStatement, type MarkTarget } from "./cs-status.ts";

/**
 * Runs one "Tandai sebagai" over 1-100 orders (cs-status.ts owns the rules).
 * Each order is judged on its own and a refusal skips that order, never the
 * batch: OrderOnline applies a bulk Mark As to every selected row it can.
 *
 * - Pending / Processing / Complete: `cs_status` only. No shipping, payment
 *   or provider change.
 * - Cancel: `cs_status` plus a real cancellation through the order lifecycle
 *   (shipping Batal, released) for an order still waiting; an order already
 *   with a courier keeps its shipment and only reads Cancel.
 * - Paid / Unpaid: `payment_status` through the lifecycle, COD and manual
 *   transfer only. A manual transfer turning paid sends its Purchase, as
 *   "Transfer Diterima" does.
 */

type MarkOrderRow = OrderLifecycleState & {
  order_number: string;
  customer_name: string;
  total_amount: number;
};

export type MarkResult = {
  changed: Array<{ id: string; cs_status: string | null; payment_status: string; shipping_status: string }>;
  skipped: Array<{ id: string; order_number: string; reason: string }>;
};

export async function applyMark(
  database: D1Database,
  locals: App.Locals,
  orderIds: readonly number[],
  target: MarkTarget,
): Promise<MarkResult> {
  const placeholders = orderIds.map(() => "?").join(", ");
  const loaded = await database
    .prepare(
      `SELECT id, order_number, customer_name, total_amount, payment_method, payment_status,
              shipping_status, courier_code, cnote_no, provider_order_id, stock_restored_at
         FROM orders WHERE id IN (${placeholders}) AND shipping_status <> 'abandoned'`,
    )
    .bind(...orderIds)
    .all<MarkOrderRow>();
  const orders = loaded.results ?? [];
  const result: MarkResult = { changed: [], skipped: [] };
  for (const missing of orderIds.filter((id) => !orders.some((order) => Number(order.id) === id))) {
    result.skipped.push({ id: String(missing), order_number: String(missing), reason: "Order tidak ditemukan." });
  }

  for (const order of orders) {
    const skip = (reason: string) => result.skipped.push({ id: String(order.id), order_number: order.order_number, reason });
    try {
      if (target.kind === "payment") {
        const plan = paymentMark(order, target.paid);
        if (!plan.ok) {
          skip(plan.error);
          continue;
        }
        if (!plan.changed) {
          skip(target.paid ? "Sudah lunas." : "Sudah belum dibayar.");
          continue;
        }
        const mutation = database
          .prepare("UPDATE orders SET payment_status = ? WHERE id = ? AND payment_status = ?")
          .bind(plan.paymentStatus, order.id, order.payment_status);
        const applied = await applyOrderLifecycleMutation(database, order, { paymentStatus: plan.paymentStatus }, mutation);
        if (!applied.updated) {
          skip("Order berubah saat disimpan. Muat ulang lalu coba lagi.");
          continue;
        }
        if (target.paid) {
          await recordNotification(database, {
            type: "payment",
            orderId: order.id,
            orderNumber: order.order_number,
            ...buildPaymentNotification({
              orderNumber: order.order_number,
              customerName: order.customer_name,
              totalAmount: Number(order.total_amount),
            }),
          });
          if (manualTransferBecamePaid(order.payment_method, order.payment_status, plan.paymentStatus)) {
            try {
              await enqueuePurchaseForPaidOrder(database, locals, order.id);
            } catch (error) {
              console.error("cs-mark-purchase-failed", error instanceof Error ? error.name : "unknown");
            }
          }
        }
        result.changed.push({
          id: String(order.id),
          cs_status: null,
          payment_status: plan.paymentStatus,
          shipping_status: order.shipping_status,
        });
        continue;
      }

      let shippingStatus = order.shipping_status;
      // Cancel cancels an order still waiting, through the lifecycle (it
      // releases the order and refuses an invalid transition). One already
      // with a courier keeps its shipment: CS marks it, the courier decides.
      if (target.status === "cancelled" && order.shipping_status === "pending" && !order.stock_restored_at) {
        const mutation = database
          .prepare("UPDATE orders SET shipping_status = 'cancelled' WHERE id = ? AND shipping_status = 'pending'")
          .bind(order.id);
        const applied = await applyOrderLifecycleMutation(database, order, { shippingStatus: "cancelled" }, mutation);
        if (!applied.updated) {
          skip("Order berubah saat disimpan. Muat ulang lalu coba lagi.");
          continue;
        }
        shippingStatus = "cancelled";
      }
      const { sql, params } = setCsStatusStatement([order.id], target.status);
      const rows = (await database.prepare(sql).bind(...params).all<{ id: number; cs_status: string }>()).results ?? [];
      if (rows.length === 0) {
        skip("Order batal atau RTS hanya bisa ditandai Cancel.");
        continue;
      }
      result.changed.push({
        id: String(order.id),
        cs_status: rows[0].cs_status,
        payment_status: order.payment_status,
        shipping_status: shippingStatus,
      });
    } catch (error) {
      if (error instanceof OrderLifecycleError) {
        skip(error.message);
        continue;
      }
      throw error;
    }
  }
  return result;
}

export function markMessage(target: MarkTarget, result: MarkResult): string {
  const label =
    target.kind === "payment"
      ? target.paid ? "Paid" : "Unpaid"
      : { pending: "Pending", processing: "Processing", complete: "Complete", cancelled: "Cancel" }[target.status];
  const head = `${result.changed.length} order ditandai ${label}.`;
  if (result.skipped.length === 0) return head;
  const first = result.skipped[0];
  return `${head} ${result.skipped.length} dilewati (${first.order_number}: ${first.reason}${result.skipped.length > 1 ? " …" : ""}).`;
}
