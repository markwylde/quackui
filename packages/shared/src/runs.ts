import { z } from "zod";
import {
  ALERT_OUTCOMES,
  ALERT_REASONS,
  AlertResultSchema,
  AlertSchema,
  MAX_DELIVERIES,
  ScheduleDeliveryRequestSchema,
  ScheduleDeliverySchema,
} from "./delivery.ts";
import {
  FilterValueSchema,
  QueryResultSchema,
  ResolvedPeriodSchema,
  ResultValueSchema,
} from "./query.ts";
import { PromptAnswerSchema, ReportDefinitionReadSchema } from "./reports.ts";

export const RUN_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "partial",
  "failed",
  "cancelled",
  "skipped",
] as const;
export const RunStatusSchema = z.enum(RUN_STATUSES);
export type RunStatus = z.infer<typeof RunStatusSchema>;
export const ACTIVE_RUN_STATUSES: readonly RunStatus[] = ["queued", "running"];
export const isActiveRun = (s: RunStatus) => ACTIVE_RUN_STATUSES.includes(s);

export const RUN_PARTS = ["main", "rowTotals", "colTotals", "grand", "comparison"] as const;
export const RunPartSchema = z.enum(RUN_PARTS);
export type RunPart = z.infer<typeof RunPartSchema>;

/** Prompt answers by report filter id: values, or null to clear an optional prompt. */
export const RunAnswersSchema = z.record(z.string().max(100), PromptAnswerSchema);
export type RunAnswers = z.infer<typeof RunAnswersSchema>;

export const StartRunRequestSchema = z.object({ answers: RunAnswersSchema.optional() });
export type StartRunRequest = z.input<typeof StartRunRequestSchema>;

const Person = z.object({ id: z.string(), displayName: z.string() }).nullable();

export const RunSummarySchema = z.object({
  id: z.string(),
  report: z.object({ id: z.string(), name: z.string() }),
  trigger: z.enum(["manual", "schedule"]),
  requestedBy: Person,
  schedule: z.object({ id: z.string().nullable(), name: z.string() }).nullable(),
  scheduledFor: z.string().nullable(),
  status: RunStatusSchema,
  errorCode: z.string().nullable(),
  error: z.string().nullable(),
  cancelRequested: z.boolean(),
  queuedAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  durationMs: z.number().nullable(),
  /**
   * The caller may not read this run's data (row-level security): error text, block outcomes,
   * SQL, results and the log are left out of every response.
   */
  dataWithheld: z.boolean().optional(),
});
export type RunSummary = z.infer<typeof RunSummarySchema>;

export const RunLabelsSchema = z.object({
  fields: z.record(z.string(), z.string()),
  prompts: z.record(z.string(), z.string()),
});
export type RunLabels = z.infer<typeof RunLabelsSchema>;

export const RunQueryInfoSchema = z.object({
  seq: z.number().int(),
  blockId: z.string(),
  part: RunPartSchema,
  status: z.enum(["running", "ok", "error", "cancelled"]),
  sql: z.string().nullable(),
  params: z.array(FilterValueSchema).nullable(),
  startedAt: z.string(),
  durationMs: z.number().nullable(),
  rowCount: z.number().nullable(),
  truncated: z.boolean().nullable(),
  /** Sections whose rows the block's Max rows cut; null when the query wasn't sectioned. */
  limitedPartitions: z.array(ResultValueSchema).nullable(),
  resultOmitted: z.boolean(),
  errorCode: z.string().nullable(),
  error: z.string().nullable(),
});
export type RunQueryInfo = z.infer<typeof RunQueryInfoSchema>;

export const RunLogSchema = z.object({
  seq: z.number().int(),
  at: z.string(),
  level: z.enum(["info", "warn", "error"]),
  message: z.string(),
  blockId: z.string().nullable(),
});
export type RunLog = z.infer<typeof RunLogSchema>;

export const RunDetailSchema = RunSummarySchema.extend({
  /** Whether the caller may cancel it: its requester, or someone who can edit the report. */
  canCancel: z.boolean(),
  answers: RunAnswersSchema,
  definition: ReportDefinitionReadSchema,
  labels: RunLabelsSchema.nullable(),
  reportRevision: z.number().int(),
  modelId: z.string(),
  modelVersion: z.number().int().nullable(),
  /** The zone and instant periods resolved from, and each period's dates; null on older runs. */
  periodZone: z.string().nullable(),
  asOf: z.string().nullable(),
  resolvedPeriods: z.array(ResolvedPeriodSchema).nullable(),
  /** The scheduled run's alert and its outcome; null when it has none or it isn't shown. */
  alert: AlertResultSchema.nullable().optional(),
  /** Whether the caller may send the run and read its delivery history. */
  canSend: z.boolean().optional(),
  /** Row security is on for the run's model, so ineligible targets get no data. */
  restricted: z.boolean().optional(),
  queries: z.array(RunQueryInfoSchema),
  logs: z.array(RunLogSchema),
});
export type RunDetail = z.infer<typeof RunDetailSchema>;

export const RunResponseSchema = z.object({ run: RunDetailSchema });
export const RunListResponseSchema = z.object({
  runs: z.array(RunSummarySchema),
  next: z.string().nullable(),
});
export type RunListResponse = z.infer<typeof RunListResponseSchema>;

export const RunResultsResponseSchema = z.object({
  results: z.array(
    z.object({
      seq: z.number().int(),
      blockId: z.string(),
      part: RunPartSchema,
      result: QueryResultSchema,
    }),
  ),
  dataWithheld: z.boolean().optional(),
});
export type RunResultsResponse = z.infer<typeof RunResultsResponseSchema>;

export const RUN_LIST_MAX = 200;

// Schedules

export const ScheduleRequestSchema = z.object({
  name: z.string().trim().min(1).max(100),
  cron: z.string().trim().min(1).max(200),
  timezone: z.string().trim().min(1).max(100),
  answers: RunAnswersSchema.default({}),
  enabled: z.boolean().default(true),
  /** Left out of an update, the schedule's deliveries are kept; an empty list removes them. */
  deliveries: z.array(ScheduleDeliveryRequestSchema).max(MAX_DELIVERIES).optional(),
  /** Left out of an update, the alert is kept; null removes it. */
  alert: AlertSchema.nullable().optional(),
});
export type ScheduleRequest = z.input<typeof ScheduleRequestSchema>;

export const ScheduleSchema = z.object({
  id: z.string(),
  reportId: z.string(),
  name: z.string(),
  cron: z.string(),
  timezone: z.string(),
  answers: RunAnswersSchema,
  enabled: z.boolean(),
  next: z.array(z.string()),
  lastRun: z.object({ id: z.string(), status: RunStatusSchema, queuedAt: z.string() }).nullable(),
  createdBy: Person,
  /** Who the schedule runs as: whoever last created or saved it. */
  owner: Person,
  /** False when the owner is disabled or can no longer edit the report's schedules. */
  ownerCanRun: z.boolean(),
  /** Only for callers who may change the schedule. */
  deliveries: z.array(ScheduleDeliverySchema).optional(),
  alert: AlertSchema.nullable().optional(),
  /** The alert in words. */
  alertText: z.string().nullable().optional(),
  /** Why the alert no longer fits the report or model, or null. */
  alertProblem: z.string().nullable().optional(),
  /** The newest outcome, only for callers who may read that run's results. */
  lastAlert: z
    .object({
      runId: z.string(),
      outcome: z.enum(ALERT_OUTCOMES),
      reason: z.enum(ALERT_REASONS).nullable(),
      at: z.string(),
    })
    .nullable()
    .optional(),
  /** Row security is on for the report's model, so ineligible targets get no data. */
  restricted: z.boolean().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Schedule = z.infer<typeof ScheduleSchema>;

export const ScheduleResponseSchema = z.object({ schedule: ScheduleSchema });
export const ScheduleListResponseSchema = z.object({
  schedules: z.array(ScheduleSchema),
  /** Row security is on for the report's model. */
  restricted: z.boolean().optional(),
});
export type ScheduleListResponse = z.infer<typeof ScheduleListResponseSchema>;

export const SchedulePreviewRequestSchema = z.object({
  cron: z.string().trim().min(1).max(200),
  timezone: z.string().trim().min(1).max(100),
});
export const SchedulePreviewResponseSchema = z.object({ next: z.array(z.string()) });
export type SchedulePreviewResponse = z.infer<typeof SchedulePreviewResponseSchema>;

/** Smallest gap between schedule turns, in minutes. */
export const SCHEDULE_MIN_GAP = 5;

function expand(field: string, lo: number, hi: number): number[] | null {
  const out = new Set<number>();
  for (const part of field.split(",")) {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    let from = lo;
    let to = hi;
    if (m[1] !== "*") {
      from = Number(m[2]);
      to = m[3] !== undefined ? Number(m[3]) : m[4] !== undefined ? hi : from;
    }
    const step = m[4] !== undefined ? Number(m[4]) : 1;
    if (from < lo || to > hi || from > to || step < 1) return null;
    for (let v = from; v <= to; v += step) out.add(v);
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * Checks a five-field cron's minute field: the smallest gap between turns (wrapping round the
 * hour) must be at least SCHEDULE_MIN_GAP minutes. Hour, day and month fields only remove turns,
 * so they can only widen gaps. Returns a message, or null when it's fine.
 */
export function cronProblem(cron: string): string | null {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5)
    return "Use a five-field cron expression: minute hour day-of-month month day-of-week";
  const minutes = expand(fields[0] as string, 0, 59);
  if (!minutes?.length) return "The minute field isn't valid";
  if (minutes.length > 1) {
    let gap = 60 - (minutes[minutes.length - 1] as number) + (minutes[0] as number);
    for (let i = 1; i < minutes.length; i++)
      gap = Math.min(gap, (minutes[i] as number) - (minutes[i - 1] as number));
    if (gap < SCHEDULE_MIN_GAP)
      return `Schedules run at most every ${SCHEDULE_MIN_GAP} minutes; these turns are ${gap} minute${gap === 1 ? "" : "s"} apart`;
  }
  return null;
}
