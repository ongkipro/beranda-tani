import { useEffect, useId, useState } from "react";
import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

type Plan = {
  total: number;
  discount: number;
  serviceFee: number;
  vat: number;
};

const rupiah = (value: number) => `Rp${Math.round(value).toLocaleString("id-ID")}`;

/**
 * "Ubah nilai COD" on the order page: the operator types what the courier
 * should collect; the server (cod-total-edit.ts) records the whole difference
 * as a discount, OrderOnline style, and keeps the COD fee. The preview is the server's own
 * answer, so the figure shown is the figure saved.
 */
export function CodTotalDialog({
  kind = "cod",
  orderId,
  orderNumber,
  currentTotal,
  currentDiscount,
  disabled,
  onSaved,
}: {
  /** COD bills the courier's collection; a manual transfer bills the buyer's transfer. */
  kind?: "cod" | "transfer";
  orderId: string | number;
  orderNumber: string;
  currentTotal: number;
  currentDiscount: number;
  disabled: boolean;
  onSaved: (data: { total_amount: number; discount_amount: number; cod_service_fee: number; cod_service_fee_vat: number }, message: string) => void;
}) {
  const inputId = useId();
  const hintId = useId();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [plan, setPlan] = useState<Plan | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const target = Number(value.replace(/\D/g, ""));
  const noun = kind === "cod" ? "nilai COD" : "nilai transfer";
  const Noun = kind === "cod" ? "Nilai COD" : "Nilai transfer";

  const send = async (preview: boolean) => {
    const response = await fetch(`/api/admin/orders/${encodeURIComponent(String(orderId))}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "set-cod-total", cod_total: target, preview }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.success) throw new Error(payload.error || `${Noun} gagal diproses.`);
    return payload;
  };

  // The server's plan for what is typed, a moment after typing stops.
  useEffect(() => {
    if (!open) return;
    setPlan(null);
    setError("");
    if (!target) return;
    const timer = window.setTimeout(async () => {
      try {
        const payload = await send(true);
        setPlan(payload.data as Plan);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : `${Noun} gagal diproses.`);
      }
    }, 350);
    return () => window.clearTimeout(timer);
    // send reads target and orderId only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, target]);

  return (
    <>
      <Button
        type="button"
        variant="outline"
        className="w-full"
        disabled={disabled}
        onClick={() => {
          setValue(String(currentTotal));
          setOpen(true);
        }}
      >
        <Pencil aria-hidden="true" /> Ubah {noun}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <form
            className="space-y-4"
            onSubmit={async (event) => {
              event.preventDefault();
              if (!plan) return;
              setBusy(true);
              setError("");
              try {
                const payload = await send(false);
                onSaved(payload.data, payload.message || `${Noun} disimpan.`);
                setOpen(false);
              } catch (reason) {
                setError(reason instanceof Error ? reason.message : `${Noun} gagal disimpan.`);
              } finally {
                setBusy(false);
              }
            }}
          >
            <DialogHeader>
              <DialogTitle>Ubah {noun} · {orderNumber}</DialogTitle>
              <DialogDescription id={hintId}>
                {kind === "cod"
                  ? "Isi jumlah yang ditagih kurir ke pembeli. Seluruh selisihnya dicatat sebagai diskon; biaya COD tetap dari nilai awal."
                  : "Isi jumlah yang ditransfer pembeli. Seluruh selisihnya dicatat sebagai diskon."}{" "}
                Sekarang {rupiah(currentTotal)}
                {currentDiscount > 0 ? `, sudah termasuk diskon ${rupiah(currentDiscount)}` : ""}.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-1.5">
              <label htmlFor={inputId} className="text-sm font-medium text-slate-900">
                {Noun} baru (Rp)
              </label>
              <Input
                id={inputId}
                inputMode="numeric"
                autoComplete="off"
                value={value ? Number(value.replace(/\D/g, "") || 0).toLocaleString("id-ID") : ""}
                onChange={(event) => setValue(event.target.value.replace(/\D/g, "").slice(0, 10))}
                aria-describedby={hintId}
                className="font-mono tabular-nums"
                required
              />
            </div>

            {error && <p className="text-sm text-rose-700" role="alert">{error}</p>}
            {plan && (
              <dl className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm" role="status">
                <div className="flex justify-between gap-3">
                  <dt className="text-slate-600">Diskon</dt>
                  <dd className="font-medium tabular-nums text-slate-900">{plan.discount > 0 ? `−${rupiah(plan.discount)}` : "Tidak ada"}</dd>
                </div>
                {kind === "cod" && (
                  <div className="flex justify-between gap-3">
                    <dt className="text-slate-600">Biaya COD + PPN</dt>
                    <dd className="font-medium tabular-nums text-slate-900">{rupiah(plan.serviceFee + plan.vat)}</dd>
                  </div>
                )}
                <div className="flex justify-between gap-3 border-t border-slate-200 pt-1.5">
                  <dt className="font-semibold text-slate-900">{kind === "cod" ? "Ditagih kurir" : "Ditransfer pembeli"}</dt>
                  <dd className="font-semibold tabular-nums text-emerald-700">{rupiah(plan.total)}</dd>
                </div>
              </dl>
            )}

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={busy}>
                Batal
              </Button>
              <Button type="submit" disabled={busy || !plan || plan.total === currentTotal}>
                {busy ? "Menyimpan…" : `Simpan ${noun}`}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
