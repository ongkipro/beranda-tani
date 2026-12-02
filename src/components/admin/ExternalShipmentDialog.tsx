import { useEffect, useId, useState } from "react";
import { Truck } from "lucide-react";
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

/**
 * Record a resi from outside Mengantar for one order. The server
 * (external-shipment.ts) owns the rules and has the last word; this form
 * mirrors its formats so most mistakes show before a request.
 */
export function ExternalShipmentDialog({
  orderNumber,
  hasExternal,
  initialCourier,
  initialResi,
  disabled,
  onSubmit,
}: {
  orderNumber: string;
  hasExternal: boolean;
  initialCourier: string;
  initialResi: string;
  disabled: boolean;
  /** Resolves true when the resi was saved, so the dialog can close. */
  onSubmit: (courier: string, resi: string) => Promise<boolean>;
}) {
  const courierId = useId();
  const resiId = useId();
  const hintId = useId();
  const [open, setOpen] = useState(false);
  const [courier, setCourier] = useState(initialCourier);
  const [resi, setResi] = useState(initialResi);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setCourier(initialCourier);
    setResi(initialResi);
  }, [open, initialCourier, initialResi]);

  return (
    <>
      <Button type="button" variant="outline" className="w-full" disabled={disabled} onClick={() => setOpen(true)}>
        <Truck aria-hidden="true" />
        {hasExternal ? "Ubah resi kurir lain" : "Kirim dengan kurir lain"}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <form
            className="space-y-4"
            onSubmit={async (event) => {
              event.preventDefault();
              setSaving(true);
              try {
                if (await onSubmit(courier.trim(), resi.trim())) setOpen(false);
              } finally {
                setSaving(false);
              }
            }}
          >
            <DialogHeader>
              <DialogTitle>Resi kurir lain · {orderNumber}</DialogTitle>
              <DialogDescription id={hintId}>
                Untuk paket yang dikirim lewat kurir toko atau layanan selain Mengantar. Order pindah ke Diproses dan
                tidak bisa lagi di-push ke Mengantar. Status pembayaran tidak berubah, dan order tidak ditandai diterima.
              </DialogDescription>
            </DialogHeader>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor={courierId} className="text-sm font-medium text-slate-900">Kurir</label>
                <Input
                  id={courierId}
                  value={courier}
                  onChange={(event) => setCourier(event.target.value)}
                  placeholder="J&T, SiCepat, Kurir toko"
                  required
                  minLength={2}
                  maxLength={30}
                  autoComplete="off"
                  aria-describedby={hintId}
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor={resiId} className="text-sm font-medium text-slate-900">Nomor resi</label>
                <Input
                  id={resiId}
                  value={resi}
                  onChange={(event) => setResi(event.target.value)}
                  placeholder="JT1234567890"
                  required
                  minLength={6}
                  maxLength={40}
                  pattern="[A-Za-z0-9][A-Za-z0-9_\-]{5,39}"
                  title="6-40 karakter: huruf, angka, - atau _"
                  autoComplete="off"
                  className="font-mono"
                />
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={saving}>
                Batal
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? "Menyimpan…" : "Simpan resi"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
