import type { APIRoute } from "astro";
import { jsonError, jsonOk } from "../../../../lib/api.ts";
import { getRuntimeEnv } from "../../../../lib/env.ts";
import { RECORD_EXTERNAL_SHIPMENT_SQL } from "../../../../lib/external-shipment.ts";
import { CSV_MAX_BYTES } from "../../../../lib/csv-read.ts";
import { previewResiImport, RESI_LOOKUP_SQL, RESI_TEMPLATE_CSV } from "../../../../lib/resi-import.ts";

export const prerender = false;

/** The template, so the operator never guesses the header. */
export const GET: APIRoute = async ({ locals }) => {
  if (!locals.admin) return jsonError("Unauthorized", 401);
  return new Response(`\uFEFF${RESI_TEMPLATE_CSV}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="template-resi.csv"',
      "Cache-Control": "no-store",
    },
  });
};

/**
 * `{ mode: "preview", csv }` reads the file and judges every row; nothing is
 * written. `{ mode: "apply", csv }` judges it again here, from the same file,
 * and writes only the rows still ready. The browser's preview is never
 * trusted: an order cancelled or pushed in between is refused at the write.
 */
export const POST: APIRoute = async ({ request, locals }) => {
  if (!locals.admin) return jsonError("Unauthorized", 401);
  const database = getRuntimeEnv(locals)?.OMS_DB as D1Database | undefined;
  if (!database?.prepare) return jsonError("Database order belum tersedia.", 503);

  const body = (await request.json().catch(() => null)) as { mode?: string; csv?: unknown } | null;
  if (!body || (body.mode !== "preview" && body.mode !== "apply") || typeof body.csv !== "string") {
    return jsonError("Kirim mode preview atau apply beserta isi CSV.", 400);
  }
  if (body.csv.length > CSV_MAX_BYTES) return jsonError("File lebih dari 1 MB.", 413);

  try {
    const preview = await previewResiImport(body.csv, async (numbers) => {
      const rows: Array<Record<string, unknown>> = [];
      for (let index = 0; index < numbers.length; index += 90) {
        const chunk = numbers.slice(index, index + 90);
        const { results } = await database.prepare(RESI_LOOKUP_SQL(chunk.length)).bind(...chunk).all();
        rows.push(...((results ?? []) as Array<Record<string, unknown>>));
      }
      return rows as never;
    });
    if (!preview.ok) return jsonError(preview.error, 422);
    if (body.mode === "preview") return jsonOk({ ...preview });

    const now = new Date().toISOString();
    let written = 0;
    const results = [];
    for (const row of preview.rows) {
      if (row.status !== "ready") {
        results.push(row);
        continue;
      }
      const outcome = await database
        .prepare(RECORD_EXTERNAL_SHIPMENT_SQL)
        .bind(row.providerOrderId, row.courier, row.resi, now, row.orderId)
        .run();
      if (Number(outcome.meta?.changes)) {
        written += 1;
        results.push({ ...row, status: "written" });
      } else {
        results.push({ ...row, status: "refused", reason: "Order berubah saat disimpan; periksa lagi." });
      }
    }
    return jsonOk({
      message: `${written} resi dicatat, ${results.length - written} baris dilewati.`,
      written,
      skipped: results.length - written,
      rows: results,
    });
  } catch (error) {
    console.error("admin-resi-import", error);
    return jsonError("Gagal memproses file resi.", 500);
  }
};
