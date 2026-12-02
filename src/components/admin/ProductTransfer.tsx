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

type Product = {
  slug: string;
  title: string;
  lines: number[];
  variants: number;
  status: "ready" | "refused" | "created";
  reason: string | null;
};

/** Export the catalogue as CSV, and import new products from the same shape, as Draft. */
export function ProductTransfer({ onImported }: { onImported?: () => void }) {
  const [open, setOpen] = useState(false);
  const [csv, setCsv] = useState("");
  const [fileName, setFileName] = useState("");
  const [products, setProducts] = useState<Product[] | null>(null);
  const [applied, setApplied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const reset = () => {
    setCsv("");
    setFileName("");
    setProducts(null);
    setApplied(false);
    setError("");
  };

  const send = async (mode: "preview" | "apply", text: string) => {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/admin/product-transfer", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ mode, csv: text }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload.success === false) throw new Error(payload.error || "File produk gagal diproses.");
      const data = payload.data ?? payload;
      setProducts(data.products ?? []);
      if (mode === "apply") {
        setApplied(true);
        toast.success(payload.message || data.message || "Produk dibuat.");
        onImported?.();
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "File produk gagal diproses.");
    } finally {
      setBusy(false);
    }
  };

  const ready = products?.filter((product) => product.status === "ready").length ?? 0;
  const created = products?.filter((product) => product.status === "created").length ?? 0;

  return (
    <>
      <a href="/api/admin/product-transfer?kind=export" className="btn-secondary">
        Export
      </a>
      <Button variant="outline" onClick={() => { reset(); setOpen(true); }}>
        <FileUp aria-hidden="true" /> Import
      </Button>
      <Dialog open={open} onOpenChange={(next) => { setOpen(next); if (!next) reset(); }}>
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>Import produk baru</DialogTitle>
            <DialogDescription>
              Satu baris per varian, dikelompokkan per slug. Produk dibuat sebagai Draft dengan ID katalog baru; slug atau SKU yang sudah ada ditolak, tidak ditimpa. Foto diunggah setelahnya dari form produk.
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Input
              type="file"
              accept=".csv,text/csv"
              aria-label="File CSV produk"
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
            <a href="/api/admin/product-transfer?kind=template" className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-700 underline-offset-4 hover:underline">
              <Download className="size-4" aria-hidden="true" /> Unduh template
            </a>
          </div>

          {error && <p className="text-sm text-rose-700" role="alert">{error}</p>}
          {busy && (
            <p className="flex items-center gap-2 text-sm text-slate-600" role="status">
              <Loader2 className="size-4 animate-spin" aria-hidden="true" /> Memeriksa file…
            </p>
          )}

          {products && (
            <div className="space-y-2">
              <p className="text-sm text-slate-700" role="status">
                {applied
                  ? `${created} produk dibuat sebagai Draft, ${products.length - created} dilewati.`
                  : `${fileName}: ${ready} produk siap, ${products.length - ready} ditolak.`}
              </p>
              <div className="max-h-80 overflow-auto rounded-lg border border-slate-200">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Baris</TableHead>
                      <TableHead>Produk</TableHead>
                      <TableHead className="text-right">Varian</TableHead>
                      <TableHead>Hasil</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {products.map((product) => (
                      <TableRow key={`${product.slug}-${product.lines[0]}`}>
                        <TableCell className="tabular-nums">{product.lines.join(", ")}</TableCell>
                        <TableCell>
                          <span className="font-medium">{product.title || "—"}</span>
                          {product.slug && <span className="block font-mono text-xs text-slate-500">/{product.slug}</span>}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{product.variants}</TableCell>
                        <TableCell>
                          <Badge variant={product.status === "refused" ? "destructive" : "secondary"}>
                            {product.status === "ready" ? "Siap" : product.status === "created" ? "Dibuat" : "Ditolak"}
                          </Badge>
                          {product.reason && <span className="mt-1 block text-xs text-slate-600">{product.reason}</span>}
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
                Buat {ready} produk
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
