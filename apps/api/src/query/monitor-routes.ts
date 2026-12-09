import {
  ACTIVE_QUERY_LIMIT,
  FAILING_QUERY_STATUSES,
  QUERY_LIST_LIMIT,
  QUERY_WINDOW_HOURS,
  type QueryRanking,
  type QueryRankingResponse,
  type QueryRecord,
  type QueryRecordsResponse,
  type QueryStatusResponse,
  type QueryWindow,
  QueryWindowQuerySchema,
} from "@quackui/shared";
import type { SQL } from "bun";
import { type Ctx, errors, type Handler, HttpError } from "../http.ts";
import { UUID_RE } from "../sources/repo.ts";

/** Records are deleted this many days after they ended. */
export const QUERY_LOG_KEEP_DAYS = 30;
/** Seconds past the query timeout after which a query still recorded as active counts as lost. */
export const LOST_AFTER_EXTRA_S = 60;
/** How long a cancel waits for a local query's row to be written. */
const INSERT_WAIT_MS = 3000;

const iso = (d: Date | string | null): string | null =>
  d === null ? null : new Date(d).toISOString();
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

function windowOf(ctx: Ctx): QueryWindow {
  // Only the window matters; other parameters (a cache-buster, say) are ignored.
  const w = new URL(ctx.req.url).searchParams.get("window");
  const parsed = QueryWindowQuerySchema.safeParse(w ? { window: w } : {});
  if (!parsed.success) throw errors.badRequest("Bad query window", parsed.error.issues);
  return parsed.data.window;
}

/** Seconds after which an active record can't be live any more (D7, D8). */
const lostAfterSeconds = (ctx: Ctx) =>
  Math.ceil(ctx.deps.queries.config.timeoutMs / 1000) + LOST_AFTER_EXTRA_S;

type Row = {
  id: string;
  model_id: string;
  model_name: string;
  report_id: string | null;
  report_name: string | null;
  origin: QueryRecord["origin"];
  status: QueryRecord["status"];
  queued_at: Date;
  started_at: Date | null;
  ended_at: Date | null;
  wait_ms: number | null;
  duration_ms: number | null;
  row_count: number | null;
  error_code: string | null;
  error: string | null;
  sql: string;
  cancel_requested_at: Date | null;
};

const record = (r: Row): QueryRecord => ({
  id: r.id,
  modelId: r.model_id,
  modelName: r.model_name,
  reportId: r.report_id,
  reportName: r.report_name,
  origin: r.origin,
  status: r.status,
  queuedAt: iso(r.queued_at) as string,
  startedAt: iso(r.started_at),
  endedAt: iso(r.ended_at),
  waitMs: num(r.wait_ms),
  durationMs: num(r.duration_ms),
  rowCount: num(r.row_count),
  errorCode: r.error_code,
  error: r.error,
  sql: r.sql,
  cancelRequested: r.cancel_requested_at !== null && r.ended_at === null,
});

/** Columns of a record with names joined now (records keep ids only). */
const columns = (sql: SQL) => sql`
  q.id, q.model_id, m.name::text AS model_name, q.report_id, r.name::text AS report_name,
  q.origin, q.status, q.queued_at, q.started_at, q.ended_at, q.row_count, q.error_code, q.error,
  q.sql, q.cancel_requested_at`;

export async function activeQueries(sql: SQL, lostAfterS: number): Promise<QueryRecordsResponse> {
  // Times so far come from the database's clock, like queued_at.
  const rows: Row[] = await sql`
    SELECT ${columns(sql)},
      COALESCE(q.wait_ms, GREATEST(0, extract(epoch FROM now() - q.queued_at) * 1000)::int) AS wait_ms,
      GREATEST(0, extract(epoch FROM now() - q.queued_at) * 1000)::int AS duration_ms
    FROM query_log q
    JOIN models m ON m.id = q.model_id
    LEFT JOIN reports r ON r.id = q.report_id
    WHERE q.ended_at IS NULL AND q.queued_at > now() - make_interval(secs => ${lostAfterS})
    ORDER BY q.queued_at, q.id
    LIMIT ${ACTIVE_QUERY_LIMIT}`;
  return { queries: rows.map(record) };
}

const since = (window: QueryWindow) => `${QUERY_WINDOW_HOURS[window]} hours`;

export async function slowestQueries(sql: SQL, window: QueryWindow): Promise<QueryRecordsResponse> {
  const rows: Row[] = await sql`
    SELECT ${columns(sql)}, q.wait_ms, q.duration_ms
    FROM query_log q
    JOIN models m ON m.id = q.model_id
    LEFT JOIN reports r ON r.id = q.report_id
    WHERE q.ended_at > now() - ${since(window)}::interval AND q.duration_ms IS NOT NULL
    ORDER BY q.duration_ms DESC, q.ended_at DESC
    LIMIT ${QUERY_LIST_LIMIT}`;
  return { window, queries: rows.map(record) };
}

export async function failingQueries(sql: SQL, window: QueryWindow): Promise<QueryRecordsResponse> {
  const rows: Row[] = await sql`
    SELECT ${columns(sql)}, q.wait_ms, q.duration_ms
    FROM query_log q
    JOIN models m ON m.id = q.model_id
    LEFT JOIN reports r ON r.id = q.report_id
    WHERE q.ended_at > now() - ${since(window)}::interval
      AND q.status IN ${sql([...FAILING_QUERY_STATUSES])}
    ORDER BY q.ended_at DESC, q.id DESC
    LIMIT ${QUERY_LIST_LIMIT}`;
  return { window, queries: rows.map(record) };
}

type RankRow = {
  id: string | null;
  name: string | null;
  model_id: string | null;
  model_name: string | null;
  queries: number;
  total_ms: string | number;
  avg_ms: string | number | null;
  max_ms: number | null;
  failures: number;
  last_ran_at: Date | null;
};

const ranking = (r: RankRow): QueryRanking => ({
  id: r.id,
  name: r.name,
  modelId: r.model_id,
  modelName: r.model_name,
  queries: Number(r.queries),
  totalMs: Number(r.total_ms),
  avgMs: r.avg_ms === null ? null : Math.round(Number(r.avg_ms)),
  maxMs: num(r.max_ms),
  failures: Number(r.failures),
  lastRanAt: iso(r.last_ran_at),
});

/** Aggregates over one grouping column; each is summed once per record, so nothing fans out. */
const aggregates = (sql: SQL) => sql`
  count(*)::int AS queries,
  COALESCE(sum(q.duration_ms), 0)::bigint AS total_ms,
  avg(q.duration_ms) AS avg_ms,
  max(q.duration_ms) AS max_ms,
  (count(*) FILTER (WHERE q.status IN ${sql([...FAILING_QUERY_STATUSES])}))::int AS failures,
  max(q.ended_at) AS last_ran_at`;

export async function reportRanking(sql: SQL, window: QueryWindow): Promise<QueryRankingResponse> {
  const rows: RankRow[] = await sql`
    WITH g AS (
      SELECT q.report_id, ${aggregates(sql)}
      FROM query_log q
      WHERE q.ended_at > now() - ${since(window)}::interval
      GROUP BY q.report_id)
    SELECT g.report_id AS id, r.name::text AS name, r.model_id, m.name::text AS model_name,
      g.queries, g.total_ms, g.avg_ms, g.max_ms, g.failures, g.last_ran_at
    FROM g
    LEFT JOIN reports r ON r.id = g.report_id
    LEFT JOIN models m ON m.id = r.model_id
    ORDER BY g.total_ms DESC, g.failures DESC, name NULLS LAST`;
  return { window, rows: rows.map(ranking) };
}

export async function modelRanking(sql: SQL, window: QueryWindow): Promise<QueryRankingResponse> {
  const rows: RankRow[] = await sql`
    WITH g AS (
      SELECT q.model_id, ${aggregates(sql)}
      FROM query_log q
      WHERE q.ended_at > now() - ${since(window)}::interval
      GROUP BY q.model_id)
    SELECT g.model_id AS id, m.name::text AS name, NULL::uuid AS model_id, NULL::text AS model_name,
      g.queries, g.total_ms, g.avg_ms, g.max_ms, g.failures, g.last_ran_at
    FROM g
    JOIN models m ON m.id = g.model_id
    ORDER BY g.total_ms DESC, g.failures DESC, name`;
  return { window, rows: rows.map(ranking) };
}

async function status(ctx: Ctx): Promise<QueryStatusResponse> {
  const { sql, queries, runs } = ctx.deps;
  const config = queries.config;
  const [active]: { waiting: number; running: number }[] = await sql`
    SELECT (count(*) FILTER (WHERE status = 'waiting'))::int AS waiting,
      (count(*) FILTER (WHERE status = 'running'))::int AS running
    FROM query_log
    WHERE ended_at IS NULL AND queued_at > now() - make_interval(secs => ${lostAfterSeconds(ctx)})`;
  const [r]: { queued: number; running: number }[] = await sql`
    SELECT (count(*) FILTER (WHERE status = 'queued'))::int AS queued,
      (count(*) FILTER (WHERE status = 'running'))::int AS running
    FROM report_runs WHERE status IN ('queued', 'running')`;
  const [c]: { entries: number; bytes: string; hits: string; expired: number }[] = await sql`
    SELECT count(*)::int AS entries, COALESCE(sum(bytes), 0)::bigint AS bytes,
      COALESCE(sum(hits) FILTER (WHERE expires_at > now()), 0)::bigint AS hits,
      (count(*) FILTER (WHERE expires_at <= now()))::int AS expired
    FROM query_cache`;
  return {
    slots: {
      limit: config.concurrency,
      running: queries.limiter.running,
      waitingLimit: config.queue,
      waiting: queries.limiter.queued,
    },
    active: { waiting: active?.waiting ?? 0, running: active?.running ?? 0 },
    runs: {
      queued: r?.queued ?? 0,
      running: r?.running ?? 0,
      concurrencyPerInstance: runs.config.concurrency,
    },
    cache: {
      enabled: config.cacheTtlMs > 0,
      ttlSeconds: config.cacheTtlMs / 1000,
      entries: c?.entries ?? 0,
      bytes: Number(c?.bytes ?? 0),
      capBytes: config.cacheTotalBytes,
      hits: Number(c?.hits ?? 0),
      expired: c?.expired ?? 0,
    },
  };
}

/**
 * Asks for a query to stop (D6). The request and its audit entry commit together; then the query
 * is stopped here, or by the instance running it on its next poll.
 */
async function cancel(ctx: Ctx): Promise<void> {
  const raw = ctx.params.id ?? "";
  if (!UUID_RE.test(raw)) throw errors.notFound("Query not found");
  const id = raw.toLowerCase();
  const { sql, queries } = ctx.deps;
  // Writes for a query on this instance may still be on their way: one started just now may have
  // no row yet, and one that just ended may not have its ending written.
  await Promise.race([queries.recorder.settled(id), Bun.sleep(INSERT_WAIT_MS)]);
  await sql.begin(async (tx) => {
    const [q]: {
      model_id: string;
      model_name: string;
      report_id: string | null;
      report_name: string | null;
      origin: string;
      status: string;
      ended_at: Date | null;
      cancel_requested_at: Date | null;
      ran_ms: number;
    }[] = await tx`
      SELECT q.model_id, m.name::text AS model_name, q.report_id, r.name::text AS report_name,
        q.origin, q.status, q.ended_at, q.cancel_requested_at,
        GREATEST(0, extract(epoch FROM now() - q.queued_at) * 1000)::int AS ran_ms
      FROM query_log q
      JOIN models m ON m.id = q.model_id
      LEFT JOIN reports r ON r.id = q.report_id
      WHERE q.id = ${id}
      FOR UPDATE OF q`;
    if (!q) throw errors.notFound("Query not found");
    if (q.ended_at) throw new HttpError(409, "query_finished", "The query already finished");
    // Already asked: nothing changes and nothing more is recorded.
    if (q.cancel_requested_at) return;
    await tx`UPDATE query_log SET cancel_requested_at = now() WHERE id = ${id}`;
    await ctx.audit(tx, {
      action: "query.cancel",
      target: {
        type: "query",
        id,
        name: q.report_name ? `${q.model_name} / ${q.report_name}` : q.model_name,
      },
      details: {
        modelId: q.model_id,
        reportId: q.report_id,
        origin: q.origin,
        status: q.status,
        ranMs: q.ran_ms,
      },
    });
  });
  // Here: stop it now (again, if repeated; harmless once it has gone). Elsewhere: its poll does.
  queries.cancelLocal(id);
}

export function queryMonitorRoutes(handler: Handler) {
  return {
    "/api/queries/status": {
      GET: handler({ access: "admin" }, (ctx) => status(ctx)),
    },
    "/api/queries/active": {
      GET: handler({ access: "admin" }, (ctx) =>
        activeQueries(ctx.deps.sql, lostAfterSeconds(ctx)),
      ),
    },
    "/api/queries/slowest": {
      GET: handler({ access: "admin" }, (ctx) => slowestQueries(ctx.deps.sql, windowOf(ctx))),
    },
    "/api/queries/failing": {
      GET: handler({ access: "admin" }, (ctx) => failingQueries(ctx.deps.sql, windowOf(ctx))),
    },
    "/api/queries/reports": {
      GET: handler({ access: "admin" }, (ctx) => reportRanking(ctx.deps.sql, windowOf(ctx))),
    },
    "/api/queries/models": {
      GET: handler({ access: "admin" }, (ctx) => modelRanking(ctx.deps.sql, windowOf(ctx))),
    },
    "/api/queries/:id/cancel": {
      POST: handler({ access: "admin" }, (ctx) => cancel(ctx)),
    },
  };
}

/** Ends records left active by an instance that stopped (D8); returns how many. */
export async function sweepLostQueries(sql: SQL, timeoutMs: number): Promise<number> {
  const after = Math.ceil(timeoutMs / 1000) + LOST_AFTER_EXTRA_S;
  const rows = await sql`
    UPDATE query_log SET status = 'lost', ended_at = now()
    WHERE ended_at IS NULL AND queued_at <= now() - make_interval(secs => ${after})
    RETURNING 1`;
  return rows.length;
}

/** Deletes records that ended more than 30 days ago; returns how many. */
export async function purgeQueryLog(sql: SQL): Promise<number> {
  const rows = await sql`
    DELETE FROM query_log
    WHERE ended_at < now() - make_interval(days => ${QUERY_LOG_KEEP_DAYS}) RETURNING 1`;
  return rows.length;
}
