import { useState } from "react";
import { Download, FileUp, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

type Row = {
  line: number;
  orderNumber: string;
  courier: string;
  resi: string;
  status: "ready" | "refused" | "written";
  reason: string | null;
};

/**
 * Upload resi from outside Mengantar for many orders: choose a CSV, see every
 * row judged, then confirm. The server judges the file again at confirm time,
 * so a row that changed in between is skipped, never half-written.
 */
export function ResiImport({ onApplied }: { onApplied?: () => void }) {
  const [open, setOpen] = useState(false);
  const [csv, setCsv] = useState("");
  const [fileName, setFileName] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [applied, setApplied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const reset = () => {
    setCsv("");
    setFileName("");
    setRows(null);
    setApplied(false);
    setError("");
  };

  const send = async (mode: "preview" | "apply", text: string) => {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/admin/orders/resi-import", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ mode, csv: text }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload.success === false) throw new Error(payload.error || "File resi gagal diproses.");
      const data = payload.data ?? payload;
      setRows(data.rows ?? []);
      if (mode === "apply") {
        setApplied(true);
        toast.success(payload.message || data.message || "Resi dicatat.");
        onApplied?.();
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "File resi gagal diproses.");
    } finally {
      setBusy(false);
    }
  };

  const ready = rows?.filter((row) => row.status === "ready").length ?? 0;
  const written = rows?.filter((row) => row.status === "written").length ?? 0;

  return (
    <>
      <Button variant="outline" onClick={() => { reset(); setOpen(true); }}>
        <FileUp aria-hidden="true" /> Import resi
      </Button>
      <Dialog open={open} onOpenChange={(next) => { setOpen(next); if (!next) reset(); }}>
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>Import resi dari luar Mengantar</DialogTitle>
            <DialogDescription>
              CSV berkolom order, kurir, resi. Order yang cocok berpindah ke Diproses; status pembayaran tidak berubah dan order tidak ditandai diterima.
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Input
              type="file"
              accept=".csv,text/csv"
              aria-label="File CSV resi"
              disabled={busy || applied}
              onChange={async (event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                if (file.size > 1_000_000) {
                  setError("File lebih dari 1 MB.");
                  return;
                }
                const text = await file.text();
                setFileName(file.name);
                setCsv(text);
                setApplied(false);
                await send("preview", text);
              }}
            />
            <a href="/api/admin/orders/resi-import" className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-700 underline-offset-4 hover:underline">
              <Download className="size-4" aria-hidden="true" /> Unduh template
            </a>
          </div>

          {error && <p className="text-sm text-rose-700" role="alert">{error}</p>}
          {busy && (
            <p className="flex items-center gap-2 text-sm text-slate-600" role="status">
              <Loader2 className="size-4 animate-spin" aria-hidden="true" /> Memeriksa file…
            </p>
          )}

          {rows && (
            <div className="space-y-2">
              <p className="text-sm text-slate-700" role="status">
                {applied
                  ? `${written} resi dicatat, ${rows.length - written} baris dilewati.`
                  : `${fileName}: ${ready} baris siap, ${rows.length - ready} ditolak.`}
              </p>
              <div className="max-h-80 overflow-auto rounded-lg border border-slate-200">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Baris</TableHead>
                      <TableHead>Order</TableHead>
                      <TableHead>Kurir</TableHead>
                      <TableHead>Resi</TableHead>
                      <TableHead>Hasil</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((row) => (
                      <TableRow key={row.line}>
                        <TableCell className="tabular-nums">{row.line}</TableCell>
                        <TableCell className="font-medium">{row.orderNumber || "—"}</TableCell>
                        <TableCell>{row.courier || "—"}</TableCell>
                        <TableCell className="font-mono text-xs">{row.resi || "—"}</TableCell>
                        <TableCell>
                          <Badge variant={row.status === "refused" ? "destructive" : "secondary"}>
                            {row.status === "ready" ? "Siap" : row.status === "written" ? "Dicatat" : "Ditolak"}
                          </Badge>
                          {row.reason && <span className="mt-1 block text-xs text-slate-600">{row.reason}</span>}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {applied ? "Tutup" : "Batal"}
            </Button>
            {!applied && (
              <Button disabled={busy || ready === 0 || !csv} onClick={() => void send("apply", csv)}>
                Catat {ready} resi
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
