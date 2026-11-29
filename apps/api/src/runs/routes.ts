import { visibleModel } from "@quackui/query";
import { alertText } from "@quackui/report";
import {
  type AlertResult,
  type QueryResult,
  type ReportDefinition,
  ReportDefinitionReadSchema,
  type ResolvedPeriodInfo,
  type ResultValue,
  RUN_LIST_MAX,
  RUN_STATUSES,
  type RunAnswers,
  type RunDetail,
  type RunLabels,
  type RunPart,
  type RunStatus,
  type RunSummary,
  SchedulePreviewRequestSchema,
  ScheduleRequestSchema,
  StartRunRequestSchema,
} from "@quackui/shared";
import type { SQL } from "bun";
import { dataRestricted } from "../access/columns.ts";
import {
  type Actor,
  EDIT,
  type Level,
  NONE,
  reportLevel,
  reportLevels,
  requireReport,
} from "../access/index.ts";
import { type RunAccessRow, rowAccess, runDataChecker } from "../access/rows.ts";
import { type Ctx, errors, type Handler, hasRole, json } from "../http.ts";
import { parseJson, UUID_RE } from "../sources/repo.ts";
import { currentModel, runLabels } from "./service.ts";

type RunRow = {
  id: string;
  report_id: string;
  model_id: string;
  access_key: string | null;
  report_name: string;
  trigger: "manual" | "schedule";
  requested_by: string | null;
  requested_by_name: string | null;
  schedule_id: string | null;
  schedule_name: string | null;
  scheduled_for: Date | null;
  status: RunStatus;
  error_code: string | null;
  error: string | null;
  cancel_requested_at: Date | null;
  queued_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
  duration_ms: number | null;
  cursor: string;
};

const iso = (d: Date | null) => (d ? d.toISOString() : null);

function idParam(params: Record<string, string>, what: string): string {
  const id = params.id ?? "";
  if (!UUID_RE.test(id)) throw errors.notFound(`${what} not found`);
  return id.toLowerCase();
}

/** Without access to the run's data only its basic facts remain (row-level security D7). */
function summary(r: RunRow, withheld = false): RunSummary {
  return {
    id: r.id,
    report: { id: r.report_id, name: r.report_name },
    trigger: r.trigger,
    requestedBy: r.requested_by
      ? { id: r.requested_by, displayName: r.requested_by_name ?? "" }
      : null,
    schedule: r.schedule_name ? { id: r.schedule_id, name: r.schedule_name } : null,
    scheduledFor: iso(r.scheduled_for),
    status: r.status,
    errorCode: r.error_code,
    error: withheld ? null : r.error,
    cancelRequested: !!r.cancel_requested_at,
    queuedAt: r.queued_at.toISOString(),
    startedAt: iso(r.started_at),
    finishedAt: iso(r.finished_at),
    durationMs: r.duration_ms,
    ...(withheld ? { dataWithheld: true } : {}),
  };
}

const SELECT = (sql: SQL) => sql`
  SELECT r.id, r.report_id, r.model_id, r.access_key, r.report_name, r.trigger, r.requested_by, u.display_name AS requested_by_name,
    r.schedule_id, r.schedule_name, r.scheduled_for, r.status, r.error_code, r.error,
    r.cancel_requested_at, r.queued_at, r.started_at, r.finished_at, r.duration_ms,
    to_char(r.queued_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' || r.id AS cursor
  FROM report_runs r LEFT JOIN users u ON u.id = r.requested_by`;

/**
 * A run judged readable while it had no access key may have started since the check. The key is
 * written before any query, so once the payload is read, re-read the key: still null means the
 * payload predates execution; otherwise decide again with the key it now has.
 */
export async function stillReadable(
  sql: SQL,
  check: (run: RunAccessRow) => Promise<boolean>,
  run: RunAccessRow,
): Promise<boolean> {
  if (run.access_key !== null) return true;
  const [r]: { access_key: string | null }[] =
    await sql`SELECT access_key FROM report_runs WHERE id = ${run.id}`;
  if (!r || r.access_key === null) return true;
  return check({ ...run, access_key: r.access_key });
}

/**
 * A run's alert. One that never read data has no access key to check, and its condition was
 * worded for the schedule's owner: it is worded again for a reader with fewer fields.
 */
async function shownAlert(
  sql: SQL,
  a: Actor,
  run: RunRow,
  def: ReportDefinition,
  result: AlertResult | null,
): Promise<AlertResult | null> {
  if (!result || run.access_key !== null || hasRole(a, "admin")) return result;
  const { columns } = await rowAccess(sql, a.id, run.model_id);
  if (!columns.hidden.length) return result;
  const model = visibleModel(await currentModel(sql, run.model_id), columns).definition;
  const { fields } = runLabels(def, model);
  return { ...result, condition: alertText(result.alert, def, (id) => fields[id] ?? id) };
}

async function detail(sql: SQL, a: Actor, id: string): Promise<{ run: RunDetail }> {
  const [row]: RunRow[] = await sql`${SELECT(sql)} WHERE r.id = ${id}`;
  if (!row) throw errors.notFound("Run not found");
  const lvl = await reportLevel(sql, a, row.report_id);
  if (lvl === NONE) throw errors.notFound("Run not found");
  const check = runDataChecker(sql, a);
  let withheld = !(await check(row));
  const [extra]: {
    answers: unknown;
    definition: unknown;
    labels: unknown;
    report_revision: number;
    model_id: string;
    model_version: number | null;
    period_zone: string | null;
    as_of: Date | null;
    resolved_periods: unknown;
    alert_result: unknown;
  }[] = await sql`
    SELECT answers, definition, labels, report_revision, model_id, model_version,
      period_zone, as_of, resolved_periods, alert_result
    FROM report_runs WHERE id = ${id}`;
  const queries: {
    seq: number;
    block_id: string;
    part: RunPart;
    status: "running" | "ok" | "error" | "cancelled";
    sql: string | null;
    params: unknown;
    started_at: Date;
    duration_ms: number | null;
    row_count: number | null;
    truncated: boolean | null;
    limited_partitions: unknown;
    result_omitted: boolean;
    error_code: string | null;
    error: string | null;
  }[] = await sql`
    SELECT seq, block_id, part, status, sql, params, started_at, duration_ms, row_count,
      truncated, limited_partitions, result_omitted, error_code, error
    FROM run_queries WHERE run_id = ${id} ORDER BY seq`;
  const logs: {
    seq: string | number;
    at: Date;
    level: "info" | "warn" | "error";
    message: string;
    block_id: string | null;
  }[] = await sql`
    SELECT seq, at, level, message, block_id FROM run_logs WHERE run_id = ${id} ORDER BY seq`;
  if (!withheld && !(await stillReadable(sql, check, row))) withheld = true;
  const e = extra as NonNullable<typeof extra>;
  const definition = ReportDefinitionReadSchema.parse(parseJson(e.definition)) as ReportDefinition;
  return {
    run: {
      ...summary(row, withheld),
      canCancel: row.requested_by === a.id || lvl >= EDIT,
      alert: withheld
        ? null
        : await shownAlert(sql, a, row, definition, parseJson<AlertResult>(e.alert_result)),
      canSend: !withheld && lvl >= EDIT && hasRole(a, "editor"),
      restricted: await dataRestricted(sql, row.model_id),
      answers: (parseJson<RunAnswers>(e.answers) ?? {}) as RunAnswers,
      definition,
      labels: withheld ? null : (parseJson<RunLabels>(e.labels) ?? null),
      reportRevision: e.report_revision,
      modelId: e.model_id,
      modelVersion: e.model_version,
      periodZone: e.period_zone,
      asOf: e.as_of?.toISOString() ?? null,
      resolvedPeriods: withheld
        ? null
        : (parseJson<ResolvedPeriodInfo[]>(e.resolved_periods) ?? null),
      queries: (withheld ? [] : queries).map((q) => ({
        seq: q.seq,
        blockId: q.block_id,
        part: q.part,
        status: q.status,
        sql: q.sql,
        params: parseJson(q.params) ?? null,
        startedAt: q.started_at.toISOString(),
        durationMs: q.duration_ms,
        rowCount: q.row_count,
        truncated: q.truncated,
        limitedPartitions: parseJson<ResultValue[]>(q.limited_partitions) ?? null,
        resultOmitted: q.result_omitted,
        errorCode: q.error_code,
        error: q.error,
      })),
      logs: (withheld ? [] : logs).map((l) => ({
        seq: Number(l.seq),
        at: l.at.toISOString(),
        level: l.level,
        message: l.message,
        blockId: l.block_id,
      })),
    },
  };
}

const actor = (ctx: Ctx): Actor => ctx.user as Actor;

/** A run of a report the actor can view (404 otherwise, like an unknown id). */
async function requireRun(
  sql: SQL,
  a: Actor,
  id: string,
): Promise<{
  requested_by: string | null;
  report_id: string;
  model_id: string;
  access_key: string | null;
  lvl: Level;
}> {
  const [r]: {
    requested_by: string | null;
    report_id: string;
    model_id: string;
    access_key: string | null;
  }[] = await sql`
    SELECT requested_by, report_id, model_id, access_key FROM report_runs WHERE id = ${id}`;
  const lvl = r ? await reportLevel(sql, a, r.report_id) : NONE;
  if (!r || lvl === NONE) throw errors.notFound("Run not found");
  return { ...r, lvl };
}

/** A schedule whose report the actor can view (404), and edit when changing it (403). */
async function requireSchedule(sql: SQL, a: Actor, id: string): Promise<void> {
  const [s]: { report_id: string }[] = await sql`
    SELECT report_id FROM report_schedules WHERE id = ${id}`;
  const lvl = s ? await reportLevel(sql, a, s.report_id) : NONE;
  if (!s || lvl === NONE) throw errors.notFound("Schedule not found");
  if (lvl < EDIT) throw errors.forbidden("You can't change this report's schedules");
}

const CURSOR_RE = /^(\d{4}-\d\d-\d\dT[\d:.]+Z)\|([0-9a-f-]{36})$/i;

export function runRoutes(handler: Handler) {
  return {
    "/api/reports/:id/runs": {
      POST: handler({ access: "viewer", body: StartRunRequestSchema }, async (ctx, body) => {
        const id = idParam(ctx.params, "Report");
        await requireReport(ctx.deps.sql, actor(ctx), id, "view");
        const runId = await ctx.deps.runs.start(id, body.answers ?? {}, {
          kind: "manual",
          userId: ctx.user?.id ?? null,
        });
        return json(await detail(ctx.deps.sql, actor(ctx), runId), { status: 202 });
      }),
    },

    "/api/runs": {
      GET: handler({ access: "viewer" }, async (ctx) => {
        const { sql } = ctx.deps;
        const q = new URL(ctx.req.url).searchParams;
        const reportId = q.get("reportId");
        if (reportId && !UUID_RE.test(reportId)) throw errors.badRequest("Bad reportId");
        const status = q.get("status");
        if (status && !(RUN_STATUSES as readonly string[]).includes(status))
          throw errors.badRequest("Bad status");
        const before = q.get("before");
        const cursor = before ? CURSOR_RE.exec(before) : null;
        if (before && !cursor) throw errors.badRequest("Bad cursor");
        const limit = Math.min(RUN_LIST_MAX, Math.max(1, Number(q.get("limit")) || 50));
        const conds = [
          sql`r.report_id IN (SELECT id FROM ${reportLevels(sql, actor(ctx))} ra)`,
          reportId ? sql`r.report_id = ${reportId.toLowerCase()}` : sql`true`,
          status ? sql`r.status = ${status}` : sql`true`,
          cursor
            ? sql`(r.queued_at, r.id) < (${cursor[1] as string}::timestamptz, ${(cursor[2] as string).toLowerCase()}::uuid)`
            : sql`true`,
        ];
        const rows: RunRow[] = await sql`
          ${SELECT(sql)} WHERE ${conds[0]} AND ${conds[1]} AND ${conds[2]} AND ${conds[3]}
          ORDER BY r.queued_at DESC, r.id DESC LIMIT ${limit + 1}`;
        const page = rows.slice(0, limit);
        const last = page[page.length - 1];
        const canRead = runDataChecker(sql, actor(ctx));
        const readable = await Promise.all(page.map(canRead));
        return {
          runs: page.map((r, i) => summary(r, !readable[i])),
          next: rows.length > limit && last ? last.cursor : null,
        };
      }),
    },

    "/api/runs/:id": {
      GET: handler({ access: "viewer" }, async (ctx) => {
        const id = idParam(ctx.params, "Run");
        await requireRun(ctx.deps.sql, actor(ctx), id);
        return detail(ctx.deps.sql, actor(ctx), id);
      }),
    },

    "/api/runs/:id/results": {
      GET: handler({ access: "viewer" }, async (ctx) => {
        const id = idParam(ctx.params, "Run");
        const { sql } = ctx.deps;
        const run = await requireRun(sql, actor(ctx), id);
        const check = runDataChecker(sql, actor(ctx));
        if (!(await check({ id, ...run }))) return { results: [], dataWithheld: true };
        const rows: { seq: number; block_id: string; part: RunPart; result: unknown }[] = await sql`
          SELECT seq, block_id, part, result FROM run_queries
          WHERE run_id = ${id} AND status = 'ok' AND result IS NOT NULL ORDER BY seq`;
        if (!(await stillReadable(sql, check, { id, ...run })))
          return { results: [], dataWithheld: true };
        return {
          results: rows.map((q) => ({
            seq: q.seq,
            blockId: q.block_id,
            part: q.part,
            result: parseJson<QueryResult>(q.result) as QueryResult,
          })),
        };
      }),
    },

    "/api/runs/:id/cancel": {
      POST: handler({ access: "viewer" }, async (ctx) => {
        const id = idParam(ctx.params, "Run");
        const { sql, runs } = ctx.deps;
        const user = ctx.user as NonNullable<typeof ctx.user>;
        const r = await requireRun(sql, user, id);
        if (r.requested_by !== user.id && r.lvl < EDIT)
          throw errors.forbidden(
            "Only the person who started this run, or someone who can edit the report, can cancel it",
          );
        await runs.cancel(id, { id: user.id, name: user.displayName });
        return detail(sql, user, id);
      }),
    },

    "/api/reports/:id/schedules": {
      GET: handler({ access: "viewer" }, async (ctx) => {
        const id = idParam(ctx.params, "Report");
        await requireReport(ctx.deps.sql, actor(ctx), id, "view");
        return ctx.deps.schedules.listFor(id, actor(ctx));
      }),
      POST: handler({ access: "editor", body: ScheduleRequestSchema }, async (ctx, body) => {
        const id = idParam(ctx.params, "Report");
        await requireReport(
          ctx.deps.sql,
          actor(ctx),
          id,
          "edit",
          "You can't change this report's schedules",
        );
        const schedule = await ctx.deps.schedules.create(id, body, actor(ctx), ctx.audit);
        return json({ schedule }, { status: 201 });
      }),
    },

    "/api/schedules/preview": {
      POST: handler(
        { access: "editor", body: SchedulePreviewRequestSchema },
        async (ctx, body) => ({
          next: ctx.deps.schedules.preview(body.cron, body.timezone, 5),
        }),
      ),
    },

    "/api/schedules/:id": {
      PUT: handler({ access: "editor", body: ScheduleRequestSchema }, async (ctx, body) => {
        const id = idParam(ctx.params, "Schedule");
        await requireSchedule(ctx.deps.sql, actor(ctx), id);
        const guard = (tx: SQL) => requireSchedule(tx, actor(ctx), id);
        return {
          schedule: await ctx.deps.schedules.update(id, body, actor(ctx), ctx.audit, guard),
        };
      }),
      DELETE: handler({ access: "editor" }, async (ctx) => {
        const id = idParam(ctx.params, "Schedule");
        await requireSchedule(ctx.deps.sql, actor(ctx), id);
        await ctx.deps.schedules.remove(id, ctx.audit, (tx) => requireSchedule(tx, actor(ctx), id));
      }),
    },
  };
}
