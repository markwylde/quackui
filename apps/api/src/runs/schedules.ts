import {
  cronProblem,
  ReportDefinitionSchema,
  type RunAnswers,
  type RunStatus,
  type Schedule,
  type ScheduleRequestSchema,
} from "@quackui/shared";
import type { SQL } from "bun";
import type { z } from "zod";
import { canEditSchedules } from "../access/index.ts";
import { errors, HttpError } from "../http.ts";
import { log } from "../log.ts";
import { parseJson } from "../sources/repo.ts";
import {
  answerProblem,
  currentModel,
  OWNER_UNAVAILABLE,
  type RunService,
  SCHEDULED_QUEUE,
} from "./service.ts";

type ScheduleRow = {
  id: string;
  report_id: string;
  name: string;
  cron: string;
  timezone: string;
  answers: unknown;
  enabled: boolean;
  created_by: string | null;
  created_by_name: string | null;
  owner_id: string | null;
  owner_name: string | null;
  created_at: Date;
  updated_at: Date;
  last_id: string | null;
  last_status: string | null;
  last_queued_at: Date | null;
};

const pgCode = (err: unknown) => {
  const e = err as { errno?: string; code?: string };
  return e?.errno ?? e?.code;
};

const invalid = (message: string) => new HttpError(400, "invalid_schedule", message);

export function validTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** An access check run inside the write's transaction, after its locks. */
type Guard = (tx: SQL) => Promise<void>;

/** Holds the schedule's report so a move can't commit between the access check and the write. */
async function lockReportOf(tx: SQL, scheduleId: string) {
  await tx`SELECT 1 FROM reports r JOIN report_schedules s ON s.report_id = r.id
           WHERE s.id = ${scheduleId} FOR SHARE OF r`;
}

export class ScheduleService {
  constructor(
    private readonly sql: SQL,
    private readonly runs: RunService,
  ) {}

  private boss() {
    const b = this.runs.boss;
    if (!b) throw new HttpError(503, "jobs_unavailable", "Schedules aren't available yet");
    return b;
  }

  /** The next turns of a cron in a time zone, after checking it. */
  preview(cron: string, timezone: string, count = 3): string[] {
    const problem = cronProblem(cron);
    if (problem) throw invalid(problem);
    if (!validTimezone(timezone)) throw invalid(`"${timezone}" isn't a time zone`);
    try {
      return this.boss()
        .previewSchedule(cron.trim(), { tz: timezone, count })
        .map((d) => d.toISOString());
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw invalid(`The cron expression isn't valid: ${(err as Error).message}`);
    }
  }

  private async dto(r: ScheduleRow): Promise<Schedule> {
    let next: string[] = [];
    try {
      next = r.enabled ? this.preview(r.cron, r.timezone) : [];
    } catch {}
    return {
      id: r.id,
      reportId: r.report_id,
      name: r.name,
      cron: r.cron,
      timezone: r.timezone,
      answers: (parseJson<RunAnswers>(r.answers) ?? {}) as RunAnswers,
      enabled: r.enabled,
      next,
      lastRun: r.last_id
        ? {
            id: r.last_id,
            status: r.last_status as RunStatus,
            queuedAt: (r.last_queued_at as Date).toISOString(),
          }
        : null,
      createdBy: r.created_by ? { id: r.created_by, displayName: r.created_by_name ?? "" } : null,
      owner: r.owner_id ? { id: r.owner_id, displayName: r.owner_name ?? "" } : null,
      ownerCanRun: await canEditSchedules(this.sql, r.owner_id, r.report_id),
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
    };
  }

  private rows(where: { reportId?: string; id?: string }): Promise<ScheduleRow[]> {
    const sql = this.sql;
    return sql`
      SELECT s.id, s.report_id, s.name::text AS name, s.cron, s.timezone, s.answers, s.enabled,
        s.created_by, u.display_name AS created_by_name, s.owner_id, o.display_name AS owner_name,
        s.created_at, s.updated_at,
        l.id AS last_id, l.status AS last_status, l.queued_at AS last_queued_at
      FROM report_schedules s
      LEFT JOIN users u ON u.id = s.created_by
      LEFT JOIN users o ON o.id = s.owner_id
      LEFT JOIN LATERAL (
        SELECT id, status, queued_at FROM report_runs r WHERE r.schedule_id = s.id
        ORDER BY queued_at DESC, id DESC LIMIT 1
      ) l ON true
      WHERE ${where.id ? sql`s.id = ${where.id}` : sql`s.report_id = ${where.reportId ?? null}`}
      ORDER BY s.name`;
  }

  async list(reportId: string): Promise<Schedule[]> {
    const [r] = await this.sql`SELECT 1 FROM reports WHERE id = ${reportId}`;
    if (!r) throw errors.notFound("Report not found");
    return Promise.all((await this.rows({ reportId })).map((x) => this.dto(x)));
  }

  async get(id: string): Promise<Schedule> {
    const [row] = await this.rows({ id });
    if (!row) throw errors.notFound("Schedule not found");
    return this.dto(row);
  }

  private async check(reportId: string, body: z.infer<typeof ScheduleRequestSchema>) {
    this.preview(body.cron, body.timezone);
    // A schedule can always be turned off, even when report edits left its answers stale.
    if (!body.enabled) return;
    const [r]: { model_id: string; definition: unknown }[] = await this.sql`
      SELECT model_id, definition FROM reports WHERE id = ${reportId}`;
    if (!r) throw errors.notFound("Report not found");
    const def = ReportDefinitionSchema.parse(parseJson(r.definition));
    const problem = answerProblem(def, await currentModel(this.sql, r.model_id), body.answers);
    if (problem) throw invalid(problem.message);
  }

  async register(s: { id: string; cron: string; timezone: string; enabled: boolean }) {
    const boss = this.boss();
    if (s.enabled)
      await boss.schedule(
        SCHEDULED_QUEUE,
        s.cron,
        { scheduleId: s.id },
        { key: s.id, tz: s.timezone, missed: "skip" },
      );
    else await boss.unschedule(SCHEDULED_QUEUE, s.id);
  }

  /** Writes to pg-boss after the row; a failure there is repaired by reconcile(). */
  private async registerSoon(s: { id: string; cron: string; timezone: string; enabled: boolean }) {
    try {
      await this.register(s);
    } catch (err) {
      log.error("schedule registration failed; reconcile will retry", {
        scheduleId: s.id,
        err: String(err),
      });
    }
  }

  async create(
    reportId: string,
    body: z.infer<typeof ScheduleRequestSchema>,
    userId: string | null,
  ): Promise<Schedule> {
    await this.check(reportId, body);
    try {
      const [row]: { id: string }[] = await this.sql`
        INSERT INTO report_schedules (report_id, name, cron, timezone, answers, enabled, created_by, updated_by, owner_id)
        VALUES (${reportId}, ${body.name}, ${body.cron}, ${body.timezone},
          ${JSON.stringify(body.answers)}::jsonb, ${body.enabled}, ${userId}, ${userId}, ${userId})
        RETURNING id`;
      const id = (row as { id: string }).id;
      await this.registerSoon({ id, ...body });
      return this.get(id);
    } catch (err) {
      throw this.mapError(err);
    }
  }

  async update(
    id: string,
    body: z.infer<typeof ScheduleRequestSchema>,
    userId: string | null,
    guard: Guard = async () => {},
  ): Promise<Schedule> {
    const [cur]: { report_id: string }[] = await this.sql`
      SELECT report_id FROM report_schedules WHERE id = ${id}`;
    if (!cur) throw errors.notFound("Schedule not found");
    await this.check(cur.report_id, body);
    try {
      const rows = await this.sql.begin(async (tx) => {
        await lockReportOf(tx, id);
        await guard(tx);
        return tx`
        UPDATE report_schedules SET name = ${body.name}, cron = ${body.cron},
          timezone = ${body.timezone}, answers = ${JSON.stringify(body.answers)}::jsonb,
          enabled = ${body.enabled}, updated_by = ${userId}, owner_id = ${userId}, updated_at = now()
        WHERE id = ${id} RETURNING id`;
      });
      if (!rows.length) throw errors.notFound("Schedule not found");
    } catch (err) {
      throw this.mapError(err);
    }
    await this.registerSoon({ id, ...body });
    return this.get(id);
  }

  async remove(id: string, guard: Guard = async () => {}): Promise<void> {
    const rows = await this.sql.begin(async (tx) => {
      await lockReportOf(tx, id);
      await guard(tx);
      return tx`DELETE FROM report_schedules WHERE id = ${id} RETURNING id`;
    });
    if (!rows.length) throw errors.notFound("Schedule not found");
    await this.unregister([id]);
  }

  async unregister(ids: string[]) {
    const boss = this.runs.boss;
    if (!boss) return;
    for (const id of ids) {
      try {
        await boss.unschedule(SCHEDULED_QUEUE, id);
      } catch (err) {
        log.error("unschedule failed; reconcile will retry", { scheduleId: id, err: String(err) });
      }
    }
  }

  private mapError(err: unknown) {
    if (pgCode(err) === "23505")
      return new HttpError(409, "name_taken", "This report already has a schedule with that name");
    if (pgCode(err) === "23503") return errors.notFound("Report not found");
    return err;
  }

  /** Makes pg-boss's schedules for the queue match the enabled rows. Touches nothing else. */
  async reconcile(): Promise<{ added: number; removed: number }> {
    const boss = this.boss();
    const have = new Map<string, { cron: string; timezone: string }>();
    let after: { name: string; key: string } | undefined;
    for (;;) {
      const page = await boss.getSchedules(SCHEDULED_QUEUE, undefined, { limit: 1000, after });
      for (const s of page) have.set(s.key, { cron: s.cron, timezone: s.timezone });
      if (page.length < 1000) break;
      const last = page[page.length - 1] as { name: string; key: string };
      after = { name: last.name, key: last.key };
    }
    const want: { id: string; cron: string; timezone: string }[] = await this.sql`
      SELECT id, cron, timezone FROM report_schedules WHERE enabled`;
    let added = 0;
    let removed = 0;
    for (const s of want) {
      const h = have.get(s.id);
      have.delete(s.id);
      if (h && h.cron === s.cron && h.timezone === s.timezone) continue;
      try {
        await this.register({ ...s, enabled: true });
        added++;
      } catch (err) {
        log.error("schedule registration failed", { scheduleId: s.id, err: String(err) });
      }
    }
    for (const key of have.keys()) {
      await boss.unschedule(SCHEDULED_QUEUE, key);
      removed++;
    }
    return { added, removed };
  }

  /**
   * A schedule's turn (the reports.scheduled worker). Starts a run, or records a skipped one
   * when the previous run of the schedule is still going. A job id runs at most once.
   */
  async fire(
    jobId: string,
    scheduleId: string,
  ): Promise<"started" | "skipped" | "ignored" | "owner_unavailable"> {
    try {
      return await this.sql.begin(async (tx) => {
        // Read the schedule under its lock, so a disable or edit that commits first wins.
        const [s]: {
          name: string;
          enabled: boolean;
          answers: unknown;
          timezone: string;
          report_id: string;
          report_name: string;
          model_id: string;
          definition: unknown;
          revision: number;
          owner_id: string | null;
        }[] = await tx`
          SELECT s.name::text AS name, s.enabled, s.answers, s.owner_id, s.timezone, r.id AS report_id,
            r.name::text AS report_name, r.model_id, r.definition, r.revision
          FROM report_schedules s JOIN reports r ON r.id = s.report_id
          WHERE s.id = ${scheduleId} FOR UPDATE OF s`;
        if (!s?.enabled) return "ignored" as const;
        const def = ReportDefinitionSchema.parse(parseJson(s.definition));
        const answers = (parseJson<RunAnswers>(s.answers) ?? {}) as RunAnswers;
        const [dup] = await tx`SELECT 1 FROM report_runs WHERE trigger_job_id = ${jobId}`;
        if (dup) return "ignored" as const;
        // The run executes as the owner; they must be able to edit the report's schedules now.
        if (!(await canEditSchedules(tx, s.owner_id, s.report_id))) {
          const [run]: { id: string }[] = await tx`
            INSERT INTO report_runs (report_id, report_name, trigger, schedule_id, schedule_name,
              scheduled_for, trigger_job_id, run_as, status, error_code, error, answers, definition,
              report_revision, model_id, finished_at, duration_ms)
            VALUES (${s.report_id}, ${s.report_name}, 'schedule', ${scheduleId}, ${s.name},
              date_trunc('minute', now()), ${jobId}, ${s.owner_id}, 'failed', 'owner_unavailable',
              ${OWNER_UNAVAILABLE}, ${JSON.stringify(answers)}::jsonb,
              ${JSON.stringify(def)}::jsonb, ${s.revision}, ${s.model_id}, now(), 0)
            RETURNING id`;
          await tx`INSERT INTO run_logs (run_id, level, message) VALUES (${(run as { id: string }).id}, 'error',
            ${`Not run: ${OWNER_UNAVAILABLE}`})`;
          return "owner_unavailable" as const;
        }
        const [active] = await tx`
          SELECT 1 FROM report_runs WHERE schedule_id = ${scheduleId} AND status IN ('queued', 'running')`;
        if (active) {
          const [run]: { id: string }[] = await tx`
            INSERT INTO report_runs (report_id, report_name, trigger, schedule_id, schedule_name,
              scheduled_for, trigger_job_id, status, error_code, error, answers, definition,
              report_revision, model_id, finished_at, duration_ms, run_as)
            VALUES (${s.report_id}, ${s.report_name}, 'schedule', ${scheduleId}, ${s.name},
              date_trunc('minute', now()), ${jobId}, 'skipped', 'previous_run_active',
              'The previous run was still going', ${JSON.stringify(answers)}::jsonb,
              ${JSON.stringify(def)}::jsonb, ${s.revision}, ${s.model_id}, now(), 0, ${s.owner_id})
            RETURNING id`;
          await tx`INSERT INTO run_logs (run_id, level, message) VALUES (${(run as { id: string }).id}, 'warn',
            'Skipped: the previous run of this schedule was still going')`;
          return "skipped" as const;
        }
        await this.runs.enqueue(
          {
            id: s.report_id,
            name: s.report_name,
            model_id: s.model_id,
            definition: s.definition,
            revision: s.revision,
          },
          def,
          answers,
          {
            kind: "schedule",
            scheduleId,
            scheduleName: s.name,
            scheduledFor: new Date(Math.floor(Date.now() / 60_000) * 60_000),
            jobId,
            ownerId: s.owner_id,
            timeZone: s.timezone,
          },
          tx,
        );
        return "started" as const;
      });
    } catch (err) {
      if (pgCode(err) === "23505") return "ignored"; // a duplicate delivery raced us
      throw err;
    }
  }
}
