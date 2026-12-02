import { CsvImportDialog, type CsvImportRow } from "./CsvImportDialog";

type Row = {
  line: number;
  orderNumber: string;
  courier: string;
  resi: string;
  status: "ready" | "refused" | "written";
  reason: string | null;
};

/**
 * Upload resi from outside Mengantar for many orders (resi-import.ts owns the
 * rules). Accepted orders move to Diproses; payment never changes.
 */
export function ResiImport({ onApplied }: { onApplied?: () => void }) {
  return (
    <CsvImportDialog<{ rows: Row[] }>
      triggerLabel="Import resi"
      title="Import resi dari luar Mengantar"
      description="Kolom order, kurir, resi. Order yang cocok berpindah ke Diproses (kurir lain); status pembayaran tidak berubah dan order tidak ditandai diterima."
      endpoint="/api/admin/orders/resi-import"
      templateHref="/api/admin/orders/resi-import"
      columns={["Baris", "Order", "Kurir", "Resi"]}
      toRows={(data) =>
        (data.rows ?? []).map(
          (row): CsvImportRow => ({
            key: String(row.line),
            cells: [
              <span className="tabular-nums">{row.line}</span>,
              <span className="font-medium">{row.orderNumber || "—"}</span>,
              row.courier || "—",
              <span className="font-mono text-xs">{row.resi || "—"}</span>,
            ],
            status: row.status === "written" ? "done" : row.status,
            reason: row.reason,
          }),
        )
      }
      summary={(rows, applied) => {
        const ready = rows.filter((row) => row.status === "ready").length;
        const done = rows.filter((row) => row.status === "done").length;
        return applied
          ? `${done} resi dicatat, ${rows.length - done} baris dilewati.`
          : `${ready} baris siap, ${rows.length - ready} ditolak.`;
      }}
      confirmLabel={(ready) => `Catat ${ready} resi`}
      doneLabel="Resi dicatat."
      onApplied={onApplied}
    />
  );
}
