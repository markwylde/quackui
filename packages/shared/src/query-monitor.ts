import { z } from "zod";

/** Query monitoring for admins: File › Queries (admin-slow-queries). */

export const QUERY_WINDOWS = ["24h", "7d", "30d"] as const;
export type QueryWindow = (typeof QUERY_WINDOWS)[number];
export const DEFAULT_QUERY_WINDOW: QueryWindow = "7d";
/** Each window's length in hours. */
export const QUERY_WINDOW_HOURS: Record<QueryWindow, number> = { "24h": 24, "7d": 168, "30d": 720 };

/** `?window=` of the list endpoints: one of the windows, 7 days when absent. */
export const QueryWindowQuerySchema = z.strictObject({
  window: z.enum(QUERY_WINDOWS).default(DEFAULT_QUERY_WINDOW),
});

export const QUERY_LISTS = ["active", "slowest", "failing", "reports", "models"] as const;
export type QueryList = (typeof QUERY_LISTS)[number];

export const QUERY_ORIGINS = ["app", "api", "run", "export", "share", "embed"] as const;
export type QueryOrigin = (typeof QUERY_ORIGINS)[number];

export const QUERY_STATUSES = [
  "waiting",
  "running",
  "ok",
  "failed",
  "timeout",
  "cancelled",
  "admin_cancelled",
  "lost",
] as const;
export type QueryStatus = (typeof QUERY_STATUSES)[number];
/** Statuses a query is still active in. */
export const ACTIVE_QUERY_STATUSES = ["waiting", "running"] as const;
/** Statuses that count as failures in lists and rankings. */
export const FAILING_QUERY_STATUSES = ["failed", "timeout", "lost"] as const;

/** Most rows of the slowest and failing lists, and of the active list. */
export const QUERY_LIST_LIMIT = 200;
export const ACTIVE_QUERY_LIMIT = 500;
/** Bytes of SQL kept with a record. */
export const QUERY_SQL_MAX_BYTES = 8192;

export const QueryRecordSchema = z.object({
  id: z.string(),
  modelId: z.string(),
  modelName: z.string(),
  reportId: z.string().nullable(),
  reportName: z.string().nullable(),
  origin: z.enum(QUERY_ORIGINS),
  status: z.enum(QUERY_STATUSES),
  queuedAt: z.string(),
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  /** Time waited for a slot; for an active query, so far. */
  waitMs: z.number().int().nullable(),
  /** Total time from the start of waiting; for an active query, so far. Null for a lost query. */
  durationMs: z.number().int().nullable(),
  rowCount: z.number().int().nullable(),
  errorCode: z.string().nullable(),
  error: z.string().nullable(),
  sql: z.string(),
  /** An admin asked to cancel it and it hasn't stopped yet. */
  cancelRequested: z.boolean(),
});
export type QueryRecord = z.infer<typeof QueryRecordSchema>;

export const QueryRecordsResponseSchema = z.object({
  /** Absent for the active list. */
  window: z.enum(QUERY_WINDOWS).optional(),
  queries: z.array(QueryRecordSchema),
});
export type QueryRecordsResponse = z.infer<typeof QueryRecordsResponseSchema>;

export const QueryRankingSchema = z.object({
  /** Report or model id; null for the row of queries without a report. */
  id: z.string().nullable(),
  name: z.string().nullable(),
  /** For a report: its model. */
  modelId: z.string().nullable(),
  modelName: z.string().nullable(),
  queries: z.number().int(),
  totalMs: z.number(),
  avgMs: z.number().nullable(),
  maxMs: z.number().int().nullable(),
  failures: z.number().int(),
  lastRanAt: z.string().nullable(),
});
export type QueryRanking = z.infer<typeof QueryRankingSchema>;

export const QueryRankingResponseSchema = z.object({
  window: z.enum(QUERY_WINDOWS),
  rows: z.array(QueryRankingSchema),
});
export type QueryRankingResponse = z.infer<typeof QueryRankingResponseSchema>;

export const QueryStatusSchema = z.object({
  /** Query slots of the instance that answered. */
  slots: z.object({
    limit: z.number().int(),
    running: z.number().int(),
    waitingLimit: z.number().int(),
    waiting: z.number().int(),
  }),
  /** Queries recorded as active, across instances. */
  active: z.object({ waiting: z.number().int(), running: z.number().int() }),
  runs: z.object({
    queued: z.number().int(),
    running: z.number().int(),
    concurrencyPerInstance: z.number().int(),
  }),
  cache: z.object({
    enabled: z.boolean(),
    ttlSeconds: z.number(),
    entries: z.number().int(),
    bytes: z.number(),
    capBytes: z.number(),
    /** Hits of the entries now in the cache. */
    hits: z.number(),
    /** Entries past their TTL not yet purged. */
    expired: z.number().int(),
  }),
});
export type QueryStatusResponse = z.infer<typeof QueryStatusSchema>;
