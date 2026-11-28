/**
 * What a scheduled run leaves behind when it ends (design D4): its alert outcome, the schedule's
 * alert state, and its deliveries with their queued jobs, all in the transaction that records the
 * run's final status.
 */
import { evaluateAlert } from "@quackui/report";
import {
  type Alert,
  type AlertReason,
  type AlertResult,
  type DeliveryContent,
  type DeliveryTrigger,
  type DestinationType,
  type ReportDefinition,
  ReportDefinitionReadSchema,
} from "@quackui/shared";
import type { SQL } from "bun";
import { type BunSqlLike, fromBunSql, type PgBoss } from "pg-boss";
import { log } from "../log.ts";
import { parseJson } from "../sources/repo.ts";

export const DELIVER_QUEUE = "reports.deliver";
export const DELIVERIES_RECONCILE_QUEUE = "reports.deliveries.reconcile";
/** A backstop only: every step of an attempt has its own limit, and a job past this is replaced. */
export const DELIVER_EXPIRE_S = 23 * 3600;

export type PlannedDelivery = {
  id: string;
  revision: number;
  destination: { id: string; revision: number; name: string; type: DestinationType };
  recipients: string[];
  channel: string | null;
  content: DeliveryContent;
  note: string;
  failureNotices: boolean;
};

/** A schedule's deliveries and alert as they were when its run was queued. */
export type DeliveryPlan = {
  configRev: number;
  alert: Alert | null;
  /** The alert in words, for a run that never evaluates it. */
  condition: string | null;
  deliveries: PlannedDelivery[];
};

type Sender = Pick<PgBoss, "send">;

/** The schedule's deliveries and alert, read with the schedule locked. */
export async function readPlan(
  tx: SQL,
  scheduleId: string,
  condition: string | null,
): Promise<DeliveryPlan> {
  const [s]: { alert: unknown; config_rev: number }[] = await tx`
    SELECT alert, config_rev FROM report_schedules WHERE id = ${scheduleId}`;
  const rows: {
    id: string;
    revision: number;
    recipients: unknown;
    channel: string | null;
    content: unknown;
    note: string;
    failure_notices: boolean;
    destination_id: string;
    destination_revision: number;
    destination_name: string;
    destination_type: DestinationType;
  }[] = await tx`
    SELECT p.id, p.revision, p.recipients, p.channel, p.content, p.note, p.failure_notices,
      d.id AS destination_id, d.revision AS destination_revision,
      d.name::text AS destination_name, d.type AS destination_type
    FROM schedule_deliveries p JOIN delivery_destinations d ON d.id = p.destination_id
    WHERE p.schedule_id = ${scheduleId} ORDER BY p.position`;
  return {
    configRev: s?.config_rev ?? 0,
    alert: parseJson<Alert>(s?.alert),
    condition,
    deliveries: rows.map((r) => ({
      id: r.id,
      revision: r.revision,
      destination: {
        id: r.destination_id,
        revision: r.destination_revision,
        name: r.destination_name,
        type: r.destination_type,
      },
      recipients: (parseJson<string[]>(r.recipients) ?? []) as string[],
      channel: r.channel,
      content: parseJson<DeliveryContent>(r.content) as DeliveryContent,
      note: r.note,
      failureNotices: r.failure_notices,
    })),
  };
}

/** Runs one part of a transaction that may fail without failing the rest. */
async function contained(tx: SQL, name: string, what: string, part: () => Promise<void>) {
  await tx.unsafe(`SAVEPOINT ${name}`);
  try {
    await part();
    await tx.unsafe(`RELEASE SAVEPOINT ${name}`);
  } catch (err) {
    await tx.unsafe(`ROLLBACK TO SAVEPOINT ${name}`);
    log.error(what, { err: String(err) });
  }
}

/** Queues a delivery's job with the row, in the caller's transaction. */
export async function queueDelivery(
  tx: SQL,
  boss: Sender | null,
  deliveryId: string,
  afterMs = 0,
): Promise<void> {
  // Without a queue the row waits; reconcile gives it a job.
  if (!boss) return;
  const jobId = await boss.send(
    DELIVER_QUEUE,
    { deliveryId },
    {
      db: fromBunSql(tx as unknown as BunSqlLike),
      retryLimit: 0,
      expireInSeconds: DELIVER_EXPIRE_S,
      ...(afterMs > 0 ? { startAfter: Math.ceil(afterMs / 1000) } : {}),
    },
  );
  if (!jobId) throw new Error("pg-boss didn't queue the delivery");
  await tx`UPDATE deliveries SET job_id = ${jobId} WHERE id = ${deliveryId}`;
}

export type NewDelivery = {
  runId: string;
  trigger: DeliveryTrigger;
  scheduleDelivery: { id: string; revision: number } | null;
  scheduleName: string | null;
  destination: PlannedDelivery["destination"];
  recipients: string[];
  channel: string | null;
  content: DeliveryContent;
  note: string;
  sender: { id: string; name: string } | null;
  status: "pending" | "not_sent" | "cancelled";
  reason: string | null;
};

/** Records one row per target, queueing the pending ones. */
export async function insertDeliveries(
  tx: SQL,
  boss: Sender | null,
  d: NewDelivery,
  position = 0,
): Promise<string[]> {
  const targets =
    d.destination.type === "email"
      ? d.recipients
      : [d.destination.type === "slack" ? d.channel : null];
  const ids: string[] = [];
  // The destination may have been deleted since the run was queued.
  const [exists] = await tx`
    SELECT 1 FROM delivery_destinations WHERE id = ${d.destination.id} FOR KEY SHARE`;
  for (const [i, target] of targets.entries()) {
    const [row]: { id: string }[] = await tx`
      INSERT INTO deliveries (run_id, trigger, schedule_delivery_id, schedule_delivery_revision,
        schedule_name, destination_id, destination_revision, destination_name, destination_type,
        target, content, note, sender_id, sender_name, position, status, reason, finished_at)
      VALUES (${d.runId}, ${d.trigger}, ${d.scheduleDelivery?.id ?? null},
        ${d.scheduleDelivery?.revision ?? null}, ${d.scheduleName},
        ${exists ? d.destination.id : null}, ${d.destination.revision}, ${d.destination.name},
        ${d.destination.type}, ${target}, ${JSON.stringify(d.content)}::jsonb, ${d.note},
        ${d.sender?.id ?? null}, ${d.sender?.name ?? null}, ${position * 100 + i}, ${d.status},
        ${d.reason}, CASE WHEN ${d.status}::text = 'pending' THEN NULL ELSE now() END)
      RETURNING id`;
    const id = (row as { id: string }).id;
    ids.push(id);
    // A queue that's down leaves the row waiting: reconcile gives it a job.
    if (d.status === "pending")
      await contained(tx, "queue_delivery", "couldn't queue a delivery", () =>
        queueDelivery(tx, boss, id),
      );
  }
  return ids;
}

/** Holds a run's schedule before the run's own row changes: one lock order everywhere. */
export async function lockScheduleOf(tx: SQL, runId: string): Promise<void> {
  await tx`SELECT 1 FROM report_schedules s JOIN report_runs r ON r.schedule_id = s.id
           WHERE r.id = ${runId} FOR UPDATE OF s`;
}

const sha256 = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");

const sortedEntries = (o: Record<string, unknown>) =>
  Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

/** Why a run that ended without evaluating its alert didn't. */
const RUN_REASON: Record<string, AlertReason> = {
  failed: "run_failed",
  cancelled: "run_cancelled",
  skipped: "run_skipped",
};

/**
 * Call in the transaction that gave the run its final status, after `lockScheduleOf`. `evaluated`
 * is the alert outcome the run computed from its results. A problem here never changes the run's
 * status.
 */
export async function afterRun(
  tx: SQL,
  boss: Sender | null,
  runId: string,
  evaluated: AlertResult | null = null,
): Promise<void> {
  await contained(tx, "after_run", "couldn't record a run's deliveries", () =>
    recordOutcome(tx, boss, runId, evaluated),
  );
}

async function recordOutcome(
  tx: SQL,
  boss: Sender | null,
  runId: string,
  evaluated: AlertResult | null,
): Promise<void> {
  const [run]: {
    trigger: string;
    status: string;
    schedule_id: string | null;
    schedule_name: string | null;
    run_as: string | null;
    access_key: string | null;
    report_revision: number;
    answers: unknown;
    definition: unknown;
    delivery_plan: unknown;
  }[] = await tx`
    SELECT trigger, status, schedule_id, schedule_name, run_as, access_key, report_revision,
      answers, definition, delivery_plan
    FROM report_runs WHERE id = ${runId}`;
  const plan = parseJson<DeliveryPlan>(run?.delivery_plan);
  if (!run || run.trigger !== "schedule" || !plan) return;
  const finished = run.status === "succeeded" || run.status === "partial";

  let result: AlertResult | null = null;
  if (plan.alert) {
    if (finished && evaluated) result = evaluated;
    else {
      const def = ReportDefinitionReadSchema.parse(parseJson(run.definition)) as ReportDefinition;
      const reason = RUN_REASON[run.status];
      result = evaluateAlert(
        plan.alert,
        def,
        (id) => id,
        null,
        reason
          ? { status: "run", reason: reason as "run_failed" | "run_cancelled" | "run_skipped" }
          : { status: "not_run" },
      );
      if (plan.condition) result.condition = plan.condition;
    }
    await tx`UPDATE report_runs SET alert_result = ${JSON.stringify(result)}::jsonb WHERE id = ${runId}`;
  }

  const [s]: {
    config_rev: number;
    alert_state_key: string | null;
    alert_last_known: boolean | null;
    alert_blocked: boolean;
  }[] = run.schedule_id
    ? await tx`SELECT config_rev, alert_state_key, alert_last_known, alert_blocked
        FROM report_schedules WHERE id = ${run.schedule_id}`
    : [];
  // Cancelled and skipped runs send nothing; a deleted schedule has nothing to send.
  if (!s || run.status === "cancelled" || run.status === "skipped") return;
  const current = new Map(
    (
      (await tx`SELECT id, revision FROM schedule_deliveries
        WHERE schedule_id = ${run.schedule_id}`) as { id: string; revision: number }[]
    ).map((d) => [d.id, d.revision]),
  );
  const add = async (
    d: PlannedDelivery,
    trigger: DeliveryTrigger,
    status: "pending" | "not_sent" = "pending",
    reason: string | null = null,
  ) => {
    const stale = current.get(d.id) !== d.revision;
    await insertDeliveries(
      tx,
      boss,
      {
        runId,
        trigger,
        scheduleDelivery: { id: d.id, revision: d.revision },
        scheduleName: run.schedule_name,
        destination: d.destination,
        recipients: d.recipients,
        channel: d.channel,
        content: d.content,
        note: d.note,
        sender: null,
        // A delivery edited or removed since the run was queued is recorded, never queued.
        status: stale && status === "pending" ? "cancelled" : status,
        reason:
          stale && status === "pending"
            ? current.has(d.id)
              ? "delivery_changed"
              : "delivery_removed"
            : reason,
      },
      plan.deliveries.indexOf(d),
    );
  };

  if (run.status === "failed") {
    for (const d of plan.deliveries) if (d.failureNotices) await add(d, "failure");
    return;
  }
  if (!plan.alert || !result) {
    for (const d of plan.deliveries) await add(d, "schedule");
    return;
  }

  // An edited schedule keeps no state from an older run, and sends none of its alert messages.
  if (s.config_rev !== plan.configRev) {
    for (const d of plan.deliveries) await add(d, "alert", "not_sent", "schedule_changed");
    return;
  }
  const answers = (parseJson<Record<string, unknown>>(run.answers) ?? {}) as Record<
    string,
    unknown
  >;
  const key = sha256(
    JSON.stringify([
      run.run_as,
      run.access_key,
      run.report_revision,
      sortedEntries(plan.alert as unknown as Record<string, unknown>),
      sortedEntries(answers),
    ]),
  );
  const same = s.alert_state_key === key;
  const lastKnown = same ? s.alert_last_known : null;
  const blocked = same && s.alert_blocked;
  let next: { known: boolean | null; blocked: boolean };
  if (result.outcome === "not_evaluated") {
    const due = !blocked;
    let noticed = blocked;
    for (const d of plan.deliveries) {
      if (due && d.failureNotices) {
        await add(d, "alert_notice");
        if (current.get(d.id) === d.revision) noticed = true;
      } else await add(d, "alert", "not_sent", "alert_not_evaluated");
    }
    next = { known: lastKnown, blocked: noticed };
  } else {
    const met = result.outcome === "true";
    const reason = !met
      ? "alert_false"
      : plan.alert.mode === "on_change" && lastKnown === true
        ? "alert_already_true"
        : null;
    for (const d of plan.deliveries) await add(d, "alert", reason ? "not_sent" : "pending", reason);
    next = { known: met, blocked: false };
  }
  await tx`
    UPDATE report_schedules SET alert_state_key = ${key}, alert_last_known = ${next.known},
      alert_blocked = ${next.blocked}
    WHERE id = ${run.schedule_id}`;
}
