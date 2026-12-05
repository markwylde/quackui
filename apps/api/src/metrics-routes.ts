import { createHash, timingSafeEqual } from "node:crypto";
import type { SQL } from "bun";
import { errors, type Handler } from "./http.ts";
import { httpRequests, METRICS_CONTENT_TYPE, renderMetrics, type Snapshot } from "./metrics.ts";

/** How long database-backed gauges are reused, and how long a read may take (design D4). */
export const DB_GAUGE_TTL_MS = 10_000;
export const DB_GAUGE_TIMEOUT_MS = 2_000;
/** A read still pending after this long is given up on, so one hung read can't stop them all. */
export const DB_GAUGE_ABANDON_MS = 60_000;

type DbState = {
  at: number;
  snapshots: Snapshot[] | null;
  pending: { promise: Promise<void>; since: number; id: number } | null;
};
const dbStates = new WeakMap<SQL, DbState>();
let reads = 0;

type DbRow = {
  entries: number;
  bytes: number | string;
  queued: number;
  running: number;
  pending: number;
};

/** One statement on one connection, stopped by Postgres if it runs past the scrape timeout. */
async function readDbGauges(sql: SQL): Promise<Snapshot[]> {
  const row = await sql.begin(async (tx) => {
    await tx`SELECT set_config('statement_timeout', ${String(DB_GAUGE_TIMEOUT_MS)}, true)`;
    const [r]: DbRow[] = await tx`
      SELECT
        (SELECT count(*)::int FROM query_cache) AS entries,
        (SELECT coalesce(sum(bytes), 0)::bigint FROM query_cache) AS bytes,
        (SELECT count(*)::int FROM report_runs WHERE status = 'queued') AS queued,
        (SELECT count(*)::int FROM report_runs WHERE status = 'running') AS running,
        (SELECT count(*)::int FROM deliveries WHERE status = 'pending') AS pending`;
    return r;
  });
  const shared = "Shared by every API instance; aggregate with max().";
  return [
    {
      name: "quackui_query_cache_entries",
      help: `Result-cache entries stored, including expired ones not yet purged. ${shared}`,
      type: "gauge",
      samples: [{ labels: {}, value: Number(row?.entries ?? 0) }],
    },
    {
      name: "quackui_query_cache_bytes",
      help: `Bytes of results in the result cache, including expired ones not yet purged. ${shared}`,
      type: "gauge",
      samples: [{ labels: {}, value: Number(row?.bytes ?? 0) }],
    },
    {
      name: "quackui_report_runs_active",
      help: `Report runs queued or running. ${shared}`,
      type: "gauge",
      samples: [
        { labels: { status: "queued" }, value: Number(row?.queued ?? 0) },
        { labels: { status: "running" }, value: Number(row?.running ?? 0) },
      ],
    },
    {
      name: "quackui_deliveries_pending",
      help: `Deliveries not yet finished. ${shared}`,
      type: "gauge",
      samples: [{ labels: {}, value: Number(row?.pending ?? 0) }],
    },
  ];
}

/**
 * Database-backed gauges, single-flight and reused for DB_GAUGE_TTL_MS, so a stalled database
 * holds at most one pool connection for metrics (a read hung for DB_GAUGE_ABANDON_MS is replaced).
 * Null when the last read failed or is late.
 */
export async function dbGauges(sql: SQL, now = Date.now()): Promise<Snapshot[] | null> {
  let state = dbStates.get(sql);
  if (!state) {
    state = { at: 0, snapshots: null, pending: null };
    dbStates.set(sql, state);
  }
  const s = state;
  if (now - s.at < DB_GAUGE_TTL_MS) return s.snapshots;
  if (s.pending && now - s.pending.since >= DB_GAUGE_ABANDON_MS) s.pending = null;
  if (!s.pending) {
    const id = ++reads;
    const settle = (snapshots: Snapshot[] | null) => {
      // An abandoned read that settles late changes nothing.
      if (s.pending?.id !== id) return;
      s.snapshots = snapshots;
      s.at = Date.now();
      s.pending = null;
    };
    s.pending = {
      id,
      since: now,
      promise: readDbGauges(sql).then(settle, () => settle(null)),
    };
  }
  const pending = s.pending.promise;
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
        if (ctx.deps.config.metrics.enabled === false) {
          httpRequests.inc({ method: "GET", route: "unmatched", status: "404" });
          throw errors.notFound();
        }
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
