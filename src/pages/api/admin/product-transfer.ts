import type { APIRoute } from "astro";
import { jsonError, jsonOk } from "../../../lib/api.ts";
import { CSV_MAX_BYTES } from "../../../lib/csv-read.ts";
import { getRuntimeEnv } from "../../../lib/env.ts";
import {
  buildProductCsv,
  PRODUCT_EXPORT_SQL,
  PRODUCT_TEMPLATE_CSV,
  previewProductImport,
  type ProductExportRow,
} from "../../../lib/product-import.ts";
import { parseProductMutationPayload } from "../../../lib/product-mutation.ts";
import { generateProductId, productInsertStatements } from "./products.ts";

export const prerender = false;

const csvResponse = (body: string, filename: string) =>
  new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });

/**
 * `?kind=export` the whole catalogue, one row per variant; `?kind=template`
 * the empty import file. Under `/api/admin/product-transfer`, which the
 * product roles reach (auth.ts).
 */
export const GET: APIRoute = async ({ url, locals }) => {
  if (!locals.admin) return jsonError("Unauthorized", 401);
  if (url.searchParams.get("kind") === "template") return csvResponse(PRODUCT_TEMPLATE_CSV, "template-produk.csv");
  const database = getRuntimeEnv(locals)?.OMS_DB as D1Database | undefined;
  if (!database?.prepare) return jsonError("Database produk belum tersedia.", 503);
  try {
    const { results } = await database.prepare(PRODUCT_EXPORT_SQL).all<ProductExportRow>();
    const date = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
    return csvResponse(buildProductCsv(results ?? []), `produk-${date}.csv`);
  } catch (error) {
    console.error("admin-product-export", error);
    return jsonError("Gagal membuat export produk.", 500);
  }
};

/**
 * `{ mode: "preview" | "apply", csv }`. Apply judges the file again and
 * creates each ready product in its own batch, as Draft, with a minted id.
 * A product refused at write time (slug or SKU taken in between) is skipped.
 */
export const POST: APIRoute = async ({ request, locals }) => {
  if (!locals.admin) return jsonError("Unauthorized", 401);
  const database = getRuntimeEnv(locals)?.OMS_DB as D1Database | undefined;
  if (!database?.prepare) return jsonError("Database produk belum tersedia.", 503);
  const body = (await request.json().catch(() => null)) as { mode?: string; csv?: unknown } | null;
  if (!body || (body.mode !== "preview" && body.mode !== "apply") || typeof body.csv !== "string") {
    return jsonError("Kirim mode preview atau apply beserta isi CSV.", 400);
  }
  if (body.csv.length > CSV_MAX_BYTES) return jsonError("File lebih dari 1 MB.", 413);

  try {
    const preview = await previewProductImport(body.csv, async (slugs, skus) => {
      const taken = { slugs: new Set<string>(), skus: new Set<string>() };
      for (let index = 0; index < slugs.length; index += 90) {
        const chunk = slugs.slice(index, index + 90);
        const { results } = await database
          .prepare(`SELECT slug FROM products WHERE slug IN (${chunk.map(() => "?").join(", ")})`)
          .bind(...chunk)
          .all<{ slug: string }>();
        for (const row of results ?? []) taken.slugs.add(row.slug);
      }
      for (let index = 0; index < skus.length; index += 90) {
        const chunk = skus.slice(index, index + 90);
        const { results } = await database
          .prepare(`SELECT sku FROM product_variants WHERE sku IN (${chunk.map(() => "?").join(", ")})`)
          .bind(...chunk)
          .all<{ sku: string }>();
        for (const row of results ?? []) taken.skus.add(String(row.sku).toUpperCase());
      }
      return taken;
    });
    if (!preview.ok) return jsonError(preview.error, 422);
    const products = preview.products.map(({ payload: _payload, ...rest }) => rest);
    if (body.mode === "preview") return jsonOk({ products, ready: preview.ready, refused: preview.refused });

    const store = await database.prepare("SELECT id FROM stores ORDER BY id LIMIT 1").first<{ id: number }>();
    if (!store) return jsonError("Store belum tersedia.", 404);
    const createdAt = new Date().toISOString();
    let created = 0;
    const results = [];
    for (const product of preview.products) {
      const { payload, ...rest } = product;
      if (product.status !== "ready" || !payload) {
        results.push(rest);
        continue;
      }
      const parsed = parseProductMutationPayload(payload, false);
      if ("error" in parsed) {
        results.push({ ...rest, status: "refused", reason: parsed.error });
        continue;
      }
      try {
        const productId = await generateProductId(database);
        await database.batch(productInsertStatements(database, productId, store.id, parsed.value, createdAt));
        created += 1;
        results.push({ ...rest, status: "created", productId });
      } catch (error) {
        // A UNIQUE slug or SKU taken since the preview: the batch is all or nothing.
        console.error("admin-product-import-row", error);
        results.push({ ...rest, status: "refused", reason: "Slug atau SKU sudah dipakai saat disimpan." });
      }
    }
    return jsonOk({
      message: `${created} produk dibuat sebagai Draft, ${results.length - created} dilewati.`,
      created,
      skipped: results.length - created,
      products: results,
    });
  } catch (error) {
    console.error("admin-product-import", error);
    return jsonError("Gagal memproses file produk.", 500);
  }
};
