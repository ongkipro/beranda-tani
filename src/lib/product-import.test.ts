import assert from "node:assert/strict";
import test from "node:test";
import { readCsv } from "./csv-read.ts";
import {
  buildProductCsv,
  PRODUCT_TEMPLATE_CSV,
  previewProductImport,
  type ProductExportRow,
} from "./product-import.ts";

const none = async () => ({ slugs: new Set<string>(), skus: new Set<string>() });

test("the template imports as one ready Draft product", async () => {
  const preview = await previewProductImport(PRODUCT_TEMPLATE_CSV, none);
  assert.ok(preview.ok);
  if (!preview.ok) return;
  assert.equal(preview.ready, 1);
  const [product] = preview.products;
  assert.equal(product.slug, "bensu-1-liter");
  assert.equal(product.payload?.is_active, false, "an import never publishes");
  assert.equal(product.payload?.image_url, "", "an image is uploaded, not imported");
});

test("variants group by slug, and each product is judged by the product form's rules", async () => {
  const csv = [
    "slug,judul,kategori,varian,sku,harga,harga_coret,berat_gram,stok",
    "aussie,Aussie,Pupuk,500ml,AUSSIE-500,150000,300000,600,10",
    "aussie,Aussie,Pupuk,1 Liter,AUSSIE-1L,275000,550000,1100,10",
    "kojien,Kojien,Pupuk,1 Liter,KOJIEN-1L,0,,1000,5",
    "saratoga,Saratoga,Pupuk,1 Liter,SARA-1L,90000,,,5",
    "bensu,Bensu,Pupuk,1 Liter,AUSSIE-500,120000,,1000,5",
    "lama,Lama,Pupuk,1 Liter,LAMA-1L,120000,,1000,5",
    "baru,Baru,Pupuk,1 Liter,TAKEN-SKU,120000,,1000,5",
    "aussie2,Aussie Dua,Pupuk,500ml,A2-500,150000,,600,1",
    "aussie2,Aussie Lain,Pupuk,1 Liter,A2-1L,150000,,600,1",
    ",Tanpa Slug,Pupuk,1 Liter,NOSLUG,150000,,600,1",
  ].join("\n");
  const preview = await previewProductImport(csv, async () => ({ slugs: new Set(["lama"]), skus: new Set(["TAKEN-SKU"]) }));
  assert.ok(preview.ok);
  if (!preview.ok) return;
  const by = Object.fromEntries(preview.products.map((product) => [product.slug || product.title, product]));
  assert.equal(by.aussie.status, "ready");
  assert.equal(by.aussie.variants, 2);
  assert.deepEqual(by.aussie.lines, [2, 3]);
  assert.match(String(by.kojien.reason), /Harga varian KOJIEN-1L/);
  assert.match(String(by.saratoga.reason), /Berat varian SARA-1L wajib diisi/);
  assert.match(String(by.bensu.reason), /SKU AUSSIE-500 sudah ada di baris 2/);
  assert.match(String(by.lama.reason), /Slug sudah dipakai/);
  assert.match(String(by.baru.reason), /SKU TAKEN-SKU sudah dipakai/);
  assert.match(String(by.aussie2.reason), /judul berbeda/);
  assert.match(String(by["Tanpa Slug"].reason), /Slug wajib/);
  assert.equal(preview.ready, 1);
});

test("a malformed slug is refused rather than silently renamed", async () => {
  const preview = await previewProductImport(
    "slug,judul,varian,sku,harga,berat_gram\nAussie Baru!,Aussie,1 Liter,AB-1L,150000,1000\n",
    none,
  );
  assert.ok(preview.ok && preview.products[0].status === "refused");
  assert.match(String(preview.ok && preview.products[0].reason), /Slug tidak valid/);
});

test("export round-trips into import, and guards spreadsheet formulas", async () => {
  const rows: ProductExportRow[] = [
    { id: 73473, slug: "aussie", title: "Aussie", category: "Pupuk", brand: "Petani Sejahtera", description: "=HYPERLINK(\"x\")", is_active: 1, variant_title: "500ml", sku: "AUSSIE-500", price: 150000, compare_price: 300000, weight_grams: 600, stock: 10 },
    { id: 73473, slug: "aussie", title: "Aussie", category: "Pupuk", brand: "Petani Sejahtera", description: "=HYPERLINK(\"x\")", is_active: 1, variant_title: "1 Liter", sku: "AUSSIE-1L", price: 275000, compare_price: 550000, weight_grams: 1100, stock: 10 },
  ];
  const csv = buildProductCsv(rows);
  assert.ok(csv.startsWith("\uFEFFid_produk,status,slug"));
  assert.match(csv, /"'=HYPERLINK\(""x""\)"/, "a formula is neutralised in the file");
  const read = readCsv(csv);
  assert.ok(read.ok && read.table.rows[0][6] === '=HYPERLINK("x")', "and read back as typed");

  // Into a store that does not have it yet: one product, two variants.
  const preview = await previewProductImport(csv, none);
  assert.ok(preview.ok && preview.ready === 1 && preview.products[0].variants === 2);
  // Into the same store: refused, never overwritten.
  const again = await previewProductImport(csv, async () => ({ slugs: new Set(["aussie"]), skus: new Set() }));
  assert.ok(again.ok && again.products[0].status === "refused");
});
