import { isValidWa62, normalizePhone } from "./validation.ts";

/**
 * `orders.source_page_path` of an order CS created (Buat order). It is how the
 * Purchase knows the sale happened in a chat, not on the website.
 */
export const MANUAL_ORDER_SOURCE_PATH = "/admin/orders/manual";

/**
 * "Buat order manual" — an order CS takes over WhatsApp or the phone
 * (OrderOnline "Tambah Order"). It is a checkout run by the operator, not a
 * second way to write an order:
 *
 * - price, weight and identity come from D1 (`persistOrder`), the courier and
 *   its price from the same quote checkout uses (`resolveEligibleShippingRates`),
 *   so the operator never types a price or a shipping cost;
 * - COD answers to the store's COD province rule like checkout does;
 * - the payment is COD or a manual transfer to the store's own account; a VA is
 *   reached afterwards through "Ganti ke transfer / VA", which already creates
 *   the instruction;
 * - an agreed lower amount is a discount solved like "Ubah nilai"
 *   (cod-total-edit.ts), written in the same request;
 * - the order lands `pending` and is never pushed to Mengantar here;
 * - a COD order reports its Purchase from the server (ADR-036), as every
 *   COD path must. It carries no ad click and no browser identity, so Meta
 *   matches it on the buyer's phone and name only.
 */

export type ManualOrderInput = {
  customerName: string;
  customerPhone: string;
  address: string;
  district: string;
  city: string;
  province: string;
  postalCode?: string;
  destinationAreaId: string;
  variantId: number;
  quantity: number;
  courierCode: string;
  courierServiceId: number;
  paymentMethod: "cod" | "manual_transfer";
  sellerBankAccountId?: number;
  /** The total the buyer agreed to; absent means the computed total. */
  agreedTotal?: number;
};

const text = (value: unknown, max: number) => String(value ?? "").trim().slice(0, max);

/** Parse and check the request body; the first problem is the error. */
export function parseManualOrder(body: unknown):
  | { ok: true; input: ManualOrderInput }
  | { ok: false; error: string; field?: string } {
  const raw = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const input: ManualOrderInput = {
    customerName: text(raw.customer_name, 100),
    customerPhone: normalizePhone(text(raw.customer_phone, 20)).slice(0, 40),
    address: text(raw.address, 500),
    district: text(raw.district, 120),
    city: text(raw.city, 120),
    province: text(raw.province, 120),
    postalCode: text(raw.postal_code, 10) || undefined,
    destinationAreaId: text(raw.destination_area_id, 120),
    variantId: Number(raw.variant_id),
    quantity: Number(raw.quantity),
    courierCode: text(raw.courier_code, 50),
    courierServiceId: Number(raw.courier_service_id),
    paymentMethod: raw.payment_method === "manual_transfer" ? "manual_transfer" : "cod",
    sellerBankAccountId: raw.seller_bank_account_id == null ? undefined : Number(raw.seller_bank_account_id),
    agreedTotal:
      raw.agreed_total === undefined || raw.agreed_total === null || raw.agreed_total === ""
        ? undefined
        : Number(raw.agreed_total),
  };
  if (raw.payment_method !== "cod" && raw.payment_method !== "manual_transfer") {
    return { ok: false, error: "Pilih COD atau transfer bank.", field: "payment" };
  }
  if (!Number.isInteger(input.variantId) || input.variantId < 1) return { ok: false, error: "Pilih produk dan varian.", field: "variant" };
  if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > 100) {
    return { ok: false, error: "Jumlah produk harus 1 sampai 100.", field: "quantity" };
  }
  if (input.customerName.length < 2) return { ok: false, error: "Nama pembeli minimal 2 karakter.", field: "name" };
  if (!isValidWa62(input.customerPhone)) return { ok: false, error: "Nomor WhatsApp belum valid.", field: "phone" };
  if (input.address.length < 10) return { ok: false, error: "Alamat lengkap minimal 10 karakter.", field: "address" };
  if (!input.destinationAreaId || input.city.length < 2 || input.district.length < 2 || input.province.length < 2) {
    return { ok: false, error: "Pilih kecamatan dari hasil pencarian.", field: "location" };
  }
  if (!input.courierCode || !Number.isInteger(input.courierServiceId) || input.courierServiceId < 1) {
    return { ok: false, error: "Pilih kurir dan ongkir.", field: "courier" };
  }
  if (input.paymentMethod === "manual_transfer" && !(Number.isInteger(input.sellerBankAccountId) && Number(input.sellerBankAccountId) > 0)) {
    return { ok: false, error: "Pilih rekening tujuan transfer.", field: "payment" };
  }
  if (input.agreedTotal !== undefined && (!Number.isInteger(input.agreedTotal) || input.agreedTotal <= 0)) {
    return { ok: false, error: "Nilai yang disepakati harus angka rupiah bulat di atas 0.", field: "agreed" };
  }
  return { ok: true, input };
}
