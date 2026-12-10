/**
 * Builds one aggregate file in a private DuckDB (pre-aggregated-tables D2). Sources are attached
 * read-only and the instance is sealed, as for queries; DuckDB still writes its own main file.
 */
import { type DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import { IntrospectError, openSources, type SourceFile } from "@quackui/catalog";

declare const self: Worker;

export type BuildJob = {
  attachments: SourceFile[];
  /** Writes nothing: `SELECT ... LIMIT maxRows + 1`. */
  sql: string;
  /** `SELECT count(*)` over the fact table. */
  factSql: string;
  /** The temporary file to build into; renamed by the caller once published. */
  file: string;
  maxRows: number;
  memoryMb: number;
  threads: number;
};

export type BuildReply =
  | { ok: true; rows: number; factRows: number; types: Record<string, string> }
  | {
      ok: false;
      code: "too_many_rows" | "source_unavailable" | "cancelled" | "out_of_memory" | "failed";
      error: string;
    };

let con: DuckDBConnection | null = null;
let cancelled = false;

async function build(job: BuildJob): Promise<BuildReply> {
  const db = await DuckDBInstance.create(job.file, {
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
    try {
      await openSources(c, job.attachments);
    } catch (e) {
      if (e instanceof IntrospectError)
        return { ok: false, code: "source_unavailable", error: e.message };
      throw e;
    }
    if (cancelled) return { ok: false, code: "cancelled", error: "cancelled" };
    await c.run(`CREATE TABLE agg AS ${job.sql}`);
    const count = await c.runAndReadAll("SELECT count(*) FROM agg");
    const rows = Number(count.getRows()[0]?.[0] ?? 0);
    if (rows > job.maxRows)
      return {
        ok: false,
        code: "too_many_rows",
        error: `The aggregate has more than ${job.maxRows.toLocaleString("en")} rows; use a coarser grain`,
      };
    const fact = await c.runAndReadAll(job.factSql);
    const factRows = Number(fact.getRows()[0]?.[0] ?? 0);
    const described = await c.runAndReadAll("DESCRIBE agg");
    const types: Record<string, string> = {};
    for (const r of described.getRows()) types[String(r[0])] = String(r[1]);
    await c.run("CHECKPOINT");
    return { ok: true, rows, factRows, types };
  } catch (e) {
    const msg = (e as Error).message ?? String(e);
    if (cancelled) return { ok: false, code: "cancelled", error: msg };
    if (/^Out of Memory Error:/.test(msg)) return { ok: false, code: "out_of_memory", error: msg };
    return { ok: false, code: "failed", error: msg };
  } finally {
    con = null;
    c.closeSync();
    db.closeSync();
  }
}

self.onmessage = async (ev: MessageEvent) => {
  if (ev.data === "cancel") {
    cancelled = true;
    con?.interrupt();
    setInterval(() => con?.interrupt(), 25);
    return;
  }
  postMessage(await build(ev.data as BuildJob));
};
