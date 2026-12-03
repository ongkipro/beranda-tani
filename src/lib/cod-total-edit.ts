import { calculateCodFeeBreakdown, type PaymentFeeBearer } from "./payment-fee-policy.ts";

/**
 * Edit what the courier collects for a COD order ("nilai COD"), OrderOnline
 * style (Paduka, 2026-12-03): the whole difference is the discount. A
 * 100.000 bill set to 87.000 records a 13.000 discount, exactly.
 *
 * The COD fee stays on the undiscounted order (goods + shipping): a discount
 * lowers what the buyer pays, never the fee line. So the bill is
 *
 *   fee   = COD fee + VAT on (goods + shipping)        (cod-audit.ts reads it so)
 *   total = goods - discount + shipping + fee          (buyer bears the fee)
 *   total = goods - discount + shipping                (seller bears it)
 *
 * and any whole-rupiah target between "shipping + fee" and the undiscounted
 * total is reached exactly. The discount is solved from the target, not
 * stacked on an earlier one: entering the undiscounted total clears it.
 */

export type CodTotalPlan =
  | {
      ok: true;
      total: number;
      discount: number;
      serviceFee: number;
      vat: number;
    }
  | { ok: false; error: string };

export type CodTotalInput = {
  goods: number;
  shipping: number;
  /** "none": a prepaid order, which carries no COD fee. */
  bearer: PaymentFeeBearer | "none";
  target: number;
};

const rupiah = (value: number) => `Rp${value.toLocaleString("id-ID")}`;

export function planCodTotal(input: CodTotalInput): CodTotalPlan {
  const goods = Math.max(0, Math.round(Number(input.goods) || 0));
  const shipping = Math.max(0, Math.round(Number(input.shipping) || 0));
  const target = Number(input.target);
  if (!Number.isInteger(target) || target <= 0) {
    return { ok: false, error: "Nilai COD harus angka rupiah bulat di atas 0." };
  }
  const fee = input.bearer === "none" ? { serviceFee: 0, vat: 0, totalFee: 0 } : calculateCodFeeBreakdown(goods + shipping);
  const billedFee = input.bearer === "buyer" ? fee.totalFee : 0;
  const undiscounted = goods + shipping + billedFee;
  const discount = undiscounted - target;
  if (discount < 0) {
    return {
      ok: false,
      error: `Nilai COD tidak bisa melebihi total tanpa diskon (${rupiah(undiscounted)}). Untuk menaikkan harga, ubah produk atau ongkirnya.`,
    };
  }
  if (discount > goods) {
    return {
      ok: false,
      error: `Nilai COD minimal ${rupiah(undiscounted - goods)}: diskon tidak boleh melebihi harga barang, ongkir dan biaya COD tetap ditagih.`,
    };
  }
  return { ok: true, total: target, discount, serviceFee: fee.serviceFee, vat: fee.vat };
}

/**
 * The write. Every guard is re-checked in the row itself: still COD, still
 * waiting, never handed to Mengantar (claimed or accepted) or a courier
 * outside it, not void, and the total and shipping the plan was computed from
 * are still the stored ones — a concurrent courier re-quote or payment switch
 * makes this a no-op instead of writing a stale bill.
 *
 * Binds: discount, cod_service_fee, cod_service_fee_vat, total_amount, id,
 * expected total_amount, expected shipping_cost.
 */
export const SET_COD_TOTAL_SQL = `UPDATE orders
  SET discount_amount = ?, cod_service_fee = ?, cod_service_fee_vat = ?, total_amount = ?
  WHERE id = ?
    AND payment_method = 'cod'
    AND shipping_status = 'pending'
    AND provider_order_id IS NULL
    AND provider_dispatch_claimed_at IS NULL
    AND COALESCE(provider_dispatch_error, '') NOT LIKE 'DISPATCH%'
    AND stock_restored_at IS NULL
    AND payment_status NOT IN ('cancelled', 'refunded', 'failed')
    AND total_amount = ?
    AND shipping_cost = ?`;

/**
 * The manual-transfer twin of SET_COD_TOTAL_SQL: an unpaid manual transfer,
 * waiting, never with a courier. The buyer pays the order's own total to the
 * store's own account, so lowering it is the whole edit. A QRIS/VA order is
 * never edited: its amount is fixed in a live AutoLaris instruction.
 *
 * Binds: discount, total_amount, id, expected total_amount, expected shipping_cost.
 */
export const SET_TRANSFER_TOTAL_SQL = `UPDATE orders
  SET discount_amount = ?, total_amount = ?
  WHERE id = ?
    AND payment_method = 'manual_transfer'
    AND payment_status IN ('pending', 'unpaid')
    AND shipping_status = 'pending'
    AND provider_order_id IS NULL
    AND provider_dispatch_claimed_at IS NULL
    AND stock_restored_at IS NULL
    AND total_amount = ?
    AND shipping_cost = ?`;

/** Why this order's value cannot be edited now, or null when it can. */
export function orderValueEditRefusal(order: CodTotalEditable): string | null {
  if (order.payment_method === "cod") return codTotalEditRefusal(order);
  if (order.payment_method !== "manual_transfer") {
    return "Nilai QRIS/VA tidak bisa diubah: tagihannya sudah dibuat di AutoLaris. Ubah nilai sebelum ganti dari COD.";
  }
  if (!["pending", "unpaid"].includes(order.payment_status)) return "Transfer sudah lunas, nilainya tidak bisa diubah.";
  if (order.stock_restored_at) return "Order ini sudah batal.";
  if (order.shipping_status !== "pending" || order.provider_order_id || order.provider_dispatch_claimed_at) {
    return "Nilai hanya bisa diubah sebelum paket dikirim ke kurir.";
  }
  return null;
}

export type CodTotalEditable = {
  payment_method: string;
  shipping_status: string;
  provider_order_id: string | null;
  provider_dispatch_claimed_at?: string | null;
  provider_dispatch_error?: string | null;
  stock_restored_at: string | null;
  payment_status: string;
};

/** Why this order's COD value cannot be edited now, or null when it can. */
export function codTotalEditRefusal(order: CodTotalEditable): string | null {
  if (order.payment_method !== "cod") return "Hanya order COD yang nilai COD-nya bisa diubah.";
  if (order.stock_restored_at || ["cancelled", "refunded", "failed"].includes(order.payment_status)) {
    return "Order ini sudah batal.";
  }
  if (order.shipping_status !== "pending" || order.provider_order_id) {
    return "Nilai COD hanya bisa diubah sebelum paket dikirim ke kurir.";
  }
  if (order.provider_dispatch_claimed_at || String(order.provider_dispatch_error || "").startsWith("DISPATCH")) {
    return "Order sedang atau mungkin sudah diproses ke Mengantar. Cek dulu sebelum mengubah nilai COD.";
  }
  return null;
}
