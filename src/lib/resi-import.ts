import { columnIndex, readCsv } from "./csv-read.ts";
import {
  externalShipmentRefusal,
  parseExternalShipment,
  type ExternalShipmentOrder,
} from "./external-shipment.ts";

/**
 * Bulk resi upload (OrderOnline "Upload Receipt Numbers"), as a preview the
 * operator confirms, never a blind write.
 *
 * Differences from OrderOnline, on purpose (research 2026-12-03):
 * - no payment column: a resi never changes payment, so the file cannot;
 * - no target order status: every accepted row lands at `processing`, the one
 *   state a recorded shipment means here;
 * - one row per order: a duplicate order number is refused, not "last wins";
 * - each row is judged by the same rules as the single-order form
 *   (`externalShipmentRefusal`) and written by the same guarded UPDATE.
 *
 * Columns (header names, any order): `order` / `order_number` / `invoice`,
 * `kurir` / `courier`, `resi` / `awb` / `receipt_number`.
 */

export const RESI_TEMPLATE_CSV = "order,kurir,resi\r\nINV-12345,J&T,JT1234567890\r\n";

export type ResiRowStatus = "ready" | "refused";

export type ResiPreviewRow = {
  line: number;
  orderNumber: string;
  courier: string;
  resi: string;
  status: ResiRowStatus;
  reason: string | null;
  orderId: number | null;
  providerOrderId: string | null;
};

export type ResiPreview =
  | { ok: true; rows: ResiPreviewRow[]; ready: number; refused: number }
  | { ok: false; error: string };

type LookupOrder = ExternalShipmentOrder & { order_number: string };

export async function previewResiImport(
  raw: string,
  lookup: (orderNumbers: string[]) => Promise<LookupOrder[]>,
): Promise<ResiPreview> {
  const read = readCsv(raw);
  if (!read.ok) return read;
  const { header, rows } = read.table;
  const orderCol = columnIndex(header, ["order", "order_number", "invoice", "no_order", "order_id"]);
  const courierCol = columnIndex(header, ["kurir", "courier", "ekspedisi"]);
  const resiCol = columnIndex(header, ["resi", "awb", "receipt_number", "no_resi"]);
  if (orderCol < 0 || courierCol < 0 || resiCol < 0) {
    return { ok: false, error: "Kolom wajib: order, kurir, resi. Unduh template untuk contoh." };
  }

  const parsed = rows.map((row, index) => ({
    line: index + 2,
    orderNumber: String(row[orderCol] ?? "").trim().toUpperCase(),
    courier: String(row[courierCol] ?? ""),
    resi: String(row[resiCol] ?? ""),
  }));
  const wanted = [...new Set(parsed.map((row) => row.orderNumber).filter((value) => /^INV-\d{5,}$/.test(value)))];
  const orders = new Map((wanted.length ? await lookup(wanted) : []).map((order) => [order.order_number, order]));
  const seenOrders = new Map<string, number>();
  const seenResi = new Map<string, number>();

  const result: ResiPreviewRow[] = parsed.map((row) => {
    const refuse = (reason: string): ResiPreviewRow => ({
      ...row,
      status: "refused",
      reason,
      orderId: null,
      providerOrderId: null,
    });
    if (!/^INV-\d{5,}$/.test(row.orderNumber)) return refuse("Nomor order harus seperti INV-12345.");
    const shipment = parseExternalShipment({ courier: row.courier, resi: row.resi });
    if (!shipment.ok) return refuse(shipment.error);
    const earlierOrder = seenOrders.get(row.orderNumber);
    if (earlierOrder) return refuse(`Order ini sudah ada di baris ${earlierOrder}.`);
    const earlierResi = seenResi.get(shipment.resi);
    if (earlierResi) return refuse(`Resi ini sudah dipakai di baris ${earlierResi}.`);
    seenOrders.set(row.orderNumber, row.line);
    seenResi.set(shipment.resi, row.line);
    const order = orders.get(row.orderNumber);
    if (!order) return refuse("Order tidak ditemukan.");
    const refusal = externalShipmentRefusal(order);
    if (refusal) return refuse(refusal);
    return {
      line: row.line,
      orderNumber: row.orderNumber,
      courier: shipment.courier,
      resi: shipment.resi,
      status: "ready",
      reason: null,
      orderId: order.id,
      providerOrderId: shipment.providerOrderId,
    };
  });
  const ready = result.filter((row) => row.status === "ready").length;
  return { ok: true, rows: result, ready, refused: result.length - ready };
}

export const RESI_LOOKUP_SQL = (count: number) => `SELECT id, order_number, payment_method, payment_status,
    shipping_status, provider_order_id, provider_dispatch_claimed_at, stock_restored_at
  FROM orders WHERE order_number IN (${Array.from({ length: count }, () => "?").join(", ")})`;
