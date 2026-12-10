import {
  alertProblem,
  blockQueries,
  evaluateAlert,
  type MeasureKinds,
  orderedBlocks,
  reportFieldIndex,
  reportFilters,
  validateAnswer,
} from "@quackui/report";
import {
  type AlertResult,
  type FilterValue,
  isDataBlock,
  type ModelDefinition,
  type QueryResult,
  type QuerySpec,
  type ReportDefinition,
  ReportDefinitionSchema,
  type ResolvedPeriod,
  RUN_PARTS,
  type RunAnswers,
  type RunLabels,
  type RunPart,
} from "@quackui/shared";
import type { SQL } from "bun";
import { type BunSqlLike, fromBunSql, type PgBoss } from "pg-boss";
import { type Actor, canEditSchedules, canViewReport, loadActor } from "../access/index.ts";
import type { RunConfig } from "../config.ts";
import { afterRun, type DeliveryPlan, lockScheduleOf } from "../delivery/outbox.ts";
import { errors, HttpError } from "../http.ts";
import { log } from "../log.ts";
import { recordRunEnd } from "../metrics.ts";
import type { Loaded, QueryContext } from "../query/service.ts";
import { measureKinds, measureKindsOf } from "../reports/routes.ts";
import { parseJson } from "../sources/repo.ts";
import { UsageRecorder } from "../usage/recorder.ts";

export const RUN_QUEUE = "reports.run";
export const SCHEDULED_QUEUE = "reports.scheduled";
export const RUNS_RECONCILE_QUEUE = "reports.runs.reconcile";
export const SCHEDULES_RECONCILE_QUEUE = "reports.schedules.reconcile";
export const RUNS_PURGE_QUEUE = "reports.runs.purge";

export type Boss = Pick<
  PgBoss,
  "send" | "schedule" | "unschedule" | "getSchedules" | "previewSchedule" | "getJobById"
>;

/** What a run needs from the query service: one pinned model version, queries prepared on it. */
export type QueryRunner = {
  /**
   * Loads the version and the row access of `as`, the user the run executes as, and the
   * aggregates every query of the run may read.
   */
  loadPinned(as: Actor, modelId: string): Promise<Loaded>;
  prepare(
    loaded: Loaded,
    spec: QuerySpec,
    asOf?: Date,
    context?: QueryContext,
  ): {
    sql: string;
    params: FilterValue[];
    resolvedPeriods: ResolvedPeriod[];
    run: (signal?: AbortSignal) => Promise<QueryResult>;
  };
};

type ReportRow = {
  id: string;
  name: string;
  model_id: string;
  definition: unknown;
  revision: number;
};

export type Trigger =
  | { kind: "manual"; userId: string | null }
  | {
      kind: "schedule";
      scheduleId: string;
      scheduleName: string;
      scheduledFor: Date | null;
      jobId: string;
      /** The schedule's owner when the turn fired: the run executes as them. */
      ownerId: string | null;
      /** The schedule's zone, which also decides period dates (design D4). */
      timeZone: string;
      /** The schedule's deliveries and alert at this turn. */
      plan?: DeliveryPlan;
    };

const pgCode = (err: unknown) => {
  const e = err as { errno?: string; code?: string };
  return e?.errno ?? e?.code;
};

/** The current version and the kinds of its measure columns, as alerts are checked against. */
export async function currentModelKinds(
  sql: SQL,
  modelId: string,
): Promise<{ model: ModelDefinition; kinds: MeasureKinds }> {
  const model = await currentModel(sql, modelId);
  const [m]: { current_version: number }[] = await sql`
    SELECT current_version FROM models WHERE id = ${modelId}`;
  return { model, kinds: await measureKinds(sql, modelId, m?.current_version ?? 0, model) };
}

/** The model's current version definition, as a report's prompts are checked against it. */
export async function currentModel(sql: SQL, modelId: string): Promise<ModelDefinition> {
  const [v]: { definition: unknown }[] = await sql`
    SELECT v.definition FROM models m
    JOIN model_versions v ON v.model_id = m.id AND v.version = m.current_version
    WHERE m.id = ${modelId}`;
  const model = parseJson<ModelDefinition>(v?.definition);
  if (!model) throw errors.notFound("Model not found");
  return model;
}

/**
 * Checks prompt answers against a report: each answer must be for one of its prompts and fit
 * it, and every required prompt must end up answered or defaulted.
 */
export function answerProblem(
  def: ReportDefinition,
  model: ModelDefinition,
  answers: RunAnswers,
): { code: "invalid_answer" | "prompt_required"; message: string } | null {
  const labels = reportFieldIndex(model, def);
  const promptLabel = (id: string) => {
    const f = def.filters.find((x) => x.id === id);
    return f?.prompt?.label ?? (f ? (labels.get(f.field)?.label ?? f.field) : id);
  };
  for (const [id, values] of Object.entries(answers)) {
    const filter = def.filters.find((f) => f.id === id && f.prompt);
    if (!filter) return { code: "invalid_answer", message: `There's no prompt "${id}"` };
    if (values === null) {
      if (filter.prompt?.required)
        return { code: "prompt_required", message: `"${promptLabel(id)}" needs an answer` };
      continue;
    }
    if (!values.length) continue;
    const bad = validateAnswer(filter, values, model, def);
    if (bad) return { code: "invalid_answer", message: `${promptLabel(id)}: ${bad}` };
  }
  const { waiting } = reportFilters(def, answers);
  if (waiting.length)
    return {
      code: "prompt_required",
      message: `${waiting.map((p) => `"${promptLabel(p)}"`).join(" and ")} ${waiting.length === 1 ? "needs" : "need"} an answer`,
    };
  return null;
}

/** Labels a run's snapshot needs, from the pinned model version. */
export function runLabels(def: ReportDefinition, model: ModelDefinition): RunLabels {
  const index = reportFieldIndex(model, def);
  const fields: Record<string, string> = {};
  for (const [id, f] of index) fields[id] = f.label;
  const prompts: Record<string, string> = {};
  for (const f of def.filters)
    if (f.prompt) prompts[f.id] = f.prompt.label ?? index.get(f.field)?.label ?? f.field;
  return { fields, prompts };
}

/** pg-boss on a Bun transaction, so a job is sent in the same transaction as its run. */
export const bossDb = (tx: SQL) => fromBunSql(tx as unknown as BunSqlLike);

type AbortReason = "cancel" | "timeout" | "interrupted";

export const OWNER_UNAVAILABLE =
  "The schedule's owner can't run it any more; someone who can edit the report's schedules must save it";

export class RunService {
  boss: Boss | null = null;
  /** Every run this process is executing, from before its claim until it is done. */
  private readonly active = new Map<string, AbortController>();
  /** Counts queued runs (report-usage-statistics); shared with the routes and schedules. */
  readonly usage: UsageRecorder;

  constructor(
    private readonly sql: SQL,
    readonly config: RunConfig,
    private readonly queries: QueryRunner,
    usage?: UsageRecorder,
  ) {
    this.usage = usage ?? new UsageRecorder(sql);
  }

  private needBoss(): Boss {
    if (!this.boss) throw new HttpError(503, "jobs_unavailable", "Runs aren't available yet");
    return this.boss;
  }

  async log(runId: string, level: "info" | "warn" | "error", message: string, blockId?: string) {
    try {
      await this.sql`
        INSERT INTO run_logs (run_id, level, message, block_id)
        VALUES (${runId}, ${level}, ${message}, ${blockId ?? null})`;
    } catch (err) {
      if (pgCode(err) !== "23503") throw err; // the run was deleted with its report
    }
  }

  async report(reportId: string): Promise<ReportRow> {
    const [r]: ReportRow[] = await this.sql`
      SELECT id, name::text AS name, model_id, definition, revision FROM reports WHERE id = ${reportId}`;
    if (!r) throw errors.notFound("Report not found");
    return r;
  }

  /** Checks answers, then records a queued run and sends its job in one transaction. */
  async start(reportId: string, answers: RunAnswers, trigger: Trigger): Promise<string> {
    const r = await this.report(reportId);
    const def = ReportDefinitionSchema.parse(parseJson(r.definition));
    const problem = answerProblem(def, await currentModel(this.sql, r.model_id), answers);
    if (problem) throw new HttpError(400, problem.code, problem.message);
    const id = await this.enqueue(r, def, answers, trigger);
    // After commit, so a count that fails can't undo the run.
    this.usage.run(r.id);
    return id;
  }

  async enqueue(
    r: ReportRow,
    def: ReportDefinition,
    answers: RunAnswers,
    trigger: Trigger,
    tx?: SQL,
  ): Promise<string> {
    const boss = this.needBoss();
    const go = async (t: SQL) => {
      const s = trigger.kind === "schedule" ? trigger : null;
      const [run]: { id: string }[] = await t`
        INSERT INTO report_runs (report_id, report_name, trigger, schedule_id, schedule_name,
          scheduled_for, trigger_job_id, requested_by, run_as, status, answers, definition,
          report_revision, model_id, period_zone, delivery_plan)
        VALUES (${r.id}, ${r.name}, ${trigger.kind}, ${s?.scheduleId ?? null}, ${s?.scheduleName ?? null},
          ${s?.scheduledFor ?? null}, ${s?.jobId ?? null},
          ${trigger.kind === "manual" ? trigger.userId : null},
          ${trigger.kind === "manual" ? trigger.userId : trigger.ownerId}, 'queued',
          ${JSON.stringify(answers)}::jsonb, ${JSON.stringify(def)}::jsonb, ${r.revision}, ${r.model_id},
          ${s ? s.timeZone : (def.timeZone ?? "UTC")}, ${s?.plan ? JSON.stringify(s.plan) : null}::jsonb)
        RETURNING id`;
      const id = (run as { id: string }).id;
      const jobId = await boss.send(
        RUN_QUEUE,
        { runId: id },
        {
          db: bossDb(t),
          retryLimit: 0,
          expireInSeconds: Math.ceil(this.config.timeoutMs / 1000) + 60,
        },
      );
      if (!jobId) throw new Error("pg-boss didn't queue the run");
      await t`UPDATE report_runs SET job_id = ${jobId} WHERE id = ${id}`;
      await t`INSERT INTO run_logs (run_id, level, message) VALUES (${id}, 'info', ${
        s ? `Queued by schedule "${s.scheduleName}"` : "Queued"
      })`;
      return id;
    };
    return tx ? go(tx) : this.sql.begin(go);
  }

  /** Executes a queued run (the reports.run worker). `jobSignal` aborts on expiry or shutdown. */
  async execute(runId: string, jobSignal?: AbortSignal): Promise<void> {
    // An expired or stopped job leaves the run queued; reconcile fails it.
    if (jobSignal?.aborted) return;
    if (this.active.has(runId)) return; // already being executed here
    const ctrl = new AbortController();
    // Before the claim: reconcile ends a running run that isn't here.
    this.active.set(runId, ctrl);
    try {
      await this.claimAndRun(runId, ctrl, jobSignal);
    } finally {
      this.active.delete(runId);
    }
  }

  private async claimAndRun(
    runId: string,
    ctrl: AbortController,
    jobSignal?: AbortSignal,
  ): Promise<void> {
    const [run]: {
      report_id: string;
      model_id: string;
      definition: unknown;
      answers: unknown;
      started_at: Date;
      trigger: "manual" | "schedule";
      run_as: string | null;
      period_zone: string | null;
      as_of: Date;
      delivery_plan: unknown;
    }[] = await this.sql`
      UPDATE report_runs SET status = 'running', started_at = now(), as_of = now()
      WHERE id = ${runId} AND status = 'queued'
      RETURNING report_id, model_id, definition, answers, started_at, trigger, run_as, period_zone, as_of, delivery_plan`;
    if (!run) return; // cancelled, or already handled

    const abort = (reason: AbortReason) => {
      if (!ctrl.signal.aborted) ctrl.abort(reason);
    };
    const t0 = performance.now();
    const onJob = () =>
      abort(performance.now() - t0 >= this.config.timeoutMs - 1000 ? "timeout" : "interrupted");
    jobSignal?.addEventListener("abort", onJob, { once: true });
    if (jobSignal?.aborted) onJob(); // aborted while the claim ran
    const timer = setTimeout(() => abort("timeout"), this.config.timeoutMs);
    try {
      const [flag]: { c: Date | null }[] = await this.sql`
        SELECT cancel_requested_at AS c FROM report_runs WHERE id = ${runId}`;
      if (!flag) return; // deleted
      if (flag.c) abort("cancel");
      // The run acts as run_as, checked now against current access, before any query (D7).
      const refused = await this.refusal(run);
      if (refused) {
        await this.log(runId, "error", refused.error);
        await this.finish(runId, refused, ctrl.signal);
        return;
      }
      await this.log(runId, "info", "Started");
      const outcome = await this.runBlocks(runId, run, ctrl.signal);
      await this.finish(runId, outcome, ctrl.signal);
    } catch (err) {
      log.error("run failed unexpectedly", { runId, err: String(err) });
      await this.finish(runId, { status: "failed", code: "internal", error: String(err) });
    } finally {
      clearTimeout(timer);
      jobSignal?.removeEventListener("abort", onJob);
    }
  }

  private async refusal(run: {
    trigger: "manual" | "schedule";
    run_as: string | null;
    report_id: string;
  }): Promise<Extract<Outcome, { status: "failed" }> | null> {
    if (run.trigger === "schedule") {
      if (await canEditSchedules(this.sql, run.run_as, run.report_id)) return null;
      return { status: "failed", code: "owner_unavailable", error: OWNER_UNAVAILABLE };
    }
    if (await canViewReport(this.sql, run.run_as, run.report_id)) return null;
    return {
      status: "failed",
      code: "access_denied",
      error: "The person who started this run can no longer view the report",
    };
  }

  private async runBlocks(
    runId: string,
    run: {
      run_as: string | null;
      report_id: string;
      model_id: string;
      definition: unknown;
      answers: unknown;
      period_zone: string | null;
      as_of: Date;
      delivery_plan: unknown;
    },
    signal: AbortSignal,
  ): Promise<Outcome> {
    // One instant and one zone for every query of the run, however long it takes.
    const clock = { asOf: run.as_of, timeZone: run.period_zone ?? "UTC" };
    const periods = new Map<string, ResolvedPeriod>();
    const record = async (found: ResolvedPeriod[]) => {
      let added = false;
      for (const p of found) {
        const key = JSON.stringify([p.field, p.period]);
        if (!periods.has(key)) {
          periods.set(key, p);
          added = true;
        }
      }
      if (added)
        await this.sql`UPDATE report_runs SET resolved_periods = ${JSON.stringify([
          ...periods.values(),
        ])}::jsonb WHERE id = ${runId}`;
    };
    let loaded: Loaded;
    try {
      // The row filter of run_as, evaluated now and used for the whole run (D8).
      const as = await loadActor(this.sql, run.run_as);
      if (!as)
        return { status: "failed", code: "access_denied", error: "The run has no user to act as" };
      loaded = await this.queries.loadPinned(as, run.model_id);
    } catch (err) {
      const e = err instanceof HttpError ? err : null;
      return { status: "failed", code: e?.code ?? "internal", error: e?.message ?? String(err) };
    }
    const def = ReportDefinitionSchema.parse(parseJson(run.definition));
    const answers = (parseJson<RunAnswers>(run.answers) ?? {}) as RunAnswers;
    await this.sql`
      UPDATE report_runs SET model_version = ${loaded.version},
        labels = ${JSON.stringify(runLabels(def, loaded.definition))}::jsonb,
        access_key = ${loaded.rows.accessKey}
      WHERE id = ${runId}`;
    await this.log(runId, "info", `Using model version ${loaded.version}`);

    // The alert is judged on results in memory, so it doesn't matter whether rows are kept.
    const alert = parseJson<DeliveryPlan>(run.delivery_plan)?.alert ?? null;
    const fieldLabels = runLabels(def, loaded.definition).fields;
    const judge = (input: Parameters<typeof evaluateAlert>[4]) =>
      alert &&
      evaluateAlert(
        alert,
        def,
        (id) => fieldLabels[id] ?? id,
        alertProblem(
          alert,
          def,
          loaded.definition,
          measureKindsOf(loaded.definition, (alias) => loaded.catalogs?.[alias]?.catalog),
        ),
        input,
      );
    let alertResult = judge({ status: "not_run" });

    let seq = 0;
    let ok = 0;
    let failed = 0;
    let stored = 0;
    for (const block of orderedBlocks(def)) {
      if (!isDataBlock(block)) continue;
      if (signal.aborted) break;
      const q = blockQueries(block, def, loaded.definition, {
        answers,
        timeZone: clock.timeZone,
      });
      const name = block.title || `${block.type} ${block.id}`;
      if (q.kind === "incomplete") {
        await this.log(runId, "info", `Skipped "${name}": not set up`, block.id);
        continue;
      }
      if (q.kind === "waiting")
        return {
          status: "failed",
          code: "prompt_required",
          error: "A required prompt has no answer",
        };
      if (q.kind === "invalid") {
        failed++;
        if (block.id === alert?.blockId) alertResult = judge({ status: "failed" });
        await this.log(runId, "error", `"${name}": ${q.message}`, block.id);
        continue;
      }
      let blockFailed = false;
      let cancelled = false;
      let main: QueryResult | undefined;
      for (const part of RUN_PARTS) {
        const spec = q.specs[part];
        if (!spec) continue;
        if (signal.aborted) {
          cancelled = true;
          break;
        }
        seq++;
        const r = await this.runQuery(
          runId,
          seq,
          block.id,
          part,
          loaded,
          spec,
          signal,
          stored,
          clock.asOf,
          record,
          { origin: "run", reportId: run.report_id, runId },
        );
        stored += r.bytes;
        if (part === "main" && block.id === alert?.blockId) main = r.result;
        if (r.omitted)
          await this.log(
            runId,
            "warn",
            `"${name}": rows not kept, the run's results reached ${Math.round(this.config.maxBytes / 1024 / 1024)} MB`,
            block.id,
          );
        if (r.status === "cancelled") {
          cancelled = true;
          break;
        }
        if (r.status === "error") {
          blockFailed = true;
          await this.log(runId, "error", `"${name}": ${r.error}`, block.id);
        }
      }
      if (cancelled) break;
      if (block.id === alert?.blockId)
        alertResult = judge(blockFailed || !main ? { status: "failed" } : { status: "ok", main });
      if (blockFailed) failed++;
      else {
        ok++;
        await this.log(runId, "info", `Finished "${name}"`, block.id);
      }
    }
    if (signal.aborted) return { status: "aborted" };
    if (!ok && !failed)
      return { status: "failed", code: "nothing_to_run", error: "No block is set up" };
    if (!ok) return { status: "failed", code: "blocks_failed", error: "Every block failed" };
    return { status: failed ? "partial" : "succeeded", alert: alertResult };
  }

  private async runQuery(
    runId: string,
    seq: number,
    blockId: string,
    part: RunPart,
    loaded: Loaded,
    spec: QuerySpec,
    signal: AbortSignal,
    stored: number,
    asOf: Date,
    record: (periods: ResolvedPeriod[]) => Promise<void>,
    context: QueryContext,
  ): Promise<{
    status: "ok" | "error" | "cancelled";
    bytes: number;
    omitted: boolean;
    error?: string;
    result?: QueryResult;
  }> {
    let prepared: ReturnType<QueryRunner["prepare"]>;
    try {
      prepared = this.queries.prepare(loaded, spec, asOf, context);
    } catch (err) {
      const e = err instanceof HttpError ? err : null;
      const message = e?.message ?? String(err);
      await this.insertQuery(
        runId,
        seq,
        blockId,
        part,
        null,
        null,
        "error",
        e?.code ?? "internal",
        message,
      );
      return { status: "error", bytes: 0, omitted: false, error: message };
    }
    await record(prepared.resolvedPeriods);
    await this.insertQuery(runId, seq, blockId, part, prepared.sql, prepared.params, "running");
    const t0 = performance.now();
    try {
      const result = await prepared.run(signal);
      const ms = Math.round(performance.now() - t0);
      if (signal.aborted) {
        await this.sql`UPDATE run_queries SET status = 'cancelled', duration_ms = ${ms}
          WHERE run_id = ${runId} AND seq = ${seq}`;
        return { status: "cancelled", bytes: 0, omitted: false };
      }
      const text = JSON.stringify(result);
      const bytes = Buffer.byteLength(text);
      const keep = stored + bytes <= this.config.maxBytes;
      await this.sql`
        UPDATE run_queries SET status = 'ok', duration_ms = ${ms}, row_count = ${result.rowCount},
          truncated = ${result.truncated},
          limited_partitions = ${result.limitedPartitions ? JSON.stringify(result.limitedPartitions) : null}::jsonb,
          result = ${keep ? text : null}::jsonb,
          result_omitted = ${!keep}
        WHERE run_id = ${runId} AND seq = ${seq}`;
      if (keep)
        await this
          .sql`UPDATE report_runs SET stored_bytes = stored_bytes + ${bytes} WHERE id = ${runId}`;
      return { status: "ok", bytes: keep ? bytes : 0, omitted: !keep, result };
    } catch (err) {
      const ms = Math.round(performance.now() - t0);
      if (signal.aborted) {
        await this.sql`UPDATE run_queries SET status = 'cancelled', duration_ms = ${ms}
          WHERE run_id = ${runId} AND seq = ${seq}`;
        return { status: "cancelled", bytes: 0, omitted: false };
      }
      const e = err instanceof HttpError ? err : null;
      const message = e?.message ?? String(err);
      await this.sql`
        UPDATE run_queries SET status = 'error', duration_ms = ${ms},
          error_code = ${e?.code ?? "internal"}, error = ${message}
        WHERE run_id = ${runId} AND seq = ${seq}`;
      return { status: "error", bytes: 0, omitted: false, error: message };
    }
  }

  private async insertQuery(
    runId: string,
    seq: number,
    blockId: string,
    part: RunPart,
    sqlText: string | null,
    params: FilterValue[] | null,
    status: "running" | "error",
    code: string | null = null,
    error: string | null = null,
  ) {
    try {
      await this.sql`
        INSERT INTO run_queries (run_id, seq, block_id, part, status, sql, params, error_code, error)
        VALUES (${runId}, ${seq}, ${blockId}, ${part}, ${status}, ${sqlText},
          ${params ? JSON.stringify(params) : null}::jsonb, ${code}, ${error})`;
    } catch (err) {
      // The run went with its report: stop it.
      if (pgCode(err) === "23503") this.active.get(runId)?.abort("cancel");
      else throw err;
    }
  }

  /** Records the final status; a cancel requested meanwhile wins. Only a running run changes. */
  private async finish(runId: string, outcome: Outcome, signal?: AbortSignal) {
    let status: string = outcome.status;
    let code: string | null = outcome.status === "failed" ? outcome.code : null;
    let error: string | null = outcome.status === "failed" ? outcome.error : null;
    if (outcome.status === "aborted") {
      const reason = signal?.reason as AbortReason | undefined;
      if (reason === "timeout") {
        status = "failed";
        code = "run_timeout";
        error = `The run took longer than ${Math.round(this.config.timeoutMs / 1000)} seconds`;
      } else if (reason === "interrupted") {
        status = "failed";
        code = "interrupted";
        error = "The run was interrupted by a restart";
      } else status = "cancelled";
    }
    const evaluated = "alert" in outcome ? (outcome.alert ?? null) : null;
    const done = await this.sql.begin(async (tx) => {
      await lockScheduleOf(tx, runId);
      const [row]: { status: string; duration_ms: number; trigger: string }[] = await tx`
      UPDATE report_runs SET
        status = CASE WHEN cancel_requested_at IS NOT NULL THEN 'cancelled' ELSE ${status} END,
        error_code = CASE WHEN cancel_requested_at IS NOT NULL THEN NULL ELSE ${code} END,
        error = CASE WHEN cancel_requested_at IS NOT NULL THEN NULL ELSE ${error} END,
        finished_at = now(),
        duration_ms = round(extract(epoch FROM now() - coalesce(started_at, queued_at)) * 1000)
      WHERE id = ${runId} AND status = 'running'
      RETURNING status, duration_ms, trigger`;
      if (row) await afterRun(tx, this.boss, runId, evaluated);
      return row;
    });
    if (done) recordRunEnd(done.trigger, done.status, Number(done.duration_ms));
    if (done)
      await this.log(
        runId,
        done.status === "failed" ? "error" : done.status === "partial" ? "warn" : "info",
        `Finished: ${done.status}${code && done.status === "failed" ? ` (${code})` : ""} in ${(done.duration_ms / 1000).toFixed(1)}s`,
      );
  }

  /** Requests a cancel: a queued run is cancelled now; a running one stops at its next check. */
  async cancel(runId: string, by: { id: string; name: string }): Promise<void> {
    // One conditional statement, so a run that finishes meanwhile is never marked.
    const r = await this.sql.begin(async (tx) => {
      await lockScheduleOf(tx, runId);
      const [row]: { status: string; trigger: string }[] = await tx`
      UPDATE report_runs SET
        cancel_requested_at = coalesce(cancel_requested_at, now()),
        status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE status END,
        finished_at = CASE WHEN status = 'queued' THEN now() ELSE finished_at END,
        duration_ms = CASE WHEN status = 'queued' THEN 0 ELSE duration_ms END
      WHERE id = ${runId} AND status IN ('queued', 'running')
      RETURNING status, trigger`;
      if (row?.status === "cancelled") await afterRun(tx, this.boss, runId);
      return row;
    });
    if (!r) {
      const [now]: { status: string }[] = await this.sql`
        SELECT status FROM report_runs WHERE id = ${runId}`;
      if (!now) throw errors.notFound("Run not found");
      if (now.status === "cancelled") return;
      throw new HttpError(409, "run_finished", "This run has already finished");
    }
    // A queued run ends here; a running one ends in finish().
    if (r.status === "cancelled") recordRunEnd(r.trigger, "cancelled");
    this.active.get(runId)?.abort("cancel");
    await this.log(
      runId,
      "warn",
      `Cancelled by ${by.name}${r.status === "cancelled" ? " before it started" : ""}`,
    );
  }

  /**
   * Requests a cancel of each run in the caller's transaction (user deletion): queued ones are
   * cancelled now, running ones stop at their next check. Call `abortRuns` after commit, and
   * `recordRunEnd` for each returned trigger (the queued runs it cancelled).
   */
  async cancelIn(tx: SQL, runIds: string[], message: string): Promise<string[]> {
    const ended: string[] = [];
    for (const runId of [...runIds].sort()) {
      await lockScheduleOf(tx, runId);
      const [row]: { status: string; trigger: string }[] = await tx`
        UPDATE report_runs SET
          cancel_requested_at = coalesce(cancel_requested_at, now()),
          status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE status END,
          finished_at = CASE WHEN status = 'queued' THEN now() ELSE finished_at END,
          duration_ms = CASE WHEN status = 'queued' THEN 0 ELSE duration_ms END
        WHERE id = ${runId} AND status IN ('queued', 'running')
        RETURNING status, trigger`;
      if (!row) continue;
      if (row.status === "cancelled") {
        await afterRun(tx, this.boss, runId);
        ended.push(row.trigger);
      }
      await tx`INSERT INTO run_logs (run_id, level, message) VALUES (${runId}, 'warn', ${message})`;
    }
    return ended;
  }

  /** Aborts runs in this process (report deletion). */
  abortRuns(ids: string[]) {
    for (const id of ids) this.active.get(id)?.abort("cancel");
  }

  /** Ends a running run that nothing is executing; a requested cancel wins. */
  private async endLeftBehind(runId: string, error: string): Promise<boolean> {
    const ended = await this.sql.begin(async (tx) => {
      await lockScheduleOf(tx, runId);
      // duration_ms is an integer: a run left behind for weeks must still end.
      const [row]: { status: string; trigger: string; duration_ms: number }[] = await tx`
        UPDATE report_runs SET
          status = CASE WHEN cancel_requested_at IS NOT NULL THEN 'cancelled' ELSE 'failed' END,
          error_code = CASE WHEN cancel_requested_at IS NOT NULL THEN NULL ELSE 'interrupted' END,
          error = CASE WHEN cancel_requested_at IS NOT NULL THEN NULL ELSE ${error} END,
          finished_at = now(),
          duration_ms = least(2147483647,
            round(extract(epoch FROM now() - coalesce(started_at, queued_at)) * 1000))
        WHERE id = ${runId} AND status = 'running'
        RETURNING status, trigger, duration_ms`;
      if (!row) return null;
      const cancelled = row.status === "cancelled";
      await tx`
        UPDATE run_queries SET status = ${cancelled ? "cancelled" : "error"},
          error_code = ${cancelled ? null : "interrupted"}, error = ${cancelled ? null : error}
        WHERE run_id = ${runId} AND status = 'running'`;
      await tx`INSERT INTO run_logs (run_id, level, message)
        VALUES (${runId}, ${cancelled ? "warn" : "error"}, ${error})`;
      await afterRun(tx, this.boss, runId);
      return row;
    });
    if (!ended) return false;
    recordRunEnd(ended.trigger, ended.status, Number(ended.duration_ms));
    return true;
  }

  /**
   * Ends runs that can no longer finish: running runs that nothing is executing (at startup, every
   * running run: there is a single API instance), and queued runs whose job is gone or finished.
   */
  async reconcile(startup = false): Promise<number> {
    let n = 0;
    const running: { id: string }[] = await this.sql`
      SELECT id FROM report_runs WHERE status = 'running'
        AND (${startup} OR coalesce(started_at, queued_at) < now() - interval '30 seconds')`;
    for (const { id } of running) {
      // Checked after the read: a run executing now was registered before it became running.
      if (!startup && this.active.has(id)) continue;
      try {
        const ended = await this.endLeftBehind(
          id,
          startup
            ? "The run was interrupted by a restart"
            : "The run stopped before its result could be recorded",
        );
        if (ended) n++;
      } catch (err) {
        // The others still end; this one is tried again next time.
        log.error("couldn't end a left-behind run", { runId: id, err: String(err) });
      }
    }
    if (startup)
      // Queries left running by runs that had already ended never finished either. A run that
      // couldn't be ended keeps its own for the next try.
      await this.sql`
        UPDATE run_queries SET status = 'error', error_code = 'interrupted',
          error = 'Interrupted by a restart'
        WHERE status = 'running'
          AND NOT EXISTS (SELECT 1 FROM report_runs r WHERE r.id = run_id AND r.status = 'running')`;
    const boss = this.boss;
    if (!boss) return n;
    const queued: { id: string; job_id: string | null }[] = await this.sql`
      SELECT id, job_id FROM report_runs
      WHERE status = 'queued' AND queued_at < now() - interval '30 seconds'`;
    for (const r of queued) {
      const job = r.job_id ? await boss.getJobById(RUN_QUEUE, r.job_id) : null;
      if (job && (job.state === "created" || job.state === "retry" || job.state === "active"))
        continue;
      n += await this.sql
        .begin(async (tx) => {
          await lockScheduleOf(tx, r.id);
          const rows: { trigger: string }[] = await tx`
        UPDATE report_runs SET status = 'failed', error_code = 'interrupted',
          error = 'The run''s job was lost', finished_at = now(), duration_ms = 0
        WHERE id = ${r.id} AND status = 'queued' RETURNING trigger`;
          if (rows.length) await afterRun(tx, boss, r.id);
          return rows;
        })
        .then((rows) => {
          for (const row of rows) recordRunEnd(row.trigger, "failed");
          return rows.length;
        });
    }
    return n;
  }

  /**
   * Keeps the newest finished runs of each report's manual runs, of each of its schedules, and of
   * its deleted schedules together (null schedule_id), so none pushes out another's. Deletes the
   * rest once nothing of theirs is still being delivered.
   */
  async purge(): Promise<number> {
    const rows = await this.sql`
      DELETE FROM report_runs WHERE id IN (
        SELECT id FROM (
          SELECT id, row_number() OVER (
            PARTITION BY report_id, trigger, schedule_id ORDER BY queued_at DESC, id DESC) AS n
          FROM report_runs WHERE status NOT IN ('queued', 'running')
        ) ranked WHERE n > ${this.config.retention}
      ) AND NOT EXISTS (
        SELECT 1 FROM deliveries d WHERE d.run_id = report_runs.id AND d.status = 'pending'
      ) RETURNING id`;
    return rows.length;
  }
}

type Outcome =
  | { status: "succeeded" | "partial"; alert: AlertResult | null }
  | { status: "aborted" }
  | { status: "failed"; code: string; error: string };
