import type { APIRoute } from "astro";
import { jsonError, jsonOk } from "../../../../lib/api.ts";
import { parseAdminDateSelection } from "../../../../lib/admin-date-filter.ts";
import {
  auditCodOrder,
  COD_AUDIT_LIMIT,
  COD_AUDIT_SQL,
  summarizeCodAudit,
  type CodAuditRow,
} from "../../../../lib/cod-audit.ts";
import { getRuntimeEnv } from "../../../../lib/env.ts";

export const prerender = false;

/**
 * Audit total COD (read-only): every COD order in the period, its bill rebuilt
 * from goods, shipping and the fee policy, compared with the stored total.
 * Reached under `/api/admin/orders`, so the same roles that read orders read
 * this; it writes nothing and sends nothing.
 */
export const GET: APIRoute = async ({ url, locals }) => {
  if (!locals.admin) return jsonError("Unauthorized", 401);
  const database = getRuntimeEnv(locals)?.OMS_DB as D1Database | undefined;
  if (!database?.prepare) return jsonError("Database order belum tersedia.", 503);

  const params = new URLSearchParams(url.searchParams);
  if (!params.get("date_filter") || params.get("date_filter") === "all") params.set("date_filter", "30d");
  const { resolution } = parseAdminDateSelection(params);
  if (!resolution.ok) return jsonError(resolution.reason, 422, { code: "DATE_RANGE_INVALID" });

  try {
    const { results } = await database
      .prepare(COD_AUDIT_SQL)
      .bind(resolution.start, resolution.end)
      .all<CodAuditRow>();
    const lines = (results ?? []).map(auditCodOrder);
    const onlyMismatches = url.searchParams.get("only") === "mismatch";
    return jsonOk({
      period: { start: resolution.start, end: resolution.end },
      summary: summarizeCodAudit(lines),
      truncated: lines.length >= COD_AUDIT_LIMIT,
      lines: (onlyMismatches ? lines.filter((line) => line.verdict !== "match") : lines).slice(0, 500),
    });
  } catch (error) {
    console.error("admin-cod-audit", error);
    return jsonError("Gagal membaca audit COD.", 500);
  }
};
