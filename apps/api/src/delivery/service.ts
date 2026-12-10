/**
 * The `reports.deliver` worker and the routes' operations on a run's deliveries (design D3–D7).
 */
import { blockTitle, columnsMaskedNotice } from "@quackui/export";
import { deliveryRows, hasMasked, sectionOf } from "@quackui/report";
import {
  type AlertResult,
  type Block,
  type Delivery,
  type DeliveryContent,
  isDataBlock,
  type QueryResult,
  type ReportDefinition,
  ReportDefinitionReadSchema,
  type ResolvedPeriodInfo,
  type RunLabels,
  type SendRunRequestSchema,
} from "@quackui/shared";
import type { SQL } from "bun";
import type { PgBoss } from "pg-boss";
import type { z } from "zod";
import { type Actor, loadActor } from "../access/index.ts";
import {
  type AuditActor,
  type AuditFn,
  recordAudit,
  recordAuditContained,
} from "../audit/record.ts";
import type { Config } from "../config.ts";
import type { ExportFile, ExportService } from "../export/service.ts";
import { errors, HttpError } from "../http.ts";
import { log } from "../log.ts";
import { recordDeliveryAttempt } from "../metrics.ts";
import { parseJson } from "../sources/repo.ts";
import { actorOf, authorizeAttempt, type Decision, type DeliveryRow } from "./authorize.ts";
import type { DestinationRow, DestinationService } from "./destinations.ts";
import { DeliveryError, MAX_RETRY_AFTER_MS } from "./errors.ts";
import type { Message, MessageData } from "./message.ts";
import { DELIVER_QUEUE, insertDeliveries, queueDelivery } from "./outbox.ts";
import { reasonOf, storedError } from "./reasons.ts";
import { checkDelivery } from "./validate.ts";

export const MAX_ATTEMPTS = 5;
const CACHE_MS = 60_000;
const CACHE_FILES = 8;

/** Export problems another try may solve; anything else leaves the file out at once. */
const RETRY_EXPORT = new Set([
  "renderer_unavailable",
  "export_busy",
  "export_timeout",
  "busy",
  "query_timeout",
]);

const OMITTED: Record<string, string> = {
  export_too_large: "it's too large to produce",
  render_too_large: "it's too large to produce",
  block_not_exportable: "its block has no data",
  nothing_to_export: "no block has data",
  not_found: "its block is no longer in the report",
};

type RunRow = {
  id: string;
  report_id: string;
  report_name: string;
  schedule_id: string | null;
  schedule_name: string | null;
  status: string;
  finished_at: Date | null;
  run_as: string | null;
  definition: unknown;
  labels: unknown;
  resolved_periods: unknown;
  alert_result: unknown;
};

const COLUMNS = (sql: SQL) => sql`
  d.id, d.run_id, d.trigger, d.schedule_delivery_id, d.schedule_delivery_revision, d.schedule_name,
  d.destination_id, d.destination_revision, d.destination_name, d.destination_type, d.target,
  d.content, d.note, d.sender_id, d.sender_name, d.status, d.tries, d.job_id`;

const sameDecision = (a: Decision, b: Decision) =>
  a.kind === b.kind && ("reason" in a ? a.reason : null) === ("reason" in b ? b.reason : null);

type AuditedDelivery = {
  run_id: string;
  report_name: string;
  trigger: string;
  schedule_name: string | null;
  destination_name: string;
  destination_type: string;
  target: string | null;
  sender_id: string | null;
  sender_name: string | null;
  sender_email: string | null;
};

async function auditedDelivery(tx: SQL, id: string): Promise<AuditedDelivery | null> {
  const [r]: AuditedDelivery[] = await tx`
    SELECT d.run_id, r.report_name, d.trigger, d.schedule_name, d.destination_name,
      d.destination_type, d.target, d.sender_id, d.sender_name, u.email::text AS sender_email
    FROM deliveries d JOIN report_runs r ON r.id = d.run_id
    LEFT JOIN users u ON u.id = d.sender_id WHERE d.id = ${id}`;
  return r ?? null;
}

const deliveryDetails = (id: string, r: AuditedDelivery | null) => ({
  deliveryId: id,
  destination: r?.destination_name,
  destinationType: r?.destination_type,
  to: r?.target,
  trigger: r?.trigger,
  ...(r?.schedule_name && { schedule: r.schedule_name }),
});

/**
 * Records a delivery's final state with it. The message may be out already, so a failure here
 * must not undo the state (that would send it again): it is logged instead.
 */
const recordResult = (
  tx: SQL,
  id: string,
  outcome: "delivered" | "failed",
  reason: string | null,
  mode: string | null,
  gone: AuditedDelivery | null = null,
) =>
  recordAuditContained(tx, async () => {
    const r = gone ?? (await auditedDelivery(tx, id));
    const actor: AuditActor =
      r?.trigger === "manual" && r.sender_id
        ? { kind: "user", id: r.sender_id, name: r.sender_name, email: r.sender_email }
        : { kind: "system", name: "Scheduler" };
    await recordAudit(tx, actor, {
      action: "delivery.result",
      outcome: outcome === "delivered" ? "success" : "failure",
      target: { type: "run", id: r?.run_id, name: r?.report_name },
      details: {
        ...deliveryDetails(id, r),
        ...(mode && { mode }),
        ...(reason && { reason }),
      },
    });
  });

export class DeliveryService {
  boss: Pick<PgBoss, "send" | "getJobById"> | null = null;
  /** Waits between attempts, in milliseconds. */
  retryDelays = [60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000];
  private readonly files = new Map<string, { at: number; file: Promise<ExportFile> }>();

  constructor(
    private readonly sql: SQL,
    readonly config: Pick<Config, "deliveries" | "publicUrl" | "oidc">,
    readonly destinations: DestinationService,
    private readonly exports: ExportService,
  ) {}

  // Sending

  /** Runs one queued attempt (the reports.deliver worker). */
  async process(deliveryId: string, jobId: string | null = null): Promise<void> {
    // Only the row's own job may act, and each attempt is on record before anything is sent.
    const started = await this.sql.begin(async (tx) => {
      const [d]: DeliveryRow[] = await tx`
        UPDATE deliveries d SET tries = tries + 1, next_attempt_at = NULL
        WHERE d.id = ${deliveryId} AND d.status = 'pending'
          AND (${jobId}::text IS NULL OR d.job_id = ${jobId}) RETURNING ${COLUMNS(tx)}`;
      if (!d) return null;
      const [a]: { id: string | number }[] = await tx`
        INSERT INTO delivery_attempts (delivery_id) VALUES (${deliveryId}) RETURNING id`;
      return { d, attemptId: (a as { id: string | number }).id };
    });
    if (!started) return;
    const { d, attemptId } = started;
    // Its report, and so its run and this row, may be deleted while the message is on its way.
    const named = await auditedDelivery(this.sql, deliveryId);
    const finish = async (
      outcome: "delivered" | "failed" | "cancelled",
      reason: string | null,
      extra: { decision?: Decision; omitted?: string[] } = {},
    ) => {
      await this.sql.begin(async (tx) => {
        await tx`UPDATE delivery_attempts SET outcome = ${outcome}, error = ${reason}
          WHERE id = ${attemptId}`;
        const dec = extra.decision;
        const mode = dec && dec.kind !== "cancel" ? dec.kind : null;
        // A message that went out is delivered even if its delivery was edited meanwhile.
        const from = outcome === "delivered" ? ["pending", "cancelled"] : ["pending"];
        const changed = await tx`
          UPDATE deliveries SET status = ${outcome}, reason = ${reason}, finished_at = now(),
            next_attempt_at = NULL, mode = ${mode},
            mode_reason = ${dec?.kind === "link_only" ? dec.reason : null},
            omitted = ${JSON.stringify(extra.omitted ?? [])}::jsonb
          WHERE id = ${deliveryId} AND status IN ${tx(from)}
            AND (${outcome}::text = 'delivered' OR job_id IS NOT DISTINCT FROM ${d.job_id}::text)
          RETURNING id`;
        if (changed.length && outcome !== "cancelled")
          await recordResult(tx, deliveryId, outcome, reason, mode);
        else if (outcome === "delivered") {
          const [row] = await tx`SELECT 1 FROM deliveries WHERE id = ${deliveryId}`;
          if (!row) await recordResult(tx, deliveryId, outcome, reason, mode, named);
        }
      });
      // Counted once the outcome is on record, so a failed commit is not counted twice.
      recordDeliveryAttempt(d.destination_type, outcome);
    };
    try {
      const out = await this.attempt(d);
      if (out.kind === "cancel") await finish("cancelled", out.reason);
      else await finish("delivered", null, out);
    } catch (err) {
      const e =
        err instanceof DeliveryError
          ? err
          : new DeliveryError("internal", "The message couldn't be prepared", { temporary: true });
      if (!(err instanceof DeliveryError))
        log.error("delivery attempt failed", { deliveryId, err: String(err) });
      const reason = storedError(e.category, e.message);
      if (!e.temporary || d.tries >= MAX_ATTEMPTS) {
        await finish("failed", reason);
        return;
      }
      const wait = Math.min(
        Math.max(this.retryDelays[d.tries - 1] ?? MAX_RETRY_AFTER_MS, e.opts.retryAfterMs ?? 0),
        MAX_RETRY_AFTER_MS,
      );
      const requeued = await this.sql.begin(async (tx) => {
        await tx`UPDATE delivery_attempts SET outcome = 'retry', error = ${reason}
          WHERE id = ${attemptId}`;
        const [row] = await tx`
          UPDATE deliveries SET next_attempt_at = now() + ${`${wait} milliseconds`}::interval
          WHERE id = ${deliveryId} AND status = 'pending'
            AND job_id IS NOT DISTINCT FROM ${d.job_id}::text RETURNING id`;
        if (row) await queueDelivery(tx, this.boss, deliveryId, wait);
        return Boolean(row);
      });
      // Only an attempt that will really be tried again is a retry.
      if (requeued) recordDeliveryAttempt(d.destination_type, "retry");
    }
  }

  private async gate(
    d: DeliveryRow,
  ): Promise<{ decision: Decision; destination: DestinationRow | null }> {
    const destination = d.destination_id ? await this.destinations.row(d.destination_id) : null;
    const decision = await authorizeAttempt(
      this.sql,
      this.config.oidc?.issuer ?? null,
      d,
      destination,
    );
    return { decision, destination };
  }

  private async attempt(
    d: DeliveryRow,
  ): Promise<
    { kind: "cancel"; reason: string } | { kind: "sent"; decision: Decision; omitted: string[] }
  > {
    let { decision, destination } = await this.gate(d);
    let withFiles = true;
    // Building a message can take minutes, so the gate runs again right before sending. Each
    // pass that finds a change starts over; a change can only repeat so often.
    for (let pass = 0; pass < 4; pass++) {
      if (decision.kind === "cancel") return decision;
      const message = await this.build(d, decision, withFiles);
      const again = await this.gate(d);
      const [still] = await this.sql`
        SELECT 1 FROM deliveries WHERE id = ${d.id} AND status = 'pending'
          AND job_id IS NOT DISTINCT FROM ${d.job_id}::text`;
      if (!still) return { kind: "cancel", reason: "delivery_changed" };
      if (!sameDecision(decision, again.decision)) {
        ({ decision, destination } = again);
        continue;
      }
      try {
        const sent = await this.destinations.send(
          again.destination as DestinationRow,
          d.target,
          message,
        );
        return { kind: "sent", decision, omitted: [...message.omitted, ...sent.omitted] };
      } catch (err) {
        const tooLarge = err instanceof DeliveryError && err.category === "too_large";
        if (!tooLarge || !withFiles || !message.data?.files.length) throw err;
        withFiles = false;
        ({ decision, destination } = await this.gate(d));
      }
    }
    throw new DeliveryError("internal", "Access kept changing while the message was prepared", {
      temporary: true,
    });
  }

  // Messages

  private async build(d: DeliveryRow, decision: Decision, withFiles: boolean): Promise<Message> {
    const [run]: RunRow[] = await this.sql`
      SELECT id, report_id, report_name, schedule_id, schedule_name, status, finished_at, run_as,
        definition, labels, resolved_periods, alert_result
      FROM report_runs WHERE id = ${d.run_id}`;
    if (!run) throw new DeliveryError("run_unavailable", "The run is no longer kept");
    const publicUrl = this.config.publicUrl;
    if (!publicUrl) throw new DeliveryError("configuration", "QUACKUI_PUBLIC_URL isn't configured");
    const omitted: string[] = [];
    const data = decision.kind === "data" ? await this.data(d, run, omitted, withFiles) : null;
    return {
      deliveryId: d.id,
      trigger: d.trigger,
      report: { id: run.report_id, name: run.report_name },
      schedule:
        d.trigger === "manual"
          ? null
          : { id: run.schedule_id, name: d.schedule_name ?? run.schedule_name ?? "" },
      run: { id: run.id, finishedAt: run.finished_at?.toISOString() ?? null },
      link: `${publicUrl}/runs/${run.id}`,
      note: d.note,
      incomplete: run.status === "partial" && d.trigger !== "alert_notice",
      omitted,
      data,
    };
  }

  private async data(
    d: DeliveryRow,
    run: RunRow,
    omitted: string[],
    withFiles: boolean,
  ): Promise<MessageData> {
    const def = ReportDefinitionReadSchema.parse(parseJson(run.definition)) as ReportDefinition;
    const labels = (parseJson<RunLabels>(run.labels) ?? { fields: {}, prompts: {} }) as RunLabels;
    const title = (id: string) => {
      const i = def.blocks.findIndex((b) => b.id === id);
      return i < 0 ? id : blockTitle(def.blocks[i] as Block, i);
    };
    const failed: { block_id: string }[] = await this.sql`
      SELECT DISTINCT block_id FROM run_logs
      WHERE run_id = ${run.id} AND level = 'error' AND block_id IS NOT NULL`;
    const content = parseJson<DeliveryContent>(d.content) as DeliveryContent;
    const notices: string[] = [];
    const files =
      d.destination_type === "webhook"
        ? []
        : await this.attachments(d, run, content, title, omitted, notices, withFiles);
    const blocks =
      d.destination_type === "webhook"
        ? await this.blocks(run.id, def, content.data, title, omitted, notices)
        : [];
    const missing = def.blocks.filter((b) => failed.some((f) => f.block_id === b.id));
    return {
      status: run.status === "partial" ? "partial" : "succeeded",
      missing: run.status === "partial" ? missing.map((b) => title(b.id)) : [],
      periods: (
        (parseJson<ResolvedPeriodInfo[]>(run.resolved_periods) ?? []) as ResolvedPeriodInfo[]
      ).map((p) => ({ ...p, field: labels.fields[p.field] ?? p.field })),
      alert: d.trigger === "alert" ? parseJson<AlertResult>(run.alert_result) : null,
      notices: [...new Set(notices)],
      files,
      blocks,
    };
  }

  /** One file, shared by the targets of one send. The gate has already passed for this one. */
  private file(
    principal: Actor,
    runId: string,
    format: "pdf" | "xlsx" | "csv",
    blockId?: string,
  ): Promise<ExportFile> {
    const now = Date.now();
    for (const [k, v] of this.files) if (now - v.at > CACHE_MS) this.files.delete(k);
    const key = JSON.stringify([runId, principal.id, format, blockId ?? null]);
    const hit = this.files.get(key);
    if (hit) return hit.file;
    const file = this.exports.fromRun(principal, runId, {
      format,
      ...(blockId ? { blockId } : {}),
    });
    // Kept from when it's ready, however long it takes to make.
    const entry = { at: Number.POSITIVE_INFINITY, file };
    this.files.set(key, entry);
    file.then(
      () => {
        entry.at = Date.now();
      },
      () => {
        if (this.files.get(key) === entry) this.files.delete(key);
      },
    );
    while (this.files.size > CACHE_FILES) {
      const oldest = this.files.keys().next().value;
      if (oldest === undefined) break;
      this.files.delete(oldest);
    }
    return file;
  }

  private async attachments(
    d: DeliveryRow,
    run: RunRow,
    content: DeliveryContent,
    title: (id: string) => string,
    omitted: string[],
    notices: string[],
    withFiles: boolean,
  ): Promise<ExportFile[]> {
    const wanted: { format: "pdf" | "xlsx" | "csv"; blockId?: string; name: string }[] = [
      ...(content.pdf ? [{ format: "pdf" as const, name: "The PDF" }] : []),
      ...(content.xlsx ? [{ format: "xlsx" as const, name: "The Excel file" }] : []),
      ...content.csv.map((blockId) => ({
        format: "csv" as const,
        blockId,
        name: `The CSV of "${title(blockId)}"`,
      })),
    ];
    if (!wanted.length) return [];
    const principal = await loadActor(this.sql, actorOf(d, run));
    if (!principal?.active) throw new DeliveryError("internal", "The sender is no longer active");
    const out: ExportFile[] = [];
    let bytes = 0;
    const max = this.config.deliveries.maxAttachmentBytes;
    for (const w of wanted) {
      const leave = (why: string) => omitted.push(`${w.name} was left out: ${why}`);
      let file: ExportFile;
      try {
        file = await this.file(principal, run.id, w.format, w.blockId);
      } catch (err) {
        const e = err instanceof HttpError ? err : null;
        // Access went away while waiting: stop, and let the next gate say why.
        if (e?.status === 403)
          throw new DeliveryError("not_allowed", "Access to the run changed", { temporary: true });
        if ((!e || RETRY_EXPORT.has(e.code)) && d.tries < MAX_ATTEMPTS)
          throw new DeliveryError(e?.code ?? "internal", `${w.name} couldn't be produced yet`, {
            temporary: true,
          });
        leave(OMITTED[e?.code ?? ""] ?? "it couldn't be produced");
        continue;
      }
      for (const n of file.notices) notices.push(n.message);
      if (!withFiles) leave("the message was larger than the destination allows");
      else if (bytes + file.bytes.byteLength > max)
        leave(`files are limited to ${Math.round(max / 1024 / 1024)} MB a message`);
      else {
        bytes += file.bytes.byteLength;
        out.push(file);
      }
    }
    return out;
  }

  private async blocks(
    runId: string,
    def: ReportDefinition,
    ids: string[],
    title: (id: string) => string,
    omitted: string[],
    notices: string[],
  ): Promise<MessageData["blocks"]> {
    const out: MessageData["blocks"] = [];
    for (const id of ids) {
      const leave = (why: string) => omitted.push(`"${title(id)}" was left out: ${why}`);
      const block = def.blocks.find((b) => b.id === id);
      if (!block || !isDataBlock(block)) {
        leave("it's no longer in the report");
        continue;
      }
      const rows: { status: string; result: unknown; result_omitted: boolean }[] = await this.sql`
        SELECT status, result, result_omitted FROM run_queries
        WHERE run_id = ${runId} AND block_id = ${id} ORDER BY part <> 'main'`;
      const result = parseJson<QueryResult>(rows[0]?.result);
      if (!rows.length) leave("it wasn't run");
      else if (rows.some((r) => r.status !== "ok")) leave("it failed");
      else if (rows[0]?.result_omitted || !result) leave("its rows weren't kept");
      else {
        // A chart's "Other" rows are sent as "Other"; combining isn't missing data.
        const { rows: shown, incomplete } = deliveryRows(
          block,
          result,
          sectionOf(def, block)?.field,
        );
        if (result.rowScope === "limited" || result.rowScope === "none")
          notices.push("Rows are limited by row security");
        if (hasMasked([result])) notices.push(columnsMaskedNotice.message);
        out.push({
          id,
          title: title(id),
          columns: result.columns.map((c) => ({
            id: c.id,
            label: c.label,
            kind: c.kind,
            ...(c.masked ? { masked: true as const } : {}),
          })),
          rows: shown,
          incomplete,
        });
      }
    }
    return out;
  }

  // Operations

  /** Sends a finished run now. The caller's permission has been checked. */
  async sendRun(
    runId: string,
    body: z.output<typeof SendRunRequestSchema>,
    sender: { id: string; name: string },
    audit: AuditFn,
  ): Promise<void> {
    const boss = this.boss;
    if (!boss) throw new HttpError(503, "jobs_unavailable", "Sending isn't available yet");
    const [run]: { status: string; definition: unknown; report_name: string }[] = await this.sql`
      SELECT status, definition, report_name FROM report_runs WHERE id = ${runId}`;
    if (!run) throw errors.notFound("Run not found");
    if (run.status !== "succeeded" && run.status !== "partial")
      throw new HttpError(409, "run_not_sendable", "Only a run with results can be sent");
    const def = ReportDefinitionReadSchema.parse(parseJson(run.definition)) as ReportDefinition;
    await this.sql.begin(async (tx) => {
      const { destination, delivery } = await checkDelivery(
        tx,
        this.config.publicUrl,
        def,
        body,
        null,
      );
      await insertDeliveries(tx, boss, {
        runId,
        trigger: "manual",
        scheduleDelivery: null,
        scheduleName: null,
        destination: {
          id: destination.id,
          revision: destination.revision,
          name: destination.name,
          type: destination.type,
        },
        recipients: delivery.recipients,
        channel: delivery.channel,
        content: delivery.content,
        note: delivery.note,
        sender,
        status: "pending",
        reason: null,
      });
      await audit(tx, {
        action: "delivery.send",
        target: { type: "run", id: runId, name: run.report_name },
        details: {
          destination: destination.name,
          destinationType: destination.type,
          to: destination.type === "email" ? delivery.recipients : delivery.channel,
        },
      });
    });
  }

  /** Queues a failed delivery again; every check runs again at the attempt. */
  async retry(deliveryId: string, audit: AuditFn): Promise<void> {
    const boss = this.boss;
    if (!boss) throw new HttpError(503, "jobs_unavailable", "Sending isn't available yet");
    await this.sql.begin(async (tx) => {
      const [row] = await tx`
        UPDATE deliveries SET status = 'pending', reason = NULL, tries = 0, finished_at = NULL,
          next_attempt_at = NULL, mode = NULL, mode_reason = NULL, omitted = '[]'::jsonb
        WHERE id = ${deliveryId} AND status = 'failed' RETURNING id`;
      if (!row) throw new HttpError(409, "not_failed", "Only a failed delivery can be sent again");
      await queueDelivery(tx, boss, deliveryId);
      const r = await auditedDelivery(tx, deliveryId);
      await audit(tx, {
        action: "delivery.retry",
        target: { type: "run", id: r?.run_id, name: r?.report_name },
        details: deliveryDetails(deliveryId, r),
      });
    });
  }

  async list(runId: string): Promise<Delivery[]> {
    const rows: (DeliveryRow & {
      reason: string | null;
      mode: "data" | "link_only" | null;
      mode_reason: string | null;
      omitted: unknown;
      next_attempt_at: Date | null;
      created_at: Date;
      finished_at: Date | null;
      sender_current_name: string | null;
    })[] = await this.sql`
      SELECT ${COLUMNS(this.sql)}, d.reason, d.mode, d.mode_reason, d.omitted, d.next_attempt_at,
        d.created_at, d.finished_at, u.display_name AS sender_current_name
      FROM deliveries d LEFT JOIN users u ON u.id = d.sender_id
      WHERE d.run_id = ${runId} ORDER BY d.created_at, d.position, d.id`;
    const attempts: {
      delivery_id: string;
      at: Date;
      outcome: "sending" | "delivered" | "retry" | "failed" | "cancelled";
      error: string | null;
    }[] = await this.sql`
      SELECT a.delivery_id, a.at, a.outcome, a.error FROM delivery_attempts a
      JOIN deliveries d ON d.id = a.delivery_id WHERE d.run_id = ${runId} ORDER BY a.id`;
    return rows.map((r) => ({
      id: r.id,
      trigger: r.trigger,
      destination: { id: r.destination_id, name: r.destination_name, type: r.destination_type },
      target: r.target,
      schedule: r.schedule_name,
      sender:
        r.trigger === "manual"
          ? { id: r.sender_id, displayName: r.sender_current_name ?? r.sender_name ?? "" }
          : null,
      status: r.status as Delivery["status"],
      reason: reasonOf(r.reason),
      mode: r.mode,
      modeReason: reasonOf(r.mode_reason),
      omitted: (parseJson<string[]>(r.omitted) ?? []) as string[],
      attempts: attempts
        .filter((a) => a.delivery_id === r.id)
        .map((a) => ({ at: a.at.toISOString(), outcome: a.outcome, error: reasonOf(a.error) })),
      nextAttemptAt: r.next_attempt_at?.toISOString() ?? null,
      createdAt: r.created_at.toISOString(),
      finishedAt: r.finished_at?.toISOString() ?? null,
    }));
  }

  /**
   * Gives pending deliveries whose job is gone a new one. At startup nothing is being sent (one
   * API instance), so jobs the last process held are replaced too.
   */
  async reconcile(startup = false): Promise<number> {
    const boss = this.boss;
    if (!boss) return 0;
    const pending: {
      id: string;
      job_id: string | null;
      tries: number;
      wait_ms: number | null;
      destination_type: string;
    }[] = await this.sql`
      SELECT id, job_id, tries, destination_type,
        (extract(epoch FROM next_attempt_at - now()) * 1000)::float8 AS wait_ms
      FROM deliveries WHERE status = 'pending' AND (${startup} OR created_at < now() - interval '30 seconds')`;
    let n = 0;
    for (const d of pending) {
      const job = d.job_id ? await boss.getJobById(DELIVER_QUEUE, d.job_id) : null;
      if (job && (job.state === "created" || job.state === "retry")) continue;
      if (job?.state === "active" && !startup) continue;
      const interrupted = await this.sql.begin(async (tx) => {
        // Still the row that was read: a job that finished meanwhile has moved it on.
        const [row] = await tx`
          SELECT 1 FROM deliveries WHERE id = ${d.id} AND status = 'pending'
            AND job_id IS NOT DISTINCT FROM ${d.job_id} FOR UPDATE`;
        if (!row) return 0;
        const cut = await tx`UPDATE delivery_attempts SET outcome = 'retry', error = 'interrupted'
          WHERE delivery_id = ${d.id} AND outcome = 'sending' RETURNING id`;
        if (d.tries >= MAX_ATTEMPTS) {
          await tx`UPDATE deliveries SET status = 'failed', reason = 'interrupted',
            next_attempt_at = NULL, finished_at = now() WHERE id = ${d.id}`;
          await recordResult(tx, d.id, "failed", "interrupted", null);
        } else await queueDelivery(tx, boss, d.id, Math.max(0, d.wait_ms ?? 0));
        n++;
        return cut.length;
      });
      // Attempts cut short by a restart end here (the spec's "reconciled later").
      for (let i = 0; i < interrupted; i++)
        recordDeliveryAttempt(d.destination_type, d.tries >= MAX_ATTEMPTS ? "failed" : "retry");
    }
    return n;
  }
}
