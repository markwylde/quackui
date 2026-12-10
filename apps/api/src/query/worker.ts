/** Runs one query in a private, read-only, in-memory DuckDB. See query-engine design. */
import {
  type DuckDBConnection,
  DuckDBInstance,
  type DuckDBPreparedStatement,
  StatementType,
} from "@duckdb/node-api";
import {
  type AggregateFile,
  AggregateOpenError,
  csvErrorMessage,
  isPostgresSource,
  openSources,
  PostgresError,
  postgresCategory,
  type SourceFile,
  scrub,
} from "@quackui/catalog";
import { convert, type JsonValue, sizeOf } from "./convert.ts";

declare const self: Worker;

export type QueryJob = {
  attachments: SourceFile[];
  /** Aggregate build files the SQL reads, attached READ_ONLY (pre-aggregated-tables D8). */
  aggregates?: AggregateFile[];
  sql: string;
  params: (string | number | boolean)[];
  /** Rows to read at most (limit + 1, so truncation can be detected). */
  readRows: number;
  maxBytes: number;
  memoryMb: number;
  threads: number;
};

export type QueryReply =
  | { ok: true; types: string[]; rows: JsonValue[][]; durationMs: number }
  | {
      ok: false;
      code:
        | "cancelled"
        | "too_large"
        | "out_of_memory"
        | "containment"
        | "source_changed"
        | "source_unavailable"
        | "aggregate"
        | "timeout"
        | "failed";
      error: string;
      /** source_unavailable: the failure's category, and the Postgres source when known. */
      category?: string;
      alias?: string;
    };

let con: DuckDBConnection | null = null;
let cancelled = false;

function bind(stmt: DuckDBPreparedStatement, params: QueryJob["params"]) {
  params.forEach((p, i) => {
    const n = i + 1;
    if (typeof p === "boolean") stmt.bindBoolean(n, p);
    else if (typeof p === "number")
      Number.isSafeInteger(p) ? stmt.bindBigInt(n, BigInt(p)) : stmt.bindDouble(n, p);
    else stmt.bindVarchar(n, p);
  });
}

/**
 * A failure involving a Postgres source, reduced to a category (raw text can quote the connection
 * string). Null when the error isn't about Postgres.
 */
function postgresFailure(job: QueryJob, e: unknown): QueryReply | null {
  const pg = job.attachments.filter(isPostgresSource);
  if (!pg.length) return null;
  const msg = (e as Error)?.message ?? String(e);
  const category = postgresCategory(e);
  if (category === "statement_timeout")
    return { ok: false, code: "timeout", error: "The query took too long" };
  // Only errors from the Postgres scanner or server: a DuckDB error quoting a value such as "SSL"
  // or "timed out" stays the query's own failure.
  if (
    !(e instanceof PostgresError) &&
    (/^(Conversion|Binder|Parser|Catalog|Invalid Input|Out of Range|Constraint) Error/.test(msg) ||
      !(/postgres|libpq/i.test(msg) || /\bERROR:\s/.test(msg)))
  )
    return null;
  return {
    ok: false,
    code: "source_unavailable",
    error: new PostgresError(category).message,
    category,
    ...(pg.length === 1 ? { alias: (pg[0] as SourceFile).alias } : {}),
  };
}

/** Error text that leaves the worker: never a password or connection string. */
function safeText(job: QueryJob, text: string): string {
  const passwords = job.attachments.filter(isPostgresSource).map((a) => a.password);
  return passwords.length ? scrub(text, passwords) : text;
}

async function run(job: QueryJob): Promise<QueryReply> {
  const started = performance.now();
  const db = await DuckDBInstance.create(":memory:", {
    autoload_known_extensions: "false",
    autoinstall_known_extensions: "false",
    threads: String(job.threads),
    memory_limit: `${job.memoryMb}MB`,
    temp_directory: "",
    max_temp_directory_size: "0B",
  });
  const c = await db.connect();
  con = c;
  try {
    await c.run("SET TimeZone = 'UTC'");
    // A CSV file is read only with the dialect recorded at introspection, never detected again.
    if (job.attachments.some((a) => !isPostgresSource(a) && a.format === "csv" && !a.dialect))
      return { ok: false, code: "containment", error: "A CSV source has no recorded format" };
    try {
      await openSources(c, job.attachments, undefined, job.aggregates ?? []);
    } catch (e) {
      if (e instanceof AggregateOpenError)
        return { ok: false, code: "aggregate", error: e.message };
      if (e instanceof PostgresError) return postgresFailure(job, e) as QueryReply;
      return { ok: false, code: "containment", error: safeText(job, (e as Error).message) };
    }
    if (cancelled) return { ok: false, code: "cancelled", error: "cancelled" };
    const stmt = await c.prepare(job.sql);
    // Reading a Parquet or CSV source also permits writing it (see openSources).
    if (stmt.statementType !== StatementType.SELECT)
      return { ok: false, code: "failed", error: "Only SELECT statements can run" };
    bind(stmt, job.params);
    if (cancelled) return { ok: false, code: "cancelled", error: "cancelled" };
    const result = await stmt.stream();
    const ids = Array.from({ length: result.columnCount }, (_, i) => result.columnTypeId(i));
    const types = Array.from({ length: result.columnCount }, (_, i) =>
      result.columnType(i).toString(),
    );
    const rows: JsonValue[][] = [];
    let bytes = 0;
    while (rows.length < job.readRows) {
      if (cancelled) return { ok: false, code: "cancelled", error: "cancelled" };
      const chunk = await result.fetchChunk();
      if (!chunk || chunk.rowCount === 0) break;
      for (const raw of chunk.getRows()) {
        const row = raw.map((v, i) => convert(ids[i] as (typeof ids)[number], v));
        for (const v of row) bytes += sizeOf(v) + 1;
        if (bytes > job.maxBytes)
          return {
            ok: false,
            code: "too_large",
            error: "The result is larger than the size limit",
          };
        rows.push(row);
        if (rows.length >= job.readRows) break;
      }
    }
    return { ok: true, types, rows, durationMs: Math.round(performance.now() - started) };
  } catch (e) {
    // Classify on the raw text; only what leaves the worker is scrubbed of the password.
    const raw = (e as Error).message ?? String(e);
    const msg = safeText(job, raw);
    if (cancelled) return { ok: false, code: "cancelled", error: msg };
    // A CSV file that no longer fits the dialect it was introspected with. Before the interrupt
    // test: DuckDB quotes the offending row, which may contain any word.
    if (
      job.attachments.some((a) => !isPostgresSource(a) && a.format === "csv") &&
      /^(Conversion|Invalid Input) Error: CSV Error on Line/.test(raw)
    )
      return { ok: false, code: "source_changed", error: safeText(job, csvErrorMessage(e)) };
    // The prefix only: other errors can quote these words from the data.
    if (/^Out of Memory Error:/.test(raw)) return { ok: false, code: "out_of_memory", error: msg };
    const pg = postgresFailure(job, e);
    if (pg) return pg;
    if (/interrupt/i.test(raw)) return { ok: false, code: "cancelled", error: msg };
    return { ok: false, code: "failed", error: msg };
  } finally {
    con = null;
    c.closeSync();
    db.closeSync();
  }
}

self.onmessage = async (ev: MessageEvent) => {
  if (ev.data === "cancel") {
    // A cancel can land between statements, when there is nothing to interrupt yet: keep
    // interrupting until the run has finished (it closes the connection and replies).
    cancelled = true;
    con?.interrupt();
    setInterval(() => con?.interrupt(), 25);
    return;
  }
  postMessage(await run(ev.data as QueryJob));
};
