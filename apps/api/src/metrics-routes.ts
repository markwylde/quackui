import { createHash, timingSafeEqual } from "node:crypto";
import type { SQL } from "bun";
import { errors, type Handler } from "./http.ts";
import { METRICS_CONTENT_TYPE, renderMetrics, type Snapshot } from "./metrics.ts";

/** How long database-backed gauges are reused, and how long a read may take (design D4). */
export const DB_GAUGE_TTL_MS = 10_000;
export const DB_GAUGE_TIMEOUT_MS = 2_000;

type DbState = { at: number; snapshots: Snapshot[] | null; pending: Promise<void> | null };
const dbStates = new WeakMap<SQL, DbState>();

async function readDbGauges(sql: SQL): Promise<Snapshot[]> {
  const [[cache], runs, [deliveries]] = await Promise.all([
    sql`SELECT count(*)::int AS entries, coalesce(sum(bytes), 0)::bigint AS bytes FROM query_cache`,
    sql`SELECT status, count(*)::int AS n FROM report_runs
        WHERE status IN ('queued', 'running') GROUP BY status`,
    sql`SELECT count(*)::int AS n FROM deliveries WHERE status = 'pending'`,
  ]);
  const byStatus = new Map<string, number>(
    (runs as { status: string; n: number }[]).map((r) => [r.status, Number(r.n)]),
  );
  const shared = "Shared by every API instance; aggregate with max().";
  return [
    {
      name: "quackui_query_cache_entries",
      help: `Result-cache entries stored, including expired ones not yet purged. ${shared}`,
      type: "gauge",
      samples: [{ labels: {}, value: Number(cache?.entries ?? 0) }],
    },
    {
      name: "quackui_query_cache_bytes",
      help: `Bytes of results in the result cache, including expired ones not yet purged. ${shared}`,
      type: "gauge",
      samples: [{ labels: {}, value: Number(cache?.bytes ?? 0) }],
    },
    {
      name: "quackui_report_runs_active",
      help: `Report runs queued or running. ${shared}`,
      type: "gauge",
      samples: ["queued", "running"].map((status) => ({
        labels: { status },
        value: byStatus.get(status) ?? 0,
      })),
    },
    {
      name: "quackui_deliveries_pending",
      help: `Deliveries not yet finished. ${shared}`,
      type: "gauge",
      samples: [{ labels: {}, value: Number(deliveries?.n ?? 0) }],
    },
  ];
}

/**
 * Database-backed gauges, single-flight and reused for DB_GAUGE_TTL_MS, so a stalled database can
 * never hold more than one pool connection for metrics. Null when the last read failed or is late.
 */
export async function dbGauges(sql: SQL, now = Date.now()): Promise<Snapshot[] | null> {
  let state = dbStates.get(sql);
  if (!state) {
    state = { at: 0, snapshots: null, pending: null };
    dbStates.set(sql, state);
  }
  const s = state;
  if (now - s.at < DB_GAUGE_TTL_MS) return s.snapshots;
  if (!s.pending) {
    s.pending = readDbGauges(sql)
      .then(
        (snapshots) => {
          s.snapshots = snapshots;
        },
        () => {
          s.snapshots = null;
        },
      )
      .finally(() => {
        s.at = Date.now();
        s.pending = null;
      });
  }
  const pending = s.pending;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = await Promise.race([
    pending.then(() => false),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), DB_GAUGE_TIMEOUT_MS);
    }),
  ]);
  clearTimeout(timer);
  return late ? null : s.snapshots;
}

const digest = (v: string) => createHash("sha256").update(v).digest();

/** Constant-time check of `Authorization: Bearer <token>`; the scheme is case-insensitive. */
export function bearerMatches(header: string | null, token: string): boolean {
  const m = /^bearer\s+(.+)$/i.exec(header?.trim() ?? "");
  return timingSafeEqual(digest(m?.[1]?.trim() ?? ""), digest(token)) && !!m;
}

export function metricsRoutes(handler: Handler) {
  return {
    "/metrics": {
      GET: handler({ access: "public" }, async (ctx) => {
        // Turned off: answer like any path the API doesn't serve.
        if (ctx.deps.config.metrics.enabled === false) throw errors.notFound();
        const token = ctx.deps.config.metrics.token;
        if (token !== null && !bearerMatches(ctx.req.headers.get("authorization"), token))
          throw errors.unauthorized("Metrics need the metrics bearer token");
        const db = await dbGauges(ctx.deps.sql);
        const up: Snapshot = {
          name: "quackui_metrics_database_up",
          help: "1 when the database-backed gauges were read, 0 when the database did not answer.",
          type: "gauge",
          samples: [{ labels: {}, value: db ? 1 : 0 }],
        };
        return new Response(renderMetrics([up, ...(db ?? [])]), {
          headers: { "content-type": METRICS_CONTENT_TYPE, "cache-control": "no-store" },
        });
      }),
    },
  };
}
