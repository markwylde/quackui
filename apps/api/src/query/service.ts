import { realpath, stat } from "node:fs/promises";
import {
  isContained,
  isPostgresSource,
  type PostgresSourceFile,
  type PostgresTarget,
  type SourceCatalogs,
  type SourceFile,
  type SourceFormat,
  validate,
} from "@quackui/catalog";
import {
  type AggregateCandidate,
  type Compiled,
  compile,
  ENGINE_VERSION,
  type NormalisedSpec,
  visibleModel,
} from "@quackui/query";
import {
  type CsvDialect,
  CsvDialectSchema,
  type FilterValue,
  type ModelDefinition,
  type Problem,
  type QueryBatchOutcome,
  type QueryBatchRequest,
  type QueryOrigin,
  type QueryResult,
  type QuerySpec,
  type ResolvedPeriod,
  type ResultFold,
  type ResultValue,
  type SourceChange,
  type SqlPreview,
} from "@quackui/shared";
import type { SQL } from "bun";
import { type Actor, requireModel } from "../access/index.ts";
import { type RowAccess, rowAccessFor } from "../access/rows.ts";
import { AggregatesService } from "../aggregates/service.ts";
import type { QueryConfig } from "../config.ts";
import { HttpError } from "../http.ts";
import { log } from "../log.ts";
import {
  cacheEvictions,
  cacheRequests,
  cacheWrites,
  type QueryOutcome,
  queryDuration,
  queryExecutions,
  queryQueueWait,
  registerCollector,
} from "../metrics.ts";
import {
  catalogOf,
  csvDialectOf,
  formatOf,
  parseJson,
  type SourceWithCatalogRow,
} from "../sources/repo.ts";
import type { SourcesService } from "../sources/service.ts";
import { type QueryEnd, QueryRecorder } from "./recorder.ts";
import type { QueryJob, QueryReply } from "./worker.ts";

/** Where a query comes from and what it is for, for File › Queries (admin-slow-queries D4). */
export type QueryContext = { origin: QueryOrigin; reportId?: string; runId?: string };
const DEFAULT_CONTEXT: QueryContext = { origin: "app" };

/** How often an instance looks for admin cancels of its queries made on other instances. */
export const CANCEL_POLL_MS = 1000;

export const adminCancelled = () =>
  new HttpError(409, "query_cancelled", "An admin cancelled the query");

export const CANCEL_GRACE_MS = 2000;
/** With Postgres sources the server cancel needs a connection first (up to its connect timeout). */
const POSTGRES_CANCEL_GRACE_MS = 12_000;

/** Workers that had to be terminated because they ignored a cancel (each may leak threads). */
export const workerStats = { forcedTerminations: 0 };

type Binding = { alias: string; source_id: string; saved_fp: string };
export type Loaded = {
  modelId: string;
  version: number;
  /** The part of the definition the acting user may see. */
  definition: ModelDefinition;
  /** The whole definition: for compiling only. */
  full: ModelDefinition;
  /** Fields of `definition` whose values are masked for the acting user. */
  masked: ReadonlySet<string>;
  catalogs: SourceCatalogs;
  sources: {
    alias: string;
    row: SourceWithCatalogRow;
    path: string;
    roots: string[];
    format?: SourceFormat;
    /** CSV only: the validated dialect its catalog was read with. */
    dialect?: CsvDialect;
    /** Postgres only: the connection version it was loaded with (no file: path and roots empty). */
    postgres?: { version: number };
  }[];
  /** The acting user's row and column access, resolved once with the version so all parts agree (D8). */
  rows: RowAccess;
  /** Fresh aggregate builds queries on this load may read (pre-aggregated-tables D7). */
  aggregates?: AggregateChoice;
};

/** Fresh builds chosen against one source snapshot, and the file of each. */
export type AggregateChoice = {
  candidates: AggregateCandidate[];
  files: Map<string, string>;
  /** The source state (`sourceStates`) the candidates were judged fresh against. */
  state: string;
};

class Busy extends HttpError {
  constructor() {
    super(503, "busy", "Too many queries are running; try again in a few seconds");
  }
}

/** FIFO admission: `running` slots plus a bounded waiting line. */
export class Limiter {
  private active = 0;
  private waiting: { resolve: () => void; reject: (e: unknown) => void }[] = [];
  constructor(
    private readonly slots: number,
    private readonly queue: number,
  ) {}

  get running() {
    return this.active;
  }
  get queued() {
    return this.waiting.length;
  }

  /**
   * Wait for a slot; gives up with 504 after `waitMs` and with 499 when `signal` aborts. `onWait`
   * is called, synchronously, only when the caller joins the waiting line.
   */
  async acquire(
    signal?: AbortSignal,
    waitMs = Number.POSITIVE_INFINITY,
    onWait?: () => void,
  ): Promise<() => void> {
    if (signal?.aborted) throw new HttpError(499, "cancelled", "The request was cancelled");
    if (this.active < this.slots) {
      this.active++;
      return this.releaser();
    }
    if (this.waiting.length >= this.queue) throw new Busy();
    onWait?.();
    await new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const leave = (err: HttpError) => {
        const i = this.waiting.indexOf(entry);
        if (i < 0) return; // already handed a slot
        this.waiting.splice(i, 1);
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        reject(err);
      };
      const onAbort = () => leave(new HttpError(499, "cancelled", "The request was cancelled"));
      const entry = {
        resolve: () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          resolve();
        },
        reject,
      };
      this.waiting.push(entry);
      signal?.addEventListener("abort", onAbort, { once: true });
      if (Number.isFinite(waitMs))
        timer = setTimeout(
          () =>
            leave(new HttpError(504, "query_timeout", "The query waited too long for a free slot")),
          Math.max(0, waitMs),
        );
    });
    return this.releaser();
  }

  private releaser() {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const next = this.waiting.shift();
      if (next) next.resolve();
      else this.active--;
    };
  }
}

/** Stop a run's statements on its Postgres servers; DuckDB's interrupt doesn't reach them. */
function cancelOnServers(targets: PostgresSourceFile[]) {
  const w = new Worker(new URL("./pg-cancel-worker.ts", import.meta.url).href);
  const stop = setTimeout(() => w.terminate(), POSTGRES_CANCEL_GRACE_MS);
  w.onmessage = () => {
    clearTimeout(stop);
    w.terminate();
  };
  w.onerror = () => {
    clearTimeout(stop);
    w.terminate();
  };
  w.postMessage(targets);
}

/** Run one job in a Worker: cancel on timeout/abort, terminate only if it won't stop. */
export function runQueryWorker(
  job: QueryJob,
  opts: { timeoutMs: number; signal?: AbortSignal },
): Promise<QueryReply | { ok: false; code: "timeout" | "aborted"; error: string }> {
  if (opts.signal?.aborted)
    return Promise.resolve({ ok: false, code: "aborted", error: "aborted" });
  // Tag this run's Postgres sessions so a cancel can stop them on the server too.
  const session = Bun.randomUUIDv7().replaceAll("-", "");
  const postgres = job.attachments.filter(isPostgresSource).map((a) => ({ ...a, session }));
  if (postgres.length)
    job = {
      ...job,
      attachments: job.attachments.map((a) => (isPostgresSource(a) ? { ...a, session } : a)),
    };
  return new Promise((resolve) => {
    const worker = new Worker(new URL("./worker.ts", import.meta.url).href);
    let settled = false;
    let reason: "timeout" | "aborted" | null = null;
    let grace: Timer | undefined;
    const finish = (
      reply: QueryReply | { ok: false; code: "timeout" | "aborted"; error: string },
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      opts.signal?.removeEventListener("abort", onAbort);
      resolve(reply);
    };
    const cancel = (why: "timeout" | "aborted") => {
      if (reason) return;
      reason = why;
      worker.postMessage("cancel");
      if (postgres.length) cancelOnServers(postgres);
      grace = setTimeout(
        () => {
          workerStats.forcedTerminations++;
          log.error("query worker did not stop after cancel; terminated (restart the API soon)");
          worker.terminate();
          finish({ ok: false, code: why, error: why });
        },
        CANCEL_GRACE_MS + (postgres.length ? POSTGRES_CANCEL_GRACE_MS : 0),
      );
    };
    const onAbort = () => cancel("aborted");
    const timer = setTimeout(() => cancel("timeout"), opts.timeoutMs);
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    worker.onmessage = (ev: MessageEvent) => {
      const reply = ev.data as QueryReply;
      worker.terminate();
      finish(reason && !reply.ok ? { ok: false, code: reason, error: reason } : reply);
    };
    worker.onerror = (ev) => {
      worker.terminate();
      // A crash's text could quote a Postgres connection string: report only that it failed.
      const pg = job.attachments.some((a) => a.kind === "postgres");
      finish({
        ok: false,
        code: "failed",
        error: pg ? "The query worker stopped unexpectedly" : ev.message,
      });
    };
    worker.postMessage(job);
  });
}

const sha256 = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");

async function sourceIdentity(path: string, roots: string[]) {
  const canonical = await realpath(path);
  if (!isContained(canonical, roots)) {
    throw new HttpError(409, "source_not_ready", "A source file is outside the allowed folders");
  }
  const file = await stat(canonical, { bigint: true });
  return [
    canonical,
    ...[file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].map(String),
  ] as const;
}

/** Where DuckDB keeps the WAL of a file, given its real path: it inserts the suffix before a `?`. */
const walPath = (real: string) => real.replace(/\?|$/, (end) => `.wal${end}`);

/** A committed change can be in the WAL alone. DuckDB looks for it beside the source's real path. */
async function walState(
  path: string,
): Promise<[size: number | string | null, mtime: number | null]> {
  const real = await realpath(path).catch(() => null);
  // Neither an unresolved source nor an unreadable WAL may match a result cached without a WAL.
  if (real === null) return ["unresolved", null];
  try {
    const wal = await stat(walPath(real));
    return [wal.size, wal.mtimeMs];
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return [code === "ENOENT" ? null : (code ?? "unknown"), null];
  }
}

/**
 * Each source's state, in `loaded.sources` order: a file's identity and its WAL's, or a Postgres
 * source's connection version. Throws when a file can't be read.
 */
export async function sourceStates(sql: SQL, loaded: Loaded): Promise<unknown[]> {
  return Promise.all(
    loaded.sources.map(async ({ path, roots, postgres, row }) => {
      // A Postgres source's data may change freely; an edit of its connection may not.
      if (postgres) {
        const [c] = await sql`SELECT version FROM postgres_connections WHERE source_id = ${row.id}`;
        return ["postgres", row.id, c ? Number(c.version) : null];
      }
      const main = await sourceIdentity(path, roots);
      const wal = await sourceIdentity(walPath(main[0]), roots).catch((error) => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      });
      return [main, wal];
    }),
  );
}

async function batchSourceState(sql: SQL, loaded: Loaded): Promise<string> {
  return JSON.stringify(await sourceStates(sql, loaded));
}

/**
 * Aggregate freshness entries by alias (pre-aggregated-tables D7): the source state, plus the
 * schema fingerprint and, for CSV, when it was last read (so new read settings count).
 */
export function snapshotOf(loaded: Loaded, states: unknown[]): Record<string, string> {
  return Object.fromEntries(
    loaded.sources.map((s, i) => [
      s.alias,
      JSON.stringify([
        states[i] ?? null,
        s.row.fingerprint,
        s.format === "csv" ? new Date(s.row.introspected_at ?? 0).toISOString() : null,
      ]),
    ]),
  );
}

const BLOCK_ERRORS = new Set([
  "invalid_query",
  "query_too_large",
  "query_out_of_memory",
  "row_security_unreachable",
  "row_security_invalid",
  "column_masked",
]);

/** Errors that fail only their own query of a batch; any other aborts the whole batch. */
function blockQueryError(error: unknown, engineFailures = false): QueryBatchOutcome | undefined {
  if (
    error instanceof HttpError &&
    (BLOCK_ERRORS.has(error.code) || (engineFailures && error.code === "query_failed"))
  ) {
    return {
      error: {
        code: error.code as "invalid_query",
        message: error.message,
        details: error.details,
      },
    };
  }
}

/** Stop waiting on metadata reads when the batch has already been cancelled. */
async function untilAborted<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  const { promise, reject } = Promise.withResolvers<never>();
  const abort = () => reject(signal.reason);
  if (signal.aborted) abort();
  else signal.addEventListener("abort", abort, { once: true });
  try {
    return await Promise.race([operation, promise]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/**
 * The metrics outcome of a failed query execution, from its HttpError code. A query stopped
 * because a batch or run deadline aborted its signal (reason "timeout") is a timeout, not a cancel.
 */
export function queryOutcome(err: unknown, signal?: AbortSignal): QueryOutcome {
  const code = err instanceof HttpError ? err.code : null;
  // An admin's cancel wins over a deadline that passed while the query was stopping.
  if (code === "query_cancelled") return "cancelled";
  if (signal?.aborted && signal.reason === "timeout") return "timeout";
  switch (code) {
    case "busy":
      return "busy";
    case "query_timeout":
      return "timeout";
    case "cancelled":
      return "cancelled";
    case "query_too_large":
      return "too_large";
    case "query_out_of_memory":
      return "out_of_memory";
    case "source_not_ready":
      return "source_not_ready";
    default:
      return "error";
  }
}

export class QueryService {
  readonly limiter: Limiter;
  readonly recorder: QueryRecorder;
  readonly aggregates: AggregatesService;
  /** This instance's waiting and running queries, by record id, with their admin cancel. */
  private readonly active = new Map<string, AbortController>();
  private poller: ReturnType<typeof setInterval> | null = null;
  private polling = false;

  constructor(
    private readonly sql: SQL,
    readonly config: QueryConfig,
    private readonly sources: SourcesService,
  ) {
    this.limiter = new Limiter(config.concurrency, config.queue);
    this.recorder = new QueryRecorder(sql);
    this.aggregates = new AggregatesService(sql, config, this);
    const limiter = this.limiter;
    registerCollector("query-slots", () => [
      {
        name: "quackui_query_running",
        help: "DuckDB queries holding a query slot.",
        type: "gauge",
        samples: [{ labels: {}, value: limiter.running }],
      },
      {
        name: "quackui_query_waiting",
        help: "DuckDB queries waiting for a query slot.",
        type: "gauge",
        samples: [{ labels: {}, value: limiter.queued }],
      },
    ]);
  }

  /**
   * Load the current version and check it can run: 404, then 409s in the documented order. The
   * acting user's row filter is resolved here, against the same version.
   */
  async load(
    as: Actor,
    modelId: string,
    expectedVersion?: number,
    signal?: AbortSignal,
  ): Promise<Loaded> {
    const [m]: { current_version: number }[] = await this.sql`
      SELECT current_version FROM models WHERE id = ${modelId}`;
    signal?.throwIfAborted();
    if (!m) throw new HttpError(404, "not_found", "Model not found");
    const version = m.current_version;
    if (expectedVersion !== undefined && expectedVersion !== version) {
      throw new HttpError(409, "model_version_mismatch", "The report's model has changed", {
        currentVersion: version,
      });
    }
    const [v]: { definition: unknown }[] = await this.sql`
      SELECT definition FROM model_versions WHERE model_id = ${modelId} AND version = ${version}`;
    signal?.throwIfAborted();
    const bindings: Binding[] = await this.sql`
      SELECT alias, source_id, fingerprint AS saved_fp FROM model_version_sources
      WHERE model_id = ${modelId} AND version = ${version} ORDER BY alias`;
    signal?.throwIfAborted();
    const rows: SourceWithCatalogRow[] = await this.sql`
      SELECT s.*, c.catalog, c.stats, c.csv_dialect FROM sources s
      LEFT JOIN source_catalogs c ON c.source_id = s.id
      WHERE s.id IN ${this.sql(bindings.map((b) => b.source_id))}`;
    signal?.throwIfAborted();

    const notReady: { alias: string; sourceId: string; status: string }[] = [];
    const changes: SourceChange[] = [];
    const catalogs: SourceCatalogs = {};
    const sources: Loaded["sources"] = [];
    for (const b of bindings) {
      const row = rows.find((r) => r.id === b.source_id);
      const { catalog, stats } = row ? catalogOf(row) : { catalog: null, stats: null };
      const format = row ? (formatOf(row) ?? undefined) : undefined;
      // A CSV source is queried only with the dialect its catalog was read with (fail closed).
      const dialect =
        row && format === "csv" ? CsvDialectSchema.safeParse(csvDialectOf(row)) : undefined;
      if (row?.status === "ready" && dialect?.success === false) {
        // Unusable recorded dialect: read the file again rather than stay blocked until it changes.
        log.warn("CSV source has no usable recorded format; reading it again", { source: row.id });
        await this.sql`UPDATE sources SET status = 'pending', updated_at = now()
                       WHERE id = ${row.id} AND status = 'ready'`;
        void this.sources.requestScan().catch(() => {});
        notReady.push({ alias: b.alias, sourceId: b.source_id, status: "pending" });
        continue;
      }
      if (row?.status !== "ready" || !catalog) {
        notReady.push({ alias: b.alias, sourceId: b.source_id, status: row?.status ?? "missing" });
        continue;
      }
      if (row.fingerprint !== b.saved_fp)
        changes.push({ alias: b.alias, sourceId: b.source_id, reason: "schema_changed" });
      catalogs[b.alias] = { catalog, stats };
      if (row.location === "postgres") {
        const [c] = await this
          .sql`SELECT version FROM postgres_connections WHERE source_id = ${row.id}`;
        sources.push({
          alias: b.alias,
          row,
          path: "",
          roots: [],
          format: "postgres",
          postgres: { version: c ? Number(c.version) : 0 },
        });
        continue;
      }
      sources.push({
        alias: b.alias,
        row,
        path: this.sources.pathOf(row),
        roots: this.sources.rootsFor(row),
        ...(format ? { format } : {}),
        ...(dialect?.success ? { dialect: dialect.data } : {}),
      });
    }
    if (notReady.length)
      throw new HttpError(
        409,
        "source_not_ready",
        `Source ${notReady.map((s) => `"${s.alias}" is ${s.status}`).join(", ")}; it must be ready`,
        { sources: notReady },
      );
    if (changes.length)
      throw new HttpError(409, "model_needs_review", "The model needs review: a source changed", {
        changes,
      });
    const full = parseJson<ModelDefinition>(v?.definition) as ModelDefinition;
    const access = await rowAccessFor(this.sql, as, modelId, {
      definition: full,
      bindings: bindings.map((b) => ({ alias: b.alias, source_id: b.source_id })),
    });
    signal?.throwIfAborted();
    const { definition, masked } = visibleModel(full, access.columns);
    const check = (def: ModelDefinition) =>
      validate(def, catalogs).filter((p) => p.code !== "unreviewed");
    if (check(full).length)
      throw new HttpError(
        409,
        "model_needs_review",
        "The model needs review: it no longer matches its sources",
        // Problems of fields hidden from the caller aren't named.
        { changes: [], problems: check(definition) },
      );
    return { modelId, version, definition, full, masked, catalogs, sources, rows: access };
  }

  /**
   * Load for a report run: one version, one row access and one choice of aggregates for every
   * query of the run.
   */
  async loadPinned(as: Actor, modelId: string): Promise<Loaded> {
    return this.aggregates.choose(await this.load(as, modelId), { request: true });
  }

  /** `asOf` is the instant periods resolve from; internal callers only (runs). */
  compile(
    loaded: Loaded,
    spec: QuerySpec,
    asOf: Date = new Date(),
    /** Read base rows only, ignoring the load's aggregates. */
    plain = false,
  ): { compiled: Compiled; spec: NormalisedSpec; resolvedPeriods: ResolvedPeriod[] } {
    const out = compile(loaded.full, loaded.catalogs, spec, {
      maxRows: this.config.maxRows,
      asOf,
      rowFilter: loaded.rows.filter,
      columns: loaded.rows.columns,
      aggregates: plain ? [] : (loaded.aggregates?.candidates ?? []),
    });
    if ("problems" in out) throw invalidQuery(out.problems);
    if ("refusal" in out) throw new HttpError(403, out.refusal.code, out.refusal.message);
    return out;
  }

  /** Entry points take the acting user and check model use before loading or reading the cache. */
  async preview(actor: Actor, modelId: string, spec: QuerySpec): Promise<SqlPreview> {
    await requireModel(this.sql, actor, modelId);
    // Shows aggregate reads, but never requests builds.
    const loaded = await this.aggregates.choose(await this.load(actor, modelId), {
      request: false,
    });
    const { compiled, resolvedPeriods } = this.compile(loaded, spec);
    return {
      sql: compiled.shownSql,
      params: compiled.shownParams,
      modelVersion: loaded.version,
      ...periodsOf(resolvedPeriods),
      ...scopeOf(loaded),
    };
  }

  protected async fileState(loaded: Loaded) {
    return Promise.all(
      loaded.sources.map(async (s) => {
        // Postgres: no file to watch. Its connection version keys the entry; data changes are only
        // caught by the TTL (spec: Result cache).
        if (s.postgres) {
          // Read now, so a connection edited during the query changes the key and isn't cached.
          const [c] = await this.sql`
            SELECT version FROM postgres_connections WHERE source_id = ${s.row.id}`;
          return [s.alias, s.row.id, s.row.fingerprint, "postgres", c ? Number(c.version) : null];
        }
        // The WAL first: a checkpoint in between changes the main file, so it can't look like the
        // state before the commit.
        const wal = await walState(s.path);
        const st = await stat(s.path).catch(() => null);
        return [
          s.alias,
          s.row.id,
          s.row.fingerprint,
          st?.size ?? null,
          st?.mtimeMs ?? null,
          ...wal,
          // A CSV source re-read (for instance with new settings) may read the same file differently.
          s.format === "csv" ? new Date(s.row.introspected_at ?? 0).toISOString() : null,
        ];
      }),
    );
  }

  async run(
    actor: Actor,
    modelId: string,
    spec: QuerySpec,
    opts: {
      cache?: "use" | "refresh";
      signal?: AbortSignal;
      asOf?: Date;
      context?: QueryContext;
    } = {},
  ): Promise<QueryResult> {
    await requireModel(this.sql, actor, modelId);
    const loaded = await this.aggregates.choose(await this.load(actor, modelId), {
      request: true,
    });
    const { compiled, spec: normalised, resolvedPeriods } = this.compile(loaded, spec, opts.asOf);
    // Resolved dates and the row scope come from this request only, never from a cached entry.
    const withPeriods = (r: QueryResult): QueryResult => {
      const { resolvedPeriods: _, rowScope: __, ...rest } = r;
      return { ...rest, ...periodsOf(resolvedPeriods), ...scopeOf(loaded) };
    };
    const files = await this.fileState(loaded);
    const key = sha256(
      JSON.stringify([
        ENGINE_VERSION,
        modelId,
        loaded.version,
        normalised,
        normalised.limit,
        loaded.rows.filter,
        loaded.rows.columns,
        [...files].sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      ]),
    );
    const caching = this.config.cacheTtlMs > 0;
    if (caching && opts.cache !== "refresh") {
      const [hit]: { result: unknown }[] = await this.sql`
        UPDATE query_cache SET hits = hits + 1
        WHERE key = ${key} AND expires_at > now() RETURNING result`;
      cacheRequests.inc({ result: hit ? "hit" : "miss" });
      if (hit)
        return withPeriods({
          ...(parseJson<QueryResult>(hit.result) as QueryResult),
          cached: true,
        });
    }

    const result = await this.execute(
      loaded,
      compiled,
      opts.signal,
      opts.context,
      () => this.compile(loaded, spec, opts.asOf, true).compiled,
    );

    if (caching) {
      const after = await this.fileState(loaded);
      const text = JSON.stringify(result);
      const bytes = Buffer.byteLength(text);
      // Aggregates were chosen before `files` was read: their data must still be the sources'.
      const fresh = !result.aggregates?.length || (await this.aggregates.stillFresh(loaded));
      if (!fresh)
        log.info("query result not cached: a source changed after aggregates were chosen", {
          modelId,
        });
      else if (JSON.stringify(after) !== JSON.stringify(files))
        log.info("query result not cached: a source file changed while it ran", { modelId });
      else if (bytes <= this.config.cacheMaxBytes)
        await this.sql`
          INSERT INTO query_cache (key, model_id, model_version, result, bytes, expires_at)
          VALUES (${key}, ${modelId}, ${loaded.version}, ${text}::jsonb, ${bytes},
                  now() + ${`${this.config.cacheTtlMs} milliseconds`}::interval)
          ON CONFLICT (key) DO UPDATE SET result = EXCLUDED.result, bytes = EXCLUDED.bytes,
            created_at = now(), expires_at = EXCLUDED.expires_at`.then(() => cacheWrites.inc({}));
    }
    return withPeriods(result);
  }

  /** Stage the complete JSON body so partial outcomes are never sent to the caller. */
  async runBatch(
    actor: Actor,
    modelId: string,
    request: QueryBatchRequest,
    client?: AbortSignal,
    asOf: Date = new Date(),
    context?: QueryContext,
  ): Promise<string> {
    return (await this.runBatchCounted(actor, modelId, request, client, asOf, context)).text;
  }

  /** As runBatch, also saying how many of its queries have a result (for usage counts). */
  async runBatchCounted(
    actor: Actor,
    modelId: string,
    request: QueryBatchRequest,
    client?: AbortSignal,
    asOf: Date = new Date(),
    context?: QueryContext,
  ): Promise<{ text: string; results: number }> {
    await requireModel(this.sql, actor, modelId);
    const { parts, completedAt, results } = await this.batch(
      (signal) => this.load(actor, modelId, request.expectedModelVersion, signal),
      () => request.specs,
      { client, asOf, ...(context ? { context } : {}) },
    );
    return {
      text: `{"outcomes":[${parts.join(",")}],"completedAt":${JSON.stringify(completedAt)}}`,
      results,
    };
  }

  /**
   * One pinned model version, one row access and one source state for every query, never the
   * result cache (design D4 of export-report-data). `plan` turns the loaded version into specs.
   */
  async pinnedBatch(
    actor: Actor,
    modelId: string,
    plan: (loaded: Loaded) => QuerySpec[],
    opts: { client?: AbortSignal; asOf?: Date; timeoutMs?: number; context?: QueryContext } = {},
  ): Promise<{ loaded: Loaded; outcomes: QueryBatchOutcome[]; completedAt: string }> {
    await requireModel(this.sql, actor, modelId);
    const out = await this.batch((signal) => this.load(actor, modelId, undefined, signal), plan, {
      ...opts,
      keepOutcomes: true,
    });
    return { loaded: out.loaded, outcomes: out.outcomes, completedAt: out.completedAt };
  }

  private async batch(
    load: (signal: AbortSignal) => Promise<Loaded>,
    plan: (loaded: Loaded) => QuerySpec[],
    opts: {
      client?: AbortSignal;
      asOf?: Date;
      timeoutMs?: number;
      keepOutcomes?: boolean;
      context?: QueryContext;
    },
  ): Promise<{
    loaded: Loaded;
    parts: string[];
    outcomes: QueryBatchOutcome[];
    completedAt: string;
    /** How many queries have a result. */
    results: number;
  }> {
    const { client } = opts;
    // One instant for every query of the batch, so periods agree across blocks.
    const asOf = opts.asOf ?? new Date();
    const timeoutMs = opts.timeoutMs ?? this.config.batchTimeoutMs;
    const started = performance.now();
    const deadline = new AbortController();
    // The reason tells a deadline from a cancel, for metrics.
    const timer = setTimeout(() => deadline.abort("timeout"), timeoutMs);
    const signal = client ? AbortSignal.any([client, deadline.signal]) : deadline.signal;
    const checkDeadline = () => {
      if (client?.aborted) throw new HttpError(499, "cancelled", "The request was cancelled");
      if (deadline.signal.aborted || performance.now() - started >= timeoutMs) {
        throw new HttpError(504, "query_timeout", "The report refresh timed out");
      }
    };
    try {
      checkDeadline();
      const pinned = await untilAborted(load(signal), signal);
      checkDeadline();
      const specs = plan(pinned);
      const states = await untilAborted(sourceStates(this.sql, pinned), signal).catch(() => {
        throw new HttpError(409, "source_not_ready", "A connected source file can't be read");
      });
      const baseline = JSON.stringify(states);
      // Aggregates are chosen against the very state the stability checks hold the batch to.
      const loaded = await untilAborted(
        this.aggregates.choose(pinned, { request: true, states }),
        signal,
      );
      checkDeadline();
      const assertStable = async () => {
        checkDeadline();
        const state = await untilAborted(batchSourceState(this.sql, loaded), signal).catch(
          () => undefined,
        );
        checkDeadline();
        if (state !== baseline) {
          throw new HttpError(409, "source_changed", "A connected source changed during refresh");
        }
      };
      const queries = specs.map((spec) => {
        checkDeadline();
        try {
          return this.prepare(loaded, spec, asOf, opts.context);
        } catch (error) {
          const outcome = blockQueryError(error);
          if (!outcome) throw error;
          return outcome;
        }
      });
      const parts: string[] = [];
      const outcomes: QueryBatchOutcome[] = [];
      const sizes: { index: number; bytes: number }[] = [];
      const limitBytes = this.config.batchMaxResultBytes;
      let bytes = Buffer.byteLength(
        `{"outcomes":[],"completedAt":${JSON.stringify(new Date().toISOString())}}`,
      );
      await assertStable();
      for (const [index, query] of queries.entries()) {
        let outcome: QueryBatchOutcome;
        if ("run" in query) {
          try {
            outcome = { result: await query.run(signal) };
          } catch (error) {
            await assertStable();
            // An export keeps the blocks that worked when one block's query fails in DuckDB.
            const localError = blockQueryError(error, opts.keepOutcomes);
            if (!localError) {
              if (!(error instanceof HttpError)) throw error;
              throw new HttpError(error.status, error.code, error.message, {
                ...(typeof error.details === "object" ? error.details : {}),
                queryIndex: index,
              });
            }
            outcome = localError;
          }
        } else {
          outcome = query;
        }
        await assertStable();
        const part = JSON.stringify(outcome);
        const size = Buffer.byteLength(part);
        if ("result" in outcome) sizes.push({ index, bytes: size });
        bytes += size + (index ? 1 : 0);
        if (bytes > limitBytes) {
          const largest = sizes.sort((a, b) => b.bytes - a.bytes).slice(0, 3);
          throw new HttpError(422, "batch_result_too_large", "The combined results are too large", {
            limitBytes,
            largest,
          });
        }
        if (opts.keepOutcomes) outcomes.push(outcome);
        else parts.push(part);
      }
      await assertStable();
      const completedAt = new Date().toISOString();
      checkDeadline();
      return { loaded, parts, outcomes, completedAt, results: sizes.length };
    } catch (error) {
      checkDeadline();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Executes a compiled query in a worker (no cache), under the limiter and the query timeout, and
   * records it from the moment it waits for a slot (admin-slow-queries D3). An admin may cancel it
   * while it waits or runs.
   */
  async execute(
    loaded: Loaded,
    compiled: Compiled,
    signal?: AbortSignal,
    context: QueryContext = DEFAULT_CONTEXT,
    /** The same query over base rows, for when an aggregate file can't be read. */
    plain?: () => Compiled,
  ): Promise<QueryResult> {
    const started = performance.now();
    const id = Bun.randomUUIDv7();
    const admin = new AbortController();
    const combined = signal ? AbortSignal.any([signal, admin.signal]) : admin.signal;
    const base = {
      id,
      modelId: loaded.modelId,
      ...(context.reportId ? { reportId: context.reportId } : {}),
      ...(context.runId ? { runId: context.runId } : {}),
      origin: context.origin,
      queuedAt: started,
      sql: compiled.shownSql,
    };
    let recorded = false;
    let startedAt: number | null = null;
    let acquired: number | null = null;
    const end = (e: Omit<QueryEnd, "endedAt" | "startedAt" | "waitMs" | "durationMs">) => {
      if (!recorded) return;
      const now = performance.now();
      this.recorder.end(id, {
        ...e,
        endedAt: now,
        startedAt,
        waitMs: (acquired ?? now) - started,
        durationMs: now - started,
      });
    };
    const failed = (err: unknown) => {
      const e = admin.signal.aborted ? adminCancelled() : err;
      const outcome = queryOutcome(e, signal);
      const detail =
        e instanceof HttpError
          ? { errorCode: e.code, error: e.message }
          : { errorCode: "internal", error: "The query failed" };
      if (admin.signal.aborted) end({ status: "admin_cancelled", ...detail });
      else if (outcome === "timeout")
        end({
          status: "timeout",
          // A batch, run or export deadline stops it with a plain abort: say so.
          ...(detail.errorCode === "query_timeout"
            ? detail
            : { errorCode: "query_timeout", error: "The query was stopped at its deadline" }),
        });
      else end({ status: outcome === "cancelled" ? "cancelled" : "failed", ...detail });
      return e;
    };

    this.active.set(id, admin);
    this.startPolling();
    try {
      let release: () => void;
      try {
        release = await this.limiter.acquire(combined, this.config.timeoutMs, () => {
          recorded = this.recorder.start({ ...base, status: "waiting" });
        });
      } catch (err) {
        const e = failed(err);
        queryExecutions.inc({ outcome: queryOutcome(e, signal) });
        throw e;
      }
      acquired = performance.now();
      startedAt = acquired;
      const waitMs = acquired - started;
      if (recorded) this.recorder.running(id, startedAt, waitMs);
      else recorded = this.recorder.start({ ...base, status: "running", startedAt, waitMs });
      queryQueueWait.observe({}, (acquired - started) / 1000);
      const done = (outcome: QueryOutcome) => {
        queryExecutions.inc({ outcome });
        queryDuration.observe({ outcome }, (performance.now() - (acquired as number)) / 1000);
      };
      try {
        const result = await this.executeIn(loaded, compiled, started, combined, release, plain);
        done("ok");
        end({ status: "ok", rowCount: result.rowCount });
        return result;
      } catch (err) {
        const e = failed(err);
        done(queryOutcome(e, signal));
        throw e;
      }
    } finally {
      this.active.delete(id);
    }
  }

  /** Stops one of this instance's queries for an admin; false when it isn't here (any more). */
  cancelLocal(id: string): boolean {
    const admin = this.active.get(id);
    if (!admin) return false;
    admin.abort("admin");
    return true;
  }

  /** Whether the query runs, or waits, on this instance. */
  isLocal(id: string): boolean {
    return this.active.has(id);
  }

  /** Looks for admin cancels made on other instances while this one has queries (D6). */
  private startPolling() {
    if (this.poller) return;
    this.poller = setInterval(() => void this.poll(), CANCEL_POLL_MS);
    this.poller.unref?.();
  }

  private stopPolling() {
    if (this.poller) clearInterval(this.poller);
    this.poller = null;
  }

  /** One look for cancels; exposed for tests. */
  async poll(): Promise<void> {
    if (!this.active.size) {
      this.stopPolling();
      return;
    }
    if (this.polling) return;
    this.polling = true;
    try {
      const rows: { id: string }[] = await this.sql`
        SELECT id FROM query_log
        WHERE id IN ${this.sql([...this.active.keys()])} AND cancel_requested_at IS NOT NULL
          AND ended_at IS NULL`;
      for (const r of rows) this.cancelLocal(r.id);
    } catch (err) {
      log.warn("query cancel poll failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.polling = false;
    }
  }

  /** Stops the cancel poll and writes pending records (shutdown and tests). */
  async close(): Promise<void> {
    this.stopPolling();
    await this.recorder.flush();
  }

  private async executeIn(
    loaded: Loaded,
    first: Compiled,
    started: number,
    signal: AbortSignal | undefined,
    release: () => void,
    plain?: () => Compiled,
  ): Promise<QueryResult> {
    let reply: Awaited<ReturnType<typeof runQueryWorker>>;
    let compiled = first;
    try {
      for (;;) {
        const remaining = this.config.timeoutMs - (performance.now() - started);
        if (remaining <= 0) throw new HttpError(504, "query_timeout", "The query took too long");
        reply = await runQueryWorker(
          {
            attachments: await this.attachmentsOf(loaded, remaining),
            aggregates: this.aggregates.filesFor(loaded, compiled.aggregates),
            sql: compiled.sql,
            params: compiled.params,
            readRows: compiled.limit + 1,
            maxBytes: this.config.maxResultBytes,
            memoryMb: this.config.memoryMb,
            threads: this.config.threads,
          },
          { timeoutMs: remaining, signal: signal },
        );
        // An aggregate file that can't be opened (e.g. purged): answer once more from base rows.
        if (reply.ok || reply.code !== "aggregate" || !compiled.aggregates.length || !plain) break;
        log.warn("an aggregate file could not be read; reading base rows", {
          model: loaded.modelId,
          aggregates: compiled.aggregates,
          err: reply.error,
        });
        compiled = plain();
      }
    } finally {
      release();
    }
    if (!reply.ok) throw this.mapFailure(reply, loaded);
    if (compiled.aggregates.length) void this.aggregates.recordHits(compiled.aggregates);

    const truncated = reply.rows.length > compiled.limit;
    let rows = truncated ? reply.rows.slice(0, compiled.limit) : reply.rows;
    let limitedPartitions: ResultValue[] | undefined;
    if (compiled.partition) {
      const { column, cutColumn } = compiled.partition;
      const cut = new Map<string, ResultValue>();
      if (cutColumn) {
        for (const row of rows)
          if (row.at(-1) === true) {
            const value = row[column] ?? null;
            cut.set(JSON.stringify(value), value);
          }
        rows = rows.map((row) => row.slice(0, -1));
      }
      limitedPartitions = [...cut.values()];
    }
    let folds: ResultFold[] | undefined;
    if (compiled.folds) {
      // One trailing column per fold: the values the row's "Other" combines, else empty.
      const width = compiled.columns.length;
      folds = compiled.folds.map(({ field }, k) => ({
        field,
        rows: rows.flatMap((row, i) => {
          const values = row[width + k];
          return values === null || values === undefined
            ? []
            : [{ row: i, values: Number(values) }];
        }),
      }));
      rows = rows.map((row) => row.slice(0, width));
    }
    const result: QueryResult = {
      columns: compiled.columns.map((c, i) => ({ ...c, type: reply.types[i] ?? "VARCHAR" })),
      rows,
      rowCount: rows.length,
      truncated,
      ...(limitedPartitions ? { limitedPartitions } : {}),
      ...(folds ? { folds } : {}),
      sql: compiled.shownSql,
      params: compiled.shownParams,
      durationMs: Math.round(performance.now() - started),
      cached: false,
      modelVersion: loaded.version,
      ranAt: new Date().toISOString(),
      ...(compiled.aggregates.length ? { aggregates: compiled.aggregates } : {}),
    };
    return result;
  }

  /**
   * Compiles a spec against an already loaded (pinned) model version, exposing its SQL before
   * it runs. Used by report runs so every query of a run uses one model version.
   */
  prepare(
    loaded: Loaded,
    spec: QuerySpec,
    asOf: Date = new Date(),
    context?: QueryContext,
  ): {
    sql: string;
    params: FilterValue[];
    resolvedPeriods: ResolvedPeriod[];
    run: (signal?: AbortSignal) => Promise<QueryResult>;
  } {
    const { compiled, resolvedPeriods } = this.compile(loaded, spec, asOf);
    return {
      sql: compiled.shownSql,
      params: compiled.shownParams,
      resolvedPeriods,
      run: async (signal) => ({
        ...(await this.execute(
          loaded,
          // A run's aggregates were chosen at its start: once a source changes, read base rows.
          compiled.aggregates.length && !(await this.aggregates.stillFresh(loaded))
            ? this.compile(loaded, spec, asOf, true).compiled
            : compiled,
          signal,
          context,
          () => this.compile(loaded, spec, asOf, true).compiled,
        )),
        ...periodsOf(resolvedPeriods),
        ...scopeOf(loaded),
      }),
    };
  }

  /**
   * What the worker opens. Postgres passwords are opened only here, when a query really runs (not
   * for previews or cache hits); the server stops statements by the time the query must end.
   */
  async attachmentsOf(loaded: Loaded, timeoutMs: number): Promise<SourceFile[]> {
    const out: SourceFile[] = [];
    for (const s of loaded.sources) {
      if (s.postgres) {
        let target: PostgresTarget;
        let version: number;
        try {
          ({ target, version } = await this.sources.postgresTarget(s.row.id, timeoutMs));
        } catch (err) {
          log.warn("a Postgres source's credentials can't be read", {
            source: s.row.id,
            error: err instanceof Error ? err.message : String(err),
          });
          throw new HttpError(
            502,
            "source_unavailable",
            `Source "${s.alias}" is unavailable: its credentials can't be read`,
            { alias: s.alias, category: "credentials" },
          );
        }
        // Edited since loading: the results would be cached under the old connection's key.
        if (version !== s.postgres.version)
          throw new HttpError(
            409,
            "source_changed",
            `Source "${s.alias}" was edited while the query started; run it again`,
          );
        out.push({ kind: "postgres", alias: s.alias, ...target });
        continue;
      }
      out.push({
        alias: s.alias,
        path: s.path,
        roots: s.roots,
        ...(s.format && s.format !== "postgres" ? { format: s.format } : {}),
        ...(s.dialect ? { dialect: s.dialect } : {}),
      });
    }
    return out;
  }

  private mapFailure(
    reply: Exclude<QueryReply, { ok: true }> | { ok: false; code: string; error: string },
    loaded: Loaded,
  ) {
    switch (reply.code) {
      case "timeout":
        return new HttpError(504, "query_timeout", "The query took too long and was stopped");
      case "aborted":
      case "cancelled":
        return new HttpError(499, "cancelled", "The request was cancelled");
      case "too_large":
        return new HttpError(
          422,
          "query_too_large",
          "The result is too large; add filters or a limit",
        );
      case "out_of_memory":
        log.warn("query reached its memory limit", {
          model: loaded.modelId,
          memoryMb: this.config.memoryMb,
          err: reply.error,
        });
        return new HttpError(
          422,
          "query_out_of_memory",
          `The query needs more memory than its limit of ${this.config.memoryMb} MB; add filters or use fewer fields`,
        );
      case "containment":
        log.warn("query refused a source outside its folder", {
          model: loaded.modelId,
          err: reply.error,
        });
        void this.sources.requestScan().catch(() => {});
        return new HttpError(
          409,
          "source_not_ready",
          "A source file can't be read; it will be rescanned",
        );
      case "source_unavailable": {
        const { alias, category } = reply as { alias?: string; category?: string };
        log.warn("a Postgres source could not be read", {
          model: loaded.modelId,
          ...(alias ? { alias } : {}),
          category,
        });
        return new HttpError(
          502,
          "source_unavailable",
          alias
            ? `Source "${alias}" is unavailable: ${reply.error}`
            : `A source is unavailable: ${reply.error}`,
          { ...(alias ? { alias } : {}), ...(category ? { category } : {}) },
        );
      }
      case "source_changed":
        log.warn("a CSV source no longer fits its recorded format", {
          model: loaded.modelId,
          err: reply.error,
        });
        void this.sources.requestScan().catch(() => {});
        return new HttpError(
          409,
          "source_not_ready",
          `A CSV source changed and will be read again: ${reply.error}`,
        );
      default:
        log.error("query failed", { model: loaded.modelId, err: reply.error });
        return new HttpError(500, "query_failed", "The query failed");
    }
  }

  /** Delete expired entries, then the oldest until the total fits the cap. */
  async purge(): Promise<{ expired: number; trimmed: number }> {
    const expired = await this.sql`DELETE FROM query_cache WHERE expires_at <= now() RETURNING key`;
    const trimmed = await this.sql`
      DELETE FROM query_cache WHERE key IN (
        SELECT key FROM (
          SELECT key, sum(bytes) OVER (ORDER BY created_at DESC, key) AS running FROM query_cache
        ) t WHERE running > ${this.config.cacheTotalBytes}
      ) RETURNING key`;
    cacheEvictions.inc({ reason: "expired" }, expired.length);
    cacheEvictions.inc({ reason: "trimmed" }, trimmed.length);
    return { expired: expired.length, trimmed: trimmed.length };
  }
}

/** Results carry the row scope only when row security is on for the model. */
const scopeOf = (loaded: Loaded) => (loaded.rows.restricted ? { rowScope: loaded.rows.scope } : {});

/** Results only carry `resolvedPeriods` when the query had period filters. */
const periodsOf = (resolvedPeriods: ResolvedPeriod[]) =>
  resolvedPeriods.length ? { resolvedPeriods } : {};

export function invalidQuery(problems: Problem[]) {
  return new HttpError(400, "invalid_query", problems[0]?.message ?? "The query is not valid", {
    problems,
  });
}
