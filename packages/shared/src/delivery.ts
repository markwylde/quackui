import { z } from "zod";
import { DECIMAL_RE } from "./conditional.ts";

export const DESTINATION_TYPES = ["email", "slack", "webhook"] as const;
export const DestinationTypeSchema = z.enum(DESTINATION_TYPES);
export type DestinationType = z.infer<typeof DestinationTypeSchema>;

export const SMTP_TLS_MODES = ["implicit", "starttls", "none"] as const;
export const SmtpTlsSchema = z.enum(SMTP_TLS_MODES);
export type SmtpTls = z.infer<typeof SmtpTlsSchema>;
/** Higher protects more. */
export const SMTP_TLS_STRENGTH: Record<SmtpTls, number> = { none: 0, starttls: 1, implicit: 2 };

export const MAX_DELIVERIES = 10;
export const MAX_RECIPIENTS = 50;
export const MAX_DELIVERY_BLOCKS = 10;
export const MAX_DELIVERY_NOTE = 1000;
/** Matched values an alert records and sends. */
export const MAX_ALERT_MATCHES = 10;

// biome-ignore lint/suspicious/noControlCharactersInRegex: refusing control characters is the point
const CONTROL = /[\u0000-\u001f\u007f]/;
const noControl = (s: string) => !CONTROL.test(s);
const oneLine = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine(noControl, { message: "Line breaks and control characters aren't allowed" });

/** An email address, lower-cased. */
export const EmailAddressSchema = z
  .string()
  .trim()
  .max(254)
  .toLowerCase()
  .pipe(z.email({ message: "Enter an email address" }));

const Domain = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(/^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+$/, "Enter a domain such as example.com");

const Host = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(253)
  .regex(/^[a-z0-9._:-]+$/, "Enter a host name or address");

export const EmailConfigSchema = z.object({
  host: Host,
  port: z.number().int().min(1).max(65535),
  tls: SmtpTlsSchema,
  username: oneLine(320)
    .nullable()
    .default(null)
    .transform((v) => v || null),
  from: EmailAddressSchema,
  fromName: oneLine(200).default(""),
  /** Recipient domains this destination may send to; empty means any. */
  allowedDomains: z.array(Domain).max(100).default([]),
});
export type EmailConfig = z.infer<typeof EmailConfigSchema>;

const DestinationName = oneLine(100).pipe(z.string().min(1));
/** Absent keeps a stored secret. */
const Secret = z.string().min(1).max(4096).refine(noControl, {
  message: "Line breaks and control characters aren't allowed",
});

export const EmailDestinationRequestSchema = z.object({
  type: z.literal("email"),
  name: DestinationName,
  enabled: z.boolean().default(true),
  config: EmailConfigSchema,
  password: Secret.optional(),
});
export const SlackDestinationRequestSchema = z.object({
  type: z.literal("slack"),
  name: DestinationName,
  enabled: z.boolean().default(true),
  token: Secret.optional(),
});
export const WebhookDestinationRequestSchema = z.object({
  type: z.literal("webhook"),
  name: DestinationName,
  enabled: z.boolean().default(true),
  address: Secret.optional(),
  signingSecret: Secret.refine((s) => s.length >= 16, {
    message: "The signing secret needs at least 16 characters",
  }).optional(),
});
export const DestinationRequestSchema = z.discriminatedUnion("type", [
  EmailDestinationRequestSchema,
  SlackDestinationRequestSchema,
  WebhookDestinationRequestSchema,
]);
export type DestinationRequest = z.input<typeof DestinationRequestSchema>;

/** What editors see: enough to choose one. */
export const DestinationSummarySchema = z.object({
  id: z.string(),
  type: DestinationTypeSchema,
  name: z.string(),
  enabled: z.boolean(),
});
export type DestinationSummary = z.infer<typeof DestinationSummarySchema>;

/** What admins see: everything but secrets. */
export const DestinationSchema = DestinationSummarySchema.extend({
  email: EmailConfigSchema.optional(),
  /** The webhook address's host; the rest is a secret. */
  host: z.string().optional(),
  /** Which secrets are set, never their values. */
  secrets: z.record(z.string(), z.boolean()).optional(),
  scheduleCount: z.number().int().optional(),
  /** The email destination that sends account email, such as password reset links. */
  accountEmail: z.boolean().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type Destination = z.infer<typeof DestinationSchema>;

export const DestinationListResponseSchema = z.object({
  destinations: z.array(DestinationSchema),
  /** Settings delivery needs that are missing, by name. */
  missingSettings: z.array(z.string()),
});
export type DestinationListResponse = z.infer<typeof DestinationListResponseSchema>;
export const AccountEmailRequestSchema = z.object({ enabled: z.boolean() });
export type AccountEmailRequest = z.infer<typeof AccountEmailRequestSchema>;
export const DestinationResponseSchema = z.object({ destination: DestinationSchema });

const Channel = z
  .string()
  .trim()
  .regex(/^#?[\p{L}\p{N}._-]{1,80}$/u, "Enter a Slack channel name or id");

export const TestDestinationRequestSchema = z.object({
  recipient: EmailAddressSchema.optional(),
  channel: Channel.optional(),
});
export type TestDestinationRequest = z.input<typeof TestDestinationRequestSchema>;
export const TestDestinationResponseSchema = z.object({
  ok: z.boolean(),
  category: z.string().nullable(),
  message: z.string(),
});
export type TestDestinationResponse = z.infer<typeof TestDestinationResponseSchema>;

const BlockIds = z.array(z.string().min(1).max(64)).max(MAX_DELIVERY_BLOCKS);

export const DeliveryContentSchema = z.object({
  pdf: z.boolean().default(false),
  xlsx: z.boolean().default(false),
  /** Blocks sent as CSV files (email and Slack). */
  csv: BlockIds.default([]),
  /** Blocks whose rows a webhook body carries. */
  data: BlockIds.default([]),
});
export type DeliveryContent = z.infer<typeof DeliveryContentSchema>;

const deliveryFields = {
  destinationId: z.uuid(),
  recipients: z.array(EmailAddressSchema).max(MAX_RECIPIENTS).default([]),
  channel: Channel.nullable().default(null),
  content: DeliveryContentSchema.default({ pdf: false, xlsx: false, csv: [], data: [] }),
  /** Free text, shown in the message. */
  note: z.string().trim().max(MAX_DELIVERY_NOTE).default(""),
};

export const ScheduleDeliveryRequestSchema = z.object({
  /** An existing delivery of the schedule; absent adds one. */
  id: z.uuid().optional(),
  ...deliveryFields,
  failureNotices: z.boolean().default(false),
});
export type ScheduleDeliveryRequest = z.input<typeof ScheduleDeliveryRequestSchema>;

export const ScheduleDeliverySchema = z.object({
  id: z.string(),
  destination: DestinationSummarySchema,
  recipients: z.array(z.string()),
  channel: z.string().nullable(),
  content: DeliveryContentSchema,
  note: z.string(),
  failureNotices: z.boolean(),
});
export type ScheduleDelivery = z.infer<typeof ScheduleDeliverySchema>;

export const SendRunRequestSchema = z.object(deliveryFields);
export type SendRunRequest = z.input<typeof SendRunRequestSchema>;

// Alerts

export const ALERT_OPS = ["gt", "gte", "lt", "lte", "eq", "ne", "between", "not_between"] as const;
export type AlertOp = (typeof ALERT_OPS)[number];
export const ALERT_MODES = ["every_time", "on_change"] as const;

/** A number, or a decimal string for values a JavaScript number can't hold exactly. */
export const AlertNumberSchema = z.union([
  z.number().refine(Number.isFinite, { message: "Enter a number" }),
  z.string().max(100).regex(DECIMAL_RE, "Enter a number"),
]);
export type AlertNumber = z.infer<typeof AlertNumberSchema>;

export const AlertSchema = z
  .object({
    blockId: z.string().min(1).max(64),
    measure: z.string().min(1).max(320),
    op: z.enum(ALERT_OPS),
    values: z.array(AlertNumberSchema).min(1).max(2),
    mode: z.enum(ALERT_MODES),
  })
  .superRefine((a, ctx) => {
    const want = a.op === "between" || a.op === "not_between" ? 2 : 1;
    if (a.values.length !== want)
      ctx.addIssue({
        code: "custom",
        path: ["values"],
        message: want === 2 ? "Enter two numbers" : "Enter one number",
      });
  });
export type Alert = z.infer<typeof AlertSchema>;

export const ALERT_OUTCOMES = ["true", "false", "not_evaluated"] as const;
export type AlertOutcome = (typeof ALERT_OUTCOMES)[number];
export const ALERT_REASONS = [
  "run_failed",
  "run_cancelled",
  "run_skipped",
  "block_failed",
  "block_not_run",
  "invalid",
  "incomplete",
  "masked",
] as const;
export type AlertReason = (typeof ALERT_REASONS)[number];

export const AlertMatchSchema = z.object({
  /** The row's or cell's dimension values: "Country: UK". */
  labels: z.array(z.object({ label: z.string(), value: z.string() })),
  value: z.string(),
});
export type AlertMatch = z.infer<typeof AlertMatchSchema>;

export const AlertResultSchema = z.object({
  alert: AlertSchema,
  /** The condition in words. */
  condition: z.string(),
  outcome: z.enum(ALERT_OUTCOMES),
  reason: z.enum(ALERT_REASONS).nullable(),
  matchCount: z.number().int(),
  matches: z.array(AlertMatchSchema).max(MAX_ALERT_MATCHES),
});
export type AlertResult = z.infer<typeof AlertResultSchema>;

export const ALERT_REASON_TEXT: Record<AlertReason, string> = {
  run_failed: "the run failed",
  run_cancelled: "the run was cancelled",
  run_skipped: "the run was skipped",
  block_failed: "its block failed",
  block_not_run: "its block was not run",
  invalid: "it no longer fits the report or model",
  incomplete: "the results were incomplete and no returned value met it",
  masked: "its measure is masked for the user the run read data as",
};

// History

export const DELIVERY_STATUSES = [
  "pending",
  "delivered",
  "failed",
  "cancelled",
  "not_sent",
] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export const DELIVERY_TRIGGERS = [
  /** A scheduled run finished. */
  "schedule",
  /** Its alert's condition was met. */
  "alert",
  /** Its alert couldn't be evaluated. */
  "alert_notice",
  /** The scheduled run failed. */
  "failure",
  /** Someone sent the run. */
  "manual",
] as const;
export type DeliveryTrigger = (typeof DELIVERY_TRIGGERS)[number];

export const DeliveryReasonSchema = z.object({ code: z.string(), message: z.string() });
export type DeliveryReason = z.infer<typeof DeliveryReasonSchema>;

export const DeliveryAttemptSchema = z.object({
  at: z.string(),
  outcome: z.enum(["sending", "delivered", "retry", "failed", "cancelled"]),
  error: DeliveryReasonSchema.nullable(),
});
export type DeliveryAttempt = z.infer<typeof DeliveryAttemptSchema>;

export const DeliverySchema = z.object({
  id: z.string(),
  trigger: z.enum(DELIVERY_TRIGGERS),
  destination: z.object({
    id: z.string().nullable(),
    name: z.string(),
    type: DestinationTypeSchema,
  }),
  /** The email address or channel; null for a webhook. */
  target: z.string().nullable(),
  schedule: z.string().nullable(),
  sender: z.object({ id: z.string().nullable(), displayName: z.string() }).nullable(),
  status: z.enum(DELIVERY_STATUSES),
  reason: DeliveryReasonSchema.nullable(),
  /** Whether the message carried data; null until it was sent. */
  mode: z.enum(["data", "link_only"]).nullable(),
  modeReason: DeliveryReasonSchema.nullable(),
  /** Files or blocks left out, with why. */
  omitted: z.array(z.string()),
  attempts: z.array(DeliveryAttemptSchema),
  nextAttemptAt: z.string().nullable(),
  createdAt: z.string(),
  finishedAt: z.string().nullable(),
});
export type Delivery = z.infer<typeof DeliverySchema>;

export const DeliveryListResponseSchema = z.object({ deliveries: z.array(DeliverySchema) });
