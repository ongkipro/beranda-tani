import { useCallback, useEffect, useMemo, useRef, useState, type SyntheticEvent } from "react";
import { Loader2, Minus, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { DistrictCombobox, type DistrictOption } from "@/components/admin/DistrictCombobox";
import { courierServiceLabel } from "@/lib/courier-names";
import { formatIdr } from "@/lib/format-idr";
import { groupLocationResults } from "@/lib/location-search";
import { calculateCodCustomerTotal } from "@/lib/payment-fee-policy";
import { etaLabel } from "@/lib/rate-check";

export type ManualOrderProduct = { id: number; title: string; variants: Array<{ id: number; title: string; price: number }> };
export type ManualOrderBank = { id: number; label: string };

type LocationOption = { id: string; label: string; district: string; city: string; province: string; postal_code?: string };
type ShippingRate = { courier_service_id: number; courier_code: string; courier_service: string; shipping_cost: number; estimated_days?: string };

const newToken = () => `mo${crypto.randomUUID().replace(/-/g, "")}`;

/**
 * "Buat order" (manual-order.ts). Four short sections in the order CS hears
 * them on WhatsApp — pembeli, produk, alamat & kurir, pembayaran — with the
 * total beside them. The server prices everything again on save; this form
 * only previews. One error at a time, focused, named by its field.
 */
export function ManualOrderForm({
  products,
  banks,
  codFeeBearer = "buyer",
}: {
  products: ManualOrderProduct[];
  banks: ManualOrderBank[];
  /** The store's own setting, so the preview bills the COD fee as the server will. */
  codFeeBearer?: "buyer" | "seller";
}) {
  const [token, setToken] = useState(newToken);
  const [form, setForm] = useState({
    name: "",
    phone: "",
    variantId: "",
    quantity: 1,
    address: "",
    district: "",
    city: "",
    province: "",
    postalCode: "",
    locationId: "",
    courierServiceId: "",
    payment: "cod" as "cod" | "manual_transfer",
    bankId: banks[0] ? String(banks[0].id) : "",
    agreed: "",
  });
  const [rates, setRates] = useState<ShippingRate[]>([]);
  const [ratesLoading, setRatesLoading] = useState(false);
  const [ratesError, setRatesError] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ field: string; message: string } | null>(null);
  const [created, setCreated] = useState<{ orderNumber: string; message: string } | null>(null);
  const locationRows = useRef(new Map<string, LocationOption>());

  const variants = useMemo(
    () => products.flatMap((product) => product.variants.map((variant) => ({ product, variant }))),
    [products],
  );
  const chosen = variants.find(({ variant }) => String(variant.id) === form.variantId);
  const rate = rates.find((item) => String(item.courier_service_id) === form.courierServiceId);

  const searchLocations = useCallback(async (query: string, signal: AbortSignal): Promise<DistrictOption[]> => {
    const response = await fetch(`/api/locations?search=${encodeURIComponent(query)}`, { headers: { Accept: "application/json" }, signal });
    const payload = await response.json().catch(() => ({}));
    const rows = groupLocationResults((payload.items || payload.locations || []) as LocationOption[]).map((group) => group.items[0]);
    for (const row of rows) locationRows.current.set(String(row.id), row);
    return rows.map((row) => ({ id: String(row.id), label: row.label }));
  }, []);

  // The live quote, for this product, quantity, destination and payment.
  useEffect(() => {
    setRates([]);
    setRatesError("");
    setForm((current) => ({ ...current, courierServiceId: "" }));
    if (!form.locationId || !form.variantId) return;
    const controller = new AbortController();
    const params = new URLSearchParams({
      destination_id: form.locationId,
      payment_method: form.payment,
      variant_id: form.variantId,
      quantity: String(form.quantity),
    });
    if (form.province) params.set("province", form.province);
    setRatesLoading(true);
    void fetch(`/api/shipping-rates?${params}`, { headers: { Accept: "application/json" }, signal: controller.signal })
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || payload.success === false) throw new Error(payload.error || "Ongkir gagal dimuat.");
        const list = (payload.items || payload.rates || []) as ShippingRate[];
        setRates(list);
        if (list.length === 0) setRatesError("Tidak ada kurir untuk tujuan ini.");
      })
      .catch((reason) => {
        if (reason instanceof Error && reason.name === "AbortError") return;
        setRatesError(reason instanceof Error ? reason.message : "Ongkir gagal dimuat.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setRatesLoading(false);
      });
    return () => controller.abort();
  }, [form.locationId, form.variantId, form.quantity, form.payment, form.province]);

  const goods = chosen ? chosen.variant.price * form.quantity : 0;
  const shipping = rate?.shipping_cost ?? 0;
  // A preview of what checkout would bill; the server decides.
  const computed = chosen && rate ? (form.payment === "cod" ? calculateCodCustomerTotal(goods + shipping, codFeeBearer) : goods + shipping) : 0;
  const agreedValue = Number(form.agreed.replace(/\D/g, "")) || 0;
  const discount = agreedValue && computed && agreedValue < computed ? computed - agreedValue : 0;
  const agreedInvalid = Boolean(agreedValue) && Boolean(computed) && (agreedValue > computed || discount > goods);

  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm((current) => ({ ...current, [key]: value }));

  const fail = (field: string, message: string) => {
    setError({ field, message });
    window.requestAnimationFrame(() => document.getElementById(`mo-${field}`)?.focus());
  };

  const submit = async (event: SyntheticEvent<HTMLFormElement, SubmitEvent>) => {
    event.preventDefault();
    setError(null);
    if (form.name.trim().length < 2) return fail("name", "Nama pembeli minimal 2 karakter.");
    if (form.phone.replace(/\D/g, "").length < 9) return fail("phone", "Nomor WhatsApp belum valid.");
    if (!chosen) return fail("variant", "Pilih produk dan varian.");
    if (form.address.trim().length < 10) return fail("address", "Alamat lengkap minimal 10 karakter.");
    if (!form.locationId) return fail("location", "Pilih kecamatan dari hasil pencarian.");
    if (!rate) return fail("courier", "Pilih kurir dan ongkir.");
    if (form.payment === "manual_transfer" && !form.bankId) return fail("payment", "Pilih rekening tujuan transfer.");
    if (agreedInvalid) return fail("agreed", `Nilai harus di antara ${formatIdr(computed - goods)} dan ${formatIdr(computed)}.`);
    setSaving(true);
    try {
      const response = await fetch("/api/admin/orders/manual", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          submit_token: token,
          customer_name: form.name.trim(),
          customer_phone: form.phone,
          address: form.address.trim(),
          district: form.district,
          city: form.city,
          province: form.province,
          postal_code: form.postalCode,
          destination_area_id: form.locationId,
          variant_id: Number(form.variantId),
          quantity: form.quantity,
          courier_code: rate.courier_code,
          courier_service_id: rate.courier_service_id,
          payment_method: form.payment,
          seller_bank_account_id: form.payment === "manual_transfer" ? Number(form.bankId) : undefined,
          agreed_total: agreedValue && agreedValue !== computed ? agreedValue : undefined,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload.success === false) {
        if (payload.field) return fail(String(payload.field), payload.error || "Order gagal dibuat.");
        throw new Error(payload.error || "Order gagal dibuat.");
      }
      toast.success(payload.message || "Order dibuat.");
      setCreated({ orderNumber: String(payload.data?.order_number || ""), message: String(payload.message || "") });
    } catch (reason) {
      setError({ field: "form", message: reason instanceof Error ? reason.message : "Order gagal dibuat." });
    } finally {
      setSaving(false);
    }
  };

  const fieldError = (field: string) =>
    error?.field === field ? <p id={`mo-${field}-error`} className="text-xs text-rose-700">{error.message}</p> : null;
  const invalid = (field: string) => ({
    "aria-invalid": error?.field === field || undefined,
    "aria-describedby": error?.field === field ? `mo-${field}-error` : undefined,
  });

  if (created) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>{created.orderNumber} dibuat</CardTitle>
          <CardDescription>{created.message}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2 sm:flex-row">
          <a href={`/admin/orders/${encodeURIComponent(created.orderNumber)}`} className={buttonVariants()}>
            Buka order
          </a>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setCreated(null);
              setToken(newToken());
              setForm((current) => ({ ...current, name: "", phone: "", address: "", district: "", city: "", province: "", postalCode: "", locationId: "", courierServiceId: "", agreed: "", quantity: 1 }));
            }}
          >
            Buat order lagi
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <form onSubmit={submit} noValidate className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
      <div className="space-y-5">
        {error?.field === "form" && (
          <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-medium text-rose-800">{error.message}</p>
        )}

        <Card>
          <CardHeader>
            <CardTitle>Pembeli</CardTitle>
            <CardDescription>Nomor WhatsApp dipakai untuk konfirmasi dan pesan CRM.</CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor="mo-name" className="text-sm font-medium text-slate-900">Nama pembeli</label>
              <Input id="mo-name" autoComplete="off" value={form.name} onChange={(event) => set("name", event.target.value)} {...invalid("name")} />
              {fieldError("name")}
            </div>
            <div className="space-y-1.5">
              <label htmlFor="mo-phone" className="text-sm font-medium text-slate-900">Nomor WhatsApp</label>
              <Input id="mo-phone" inputMode="tel" autoComplete="off" placeholder="0812…" value={form.phone} onChange={(event) => set("phone", event.target.value)} {...invalid("phone")} />
              {fieldError("phone")}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Produk</CardTitle>
            <CardDescription>Harga diambil dari katalog dan tidak bisa diketik.</CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_9rem]">
            <div className="space-y-1.5">
              <label htmlFor="mo-variant" className="text-sm font-medium text-slate-900">Produk & varian</label>
              <Select
                items={Object.fromEntries(variants.map(({ product, variant }) => [String(variant.id), `${product.title}${variant.title && variant.title !== product.title ? ` · ${variant.title}` : ""} — ${formatIdr(variant.price)}`]))}
                value={form.variantId}
                onValueChange={(value) => set("variantId", value ?? "")}
              >
                <SelectTrigger id="mo-variant" className="w-full" {...invalid("variant")}>
                  <SelectValue placeholder={products.length ? "Pilih produk" : "Belum ada produk aktif"} />
                </SelectTrigger>
                <SelectContent>
                  {variants.map(({ product, variant }) => (
                    <SelectItem key={variant.id} value={String(variant.id)}>
                      {product.title}{variant.title && variant.title !== product.title ? ` · ${variant.title}` : ""} — {formatIdr(variant.price)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {fieldError("variant")}
            </div>
            <div className="space-y-1.5">
              <label htmlFor="mo-quantity" className="text-sm font-medium text-slate-900">Jumlah</label>
              <div className="flex items-center gap-1">
                <Button type="button" variant="outline" size="icon" aria-label="Kurangi jumlah" disabled={form.quantity <= 1} onClick={() => set("quantity", Math.max(1, form.quantity - 1))}>
                  <Minus aria-hidden="true" />
                </Button>
                <Input
                  id="mo-quantity"
                  inputMode="numeric"
                  className="text-center tabular-nums"
                  value={String(form.quantity)}
                  onChange={(event) => set("quantity", Math.min(100, Math.max(1, Number(event.target.value.replace(/\D/g, "")) || 1)))}
                />
                <Button type="button" variant="outline" size="icon" aria-label="Tambah jumlah" disabled={form.quantity >= 100} onClick={() => set("quantity", Math.min(100, form.quantity + 1))}>
                  <Plus aria-hidden="true" />
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Alamat & kurir</CardTitle>
            <CardDescription>Pilih kecamatan agar ongkir dihitung dari tarif kurir yang berlaku.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="mo-address" className="text-sm font-medium text-slate-900">Alamat lengkap</label>
              <Textarea id="mo-address" placeholder="Jalan, nomor rumah, RT/RW, dan patokan" value={form.address} onChange={(event) => set("address", event.target.value)} {...invalid("address")} />
              {fieldError("address")}
            </div>
            <div className="space-y-1.5">
              <label htmlFor="mo-location" className="text-sm font-medium text-slate-900">Kecamatan tujuan</label>
              <DistrictCombobox
                id="mo-location"
                minChars={2}
                placeholder="Ketik minimal 2 huruf"
                value={form.locationId ? { id: form.locationId, label: [form.district, form.city].filter(Boolean).join(", ") } : null}
                onChange={(option) => {
                  const row = option ? locationRows.current.get(option.id) : undefined;
                  setForm((current) => ({
                    ...current,
                    district: row?.district ?? "",
                    city: row?.city ?? "",
                    province: row?.province ?? "",
                    postalCode: row?.postal_code || "",
                    locationId: row ? String(row.id) : "",
                  }));
                }}
                search={searchLocations}
                invalid={error?.field === "location"}
                describedBy={error?.field === "location" ? "mo-location-error" : "mo-location-help"}
              />
              <p id="mo-location-help" className="text-xs text-slate-500">
                {form.locationId ? [form.district, form.city, form.province].filter(Boolean).join(", ") : "Pilih dari hasil pencarian."}
              </p>
              {fieldError("location")}
            </div>
            <div className="space-y-1.5">
              <p id="mo-courier" tabIndex={-1} className="text-sm font-medium text-slate-900 outline-none">Kurir & ongkir</p>
              {ratesLoading ? (
                <Skeleton className="h-16 w-full" />
              ) : rates.length > 0 ? (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup" aria-labelledby="mo-courier">
                  {rates.map((item) => {
                    const selected = form.courierServiceId === String(item.courier_service_id);
                    return (
                      <Button
                        key={item.courier_service_id}
                        type="button"
                        variant={selected ? "secondary" : "outline"}
                        role="radio"
                        aria-checked={selected}
                        className="h-auto justify-between whitespace-normal p-3 text-left"
                        onClick={() => set("courierServiceId", String(item.courier_service_id))}
                      >
                        <span className="font-semibold">{courierServiceLabel(item.courier_code, item.courier_service)}</span>
                        <span className="text-xs tabular-nums text-slate-600">
                          {formatIdr(item.shipping_cost)}{etaLabel(item.estimated_days ?? "") ? ` · ${etaLabel(item.estimated_days ?? "")}` : ""}
                        </span>
                      </Button>
                    );
                  })}
                </div>
              ) : (
                <p className="rounded-lg border border-dashed border-slate-200 p-3 text-sm text-slate-500">
                  {ratesError || "Pilih produk dan kecamatan untuk melihat kurir."}
                </p>
              )}
              {fieldError("courier")}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Pembayaran</CardTitle>
            <CardDescription>Untuk VA/QRIS, buat order lalu pakai "Ganti ke transfer / VA" di halaman order.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div id="mo-payment" tabIndex={-1} role="radiogroup" aria-label="Metode pembayaran" className="grid grid-cols-2 gap-2 outline-none">
              {([["cod", "COD"], ["manual_transfer", "Transfer bank"]] as const).map(([value, label]) => (
                <Button key={value} type="button" role="radio" aria-checked={form.payment === value} variant={form.payment === value ? "secondary" : "outline"} onClick={() => set("payment", value)}>
                  {label}
                </Button>
              ))}
            </div>
            {form.payment === "manual_transfer" && (
              banks.length > 0 ? (
                <div className="space-y-1.5">
                  <label htmlFor="mo-bank" className="text-sm font-medium text-slate-900">Rekening tujuan</label>
                  <Select items={Object.fromEntries(banks.map((bank) => [String(bank.id), bank.label]))} value={form.bankId} onValueChange={(value) => set("bankId", value ?? "")}>
                    <SelectTrigger id="mo-bank" className="w-full"><SelectValue placeholder="Pilih rekening" /></SelectTrigger>
                    <SelectContent>
                      {banks.map((bank) => <SelectItem key={bank.id} value={String(bank.id)}>{bank.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              ) : (
                <p className="text-sm text-slate-600">
                  Belum ada rekening aktif. <a className="underline underline-offset-4" href="/admin/payments#rekening-bank-section">Tambahkan rekening</a>.
                </p>
              )
            )}
            {fieldError("payment")}
            <div className="space-y-1.5">
              <label htmlFor="mo-agreed" className="text-sm font-medium text-slate-900">Nilai yang disepakati (opsional)</label>
              <Input
                id="mo-agreed"
                inputMode="numeric"
                autoComplete="off"
                placeholder={computed ? computed.toLocaleString("id-ID") : "Isi setelah memilih kurir"}
                disabled={!computed}
                value={form.agreed ? agreedValue.toLocaleString("id-ID") : ""}
                onChange={(event) => set("agreed", event.target.value.replace(/\D/g, "").slice(0, 10))}
                className="font-mono tabular-nums"
                {...invalid("agreed")}
              />
              {error?.field === "agreed" ? fieldError("agreed") : (
                <p className="text-xs text-slate-500">Kosongkan bila pembeli membayar total. Selisihnya dicatat sebagai diskon.</p>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      <Card className="lg:sticky lg:top-20">
        <CardHeader>
          <CardTitle>Ringkasan</CardTitle>
          <CardDescription>Perkiraan. Sistem menghitung ulang saat order dibuat.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <dl className="space-y-1.5">
            <div className="flex justify-between gap-3"><dt className="text-slate-600">Produk</dt><dd className="tabular-nums">{goods ? formatIdr(goods) : "—"}</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-slate-600">Ongkir</dt><dd className="tabular-nums">{rate ? formatIdr(shipping) : "—"}</dd></div>
            {form.payment === "cod" && computed - goods - shipping > 0 && (
              <div className="flex justify-between gap-3"><dt className="text-slate-600">Biaya COD + PPN</dt><dd className="tabular-nums">{formatIdr(computed - goods - shipping)}</dd></div>
            )}
            {discount > 0 && !agreedInvalid && (
              <div className="flex justify-between gap-3"><dt className="text-slate-600">Diskon</dt><dd className="tabular-nums text-rose-700">−{formatIdr(discount)}</dd></div>
            )}
            <div className="flex justify-between gap-3 border-t border-slate-200 pt-2 font-semibold">
              <dt>{form.payment === "cod" ? "Ditagih kurir" : "Ditransfer pembeli"}</dt>
              <dd className="tabular-nums text-emerald-700">{computed ? formatIdr(discount && !agreedInvalid ? agreedValue : computed) : "—"}</dd>
            </div>
          </dl>
          <Button type="submit" className="w-full" disabled={saving}>
            {saving && <Loader2 className="animate-spin" aria-hidden="true" />}
            Buat order
          </Button>
          <p className="text-xs text-slate-500">Order masuk sebagai Menunggu. Push ke Mengantar tetap dari daftar Pesanan.</p>
        </CardContent>
      </Card>
    </form>
  );
}
