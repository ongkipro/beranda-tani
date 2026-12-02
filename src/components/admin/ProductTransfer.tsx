import { Download } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { CsvImportDialog, type CsvImportRow } from "./CsvImportDialog";

type Product = {
  slug: string;
  title: string;
  lines: number[];
  variants: number;
  status: "ready" | "refused" | "created";
  reason: string | null;
};

/**
 * Export the catalogue as CSV, and import new products from the same shape
 * (product-import.ts owns the rules). Imported products are Draft.
 */
export function ProductTransfer({ onImported }: { onImported?: () => void }) {
  return (
    <>
      <a href="/api/admin/product-transfer?kind=export" className={buttonVariants({ variant: "outline" })}>
        <Download aria-hidden="true" /> Export
      </a>
      <CsvImportDialog<{ products: Product[] }>
        triggerLabel="Import"
        title="Import produk baru"
        description="Satu baris per varian, dikelompokkan per slug. Produk dibuat sebagai Draft dengan ID katalog baru; slug atau SKU yang sudah ada ditolak, tidak ditimpa. Foto diunggah setelahnya dari form produk."
        endpoint="/api/admin/product-transfer"
        templateHref="/api/admin/product-transfer?kind=template"
        columns={["Baris", "Produk", "Varian"]}
        toRows={(data) =>
          (data.products ?? []).map(
            (product): CsvImportRow => ({
              key: `${product.slug}-${product.lines[0]}`,
              cells: [
                <span className="tabular-nums">{product.lines.join(", ")}</span>,
                <span>
                  <span className="font-medium">{product.title || "—"}</span>
                  {product.slug && <span className="block font-mono text-xs text-slate-500">/{product.slug}</span>}
                </span>,
                <span className="tabular-nums">{product.variants}</span>,
              ],
              status: product.status === "created" ? "done" : product.status,
              reason: product.reason,
            }),
          )
        }
        summary={(rows, applied) => {
          const ready = rows.filter((row) => row.status === "ready").length;
          const done = rows.filter((row) => row.status === "done").length;
          return applied
            ? `${done} produk dibuat sebagai Draft, ${rows.length - done} dilewati.`
            : `${ready} produk siap, ${rows.length - ready} ditolak.`;
        }}
        confirmLabel={(ready) => `Buat ${ready} produk`}
        doneLabel="Produk dibuat."
        onApplied={onImported}
      />
    </>
  );
}
