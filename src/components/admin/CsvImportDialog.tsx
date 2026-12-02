import { useId, useState, type ReactNode } from "react";
import { Download, FileUp, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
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

/**
 * One CSV import flow for the admin: choose a file, the server judges every
 * row (preview, nothing written), confirm, the server judges the file again
 * and writes only what is still valid. Used by Import resi and Import produk.
 * The server owns every rule; this only shows its verdicts.
 */

export type CsvImportRow = {
  key: string;
  cells: ReactNode[];
  status: "ready" | "refused" | "done";
  reason: string | null;
};

export function CsvImportDialog<Payload>({
  triggerLabel,
  title,
  description,
  endpoint,
  templateHref,
  columns,
  toRows,
  summary,
  confirmLabel,
  doneLabel,
  onApplied,
}: {
  triggerLabel: string;
  title: string;
  description: string;
  endpoint: string;
  templateHref: string;
  /** Table head; the result column is added after them. */
  columns: string[];
  toRows: (payload: Payload) => CsvImportRow[];
  summary: (rows: CsvImportRow[], applied: boolean) => string;
  confirmLabel: (ready: number) => string;
  doneLabel: string;
  onApplied?: () => void;
}) {
  const inputId = useId();
  const [open, setOpen] = useState(false);
  const [csv, setCsv] = useState("");
  const [fileName, setFileName] = useState("");
  const [rows, setRows] = useState<CsvImportRow[] | null>(null);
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
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ mode, csv: text }),
      });
      const payload = await response.json().catch(() => ({}));
      if (response.status === 401) throw new Error("Sesi login berakhir. Login lagi lalu ulangi.");
      if (response.status === 403) throw new Error("Akun ini tidak punya akses untuk import.");
      if (!response.ok || payload.success === false) throw new Error(payload.error || "File gagal diproses.");
      const data = (payload.data ?? payload) as Payload;
      setRows(toRows(data));
      if (mode === "apply") {
        setApplied(true);
        toast.success(payload.message || (data as { message?: string }).message || doneLabel);
        onApplied?.();
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "File gagal diproses.");
    } finally {
      setBusy(false);
    }
  };

  const ready = rows?.filter((row) => row.status === "ready").length ?? 0;

  return (
    <>
      <Button variant="outline" onClick={() => { reset(); setOpen(true); }}>
        <FileUp aria-hidden="true" /> {triggerLabel}
      </Button>
      <Dialog open={open} onOpenChange={(next) => { setOpen(next); if (!next) reset(); }}>
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>

          <div className="space-y-2">
            <label htmlFor={inputId} className="text-sm font-medium text-slate-900">
              File CSV
            </label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                id={inputId}
                type="file"
                accept=".csv,text/csv"
                className="flex-1"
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
              <a href={templateHref} className={buttonVariants({ variant: "outline" })}>
                <Download aria-hidden="true" /> Unduh template
              </a>
            </div>
            <p className="text-xs text-slate-500">Maksimal 1.000 baris atau 1 MB. Excel dengan pemisah titik koma juga bisa.</p>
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
                {fileName ? `${fileName}: ` : ""}
                {summary(rows, applied)}
              </p>
              <div className="max-h-80 overflow-auto rounded-lg border border-slate-200">
                <Table className="min-w-[560px]">
                  <TableHeader>
                    <TableRow>
                      {columns.map((column) => (
                        <TableHead key={column}>{column}</TableHead>
                      ))}
                      <TableHead className="sticky right-0 z-10 bg-slate-50 shadow-[-8px_0_12px_-10px_rgba(15,23,42,0.25)]">Hasil</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((row) => (
                      <TableRow key={row.key}>
                        {row.cells.map((cell, index) => (
                          <TableCell key={index}>{cell}</TableCell>
                        ))}
                        <TableCell className="sticky right-0 z-10 max-w-48 bg-white whitespace-normal shadow-[-8px_0_12px_-10px_rgba(15,23,42,0.25)]">
                          <Badge variant={row.status === "refused" ? "destructive" : "secondary"}>
                            {row.status === "ready" ? "Siap" : row.status === "done" ? "Selesai" : "Ditolak"}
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
                {confirmLabel(ready)}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
