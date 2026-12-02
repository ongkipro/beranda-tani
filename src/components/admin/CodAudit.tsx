import { useEffect, useState, type ReactNode } from "react";
import { AlertCircle, CheckCircle2, ListFilter, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AdminDateRangeFilter, type AdminDateSelection } from "./AdminDateRangeFilter";
import { FilterBar, FilterField, FilterSelect } from "./filter-bar";

type Line = {
  id: number;
  orderNumber: string;
  createdAt: string;
  customerName: string;
  shippingStatus: string;
  paymentStatus: string;
  goods: number;
  shipping: number;
  codFee: number;
  codFeeVat: number;
  bearer: "buyer" | "seller";
  expectedTotal: number;
  storedTotal: number;
  difference: number;
  verdict: "match" | "total-mismatch" | "fee-mismatch" | "no-items";
};

type Summary = {
  orders: number;
  matched: number;
  mismatched: number;
  goods: number;
  shipping: number;
  codFees: number;
  billed: number;
  billedDelivered: number;
  billedVoid: number;
};

const idr = (value: number) =>
  new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(value);

const VERDICT_LABEL: Record<Line["verdict"], string> = {
  match: "Cocok",
  "total-mismatch": "Total beda",
  "fee-mismatch": "Biaya COD beda",
  "no-items": "Tanpa item",
};

/** The order list's KPI tile, so the two pages read alike (DESIGN-SYSTEM §7.1). */
function Kpi({
  label,
  value,
  hint,
  alwaysShowHint = false,
}: {
  label: string;
  value: string;
  hint: ReactNode;
  alwaysShowHint?: boolean;
}) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm sm:p-4">
      <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">{label}</p>
      <p className="mt-2 text-2xl font-semibold tracking-tight tabular-nums text-slate-950">{value}</p>
      <p className={`mt-1 text-xs text-slate-500 ${alwaysShowHint ? "" : "hidden sm:block"}`}>{hint}</p>
    </div>
  );
}

/**
 * Audit total COD. Read-only: rebuilds each COD bill from goods, shipping and
 * the fee policy and compares it with the stored total. It never claims money
 * was collected, because the store records no courier settlement.
 */
export function CodAudit() {
  const [dateSelection, setDateSelection] = useState<AdminDateSelection>({ filter: "30d", start: "", end: "" });
  const [only, setOnly] = useState<"all" | "mismatch">("mismatch");
  const [summary, setSummary] = useState<Summary | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [period, setPeriod] = useState<{ start: string; end: string } | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ date_filter: dateSelection.filter });
    if (dateSelection.filter === "custom") {
      query.set("date_start", dateSelection.start);
      query.set("date_end", dateSelection.end);
    }
    if (only === "mismatch") query.set("only", "mismatch");
    setLoading(true);
    setError("");
    fetch(`/api/admin/orders/cod-audit?${query}`, { headers: { Accept: "application/json" }, signal: controller.signal })
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || payload.success === false) throw new Error(payload.error || "Gagal membaca audit COD.");
        const data = payload.data ?? payload;
        setSummary(data.summary);
        setLines(data.lines ?? []);
        setPeriod(data.period ?? null);
        setTruncated(Boolean(data.truncated));
      })
      .catch((reason) => {
        if (controller.signal.aborted) return;
        setError(reason instanceof Error ? reason.message : "Gagal membaca audit COD.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [dateSelection, only, version]);

  return (
    <div className="space-y-5">
      <FilterBar>
        <FilterField label="Periode" htmlFor="cod-audit-period">
          <AdminDateRangeFilter value={dateSelection} onChange={setDateSelection} />
        </FilterField>
        <FilterField label="Tampilkan" htmlFor="cod-audit-only" size="sm">
          <FilterSelect
            id="cod-audit-only"
            icon={ListFilter}
            value={only}
            onValueChange={(value) => setOnly(value as "all" | "mismatch")}
            options={[
              { value: "mismatch", label: "Hanya yang beda" },
              { value: "all", label: "Semua order COD" },
            ]}
          />
        </FilterField>
        <Button variant="outline" onClick={() => setVersion((current) => current + 1)} disabled={loading}>
          <RefreshCw aria-hidden="true" /> Periksa ulang
        </Button>
      </FilterBar>

      {error && (
        <p className="flex items-center gap-2 text-sm text-rose-700" role="alert">
          <AlertCircle className="size-4" aria-hidden="true" /> {error}
        </p>
      )}

      {loading && !summary ? (
        <div className="grid grid-cols-2 gap-2 sm:gap-3 xl:grid-cols-4" aria-hidden="true">
          {[0, 1, 2, 3].map((key) => (
            <Skeleton key={key} className="h-24 rounded-xl" />
          ))}
        </div>
      ) : summary ? (
        <section className="grid grid-cols-2 gap-2 sm:gap-3 xl:grid-cols-4" aria-label="Ringkasan audit COD">
          <Kpi
            label="Order COD"
            value={summary.orders.toLocaleString("id-ID")}
            hint={
              summary.mismatched === 0 ? (
                <span className="inline-flex items-center gap-1 text-emerald-700">
                  <CheckCircle2 className="size-3.5" aria-hidden="true" /> Semua total cocok
                </span>
              ) : (
                <span className="text-rose-700">{summary.mismatched.toLocaleString("id-ID")} total beda</span>
              )
            }
            alwaysShowHint
          />
          <Kpi label="Ditagih ke pembeli" value={idr(summary.billed)} hint={`Barang ${idr(summary.goods)} · ongkir ${idr(summary.shipping)}`} />
          <Kpi label="Biaya COD + PPN" value={idr(summary.codFees)} hint="Ikut ditagih bila ditanggung pembeli" />
          <Kpi label="Tagihan order terkirim" value={idr(summary.billedDelivered)} hint={`Batal/retur ${idr(summary.billedVoid)}`} />
        </section>
      ) : null}

      <p className="text-xs text-slate-500">
        {period ? `Periode ${period.start} s/d ${period.end} (WIB). ` : ""}
        Total dihitung ulang dari harga barang, ongkir, diskon, dan biaya COD 3% + PPN 11%. Audit ini membuktikan tagihan konsisten, bukan bahwa dana sudah dicairkan kurir: pencairan belum tercatat di sistem.
        {truncated ? " Hanya 5.000 order terbaru yang dihitung; persempit periode." : ""}
      </p>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{only === "mismatch" ? "Order yang totalnya beda" : "Order COD"}</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {loading ? (
            <div className="space-y-2" role="status" aria-label="Memuat audit COD">
              {[0, 1, 2].map((key) => (
                <Skeleton key={key} className="h-10" />
              ))}
            </div>
          ) : lines.length === 0 ? (
            <p className="text-sm text-slate-600">
              {only === "mismatch" ? "Tidak ada order dengan total beda pada periode ini." : "Tidak ada order COD pada periode ini."}
            </p>
          ) : (
            <Table className="min-w-[760px]">
              <TableHeader>
                <TableRow>
                  <TableHead>Order</TableHead>
                  <TableHead className="text-right">Barang</TableHead>
                  <TableHead className="text-right">Ongkir</TableHead>
                  <TableHead className="text-right">Biaya COD</TableHead>
                  <TableHead className="text-right">Seharusnya</TableHead>
                  <TableHead className="text-right">Tersimpan</TableHead>
                  <TableHead className="sticky right-0 z-10 bg-slate-50">Hasil</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {lines.map((line) => (
                  <TableRow key={line.id}>
                    <TableCell>
                      <a href={`/admin/orders/${encodeURIComponent(line.orderNumber)}`} className="font-medium text-slate-900 hover:underline">
                        {line.orderNumber}
                      </a>
                      <span className="block text-xs text-slate-500">{line.customerName}</span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{idr(line.goods)}</TableCell>
                    <TableCell className="text-right tabular-nums">{idr(line.shipping)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {idr(line.codFee + line.codFeeVat)}
                      {line.bearer === "seller" && <span className="block text-xs text-slate-500">ditanggung toko</span>}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{idr(line.expectedTotal)}</TableCell>
                    <TableCell className="text-right tabular-nums">{idr(line.storedTotal)}</TableCell>
                    <TableCell className="sticky right-0 z-10 bg-white">
                      <Badge variant={line.verdict === "match" ? "secondary" : "destructive"}>{VERDICT_LABEL[line.verdict]}</Badge>
                      {line.difference !== 0 && (
                        <span className="block text-xs text-slate-500">selisih {idr(line.difference)}</span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
