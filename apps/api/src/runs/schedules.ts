import { dependentCalculations, namesField, visibleModel } from "@quackui/query";
import { alertProblem, alertText } from "@quackui/report";
import {
  type Alert,
  type AlertResult,
  cronProblem,
  type DeliveryContent,
  type DestinationType,
  type ReportDefinition,
  ReportDefinitionReadSchema,
  ReportDefinitionSchema,
  type RunAnswers,
  type RunStatus,
  type Schedule,
  type ScheduleDelivery,
  type ScheduleListResponse,
  type ScheduleRequestSchema,
} from "@quackui/shared";
import type { SQL } from "bun";
import type { z } from "zod";
import { dataRestricted } from "../access/columns.ts";
import { type Actor, canEditSchedules, EDIT, reportLevel } from "../access/index.ts";
import { canViewRunData, rowAccess, rowSettings } from "../access/rows.ts";
import { type AuditFn, changesOf } from "../audit/record.ts";
import { cancelPending } from "../delivery/destinations.ts";
import { afterRun, readPlan } from "../delivery/outbox.ts";
import { type CheckedDelivery, checkDelivery } from "../delivery/validate.ts";
import { errors, HttpError } from "../http.ts";
import { log } from "../log.ts";
import { recordRunEnd } from "../metrics.ts";
import { parseJson } from "../sources/repo.ts";
import {
  answerProblem,
  currentModel,
  currentModelKinds,
  OWNER_UNAVAILABLE,
  type RunService,
  runLabels,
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
  alert: unknown;
  model_id: string;
  definition: unknown;
};

type Body = z.infer<typeof ScheduleRequestSchema>;

type StoredDelivery = {
  id: string;
  destination_id: string;
  recipients: unknown;
  channel: string | null;
  content: unknown;
  note: string;
  failure_notices: boolean;
  type: DestinationType;
  name: string;
  enabled: boolean;
};

const storedDelivery = (d: StoredDelivery): CheckedDelivery => ({
  destinationId: d.destination_id,
  recipients: (parseJson<string[]>(d.recipients) ?? []) as string[],
  channel: d.channel,
  content: parseJson<DeliveryContent>(d.content) as DeliveryContent,
  note: d.note,
});

function deliveryDto(d: StoredDelivery): ScheduleDelivery {
  const { recipients, channel, content, note } = storedDelivery(d);
  return {
    id: d.id,
    destination: { id: d.destination_id, type: d.type, name: d.name, enabled: d.enabled },
    recipients,
    channel,
    content,
    note,
    failureNotices: d.failure_notices,
  };
}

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

/** What audit entries say about a schedule: its settings and who gets it, not its answers. */
async function auditedSchedule(tx: SQL, id: string) {
  const [s]: {
    name: string;
    cron: string;
    timezone: string;
    enabled: boolean;
    owner: string | null;
    report: string;
    answers: string;
    alert: string | null;
  }[] = await tx`
    SELECT s.name::text AS name, s.cron, s.timezone, s.enabled, u.email::text AS owner,
      r.name::text AS report, s.answers::text AS answers, s.alert::text AS alert
    FROM report_schedules s JOIN reports r ON r.id = s.report_id
    LEFT JOIN users u ON u.id = s.owner_id WHERE s.id = ${id}`;
  if (!s) return null;
  const deliveries: {
    name: string;
    recipients: unknown;
    channel: string | null;
    content: unknown;
    note: string | null;
    failure_notices: boolean;
  }[] = await tx`
    SELECT d.name::text AS name, sd.recipients, sd.channel, sd.content, sd.note,
      sd.failure_notices FROM schedule_deliveries sd
    JOIN delivery_destinations d ON d.id = sd.destination_id
    WHERE sd.schedule_id = ${id} ORDER BY sd.position`;
  const { report, answers, alert, ...settings } = s;
  return {
    report,
    answers,
    alert,
    notes: JSON.stringify(deliveries.map((d) => d.note)),
    settings: {
      ...settings,
      deliveries: deliveries.map((d) => ({
        destination: d.name,
        to: d.channel ?? parseJson<string[]>(d.recipients) ?? [],
        content: parseJson<Record<string, unknown>>(d.content) ?? {},
        failureNotices: d.failure_notices,
      })),
    },
  };
}

export class ScheduleService {
  constructor(
    private readonly sql: SQL,
    private readonly runs: RunService,
    private readonly publicUrl: string | undefined = undefined,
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

  private async deliveriesOf(scheduleId: string, sql: SQL = this.sql): Promise<StoredDelivery[]> {
    return sql`
      SELECT p.id, p.destination_id, p.recipients, p.channel, p.content, p.note, p.failure_notices,
        d.type, d.name::text AS name, d.enabled
      FROM schedule_deliveries p JOIN delivery_destinations d ON d.id = p.destination_id
      WHERE p.schedule_id = ${scheduleId} ORDER BY p.position`;
  }

  /** The alert in words, and why it no longer fits; both null without a readable model. */
  private async describeAlert(
    alert: Alert,
    def: ReportDefinition,
    modelId: string,
    /** Whose words: fields hidden from them aren't named. */
    viewerId: string | null,
    sql: SQL,
  ) {
    let current: Awaited<ReturnType<typeof currentModelKinds>>;
    try {
      current = await currentModelKinds(sql, modelId);
    } catch {
      return { text: null, problem: "The report's model is no longer available" };
    }
    const { model, kinds } = current;
    const seen = viewerId
      ? visibleModel(model, (await rowAccess(sql, viewerId, modelId)).columns).definition
      : model;
    const labels = runLabels(def, seen).fields;
    return {
      text: alertText(alert, def, (id) => labels[id] ?? id),
      problem: alertProblem(alert, def, model, kinds),
    };
  }

  /** The newest outcome of the alert as it is now, if the caller may read that run's results. */
  private async lastAlert(
    scheduleId: string,
    alert: Alert,
    viewer: Actor,
  ): Promise<Schedule["lastAlert"]> {
    const [run]: {
      id: string;
      report_id: string;
      model_id: string;
      access_key: string | null;
      alert_result: unknown;
      finished_at: Date | null;
    }[] = await this.sql`
      SELECT id, report_id, model_id, access_key, alert_result, finished_at FROM report_runs
      WHERE schedule_id = ${scheduleId} AND alert_result IS NOT NULL
      ORDER BY queued_at DESC, id DESC LIMIT 1`;
    const result = parseJson<AlertResult>(run?.alert_result);
    if (!run || !result || !Bun.deepEquals(result.alert, alert)) return null;
    if (!(await canViewRunData(this.sql, viewer, run))) return null;
    return {
      runId: run.id,
      outcome: result.outcome,
      reason: result.reason,
      at: (run.finished_at ?? new Date(0)).toISOString(),
    };
  }

  private async dto(r: ScheduleRow, viewer: Actor): Promise<Schedule> {
    const alert = parseJson<Alert>(r.alert);
    const words = alert
      ? await this.describeAlert(
          alert,
          ReportDefinitionReadSchema.parse(parseJson(r.definition)) as ReportDefinition,
          r.model_id,
          viewer.id,
          this.sql,
        )
      : null;
    // Recipients and notes are for those who may change them.
    const editable = (await reportLevel(this.sql, viewer, r.report_id)) >= EDIT;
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
      ...(editable ? { deliveries: (await this.deliveriesOf(r.id)).map(deliveryDto) } : {}),
      alert,
      alertText: words?.text ?? null,
      alertProblem: words?.problem ?? null,
      lastAlert: alert ? await this.lastAlert(r.id, alert, viewer) : null,
      restricted: await dataRestricted(this.sql, r.model_id),
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
    };
  }

  private rows(where: { reportId?: string; id?: string }): Promise<ScheduleRow[]> {
    const sql = this.sql;
    return sql`
      SELECT s.id, s.report_id, s.name::text AS name, s.cron, s.timezone, s.answers, s.enabled,
        s.created_by, u.display_name AS created_by_name, s.owner_id, o.display_name AS owner_name,
        s.created_at, s.updated_at, s.alert, p.model_id, p.definition,
        l.id AS last_id, l.status AS last_status, l.queued_at AS last_queued_at
      FROM report_schedules s
      JOIN reports p ON p.id = s.report_id
      LEFT JOIN users u ON u.id = s.created_by
      LEFT JOIN users o ON o.id = s.owner_id
      LEFT JOIN LATERAL (
        SELECT id, status, queued_at FROM report_runs r WHERE r.schedule_id = s.id
        ORDER BY queued_at DESC, id DESC LIMIT 1
      ) l ON true
      WHERE ${where.id ? sql`s.id = ${where.id}` : sql`s.report_id = ${where.reportId ?? null}`}
      ORDER BY s.name`;
  }

  /** A report's schedules, and whether its model has row security. */
  async listFor(reportId: string, viewer: Actor): Promise<ScheduleListResponse> {
    const [r]: { model_id: string }[] = await this.sql`
      SELECT model_id FROM reports WHERE id = ${reportId}`;
    return {
      schedules: await this.list(reportId, viewer),
      restricted: r ? await dataRestricted(this.sql, r.model_id) : false,
    };
  }

  async list(reportId: string, viewer: Actor): Promise<Schedule[]> {
    const [r] = await this.sql`SELECT 1 FROM reports WHERE id = ${reportId}`;
    if (!r) throw errors.notFound("Report not found");
    return Promise.all((await this.rows({ reportId })).map((x) => this.dto(x, viewer)));
  }

  async get(id: string, viewer: Actor): Promise<Schedule> {
    const [row] = await this.rows({ id });
    if (!row) throw errors.notFound("Schedule not found");
    return this.dto(row, viewer);
  }

  private async check(reportId: string, body: Body) {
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

  /** Writes a schedule's deliveries and alert: what the request leaves out stays as it is. */
  private async writeDelivery(
    tx: SQL,
    scheduleId: string,
    body: Body,
    created: boolean,
    user: Actor,
  ) {
    const [r]: { alert: unknown; model_id: string; definition: unknown }[] = await tx`
      SELECT s.alert, r.model_id, r.definition FROM report_schedules s
      JOIN reports r ON r.id = s.report_id WHERE s.id = ${scheduleId} FOR UPDATE OF s`;
    if (!r) throw errors.notFound("Schedule not found");
    const def = ReportDefinitionReadSchema.parse(parseJson(r.definition)) as ReportDefinition;
    const stored = created ? [] : await this.deliveriesOf(scheduleId, tx);
    if (body.deliveries) {
      const keep = new Set<string>();
      for (const [position, req] of body.deliveries.entries()) {
        const cur = req.id ? stored.find((d) => d.id === req.id) : undefined;
        if (req.id && (!cur || keep.has(req.id)))
          throw invalid("A delivery to change isn't part of this schedule");
        const { delivery: d } = await checkDelivery(
          tx,
          this.publicUrl,
          def,
          req,
          cur ? storedDelivery(cur) : null,
        );
        const content = JSON.stringify(d.content);
        const recipients = JSON.stringify(d.recipients);
        if (!cur) {
          await tx`
            INSERT INTO schedule_deliveries (schedule_id, destination_id, position, recipients,
              channel, content, note, failure_notices)
            VALUES (${scheduleId}, ${d.destinationId}, ${position}, ${recipients}::jsonb,
              ${d.channel}, ${content}::jsonb, ${d.note}, ${req.failureNotices})`;
          continue;
        }
        keep.add(cur.id);
        const changed = !Bun.deepEquals(
          [d, req.failureNotices],
          [storedDelivery(cur), cur.failure_notices],
        );
        await tx`
          UPDATE schedule_deliveries SET position = ${position}, destination_id = ${d.destinationId},
            recipients = ${recipients}::jsonb, channel = ${d.channel}, content = ${content}::jsonb,
            note = ${d.note}, failure_notices = ${req.failureNotices},
            revision = revision + ${changed ? 1 : 0}
          WHERE id = ${cur.id}`;
        if (changed)
          await cancelPending(tx, tx`schedule_delivery_id = ${cur.id}`, "delivery_changed");
      }
      for (const d of stored.filter((x) => !keep.has(x.id))) {
        await tx`DELETE FROM schedule_deliveries WHERE id = ${d.id}`;
        await cancelPending(tx, tx`schedule_delivery_id = ${d.id}`, "delivery_removed");
      }
    }
    const was = parseJson<Alert>(r.alert);
    const alert = body.alert === undefined ? was : body.alert;
    if (alert) {
      const [{ n }]: [{ n: number }] = await tx`
        SELECT count(*)::int AS n FROM schedule_deliveries WHERE schedule_id = ${scheduleId}`;
      if (!n) throw invalid("An alert needs at least one delivery; add one or remove the alert");
      // Like answers: a schedule can be turned off with an alert that no longer fits, and one
      // the request doesn't mention isn't judged again.
      const unchanged = Bun.deepEquals(alert, was);
      if (body.alert !== undefined && !(unchanged && !body.enabled)) {
        const { model, kinds } = await currentModelKinds(tx, r.model_id);
        const problem = alertProblem(alert, def, model, kinds);
        if (problem) throw invalid(problem);
      }
      // The saver becomes the owner the alert is evaluated as, mentioned or not.
      if (body.enabled) {
        const { model } = await currentModelKinds(tx, r.model_id);
        const { columns } = await rowAccess(tx, user.id, r.model_id);
        const { hidden, masked } = visibleModel(model, columns);
        const withheld = new Set([...hidden, ...masked]);
        const unread = new Set([
          ...withheld,
          ...dependentCalculations(
            [...(model.calculations ?? []), ...(def.calculations ?? [])],
            withheld,
          ),
        ]);
        if (namesField(unread, alert.measure))
          throw invalid("The alert's measure isn't available to you in full");
      }
    }
    await tx`UPDATE report_schedules SET alert = ${alert ? JSON.stringify(alert) : null}::jsonb
      WHERE id = ${scheduleId}`;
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

  async create(reportId: string, body: Body, user: Actor, audit: AuditFn): Promise<Schedule> {
    await this.check(reportId, body);
    const userId = user.id;
    try {
      const id = await this.sql.begin(async (tx) => {
        const [row]: { id: string }[] = await tx`
        INSERT INTO report_schedules (report_id, name, cron, timezone, answers, enabled, created_by, updated_by, owner_id)
        VALUES (${reportId}, ${body.name}, ${body.cron}, ${body.timezone},
          ${JSON.stringify(body.answers)}::jsonb, ${body.enabled}, ${userId}, ${userId}, ${userId})
        RETURNING id`;
        const created = (row as { id: string }).id;
        await this.writeDelivery(tx, created, body, true, user);
        const s = await auditedSchedule(tx, created);
        await audit(tx, {
          action: "schedule.create",
          target: { type: "schedule", id: created, name: body.name },
          details: { report: s?.report, reportId, ...s?.settings },
        });
        return created;
      });
      await this.registerSoon({ id, ...body });
      return await this.get(id, user);
    } catch (err) {
      throw this.mapError(err);
    }
  }

  async update(
    id: string,
    body: Body,
    user: Actor,
    audit: AuditFn,
    guard: Guard = async () => {},
  ): Promise<Schedule> {
    const userId = user.id;
    const [cur]: { report_id: string }[] = await this.sql`
      SELECT report_id FROM report_schedules WHERE id = ${id}`;
    if (!cur) throw errors.notFound("Schedule not found");
    await this.check(cur.report_id, body);
    try {
      const rows = await this.sql.begin(async (tx) => {
        await lockReportOf(tx, id);
        await guard(tx);
        await tx`SELECT 1 FROM report_schedules WHERE id = ${id} FOR UPDATE`;
        const before = await auditedSchedule(tx, id);
        const changed = await tx`
        UPDATE report_schedules SET name = ${body.name}, cron = ${body.cron},
          timezone = ${body.timezone}, answers = ${JSON.stringify(body.answers)}::jsonb,
          enabled = ${body.enabled}, updated_by = ${userId}, owner_id = ${userId}, updated_at = now(),
          config_rev = config_rev + 1
        WHERE id = ${id} RETURNING id`;
        if (changed.length) {
          await this.writeDelivery(tx, id, body, false, user);
          const after = await auditedSchedule(tx, id);
          const changes = changesOf(before?.settings ?? {}, after?.settings ?? {});
          await audit(tx, {
            action: "schedule.update",
            target: { type: "schedule", id, name: body.name },
            details: {
              report: after?.report,
              reportId: cur.report_id,
              ...(changes && { changes }),
              answersChanged: before?.answers !== after?.answers,
              alertChanged: before?.alert !== after?.alert,
              notesChanged: before?.notes !== after?.notes,
            },
          });
        }
        return changed;
      });
      if (!rows.length) throw errors.notFound("Schedule not found");
    } catch (err) {
      throw this.mapError(err);
    }
    await this.registerSoon({ id, ...body });
    return this.get(id, user);
  }

  async remove(id: string, audit: AuditFn, guard: Guard = async () => {}): Promise<void> {
    const rows = await this.sql.begin(async (tx) => {
      await lockReportOf(tx, id);
      await guard(tx);
      // Locked before its pending deliveries, as an update does.
      await tx`SELECT 1 FROM report_schedules WHERE id = ${id} FOR UPDATE`;
      await cancelPending(
        tx,
        tx`schedule_delivery_id IN (SELECT id FROM schedule_deliveries WHERE schedule_id = ${id})`,
        "schedule_removed",
      );
      const s = await auditedSchedule(tx, id);
      const gone = await tx`DELETE FROM report_schedules WHERE id = ${id} RETURNING id`;
      if (gone.length)
        await audit(tx, {
          action: "schedule.delete",
          target: { type: "schedule", id, name: s?.settings.name },
          details: { report: s?.report },
        });
      return gone;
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
    let started: string | null = null;
    try {
      const out = await this.sql.begin(async (tx) => {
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
          alert: unknown;
        }[] = await tx`
          SELECT s.name::text AS name, s.enabled, s.answers, s.owner_id, s.alert, s.timezone, r.id AS report_id,
            r.name::text AS report_name, r.model_id, r.definition, r.revision
          FROM report_schedules s JOIN reports r ON r.id = s.report_id
          WHERE s.id = ${scheduleId} FOR UPDATE OF s`;
        if (!s?.enabled) return "ignored" as const;
        const def = ReportDefinitionSchema.parse(parseJson(s.definition));
        const answers = (parseJson<RunAnswers>(s.answers) ?? {}) as RunAnswers;
        const [dup] = await tx`SELECT 1 FROM report_runs WHERE trigger_job_id = ${jobId}`;
        if (dup) return "ignored" as const;
        const alert = parseJson<Alert>(s.alert);
        const plan = await readPlan(
          tx,
          scheduleId,
          alert ? (await this.describeAlert(alert, def, s.model_id, s.owner_id, tx)).text : null,
        );
        const planText = JSON.stringify(plan);
        // The run executes as the owner; they must be able to edit the report's schedules now.
        if (!(await canEditSchedules(tx, s.owner_id, s.report_id))) {
          const [run]: { id: string }[] = await tx`
            INSERT INTO report_runs (report_id, report_name, trigger, schedule_id, schedule_name,
              scheduled_for, trigger_job_id, run_as, status, error_code, error, answers, definition,
              report_revision, model_id, finished_at, duration_ms, delivery_plan)
            VALUES (${s.report_id}, ${s.report_name}, 'schedule', ${scheduleId}, ${s.name},
              date_trunc('minute', now()), ${jobId}, ${s.owner_id}, 'failed', 'owner_unavailable',
              ${OWNER_UNAVAILABLE}, ${JSON.stringify(answers)}::jsonb,
              ${JSON.stringify(def)}::jsonb, ${s.revision}, ${s.model_id}, now(), 0, ${planText}::jsonb)
            RETURNING id`;
          await afterRun(tx, this.boss(), (run as { id: string }).id);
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
              report_revision, model_id, finished_at, duration_ms, run_as, delivery_plan)
            VALUES (${s.report_id}, ${s.report_name}, 'schedule', ${scheduleId}, ${s.name},
              date_trunc('minute', now()), ${jobId}, 'skipped', 'previous_run_active',
              'The previous run was still going', ${JSON.stringify(answers)}::jsonb,
              ${JSON.stringify(def)}::jsonb, ${s.revision}, ${s.model_id}, now(), 0, ${s.owner_id},
              ${planText}::jsonb)
            RETURNING id`;
          await afterRun(tx, this.boss(), (run as { id: string }).id);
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
            plan,
          },
          tx,
        );
        started = s.report_id;
        return "started" as const;
      });
      // After commit: a turn that queued a run counts as a run of its report.
      if (out === "started" && started) this.runs.usage.run(started);
      // Turns that end without starting a run (design D5 of add-prometheus-metrics).
      if (out === "skipped") recordRunEnd("schedule", "skipped");
      if (out === "owner_unavailable") recordRunEnd("schedule", "failed");
      return out;
    } catch (err) {
      if (pgCode(err) === "23505") return "ignored"; // a duplicate delivery raced us
      throw err;
    }
  }
}
