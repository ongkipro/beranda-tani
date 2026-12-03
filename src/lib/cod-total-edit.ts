import {
  calculateCodCustomerTotal,
  calculateCodFeeBreakdown,
  type PaymentFeeBearer,
} from "./payment-fee-policy.ts";

/**
 * Edit what the courier collects for a COD order ("nilai COD"), by recording
 * the difference as a discount (Paduka, 2026-12-03: a 100.000 order set to
 * 87.000 gets a 13.000 discount).
 *
 * The bill keeps its one formula, so the COD audit (cod-audit.ts) and every
 * other reader agree with no special case:
 *
 *   base  = goods - discount + shipping
 *   total = base + COD fee + VAT   (buyer bears the fee)
 *   total = base                   (seller bears it)
 *
 * The discount is solved from the target, not added on top of an old one: the
 * same target always gives the same bill, and entering the undiscounted total
 * clears the discount. Because the fee rounds up in two steps, about 3% of
 * buyer-fee totals cannot be produced by any base (e.g. no base bills exactly
 * 152.000: 147.100 bills 151.999, 147.101 bills 152.001). The plan then takes the nearest total BELOW the target, so the
 * buyer is never asked for more than the operator typed; `exact` says so and
 * the dialog shows the real figure before anything is saved.
 */

export type CodTotalPlan =
  | {
      ok: true;
      total: number;
      discount: number;
      base: number;
      serviceFee: number;
      vat: number;
      exact: boolean;
    }
  | { ok: false; error: string };

export type CodTotalInput = {
  goods: number;
  shipping: number;
  bearer: PaymentFeeBearer;
  target: number;
};

export function planCodTotal(input: CodTotalInput): CodTotalPlan {
  const goods = Math.max(0, Math.round(Number(input.goods) || 0));
  const shipping = Math.max(0, Math.round(Number(input.shipping) || 0));
  const target = Number(input.target);
  if (!Number.isInteger(target) || target <= 0) {
    return { ok: false, error: "Nilai COD harus angka rupiah bulat di atas 0." };
  }
  const totalFor = (base: number) => calculateCodCustomerTotal(base, input.bearer);
  const maxBase = goods + shipping;
  const minBase = shipping;
  const maxTotal = totalFor(maxBase);
  if (target > maxTotal) {
    return {
      ok: false,
      error: `Nilai COD tidak bisa melebihi total tanpa diskon (Rp${maxTotal.toLocaleString("id-ID")}). Untuk menaikkan harga, ubah produk atau ongkirnya.`,
    };
  }
  if (target < totalFor(minBase)) {
    return {
      ok: false,
      error: `Nilai COD minimal Rp${totalFor(minBase).toLocaleString("id-ID")}: diskon tidak boleh melebihi harga barang, ongkir tetap ditagih.`,
    };
  }
  // totalFor is non-decreasing in base: the largest base whose total fits.
  let low = minBase;
  let high = maxBase;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (totalFor(middle) <= target) low = middle;
    else high = middle - 1;
  }
  const fee = calculateCodFeeBreakdown(low);
  const total = totalFor(low);
  return {
    ok: true,
    total,
    discount: maxBase - low,
    base: low,
    serviceFee: fee.serviceFee,
    vat: fee.vat,
    exact: total === target,
  };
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
