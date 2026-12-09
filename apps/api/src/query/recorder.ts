import { QUERY_SQL_MAX_BYTES, type QueryOrigin, type QueryStatus } from "@quackui/shared";
import type { SQL } from "bun";
import { log } from "../log.ts";

/** Executions whose writes may be pending at once; beyond this new ones aren't recorded. */
export const QUERY_RECORDS_MAX_PENDING = 10_000;

export type QueryStart = {
  id: string;
  modelId: string;
  reportId?: string;
  runId?: string;
  origin: QueryOrigin;
  status: "waiting" | "running";
  queuedAt: Date;
  /** Set when it starts running at once. */
  startedAt?: Date;
  sql: string;
};

export type QueryEnd = {
  status: Exclude<QueryStatus, "waiting" | "running" | "lost">;
  endedAt: Date;
  /** Null when it never got a slot. */
  startedAt: Date | null;
  waitMs: number;
  durationMs: number;
  rowCount?: number;
  errorCode?: string;
  error?: string;
};

/** The first `max` bytes of `s` as UTF-8 without splitting a character, and without NUL bytes. */
export function truncateUtf8(s: string, max = QUERY_SQL_MAX_BYTES): string {
  const clean = s.replaceAll("\0", "");
  const bytes = Buffer.from(clean, "utf8");
  if (bytes.length <= max) return clean;
  let end = max;
  // Step back over continuation bytes (10xxxxxx) to the start of a character.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString("utf8");
}

type Entry = { chain: Promise<void>; inserted: Promise<void> };

/**
 * Records query executions in `query_log` (admin-slow-queries D2). Each execution's writes run in
 * order on their own chain and nothing waits for them, so recording never fails, delays or changes
 * the query; a failed write is logged and dropped.
 */
export class QueryRecorder {
  private entries = new Map<string, Entry>();
  private dropped = 0;

  constructor(private readonly sql: SQL) {}

  /** Starts recording an execution; false when too many are pending and it isn't recorded. */
  start(q: QueryStart): boolean {
    if (this.entries.size >= QUERY_RECORDS_MAX_PENDING) {
      if (this.dropped++ === 0) log.warn("query records dropped: too many waiting to be written");
      return false;
    }
    if (this.dropped) {
      log.warn("query records dropped", { dropped: this.dropped });
      this.dropped = 0;
    }
    const inserted = this.run("insert", () => this.insert(q));
    this.entries.set(q.id, { chain: inserted, inserted });
    return true;
  }

  /** The query got its slot after waiting. */
  running(id: string, startedAt: Date, waitMs: number) {
    this.enqueue(id, "running", () => this.writeRunning(id, startedAt, waitMs));
  }

  end(id: string, e: QueryEnd) {
    const entry = this.enqueue(id, "end", () => this.writeEnd(id, e));
    if (!entry) return;
    void entry.chain.then(() => {
      if (this.entries.get(id) === entry) this.entries.delete(id);
    });
  }

  /** Resolves once the execution's row has been written (or given up); at once if unknown. */
  inserted(id: string): Promise<void> {
    return this.entries.get(id)?.inserted ?? Promise.resolve();
  }

  /** Resolves once every write made so far is done or given up (for tests and shutdown). */
  async flush(): Promise<void> {
    for (;;) {
      const chains = [...this.entries.values()].map((e) => e.chain);
      await Promise.all(chains);
      // Ended entries remove themselves after their chain; give those callbacks a turn.
      await Promise.resolve();
      const now = [...this.entries.values()].map((e) => e.chain);
      if (now.every((c) => chains.includes(c))) return;
    }
  }

  private enqueue(id: string, what: string, write: () => Promise<unknown>) {
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    entry.chain = entry.chain.then(() => this.run(what, write));
    return entry;
  }

  private async run(what: string, write: () => Promise<unknown>): Promise<void> {
    try {
      await write();
    } catch (err) {
      // The model or report went meanwhile: nothing to record.
      const e = err as { errno?: string; code?: string } | null;
      if ((e?.errno ?? e?.code) === "23503") return;
      log.warn("query record not written", {
        what,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /** Overridable in tests to simulate a failing database. */
  protected insert(q: QueryStart): Promise<unknown> {
    return this.sql`
      INSERT INTO query_log (id, model_id, report_id, run_id, origin, status, queued_at,
        started_at, wait_ms, sql)
      VALUES (${q.id}, ${q.modelId}, ${q.reportId ?? null}, ${q.runId ?? null}, ${q.origin},
        ${q.status}, ${q.queuedAt}, ${q.startedAt ?? null}, ${q.startedAt ? 0 : null},
        ${truncateUtf8(q.sql)})`;
  }

  protected writeRunning(id: string, startedAt: Date, waitMs: number): Promise<unknown> {
    return this.sql`
      UPDATE query_log SET status = 'running', started_at = ${startedAt},
        wait_ms = ${Math.round(waitMs)}
      WHERE id = ${id} AND ended_at IS NULL`;
  }

  protected writeEnd(id: string, e: QueryEnd): Promise<unknown> {
    // A row a sweep already ended as lost keeps that ending.
    return this.sql`
      UPDATE query_log SET status = ${e.status}, ended_at = ${e.endedAt},
        started_at = COALESCE(started_at, ${e.startedAt}), wait_ms = ${Math.round(e.waitMs)},
        duration_ms = ${Math.round(e.durationMs)}, row_count = ${e.rowCount ?? null},
        error_code = ${e.errorCode ?? null}, error = ${e.error ? truncateUtf8(e.error, 2000) : null}
      WHERE id = ${id} AND ended_at IS NULL`;
  }
}
