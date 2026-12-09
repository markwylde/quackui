import type { SQL } from "bun";
import { log } from "../log.ts";

type Kind = "view" | "run" | "query";
type Pending = { kind: Kind; id: string; day: string; n: number; at: Date };

/** Distinct items waiting to be written; counts beyond this are dropped and logged. */
export const USAGE_MAX_PENDING = 10_000;

/**
 * Counts report views and runs and model queries, anonymously, per UTC day (design D2/D3 of
 * report-usage-statistics). A count only adds to an in-memory tally and returns at once: one
 * background flush at a time writes the summed tallies, so a burst on one report becomes one
 * upsert on one connection and never fails, delays or undoes the request it counts. Each write
 * upserts the day row first and the last-used row second, so writes lock in the same order.
 */
export class UsageRecorder {
  private pending = new Map<string, Pending>();
  private flushing: Promise<void> | null = null;
  private dropped = 0;

  constructor(private readonly sql: SQL) {}

  view(reportId: string) {
    this.add("view", reportId, 1);
  }

  run(reportId: string) {
    this.add("run", reportId, 1);
  }

  /** `count` queries answered with a result; nothing is counted for none. */
  queries(modelId: string, count = 1) {
    if (count >= 1) this.add("query", modelId, count);
  }

  /** Resolves once every count made so far is written or given up (for tests and shutdown). */
  async flush(): Promise<void> {
    while (this.flushing || this.pending.size) {
      this.schedule();
      await this.flushing;
    }
  }

  private add(kind: Kind, id: string, n: number) {
    const at = new Date();
    const day = at.toISOString().slice(0, 10);
    const key = `${kind}:${id}:${day}`;
    const p = this.pending.get(key);
    if (p) {
      p.n += n;
      p.at = at;
    } else if (this.pending.size >= USAGE_MAX_PENDING) {
      this.dropped++;
      return;
    } else {
      this.pending.set(key, { kind, id, day, n, at });
    }
    this.schedule();
  }

  private schedule() {
    if (this.flushing || !this.pending.size) return;
    this.flushing = (async () => {
      // Take what is waiting; counts made meanwhile wait for the next round.
      while (this.pending.size) {
        const batch = [...this.pending.values()];
        this.pending = new Map();
        for (const p of batch) {
          try {
            await this.write(p);
          } catch (err) {
            this.failed(p, err);
          }
        }
      }
      if (this.dropped) {
        log.warn("usage counts dropped: too many waiting to be written", {
          dropped: this.dropped,
        });
        this.dropped = 0;
      }
    })().finally(() => {
      this.flushing = null;
    });
  }

  /** Writes one tally; overridable in tests to simulate a failing database. */
  protected write(p: Pending): Promise<unknown> {
    const { id, day, n, at } = p;
    switch (p.kind) {
      case "view":
        return this.sql`
          WITH d AS (
            INSERT INTO report_usage_days (report_id, day, views) VALUES (${id}, ${day}::date, ${n})
            ON CONFLICT (report_id, day) DO UPDATE SET views = report_usage_days.views + EXCLUDED.views
            RETURNING report_id)
          INSERT INTO report_usage (report_id, last_viewed_at)
          SELECT report_id, ${at}::timestamptz FROM d
          ON CONFLICT (report_id) DO UPDATE SET last_viewed_at =
            GREATEST(report_usage.last_viewed_at, EXCLUDED.last_viewed_at)`;
      case "run":
        return this.sql`
          WITH d AS (
            INSERT INTO report_usage_days (report_id, day, runs) VALUES (${id}, ${day}::date, ${n})
            ON CONFLICT (report_id, day) DO UPDATE SET runs = report_usage_days.runs + EXCLUDED.runs
            RETURNING report_id)
          INSERT INTO report_usage (report_id, last_run_at)
          SELECT report_id, ${at}::timestamptz FROM d
          ON CONFLICT (report_id) DO UPDATE SET last_run_at =
            GREATEST(report_usage.last_run_at, EXCLUDED.last_run_at)`;
      case "query":
        return this.sql`
          WITH d AS (
            INSERT INTO model_usage_days (model_id, day, queries) VALUES (${id}, ${day}::date, ${n})
            ON CONFLICT (model_id, day) DO UPDATE SET queries = model_usage_days.queries + EXCLUDED.queries
            RETURNING model_id)
          INSERT INTO model_usage (model_id, last_queried_at)
          SELECT model_id, ${at}::timestamptz FROM d
          ON CONFLICT (model_id) DO UPDATE SET last_queried_at =
            GREATEST(model_usage.last_queried_at, EXCLUDED.last_queried_at)`;
    }
  }

  private failed(p: Pending, err: unknown) {
    // The item was deleted meanwhile: nothing left to count.
    const e = err as { errno?: string; code?: string } | null;
    if ((e?.errno ?? e?.code) === "23503") return;
    log.warn("usage not recorded", {
      kind: p.kind,
      id: p.id,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
