import type { SQL } from "bun";
import { log } from "../log.ts";

/**
 * Counts report views and runs and model queries, anonymously, per UTC day (design D2/D3 of
 * report-usage-statistics). Every method starts its write and returns at once: a count never
 * fails, delays or undoes the request it counts. Each statement upserts the day row first and
 * the last-used row second, so concurrent counts of one item lock in the same order.
 */
export class UsageRecorder {
  private readonly pending = new Set<Promise<void>>();

  constructor(private readonly sql: SQL) {}

  view(reportId: string) {
    this.track(
      "view",
      reportId,
      () => this.sql`
      WITH d AS (
        INSERT INTO report_usage_days (report_id, day, views)
        VALUES (${reportId}, (now() AT TIME ZONE 'UTC')::date, 1)
        ON CONFLICT (report_id, day) DO UPDATE SET views = report_usage_days.views + 1
        RETURNING report_id)
      INSERT INTO report_usage (report_id, last_viewed_at)
      SELECT report_id, now() FROM d
      ON CONFLICT (report_id) DO UPDATE SET last_viewed_at =
        GREATEST(report_usage.last_viewed_at, EXCLUDED.last_viewed_at)`,
    );
  }

  run(reportId: string) {
    this.track(
      "run",
      reportId,
      () => this.sql`
      WITH d AS (
        INSERT INTO report_usage_days (report_id, day, runs)
        VALUES (${reportId}, (now() AT TIME ZONE 'UTC')::date, 1)
        ON CONFLICT (report_id, day) DO UPDATE SET runs = report_usage_days.runs + 1
        RETURNING report_id)
      INSERT INTO report_usage (report_id, last_run_at)
      SELECT report_id, now() FROM d
      ON CONFLICT (report_id) DO UPDATE SET last_run_at =
        GREATEST(report_usage.last_run_at, EXCLUDED.last_run_at)`,
    );
  }

  /** `count` queries answered with a result; nothing is written for none. */
  queries(modelId: string, count = 1) {
    if (count < 1) return;
    this.track(
      "query",
      modelId,
      () => this.sql`
      WITH d AS (
        INSERT INTO model_usage_days (model_id, day, queries)
        VALUES (${modelId}, (now() AT TIME ZONE 'UTC')::date, ${count})
        ON CONFLICT (model_id, day) DO UPDATE SET queries = model_usage_days.queries + EXCLUDED.queries
        RETURNING model_id)
      INSERT INTO model_usage (model_id, last_queried_at)
      SELECT model_id, now() FROM d
      ON CONFLICT (model_id) DO UPDATE SET last_queried_at =
        GREATEST(model_usage.last_queried_at, EXCLUDED.last_queried_at)`,
    );
  }

  /** Resolves once every count started so far is written or given up (for tests and shutdown). */
  async flush(): Promise<void> {
    while (this.pending.size) await Promise.all([...this.pending]);
  }

  /** Runs a write in the background; overridable in tests to simulate a failing database. */
  protected write(fn: () => Promise<unknown>): Promise<unknown> {
    return fn();
  }

  private track(kind: string, id: string, fn: () => Promise<unknown>) {
    let p: Promise<void>;
    try {
      p = this.write(fn).then(
        () => {},
        (err) => this.failed(kind, id, err),
      );
    } catch (err) {
      this.failed(kind, id, err);
      return;
    }
    this.pending.add(p);
    void p.finally(() => this.pending.delete(p));
  }

  private failed(kind: string, id: string, err: unknown) {
    // The item was deleted meanwhile: nothing left to count.
    const e = err as { errno?: string; code?: string } | null;
    if ((e?.errno ?? e?.code) === "23503") return;
    log.warn("usage not recorded", {
      kind,
      id,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
