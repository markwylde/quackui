import {
  type ModelUsageResponse,
  type ReportUsageResponse,
  UsageQuerySchema,
  type UsageWindow,
} from "@quackui/shared";
import type { SQL } from "bun";
import { requireReport } from "../access/index.ts";
import { type Ctx, errors, type Handler } from "../http.ts";
import { actor, reportId } from "../reports/routes.ts";

/** Day counts older than this many days are deleted (today is day 0). */
export const USAGE_KEEP_DAYS = 400;

const iso = (d: Date | string | null): string | null =>
  d === null ? null : new Date(d).toISOString();

function windowOf(ctx: Ctx): UsageWindow {
  // Only the window matters; other parameters (a cache-buster, say) are ignored.
  const days = new URL(ctx.req.url).searchParams.get("days");
  const parsed = UsageQuerySchema.safeParse(days ? { days } : {});
  if (!parsed.success) throw errors.badRequest("Bad usage window", parsed.error.issues);
  return parsed.data.days;
}

/** The window's first UTC day and when recording began. */
async function bounds(sql: SQL, days: UsageWindow) {
  const [b]: { from: string; since: Date }[] = await sql`
    SELECT ((now() AT TIME ZONE 'UTC')::date - ${days - 1}::int)::text AS from,
      (SELECT recording_since FROM usage_settings) AS since`;
  if (!b?.since) throw new Error("usage_settings is empty");
  return { days, from: b.from, recordingSince: iso(b.since) as string };
}

export async function reportUsage(sql: SQL, days: UsageWindow): Promise<ReportUsageResponse> {
  const w = await bounds(sql, days);
  const rows: {
    id: string;
    name: string;
    folder_id: string;
    model_id: string;
    model_name: string;
    created_at: Date;
    views: number;
    runs: number;
    last_viewed_at: Date | null;
    last_run_at: Date | null;
    unused: boolean;
  }[] = await sql`
    WITH agg AS (
      SELECT report_id, sum(views)::int AS views, sum(runs)::int AS runs
      FROM report_usage_days WHERE day >= ${w.from}::date GROUP BY report_id)
    SELECT r.id, r.name::text AS name, r.folder_id, r.model_id, m.name::text AS model_name,
      r.created_at, COALESCE(a.views, 0) AS views, COALESCE(a.runs, 0) AS runs,
      u.last_viewed_at, u.last_run_at,
      (COALESCE(a.views, 0) + COALESCE(a.runs, 0) = 0
        AND r.created_at < (${w.from}::date::timestamp AT TIME ZONE 'UTC')) AS unused
    FROM reports r
    JOIN models m ON m.id = r.model_id
    LEFT JOIN agg a ON a.report_id = r.id
    LEFT JOIN report_usage u ON u.report_id = r.id
    ORDER BY r.name`;
  return {
    ...w,
    reports: rows.map((r) => ({
      id: r.id,
      name: r.name,
      folderId: r.folder_id,
      modelId: r.model_id,
      modelName: r.model_name,
      createdAt: iso(r.created_at) as string,
      views: r.views,
      runs: r.runs,
      lastViewedAt: iso(r.last_viewed_at),
      lastRunAt: iso(r.last_run_at),
      unused: r.unused,
    })),
  };
}

export async function modelUsage(sql: SQL, days: UsageWindow): Promise<ModelUsageResponse> {
  const w = await bounds(sql, days);
  // Each source is aggregated on its own before the join, so no count is multiplied.
  const rows: {
    id: string;
    name: string;
    created_at: Date;
    reports: number;
    views: number;
    runs: number;
    queries: number;
    last_used_at: Date | null;
    unused: boolean;
  }[] = await sql`
    WITH ragg AS (
      SELECT report_id, sum(views)::int AS views, sum(runs)::int AS runs
      FROM report_usage_days WHERE day >= ${w.from}::date GROUP BY report_id),
    rep AS (
      SELECT r.model_id, count(*)::int AS reports, COALESCE(sum(a.views), 0)::int AS views,
        COALESCE(sum(a.runs), 0)::int AS runs,
        max(GREATEST(u.last_viewed_at, u.last_run_at)) AS last_used
      FROM reports r
      LEFT JOIN ragg a ON a.report_id = r.id
      LEFT JOIN report_usage u ON u.report_id = r.id
      GROUP BY r.model_id),
    q AS (
      SELECT model_id, sum(queries)::int AS queries
      FROM model_usage_days WHERE day >= ${w.from}::date GROUP BY model_id)
    SELECT m.id, m.name::text AS name, m.created_at, COALESCE(rep.reports, 0) AS reports,
      COALESCE(rep.views, 0) AS views, COALESCE(rep.runs, 0) AS runs,
      COALESCE(q.queries, 0) AS queries,
      GREATEST(mu.last_queried_at, rep.last_used) AS last_used_at,
      (COALESCE(rep.views, 0) + COALESCE(rep.runs, 0) + COALESCE(q.queries, 0) = 0
        AND m.created_at < (${w.from}::date::timestamp AT TIME ZONE 'UTC')) AS unused
    FROM models m
    LEFT JOIN rep ON rep.model_id = m.id
    LEFT JOIN q ON q.model_id = m.id
    LEFT JOIN model_usage mu ON mu.model_id = m.id
    ORDER BY m.name`;
  return {
    ...w,
    models: rows.map((m) => ({
      id: m.id,
      name: m.name,
      createdAt: iso(m.created_at) as string,
      reports: m.reports,
      views: m.views,
      runs: m.runs,
      queries: m.queries,
      lastUsedAt: iso(m.last_used_at),
      unused: m.unused,
    })),
  };
}

/** Deletes day counts past retention; last-used times stay. Returns how many rows went. */
export async function purgeUsage(sql: SQL): Promise<number> {
  const a = await sql`
    DELETE FROM report_usage_days
    WHERE day < (now() AT TIME ZONE 'UTC')::date - ${USAGE_KEEP_DAYS}::int RETURNING 1`;
  const b = await sql`
    DELETE FROM model_usage_days
    WHERE day < (now() AT TIME ZONE 'UTC')::date - ${USAGE_KEEP_DAYS}::int RETURNING 1`;
  return a.length + b.length;
}

export function usageRoutes(handler: Handler) {
  return {
    "/api/reports/:id/views": {
      // Session only (not in TOKEN_ROUTES); the app posts it when a report's tab is first shown.
      POST: handler({ access: "viewer" }, async (ctx) => {
        const id = reportId(ctx.params);
        await requireReport(ctx.deps.sql, actor(ctx), id, "view");
        ctx.deps.runs.usage.view(id);
      }),
    },
    "/api/usage/reports": {
      GET: handler({ access: "admin" }, (ctx) => reportUsage(ctx.deps.sql, windowOf(ctx))),
    },
    "/api/usage/models": {
      GET: handler({ access: "admin" }, (ctx) => modelUsage(ctx.deps.sql, windowOf(ctx))),
    },
  };
}
