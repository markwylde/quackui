/**
 * Aggregate tables (pre-aggregated-tables): which builds are fresh, requesting and running builds,
 * status for admins, and cleanup. See design D2, D7, D9 and D10.
 */
import { mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { rename, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { AggregateFile, SourceFile } from "@quackui/catalog";
import {
  type AggregateCandidate,
  type AggregateLayout,
  aggregateAliases,
  aggregateSignatureInput,
  buildAggregateSql,
  validateAggregate,
} from "@quackui/query";
import type {
  Aggregate,
  AggregateDefinition,
  AggregateProblem,
  AggregateStatus,
  ModelDefinition,
} from "@quackui/shared";
import type { SQL } from "bun";
import { type BunSqlLike, fromBunSql, type PgBoss } from "pg-boss";
import type { Actor } from "../access/index.ts";
import type { QueryConfig } from "../config.ts";
import { holdKeyedLock, LOCKS } from "../db.ts";
import { HttpError } from "../http.ts";
import { log } from "../log.ts";
import { type Loaded, type QueryService, snapshotOf, sourceStates } from "../query/service.ts";
import { parseJson } from "../sources/repo.ts";
import type { BuildJob, BuildReply } from "./worker.ts";

export const AGGREGATE_BUILD_QUEUE = "aggregates.build";
export const AGGREGATE_PURGE_QUEUE = "aggregates.purge";
export const AGGREGATE_RECONCILE_QUEUE = "aggregates.reconcile";

/** Builds read the whole model, as no user in particular. */
const SYSTEM: Actor = { id: "00000000-0000-0000-0000-000000000000", role: "admin" };
/** An automatic request waits this long after any build of the aggregate ended. */
const RECENT_MS = 60_000;
/** A queued build with no live job is sent again after this long. */
const RESEND_MS = 10 * 60_000;
/** A worker that ignores a cancel is terminated after this long. */
const CANCEL_GRACE_MS = 5000;

export const signatureOf = (def: ModelDefinition, agg: AggregateDefinition) =>
  new Bun.CryptoHasher("sha256").update(aggregateSignatureInput(def, agg)).digest("hex");

/** The snapshot entries of the aliases an aggregate reads. */
function stateFor(
  def: ModelDefinition,
  agg: AggregateDefinition,
  snapshot: Record<string, string>,
): Record<string, string> {
  return Object.fromEntries(aggregateAliases(def, agg).map((a) => [a, snapshot[a] ?? "missing"]));
}

const sameState = (a: Record<string, string>, b: Record<string, string> | null) =>
  !!b &&
  Object.keys(a).length === Object.keys(b).length &&
  Object.entries(a).every(([k, v]) => b[k] === v);

export type AggregateRow = {
  id: string;
  model_id: string;
  label: string;
  definition: unknown;
  enabled: boolean;
  auto_refresh: boolean;
  hits: string | number;
  last_used_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

type BuildRow = {
  id: string;
  aggregate_id: string;
  status: "queued" | "building" | "ready" | "failed" | "superseded" | "discarded";
  signature: string | null;
  source_state: unknown;
  layout: unknown;
  file: string | null;
  rows: string | number | null;
  bytes: string | number | null;
  fact_rows: string | number | null;
  error_code: string | null;
  error: string | null;
  job_id: string | null;
  requested_at: Date;
  started_at: Date | null;
  ended_at: Date | null;
};

/** The model's current version as aggregates see it: always the whole definition. */
export type ModelView = {
  def: ModelDefinition;
  /** Source kind by alias ("postgres" is refused). */
  kinds: Map<string, string>;
  /** Freshness entries by alias, when the model can be queried now. */
  snapshot: Record<string, string> | null;
  loaded: Loaded | null;
};

type Assessed = {
  row: AggregateRow;
  def: AggregateDefinition;
  problems: AggregateProblem[];
  signature: string | null;
  state: Record<string, string> | null;
  /** The ready build, if it is fresh. */
  fresh: BuildRow | null;
};

const num = (v: string | number | null | undefined) =>
  v === null || v === undefined ? 0 : Number(v);

export class AggregatesService {
  /** pg-boss, once jobs start; without it builds stay queued (tests run them directly). */
  boss: Pick<PgBoss, "send" | "getJobById"> | null = null;
  /** Test hook: runs after the build worker, before the sources are checked and it publishes. */
  afterWorker: ((buildId: string) => Promise<void>) | null = null;

  constructor(
    private readonly sql: SQL,
    private readonly config: QueryConfig,
    private readonly queries: QueryService,
  ) {}

  get dir(): string {
    return this.config.aggregates.dir;
  }

  private fileOf(aggregateId: string, file: string) {
    return join(this.dir, aggregateId, file);
  }

  /** The model as aggregates see it. Never throws for a model that exists but can't be queried. */
  async view(modelId: string): Promise<ModelView | null> {
    try {
      const loaded = await this.queries.load(SYSTEM, modelId);
      const kinds = new Map(
        loaded.sources.map((s) => [s.alias, s.postgres ? "postgres" : (s.format ?? "duckdb")]),
      );
      let snapshot: Record<string, string> | null = null;
      try {
        snapshot = snapshotOf(loaded, await sourceStates(this.sql, loaded));
      } catch {
        snapshot = null;
      }
      return { def: loaded.full, kinds, snapshot, loaded };
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) return null;
      const [v]: { definition: unknown }[] = await this.sql`
        SELECT v.definition FROM models m
        JOIN model_versions v ON v.model_id = m.id AND v.version = m.current_version
        WHERE m.id = ${modelId}`;
      if (!v) return null;
      const bound: { alias: string; location: string }[] = await this.sql`
        SELECT b.alias, s.location::text AS location FROM models m
        JOIN model_version_sources b ON b.model_id = m.id AND b.version = m.current_version
        JOIN sources s ON s.id = b.source_id WHERE m.id = ${modelId}`;
      return {
        def: parseJson<ModelDefinition>(v.definition) as ModelDefinition,
        kinds: new Map(
          bound.map((b) => [b.alias, b.location === "postgres" ? "postgres" : "file"]),
        ),
        snapshot: null,
        loaded: null,
      };
    }
  }

  private async rows(modelId: string, enabledOnly: boolean): Promise<AggregateRow[]> {
    return enabledOnly
      ? this.sql`SELECT * FROM model_aggregates WHERE model_id = ${modelId} AND enabled
                 ORDER BY lower(label), id`
      : this.sql`SELECT * FROM model_aggregates WHERE model_id = ${modelId}
                 ORDER BY lower(label), id`;
  }

  /** The latest ready build of each aggregate. */
  private async readyBuilds(ids: string[]): Promise<Map<string, BuildRow>> {
    if (!ids.length) return new Map();
    const rows: BuildRow[] = await this.sql`
      SELECT DISTINCT ON (aggregate_id) * FROM aggregate_builds
      WHERE aggregate_id IN ${this.sql(ids)} AND status = 'ready'
      ORDER BY aggregate_id, ended_at DESC NULLS LAST`;
    return new Map(rows.map((r) => [r.aggregate_id, r]));
  }

  private assess(
    view: Pick<ModelView, "def" | "kinds" | "snapshot">,
    row: AggregateRow,
    ready: BuildRow | undefined,
  ): Assessed {
    const def = parseJson<AggregateDefinition>(row.definition) as AggregateDefinition;
    const problems = validateAggregate(view.def, view.kinds, def);
    if (problems.length) return { row, def, problems, signature: null, state: null, fresh: null };
    const signature = signatureOf(view.def, def);
    const state = view.snapshot ? stateFor(view.def, def, view.snapshot) : null;
    const fresh =
      ready &&
      state &&
      ready.signature === signature &&
      sameState(state, parseJson<Record<string, string>>(ready.source_state))
        ? ready
        : null;
    return { row, def, problems, signature, state, fresh };
  }

  /**
   * Fresh builds for queries on `loaded`, judged against one source snapshot (`states` when the
   * caller already read it, as a batch does). With `request`, builds are requested for enabled,
   * valid, auto-refresh aggregates that weren't fresh. Never fails a query: on any error, none.
   */
  async choose(loaded: Loaded, opts: { request: boolean; states?: unknown[] }): Promise<Loaded> {
    try {
      const rows = await this.rows(loaded.modelId, true);
      if (!rows.length) return loaded;
      const states = opts.states ?? (await sourceStates(this.sql, loaded));
      const view = {
        def: loaded.full,
        kinds: new Map(
          loaded.sources.map((s) => [s.alias, s.postgres ? "postgres" : (s.format ?? "duckdb")]),
        ),
        snapshot: snapshotOf(loaded, states),
      };
      const ready = await this.readyBuilds(rows.map((r) => r.id));
      const candidates: AggregateCandidate[] = [];
      const files = new Map<string, string>();
      for (const row of rows) {
        const a = this.assess(view, row, ready.get(row.id));
        if (a.fresh?.file) {
          const layout = parseJson<AggregateLayout>(a.fresh.layout) as AggregateLayout;
          candidates.push({
            id: row.id,
            rows: num(a.fresh.rows),
            table: a.def.table,
            grain: a.def.grain,
            layout,
          });
          files.set(row.id, this.fileOf(row.id, a.fresh.file));
        } else if (
          opts.request &&
          row.auto_refresh &&
          !a.problems.length &&
          a.signature &&
          a.state
        ) {
          void this.requestBuild(row.id, { signature: a.signature, state: a.state }).catch((err) =>
            log.warn("could not request an aggregate build", {
              aggregate: row.id,
              err: String(err),
            }),
          );
        }
      }
      return { ...loaded, aggregates: { candidates, files, state: JSON.stringify(states) } };
    } catch (err) {
      log.warn("aggregates unavailable for a query; reading base rows", {
        model: loaded.modelId,
        err: err instanceof Error ? err.message : String(err),
      });
      return loaded;
    }
  }

  /** Whether the sources are still as they were when `loaded`'s aggregates were chosen. */
  async stillFresh(loaded: Loaded): Promise<boolean> {
    if (!loaded.aggregates) return true;
    try {
      return JSON.stringify(await sourceStates(this.sql, loaded)) === loaded.aggregates.state;
    } catch {
      return false;
    }
  }

  /** What the query worker attaches, in the order the SQL names them (`_agg0`, `_agg1`, …). */
  filesFor(loaded: Loaded, ids: string[]): AggregateFile[] {
    return ids.map((id, k) => ({
      alias: `_agg${k}`,
      path: loaded.aggregates?.files.get(id) ?? join(this.dir, id, "missing"),
      root: this.dir,
    }));
  }

  /** Count a query that read these aggregates. Never fails the query. */
  async recordHits(ids: string[]): Promise<void> {
    try {
      await this.sql`UPDATE model_aggregates SET hits = hits + 1, last_used_at = now()
                     WHERE id IN ${this.sql(ids)}`;
    } catch (err) {
      log.warn("could not count aggregate hits", { err: String(err) });
    }
  }

  /**
   * Queue a build unless one is already waiting (requests coalesce). An automatic request (no
   * `force`) is skipped when the latest build failed for the same signature and source state, a
   * build for them is running, or any build ended within the last minute. Returns the waiting
   * build's id, or null when skipped.
   */
  async requestBuild(
    aggregateId: string,
    opts: { force?: boolean; signature?: string; state?: Record<string, string> } = {},
  ): Promise<string | null> {
    return this.sql.begin(async (tx) => {
      const [queued]: { id: string }[] = await tx`
        SELECT id FROM aggregate_builds WHERE aggregate_id = ${aggregateId} AND status = 'queued'`;
      if (queued) return queued.id;
      if (!opts.force) {
        const [recent]: { n: number }[] = await tx`
          SELECT count(*)::int AS n FROM aggregate_builds WHERE aggregate_id = ${aggregateId}
            AND ended_at > now() - ${`${RECENT_MS} milliseconds`}::interval`;
        if (recent?.n) return null;
        const [last]: BuildRow[] = await tx`
          SELECT * FROM aggregate_builds WHERE aggregate_id = ${aggregateId}
          ORDER BY requested_at DESC LIMIT 1`;
        if (
          last &&
          (last.status === "failed" || last.status === "building") &&
          opts.signature &&
          opts.state &&
          last.signature === opts.signature &&
          sameState(opts.state, parseJson<Record<string, string>>(last.source_state))
        )
          return null;
      }
      const [row]: { id: string }[] = await tx`
        INSERT INTO aggregate_builds (aggregate_id, status, manual)
        VALUES (${aggregateId}, 'queued', ${!!opts.force})
        ON CONFLICT (aggregate_id) WHERE status = 'queued' DO NOTHING RETURNING id`;
      if (!row) {
        const [other]: { id: string }[] = await tx`
          SELECT id FROM aggregate_builds WHERE aggregate_id = ${aggregateId} AND status = 'queued'`;
        return other?.id ?? null;
      }
      await this.send(tx, row.id);
      return row.id;
    });
  }

  private async send(tx: SQL, buildId: string) {
    if (!this.boss) return;
    const jobId = await this.boss.send(
      AGGREGATE_BUILD_QUEUE,
      { buildId },
      {
        db: fromBunSql(tx as unknown as BunSqlLike),
        retryLimit: 0,
        expireInSeconds: Math.ceil(this.config.aggregates.timeoutMs / 1000) + 300,
      },
    );
    if (jobId) await tx`UPDATE aggregate_builds SET job_id = ${jobId} WHERE id = ${buildId}`;
  }

  private async finish(
    buildId: string,
    status: "failed" | "discarded",
    code: string | null,
    error: string | null,
  ) {
    await this.sql`
      UPDATE aggregate_builds SET status = ${status}, error_code = ${code}, error = ${error},
        ended_at = now()
      WHERE id = ${buildId} AND status IN ('queued', 'building')`;
  }

  /** Run one queued build (the `aggregates.build` job). Builds of one aggregate run one at a time. */
  async processBuild(buildId: string): Promise<void> {
    const [first]: { aggregate_id: string }[] = await this.sql`
      SELECT aggregate_id FROM aggregate_builds WHERE id = ${buildId} AND status = 'queued'`;
    if (!first) return;
    const unlock = await holdKeyedLock(this.sql, LOCKS.aggregate, first.aggregate_id);
    try {
      await this.buildLocked(buildId);
    } catch (err) {
      log.error("aggregate build failed", { build: buildId, err: String(err) });
      await this.finish(buildId, "failed", "internal", "The build failed unexpectedly");
    } finally {
      await unlock();
    }
  }

  private async buildLocked(buildId: string) {
    const [b]: (BuildRow & AggregateRow & { build_status: string })[] = await this.sql`
      SELECT b.status AS build_status, b.aggregate_id, a.model_id, a.definition, a.enabled
      FROM aggregate_builds b JOIN model_aggregates a ON a.id = b.aggregate_id
      WHERE b.id = ${buildId}`;
    if (b?.build_status !== "queued") return;
    const aggregateId = b.aggregate_id;
    if (!b.enabled) return this.finish(buildId, "discarded", null, null);
    const agg = parseJson<AggregateDefinition>(b.definition) as AggregateDefinition;
    let loaded: Loaded;
    try {
      loaded = await this.queries.load(SYSTEM, b.model_id);
    } catch (err) {
      const e = err instanceof HttpError ? err : null;
      return this.finish(
        buildId,
        "failed",
        e?.code ?? "model_unavailable",
        e?.message ?? "The model can't be queried now",
      );
    }
    const kinds = new Map(
      loaded.sources.map((s) => [s.alias, s.postgres ? "postgres" : (s.format ?? "duckdb")]),
    );
    const problems = validateAggregate(loaded.full, kinds, agg);
    if (problems.length)
      return this.finish(
        buildId,
        "failed",
        "invalid_aggregate",
        problems.map((p) => p.message).join("; "),
      );
    const signature = signatureOf(loaded.full, agg);
    const aliases = new Set(aggregateAliases(loaded.full, agg));
    const used: Loaded = { ...loaded, sources: loaded.sources.filter((s) => aliases.has(s.alias)) };
    let before: Record<string, string>;
    try {
      before = stateFor(loaded.full, agg, snapshotOf(used, await sourceStates(this.sql, used)));
    } catch {
      return this.finish(buildId, "failed", "source_unavailable", "A source file can't be read");
    }
    const started = await this.sql`
      UPDATE aggregate_builds SET status = 'building', started_at = now(),
        signature = ${signature}, source_state = ${JSON.stringify(before)}::jsonb
      WHERE id = ${buildId} AND status = 'queued' RETURNING id`;
    if (!started.length) return;

    const { sql, factSql, layout } = buildAggregateSql(
      loaded.full,
      agg,
      this.config.aggregates.maxRows,
    );
    const folder = join(this.dir, aggregateId);
    mkdirSync(folder, { recursive: true });
    const name = `${buildId}.duckdb`;
    const tmp = join(folder, `${name}.tmp`);
    const removeTmp = async () => {
      for (const f of [tmp, `${tmp}.wal`]) await unlink(f).catch(() => {});
    };
    let attachments: SourceFile[];
    try {
      attachments = await this.queries.attachmentsOf(used, this.config.aggregates.timeoutMs);
    } catch (err) {
      const e = err instanceof HttpError ? err : null;
      return this.finish(buildId, "failed", e?.code ?? "source_unavailable", e?.message ?? null);
    }
    const reply = await runBuildWorker(
      {
        attachments,
        sql,
        factSql,
        file: tmp,
        maxRows: this.config.aggregates.maxRows,
        memoryMb: this.config.memoryMb,
        threads: this.config.threads,
      },
      this.config.aggregates.timeoutMs,
    );
    if (!reply.ok) {
      await removeTmp();
      const error =
        reply.code === "timeout"
          ? `The build took longer than ${Math.round(this.config.aggregates.timeoutMs / 1000)} s`
          : reply.error;
      return this.finish(buildId, "failed", reply.code, error);
    }
    await this.afterWorker?.(buildId);
    let after: Record<string, string> | null = null;
    try {
      after = stateFor(loaded.full, agg, snapshotOf(used, await sourceStates(this.sql, used)));
    } catch {
      after = null;
    }
    if (!after || !sameState(before, after)) {
      await removeTmp();
      return this.finish(buildId, "failed", "source_changed", "A source changed during the build");
    }
    const final = join(folder, name);
    await rename(tmp, final);
    await unlink(`${tmp}.wal`).catch(() => {});
    const bytes = (await stat(final)).size;
    layout.types = reply.types;
    await this.sql.begin(async (tx) => {
      const [a]: { definition: unknown; enabled: boolean; model_id: string }[] = await tx`
        SELECT definition, enabled, model_id FROM model_aggregates WHERE id = ${aggregateId}
        FOR UPDATE`;
      let current = false;
      if (a?.enabled) {
        const [v]: { definition: unknown }[] = await tx`
          SELECT v.definition FROM models m
          JOIN model_versions v ON v.model_id = m.id AND v.version = m.current_version
          WHERE m.id = ${a.model_id}`;
        const def = parseJson<ModelDefinition>(v?.definition);
        // The current version's bindings: a source rebound mid-build makes it not current.
        const bound: { alias: string; source_id: string; location: string }[] = await tx`
          SELECT b.alias, b.source_id, s.location::text AS location FROM models m
          JOIN model_version_sources b ON b.model_id = m.id AND b.version = m.current_version
          JOIN sources s ON s.id = b.source_id WHERE m.id = ${a.model_id}`;
        const nowKinds = new Map(
          bound.map((b) => [b.alias, b.location === "postgres" ? "postgres" : "file"]),
        );
        const rebound = used.sources.some(
          (u) => bound.find((b) => b.alias === u.alias)?.source_id !== u.row.id,
        );
        const now = parseJson<AggregateDefinition>(a.definition) as AggregateDefinition;
        current =
          !!def &&
          !rebound &&
          !validateAggregate(def, nowKinds, now).length &&
          signatureOf(def, now) === signature;
      }
      if (!current) {
        // Changed, disabled or deleted while it ran: its file is removed after the grace period.
        await tx`UPDATE aggregate_builds SET status = 'discarded', file = ${name},
                 ended_at = now() WHERE id = ${buildId}`;
        return;
      }
      // The old file is still read by queries that chose it: ended_at starts its grace period.
      await tx`UPDATE aggregate_builds SET status = 'superseded', ended_at = now()
               WHERE aggregate_id = ${aggregateId} AND status = 'ready'`;
      await tx`
        UPDATE aggregate_builds SET status = 'ready', file = ${name}, rows = ${reply.rows},
          bytes = ${bytes}, fact_rows = ${reply.factRows}, layout = ${JSON.stringify(layout)}::jsonb,
          error_code = NULL, error = NULL, ended_at = now()
        WHERE id = ${buildId}`;
    });
  }

  /** Request builds for every stale, enabled, valid, auto-refresh aggregate (after each scan). */
  async refreshStale(): Promise<number> {
    const models: { model_id: string }[] = await this.sql`
      SELECT DISTINCT model_id FROM model_aggregates WHERE enabled AND auto_refresh`;
    let requested = 0;
    for (const { model_id } of models) {
      const view = await this.view(model_id).catch(() => null);
      if (!view?.snapshot) continue;
      const rows = (await this.rows(model_id, true)).filter((r) => r.auto_refresh);
      const ready = await this.readyBuilds(rows.map((r) => r.id));
      for (const row of rows) {
        const a = this.assess(view, row, ready.get(row.id));
        if (a.fresh || a.problems.length || !a.signature || !a.state) continue;
        if (await this.requestBuild(row.id, { signature: a.signature, state: a.state }))
          requested++;
      }
    }
    return requested;
  }

  /** End builds left running by a stopped process; send again queued builds whose job is gone. */
  async reconcile(): Promise<{ interrupted: number; resent: number }> {
    const limit = `${this.config.aggregates.timeoutMs + 5 * 60_000} milliseconds`;
    const interrupted = await this.sql`
      UPDATE aggregate_builds SET status = 'failed', error_code = 'interrupted',
        error = 'The build was interrupted', ended_at = now()
      WHERE status = 'building' AND started_at < now() - ${limit}::interval RETURNING id`;
    let resent = 0;
    if (this.boss) {
      const waiting: { id: string; job_id: string | null }[] = await this.sql`
        SELECT id, job_id FROM aggregate_builds
        WHERE status = 'queued' AND requested_at < now() - ${`${RESEND_MS} milliseconds`}::interval`;
      for (const w of waiting) {
        const job = w.job_id
          ? await this.boss.getJobById(AGGREGATE_BUILD_QUEUE, w.job_id).catch(() => null)
          : null;
        if (job && (job.state === "created" || job.state === "active" || job.state === "retry"))
          continue;
        await this.sql.begin((tx) => this.send(tx, w.id));
        resent++;
      }
    }
    return { interrupted: interrupted.length, resent };
  }

  /**
   * Delete files no query can still be reading, once the grace period has passed: superseded and
   * discarded builds (rows too), failed builds but the latest of each aggregate, deleted
   * aggregates' folders, and abandoned temporary files.
   */
  async purge(): Promise<{ files: number; folders: number }> {
    const grace = `${this.config.aggregates.graceMs} milliseconds`;
    const old: { id: string; aggregate_id: string; file: string | null }[] = await this.sql`
      SELECT id, aggregate_id, file FROM aggregate_builds b
      WHERE ended_at < now() - ${grace}::interval
        AND (status IN ('superseded', 'discarded')
          OR (status = 'failed' AND EXISTS (
            SELECT 1 FROM aggregate_builds n
            WHERE n.aggregate_id = b.aggregate_id AND n.requested_at > b.requested_at)))`;
    let files = 0;
    for (const b of old) {
      if (b.file) {
        await unlink(this.fileOf(b.aggregate_id, b.file)).catch(() => {});
        files++;
      }
      await this.sql`DELETE FROM aggregate_builds WHERE id = ${b.id}`;
    }
    const trash: { aggregate_id: string }[] = await this.sql`
      SELECT aggregate_id FROM aggregate_trash WHERE deleted_at < now() - ${grace}::interval`;
    for (const t of trash) {
      rmSync(join(this.dir, t.aggregate_id), { recursive: true, force: true });
      await this.sql`DELETE FROM aggregate_trash WHERE aggregate_id = ${t.aggregate_id}`;
    }
    // A temporary file may belong to a build still running for up to its timeout.
    const cutoff =
      Date.now() -
      Math.max(this.config.aggregates.graceMs, this.config.aggregates.timeoutMs + 5 * 60_000);
    for (const folder of safeList(this.dir))
      for (const f of safeList(join(this.dir, folder))) {
        if (!/\.tmp(\.wal)?$/.test(f)) continue;
        const path = join(this.dir, folder, f);
        try {
          if (statSync(path).mtimeMs < cutoff) {
            rmSync(path, { force: true });
            files++;
          }
        } catch {}
      }
    return { files, folders: trash.length };
  }

  /** Status and details of a model's aggregates, for admins (null: no such model). */
  async list(modelId: string): Promise<Aggregate[] | null> {
    const view = await this.view(modelId);
    if (!view) return null;
    const rows = await this.rows(modelId, false);
    return this.describe(view, rows);
  }

  async describe(view: ModelView, rows: AggregateRow[]): Promise<Aggregate[]> {
    const ids = rows.map((r) => r.id);
    const ready = await this.readyBuilds(ids);
    const pending: { aggregate_id: string }[] = ids.length
      ? await this.sql`SELECT DISTINCT aggregate_id FROM aggregate_builds
                       WHERE aggregate_id IN ${this.sql(ids)} AND status IN ('queued', 'building')`
      : [];
    const latest: BuildRow[] = ids.length
      ? await this.sql`
          SELECT DISTINCT ON (aggregate_id) * FROM aggregate_builds
          WHERE aggregate_id IN ${this.sql(ids)} AND status IN ('ready', 'failed', 'superseded')
          ORDER BY aggregate_id, requested_at DESC`
      : [];
    const building = new Set(pending.map((p) => p.aggregate_id));
    return rows.map((row) => {
      const a = this.assess(view, row, ready.get(row.id));
      const last = latest.find((l) => l.aggregate_id === row.id);
      const built = ready.get(row.id);
      const status: AggregateStatus = !row.enabled
        ? "disabled"
        : a.problems.length
          ? "invalid"
          : a.fresh
            ? "ready"
            : building.has(row.id)
              ? "building"
              : last?.status === "failed"
                ? "failed"
                : "stale";
      return {
        id: row.id,
        modelId: row.model_id,
        label: row.label,
        ...a.def,
        enabled: row.enabled,
        autoRefresh: row.auto_refresh,
        status,
        building: building.has(row.id),
        problems: a.problems,
        lastBuild: built?.ended_at
          ? {
              builtAt: built.ended_at.toISOString(),
              rows: num(built.rows),
              bytes: num(built.bytes),
              factRows: built.fact_rows === null ? null : num(built.fact_rows),
            }
          : null,
        lastError: last?.status === "failed" ? (last.error ?? "The build failed") : null,
        hits: num(row.hits),
        lastUsedAt: row.last_used_at ? row.last_used_at.toISOString() : null,
        createdAt: row.created_at.toISOString(),
        updatedAt: row.updated_at.toISOString(),
      };
    });
  }
}

function safeList(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** Run one build in a Worker: cancel on timeout, terminate if it won't stop. */
export function runBuildWorker(
  job: BuildJob,
  timeoutMs: number,
): Promise<BuildReply | { ok: false; code: "timeout"; error: string }> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL("./worker.ts", import.meta.url).href);
    let settled = false;
    let timedOut = false;
    let grace: Timer | undefined;
    const finish = (reply: BuildReply | { ok: false; code: "timeout"; error: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      worker.terminate();
      resolve(reply);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      worker.postMessage("cancel");
      grace = setTimeout(
        () => finish({ ok: false, code: "timeout", error: "timeout" }),
        CANCEL_GRACE_MS,
      );
    }, timeoutMs);
    worker.onmessage = (ev: MessageEvent) => {
      const reply = ev.data as BuildReply;
      finish(timedOut ? { ok: false, code: "timeout", error: "timeout" } : reply);
    };
    worker.onerror = (ev) => finish({ ok: false, code: "failed", error: String(ev.message ?? ev) });
    worker.postMessage(job);
  });
}
