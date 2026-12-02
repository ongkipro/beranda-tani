import { orderShippingStatusLabel } from "./shipping-status.ts";

/**
 * What a manual "Ubah status" does, said before the operator confirms it.
 *
 * OrderOnline's Mark As puts Processing/Complete beside a Paid/Unpaid choice;
 * its review could not tell whether money moved. Here the three axes stay
 * apart: shipping status, payment status and dispatch each have their own
 * action, and the confirmation names exactly what the click changes and what
 * it does NOT change. The transition rules themselves stay in
 * `resolveAdminOrderTransition` (order-lifecycle.ts); this only explains them.
 */

export type StatusChangeContext = {
  current: string;
  target: string;
  paymentMethod: string;
  paymentStatus: string;
  providerOrderId?: string | null;
};

export type StatusChangeExplanation = {
  title: string;
  description: string;
  confirmLabel: string;
  tone: "default" | "destructive";
};

const PAID = new Set(["paid", "settled", "success"]);

export function explainShippingStatusChange(context: StatusChangeContext): StatusChangeExplanation {
  const from = context.current ? orderShippingStatusLabel(context.current, context.providerOrderId) : "";
  const to = orderShippingStatusLabel(context.target, context.providerOrderId);
  const notes: string[] = [];
  const cod = context.paymentMethod === "cod";
  const paid = PAID.has(context.paymentStatus);

  switch (context.target) {
    case "cancelled":
      notes.push("Pesanan dibatalkan dan tidak bisa dikirim atau diaktifkan lagi.");
      notes.push("Purchase yang sudah terkirim ke Meta tidak ditarik kembali.");
      if (paid) notes.push("Status pembayaran tetap lunas: pengembalian dana dilakukan di luar sistem.");
      break;
    case "returned":
      notes.push("Paket dicatat kembali ke pengirim (RTS). Pesanan menjadi batal dan tidak bisa dikirim lagi.");
      if (cod) notes.push("COD tidak tertagih untuk paket ini.");
      break;
    case "delivered":
      notes.push("Paket dicatat sudah diterima pembeli.");
      // Unknown method (a bulk change over mixed orders) gets the COD note too:
      // it is true for every method that payment is not changed here.
      notes.push(
        cod || !context.paymentMethod
          ? "Status pembayaran tidak berubah; untuk COD, pencairan dari kurir dicatat terpisah."
          : "Status pembayaran tidak berubah.",
      );
      break;
    case "shipped":
      notes.push("Paket dicatat sedang dalam perjalanan. Status pembayaran tidak berubah.");
      break;
    case "processing":
      notes.push("Pesanan dicatat sedang diproses kurir. Status pembayaran tidak berubah.");
      break;
    default:
      notes.push("Status pembayaran tidak berubah.");
  }

  const voids = context.target === "cancelled" || context.target === "returned";
  return {
    title: from ? `Ubah ${from} → ${to}?` : `Ubah ke ${to}?`,
    description: notes.join(" "),
    confirmLabel: `Ubah ke ${to}`,
    tone: voids ? "destructive" : "default",
  };
}
