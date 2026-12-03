import type { APIRoute } from "astro";
import { jsonError, jsonOk } from "../../../../lib/api.ts";
import { selectQuotedRate } from "../../../../lib/courier-rules.ts";
import { getRuntimeEnv } from "../../../../lib/env.ts";
import { isCodBlockedForProvince, loadStoreCodDisabledProvinceCodes } from "../../../../lib/form-mode.ts";
import { MANUAL_ORDER_SOURCE_PATH, parseManualOrder } from "../../../../lib/manual-order.ts";
import { DuplicateSubmissionError, OrderInputError, persistOrder } from "../../../../lib/order-persistence.ts";
import { scheduleCodPurchase } from "../../../../lib/paid-order-purchase.ts";
import { scheduleReceiverPerformanceRefresh } from "../../../../lib/rts-scoring.ts";
import { resolveEligibleShippingRates, ShippingQuoteError } from "../../../../lib/shipping-quote.ts";
import { planCodTotal, SET_COD_TOTAL_SQL, SET_TRANSFER_TOTAL_SQL } from "../../../../lib/cod-total-edit.ts";
import { scheduleOrderCreated } from "../../../../plugins/registry.ts";

export const prerender = false;

/**
 * "Buat order manual" (manual-order.ts): CS creates an order taken over
 * WhatsApp. Price and shipping come from D1 and the live quote; the order
 * lands pending and is never pushed from here.
 */
export const POST: APIRoute = async ({ request, locals }) => {
  const database = getRuntimeEnv(locals)?.OMS_DB as D1Database | undefined;
  if (!database) return jsonError("Database order belum tersedia.", 503);
  const body = await request.json().catch(() => null);
  const parsed = parseManualOrder(body);
  if (!parsed.ok) return jsonError(parsed.error, 422, { field: parsed.field });
  const input = parsed.input;
  const submitToken = String((body as Record<string, unknown> | null)?.submit_token || "").trim();
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(submitToken)) return jsonError("Token formulir tidak valid. Muat ulang halaman.", 400);

  try {
    if (
      input.paymentMethod === "cod" &&
      isCodBlockedForProvince("cod", input.province, await loadStoreCodDisabledProvinceCodes(database))
    ) {
      return jsonError("COD tidak tersedia untuk provinsi tujuan ini. Pilih transfer bank.", 422, { field: "payment" });
    }
    const quote = await resolveEligibleShippingRates(database, locals, {
      destinationId: input.destinationAreaId,
      destinationCity: input.city,
      paymentMethod: input.paymentMethod,
      variantKey: String(input.variantId),
      quantity: input.quantity,
      destinationProvince: input.province,
    });
    const rate = selectQuotedRate(quote.rates, input.courierCode, input.courierServiceId);
    if (!rate) return jsonError("Pilihan kurir sudah tidak tersedia. Hitung ulang ongkir.", 409, { field: "courier" });

    const order = await persistOrder(database, {
      // A CS order never joins a buyer's lead or a checkout dedupe: its own token.
      submitToken: `manual_${submitToken}`,
      customerName: input.customerName,
      customerPhone: input.customerPhone,
      address: input.address,
      province: input.province,
      city: input.city,
      district: input.district,
      postalCode: input.postalCode,
      variantKey: String(input.variantId),
      quantity: input.quantity,
      shippingCost: Number(rate.price),
      paymentMethod: input.paymentMethod,
      sellerBankAccountId: input.sellerBankAccountId,
      warehouseId: quote.warehouse?.id,
      destinationAreaId: input.destinationAreaId,
      courierCode: rate.courier_code,
      courierService: rate.courier_service,
      sourcePagePath: MANUAL_ORDER_SOURCE_PATH,
    });
    if (!order.created) {
      return jsonError(`Order ini sudah dibuat sebagai ${order.orderNumber}.`, 409, { order_number: order.orderNumber });
    }

    let discount = 0;
    let total = order.totalAmount;
    if (input.agreedTotal !== undefined && input.agreedTotal !== order.totalAmount) {
      const goods = order.unitPrice * input.quantity;
      const shipping = Number(rate.price);
      const cod = input.paymentMethod === "cod";
      const plan = planCodTotal({ goods, shipping, bearer: cod ? order.codFeeBearer : "none", target: input.agreedTotal });
      if (plan.ok) {
        const written = cod
          ? await database.prepare(SET_COD_TOTAL_SQL)
              .bind(plan.discount, plan.serviceFee, plan.vat, plan.total, order.id, order.totalAmount, shipping).run()
          : await database.prepare(SET_TRANSFER_TOTAL_SQL)
              .bind(plan.discount, plan.total, order.id, order.totalAmount, shipping).run();
        if (Number(written.meta?.changes)) {
          discount = plan.discount;
          total = plan.total;
        }
      } else {
        // The order exists; say why the agreed amount was not applied.
        return jsonOk({
          message: `${order.orderNumber} dibuat dengan total ${order.totalAmount.toLocaleString("id-ID")}. Nilai yang disepakati tidak dipakai: ${plan.error}`,
          data: { id: order.id, order_number: order.orderNumber, total_amount: order.totalAmount, discount_amount: 0 },
        });
      }
    }

    scheduleReceiverPerformanceRefresh(database, order.orderNumber, input.customerPhone, locals);
    scheduleOrderCreated(database, order.id, locals);
    // ADR-036: every COD order reaches Meta from the server; the value is the
    // goods (product_value), which a discount does not change. It is sent with
    // action_source `chat`: the sale happened on WhatsApp, not on the site.
    scheduleCodPurchase(database, locals, order.id, input.paymentMethod);
    return jsonOk({
      message: `${order.orderNumber} dibuat${discount ? ` dengan diskon Rp${discount.toLocaleString("id-ID")}` : ""}. Belum dikirim ke Mengantar.`,
      data: { id: order.id, order_number: order.orderNumber, total_amount: total, discount_amount: discount },
    });
  } catch (error) {
    if (error instanceof OrderInputError) return jsonError(error.message, 422);
    if (error instanceof DuplicateSubmissionError) return jsonError(error.message, 409);
    if (error instanceof ShippingQuoteError) return jsonError(error.message, error.status, { code: error.code });
    console.error("admin-manual-order", error);
    return jsonError("Order gagal dibuat.", 500);
  }
};
