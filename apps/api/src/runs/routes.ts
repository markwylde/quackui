import {
  type QueryResult,
  ReportDefinitionReadSchema,
  type ResolvedPeriodInfo,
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
import { errors, type Handler, hasRole, json } from "../http.ts";
import { parseJson, UUID_RE } from "../sources/repo.ts";

type RunRow = {
  id: string;
  report_id: string;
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

function summary(r: RunRow): RunSummary {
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
    error: r.error,
    cancelRequested: !!r.cancel_requested_at,
    queuedAt: r.queued_at.toISOString(),
    startedAt: iso(r.started_at),
    finishedAt: iso(r.finished_at),
    durationMs: r.duration_ms,
  };
}

const SELECT = (sql: SQL) => sql`
  SELECT r.id, r.report_id, r.report_name, r.trigger, r.requested_by, u.display_name AS requested_by_name,
    r.schedule_id, r.schedule_name, r.scheduled_for, r.status, r.error_code, r.error,
    r.cancel_requested_at, r.queued_at, r.started_at, r.finished_at, r.duration_ms,
    to_char(r.queued_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' || r.id AS cursor
  FROM report_runs r LEFT JOIN users u ON u.id = r.requested_by`;

async function detail(sql: SQL, id: string): Promise<{ run: RunDetail }> {
  const [row]: RunRow[] = await sql`${SELECT(sql)} WHERE r.id = ${id}`;
  if (!row) throw errors.notFound("Run not found");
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
  }[] = await sql`
    SELECT answers, definition, labels, report_revision, model_id, model_version,
      period_zone, as_of, resolved_periods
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
    result_omitted: boolean;
    error_code: string | null;
    error: string | null;
  }[] = await sql`
    SELECT seq, block_id, part, status, sql, params, started_at, duration_ms, row_count,
      truncated, result_omitted, error_code, error
    FROM run_queries WHERE run_id = ${id} ORDER BY seq`;
  const logs: {
    seq: string | number;
    at: Date;
    level: "info" | "warn" | "error";
    message: string;
    block_id: string | null;
  }[] = await sql`
    SELECT seq, at, level, message, block_id FROM run_logs WHERE run_id = ${id} ORDER BY seq`;
  const e = extra as NonNullable<typeof extra>;
  return {
    run: {
      ...summary(row),
      answers: (parseJson<RunAnswers>(e.answers) ?? {}) as RunAnswers,
      definition: ReportDefinitionReadSchema.parse(parseJson(e.definition)),
      labels: parseJson<RunLabels>(e.labels) ?? null,
      reportRevision: e.report_revision,
      modelId: e.model_id,
      modelVersion: e.model_version,
      periodZone: e.period_zone,
      asOf: e.as_of?.toISOString() ?? null,
      resolvedPeriods: parseJson<ResolvedPeriodInfo[]>(e.resolved_periods) ?? null,
      queries: queries.map((q) => ({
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
        resultOmitted: q.result_omitted,
        errorCode: q.error_code,
        error: q.error,
      })),
      logs: logs.map((l) => ({
        seq: Number(l.seq),
        at: l.at.toISOString(),
        level: l.level,
        message: l.message,
        blockId: l.block_id,
      })),
    },
  };
}

const CURSOR_RE = /^(\d{4}-\d\d-\d\dT[\d:.]+Z)\|([0-9a-f-]{36})$/i;

export function runRoutes(handler: Handler) {
  return {
    "/api/reports/:id/runs": {
      POST: handler({ access: "viewer", body: StartRunRequestSchema }, async (ctx, body) => {
        const id = idParam(ctx.params, "Report");
        const runId = await ctx.deps.runs.start(id, body.answers ?? {}, {
          kind: "manual",
          userId: ctx.user?.id ?? null,
        });
        return json(await detail(ctx.deps.sql, runId), { status: 202 });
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
          reportId ? sql`r.report_id = ${reportId.toLowerCase()}` : sql`true`,
          status ? sql`r.status = ${status}` : sql`true`,
          cursor
            ? sql`(r.queued_at, r.id) < (${cursor[1] as string}::timestamptz, ${(cursor[2] as string).toLowerCase()}::uuid)`
            : sql`true`,
        ];
        const rows: RunRow[] = await sql`
          ${SELECT(sql)} WHERE ${conds[0]} AND ${conds[1]} AND ${conds[2]}
          ORDER BY r.queued_at DESC, r.id DESC LIMIT ${limit + 1}`;
        const page = rows.slice(0, limit);
        const last = page[page.length - 1];
        return {
          runs: page.map(summary),
          next: rows.length > limit && last ? last.cursor : null,
        };
      }),
    },

    "/api/runs/:id": {
      GET: handler({ access: "viewer" }, async (ctx) =>
        detail(ctx.deps.sql, idParam(ctx.params, "Run")),
      ),
    },

    "/api/runs/:id/results": {
      GET: handler({ access: "viewer" }, async (ctx) => {
        const id = idParam(ctx.params, "Run");
        const { sql } = ctx.deps;
        const [r] = await sql`SELECT 1 FROM report_runs WHERE id = ${id}`;
        if (!r) throw errors.notFound("Run not found");
        const rows: { seq: number; block_id: string; part: RunPart; result: unknown }[] = await sql`
          SELECT seq, block_id, part, result FROM run_queries
          WHERE run_id = ${id} AND status = 'ok' AND result IS NOT NULL ORDER BY seq`;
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
        const [r]: { requested_by: string | null }[] = await sql`
          SELECT requested_by FROM report_runs WHERE id = ${id}`;
        if (!r) throw errors.notFound("Run not found");
        if (r.requested_by !== user.id && !hasRole(user, "editor"))
          throw errors.forbidden(
            "Only the person who started this run, or an editor, can cancel it",
          );
        await runs.cancel(id, { id: user.id, name: user.displayName });
        return detail(sql, id);
      }),
    },

    "/api/reports/:id/schedules": {
      GET: handler({ access: "viewer" }, async (ctx) => ({
        schedules: await ctx.deps.schedules.list(idParam(ctx.params, "Report")),
      })),
      POST: handler({ access: "editor", body: ScheduleRequestSchema }, async (ctx, body) => {
        const schedule = await ctx.deps.schedules.create(
          idParam(ctx.params, "Report"),
          body,
          ctx.user?.id ?? null,
        );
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
      PUT: handler({ access: "editor", body: ScheduleRequestSchema }, async (ctx, body) => ({
        schedule: await ctx.deps.schedules.update(
          idParam(ctx.params, "Schedule"),
          body,
          ctx.user?.id ?? null,
        ),
      })),
      DELETE: handler({ access: "editor" }, async (ctx) => {
        await ctx.deps.schedules.remove(idParam(ctx.params, "Schedule"));
      }),
    },
  };
}
