import { csvField } from "./order-export.ts";
import { columnIndex, readCsv } from "./csv-read.ts";
import { parseProductMutationPayload, type ProductMutationPayload } from "./product-mutation.ts";

/**
 * Product import and export as one CSV shape: one row per variant, products
 * grouped by `slug`. What export writes, import reads back.
 *
 * Import creates NEW products only, always as Draft, with the catalogue id
 * the system mints (the Meta/Google `content_id`), so an upload can never
 * change the id an ad already uses. A slug or SKU that already exists is
 * refused, never overwritten (OrderOnline's import could not show its update
 * rule; research 2026-12-03). Each product is judged by the same parser as the
 * product form (`parseProductMutationPayload`). Images are not imported: an
 * image must be uploaded, the parser refuses outside addresses.
 */

export const PRODUCT_CSV_COLUMNS = [
  "slug",
  "judul",
  "kategori",
  "brand",
  "deskripsi",
  "varian",
  "sku",
  "harga",
  "harga_coret",
  "berat_gram",
  "stok",
] as const;

export type ProductExportRow = {
  id: number;
  slug: string;
  title: string;
  category: string | null;
  brand: string | null;
  description: string | null;
  is_active: number;
  variant_title: string;
  sku: string;
  price: number;
  compare_price: number | null;
  weight_grams: number | null;
  stock: number | null;
};

export const PRODUCT_EXPORT_SQL = `SELECT p.id, p.slug, p.title, p.category, p.brand, p.description, p.is_active,
    v.title AS variant_title, v.sku, v.price, v.compare_price, v.weight_grams, v.stock
  FROM products p JOIN product_variants v ON v.product_id = p.id
  ORDER BY p.title, p.id, v.price, v.id`;

/** Export: the import header plus the product id and status, read-only for import. */
export function buildProductCsv(rows: readonly ProductExportRow[]): string {
  const header = ["id_produk", "status", ...PRODUCT_CSV_COLUMNS];
  const lines = [header.map(csvField).join(",")];
  for (const row of rows) {
    lines.push(
      [
        String(row.id),
        row.is_active ? "aktif" : "draft",
        row.slug,
        row.title,
        row.category ?? "",
        row.brand ?? "",
        row.description ?? "",
        row.variant_title,
        row.sku,
        row.price,
        row.compare_price ?? "",
        row.weight_grams ?? "",
        row.stock ?? "",
      ]
        .map((cell) => csvField(cell as string | number))
        .join(","),
    );
  }
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

export const PRODUCT_TEMPLATE_CSV = `\uFEFF${PRODUCT_CSV_COLUMNS.join(",")}\r\nbensu-1-liter,Bensu,Pupuk,Petani Sejahtera,Nutrisi buah dan bunga,1 Liter,BENSU-1L,150000,200000,1100,100\r\n`;

export type ProductPreview = {
  slug: string;
  title: string;
  lines: number[];
  variants: number;
  status: "ready" | "refused";
  reason: string | null;
  payload: ProductMutationPayload | null;
};

export type ProductImportPreview =
  | { ok: true; products: ProductPreview[]; ready: number; refused: number }
  | { ok: false; error: string };

export async function previewProductImport(
  raw: string,
  existing: (slugs: string[], skus: string[]) => Promise<{ slugs: Set<string>; skus: Set<string> }>,
): Promise<ProductImportPreview> {
  const read = readCsv(raw);
  if (!read.ok) return read;
  const { header, rows } = read.table;
  const col = (names: string[]) => columnIndex(header, names);
  const c = {
    slug: col(["slug"]),
    title: col(["judul", "title", "nama"]),
    category: col(["kategori", "category"]),
    brand: col(["brand", "merek"]),
    description: col(["deskripsi", "description"]),
    variant: col(["varian", "variant", "nama_varian"]),
    sku: col(["sku"]),
    price: col(["harga", "price"]),
    compare: col(["harga_coret", "compare_price", "harga_normal"]),
    weight: col(["berat_gram", "berat", "weight_grams"]),
    stock: col(["stok", "stock"]),
  };
  for (const [name, index] of [["slug", c.slug], ["judul", c.title], ["varian", c.variant], ["sku", c.sku], ["harga", c.price], ["berat_gram", c.weight]] as const) {
    if (index < 0) return { ok: false, error: `Kolom wajib "${name}" tidak ada. Unduh template untuk contoh.` };
  }
  const cell = (row: string[], index: number) => (index < 0 ? "" : String(row[index] ?? "").trim());

  const groups = new Map<string, { title: string; lines: number[]; rows: string[][] }>();
  rows.forEach((row, index) => {
    const slug = cell(row, c.slug).toLowerCase();
    const key = slug || `__line_${index + 2}`;
    const group = groups.get(key) ?? { title: cell(row, c.title), lines: [], rows: [] };
    group.lines.push(index + 2);
    group.rows.push(row);
    groups.set(key, group);
  });

  const allSkus = rows.map((row) => cell(row, c.sku).toUpperCase()).filter(Boolean);
  const taken = await existing([...groups.keys()].filter((key) => !key.startsWith("__line_")), allSkus);
  const skuLine = new Map<string, number>();

  const products: ProductPreview[] = [...groups.entries()].map(([slug, group]) => {
    const refuse = (reason: string): ProductPreview => ({
      slug: slug.startsWith("__line_") ? "" : slug,
      title: group.title,
      lines: group.lines,
      variants: group.rows.length,
      status: "refused",
      reason,
      payload: null,
    });
    if (slug.startsWith("__line_")) return refuse("Slug wajib diisi.");
    const first = group.rows[0];
    const payload: ProductMutationPayload = {
      title: cell(first, c.title),
      slug,
      category: cell(first, c.category),
      brand: cell(first, c.brand) || null,
      description: cell(first, c.description) || null,
      is_active: false,
      image_url: "",
      variants: group.rows.map((row) => ({
        title: cell(row, c.variant),
        sku: cell(row, c.sku),
        price: cell(row, c.price),
        compare_price: cell(row, c.compare) || null,
        weight_grams: cell(row, c.weight),
        stock: cell(row, c.stock) || "0",
        is_active: true,
      })),
    };
    for (const [index, row] of group.rows.entries()) {
      for (const [field, value] of [["judul", cell(row, c.title)], ["kategori", cell(row, c.category)]] as const) {
        const firstValue = field === "judul" ? cell(first, c.title) : cell(first, c.category);
        if (value && value !== firstValue) return refuse(`Baris ${group.lines[index]}: ${field} berbeda dari baris ${group.lines[0]} untuk slug yang sama.`);
      }
    }
    const parsed = parseProductMutationPayload(payload, false);
    if ("error" in parsed) return refuse(parsed.error);
    if (parsed.value.slug !== slug) return refuse(`Slug tidak valid; gunakan huruf kecil, angka dan tanda hubung (mis. ${parsed.value.slug}).`);
    if (taken.slugs.has(slug)) return refuse("Slug sudah dipakai produk lain. Import hanya membuat produk baru.");
    for (const [index, variant] of parsed.value.variants.entries()) {
      if (taken.skus.has(variant.sku)) return refuse(`SKU ${variant.sku} sudah dipakai.`);
      const earlier = skuLine.get(variant.sku);
      if (earlier !== undefined) return refuse(`SKU ${variant.sku} sudah ada di baris ${earlier}.`);
      skuLine.set(variant.sku, group.lines[index]);
    }
    return {
      slug,
      title: parsed.value.title,
      lines: group.lines,
      variants: parsed.value.variants.length,
      status: "ready",
      reason: null,
      payload,
    };
  });
  const ready = products.filter((product) => product.status === "ready").length;
  return { ok: true, products, ready, refused: products.length - ready };
}
