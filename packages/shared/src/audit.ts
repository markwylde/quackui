import { z } from "zod";

/** Every recorded action, by the kind it is filtered under (add-audit-log D3). */
export const AUDIT_ACTIONS = {
  sign_in: [
    "auth.sign_in",
    "auth.sign_out",
    "auth.password_change",
    "auth.password_reset_request",
    "auth.password_reset",
    "auth.sso_link",
  ],
  access: [
    "user.create",
    "user.update",
    "user.password_reset",
    "user.delete",
    "token.create",
    "token.revoke",
    "group.create",
    "group.rename",
    "group.delete",
    "group.member_add",
    "group.member_remove",
    "folder.grants",
    "model.grants",
    "model.row_security",
    "model.row_rule_save",
    "model.row_rule_delete",
    "source.column_security",
    "attribute.create",
    "attribute.update",
    "attribute.delete",
    "user.attributes",
    "share.create",
    "share.revoke",
    "share.settings",
    "embed.create",
    "embed.update",
    "embed.rotate",
    "embed.delete",
  ],
  edit: [
    "report.create",
    "report.update",
    "report.restore",
    "report.duplicate",
    "report.move",
    "report.tags",
    "report.delete",
    "folder.create",
    "folder.update",
    "folder.delete",
    "model.create",
    "model.update",
    "model.delete",
    "aggregate.create",
    "aggregate.update",
    "aggregate.delete",
    "aggregate.refresh",
    "source.upload",
    "source.delete",
    "source.csv_settings",
    "source.postgres.create",
    "source.postgres.update",
    "source.postgres.test",
    "schedule.create",
    "schedule.update",
    "schedule.delete",
    "destination.create",
    "destination.update",
    "destination.delete",
    "audit.retention",
    "query.cancel",
    "report.ask",
    "definitions.import",
  ],
  export: [
    "report.export",
    "run.export",
    "audit.export",
    "share.view",
    "embed.view",
    "definitions.export",
  ],
  delivery: ["delivery.send", "delivery.retry", "delivery.result", "destination.test"],
} as const;

export type AuditKind = keyof typeof AUDIT_ACTIONS;
export type AuditAction = (typeof AUDIT_ACTIONS)[AuditKind][number];
export const AUDIT_KINDS = Object.keys(AUDIT_ACTIONS) as [AuditKind, ...AuditKind[]];
export const AuditKindSchema = z.enum(AUDIT_KINDS);

export const AUDIT_OUTCOMES = ["success", "failure"] as const;
export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number];

export const AUDIT_RETENTION_MIN_DAYS = 30;
export const AUDIT_RETENTION_MAX_DAYS = 3650;
export const AUDIT_EXPORT_MAX_ROWS = 50_000;
export const AUDIT_PAGE_MAX = 200;

/** An instant the database can hold: years 1 to 9999. */
const Instant = z.iso.datetime({ offset: true }).refine((v) => {
  const year = new Date(v).getUTCFullYear();
  return year >= 1 && year <= 9999;
}, "Use a date between the years 1 and 9999");

/** Filters of the list and the export; `to` is exclusive. */
export const AuditFilterSchema = z.object({
  kind: AuditKindSchema.optional(),
  /** Open: a newer version's action can still be asked for. */
  action: z.string().min(1).max(100).optional(),
  outcome: z.enum(AUDIT_OUTCOMES).optional(),
  actorId: z.uuid().optional(),
  from: Instant.optional(),
  to: Instant.optional(),
  q: z.string().trim().max(200).optional(),
});
export type AuditFilter = z.infer<typeof AuditFilterSchema>;

export const AuditListQuerySchema = AuditFilterSchema.extend({
  before: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(AUDIT_PAGE_MAX).default(50),
});

export const AuditExportRequestSchema = AuditFilterSchema;
export type AuditExportRequest = z.infer<typeof AuditExportRequestSchema>;

export const AuditEntrySchema = z.object({
  id: z.string(),
  at: z.string(),
  actor: z.object({
    kind: z.enum(["user", "system", "anonymous"]),
    id: z.string().nullable(),
    name: z.string().nullable(),
    email: z.string().nullable(),
  }),
  /** Open: entries of a newer version still list after a rollback. */
  action: z.string(),
  outcome: z.enum(AUDIT_OUTCOMES),
  target: z.object({
    type: z.string().nullable(),
    id: z.string().nullable(),
    name: z.string().nullable(),
  }),
  ip: z.string().nullable(),
  details: z.record(z.string(), z.unknown()),
});
export type AuditEntry = z.infer<typeof AuditEntrySchema>;

export const AuditListResponseSchema = z.object({
  entries: z.array(AuditEntrySchema),
  next: z.string().nullable(),
});
export type AuditListResponse = z.infer<typeof AuditListResponseSchema>;

/** Days entries are kept; null is forever. */
export const AuditRetentionSchema = z
  .number()
  .int()
  .min(AUDIT_RETENTION_MIN_DAYS)
  .max(AUDIT_RETENTION_MAX_DAYS)
  .nullable();

export const AuditSettingsSchema = z.object({ retentionDays: z.number().int().nullable() });
export type AuditSettings = z.infer<typeof AuditSettingsSchema>;

export const PutAuditSettingsRequestSchema = z.object({
  retentionDays: AuditRetentionSchema,
  /** The value the admin saw; 409 when it has moved on. */
  expected: z.number().int().nullable(),
});
export type PutAuditSettingsRequest = z.infer<typeof PutAuditSettingsRequestSchema>;

/** Whether changing retention will delete entries sooner. */
export const shortensRetention = (from: number | null, to: number | null) =>
  to !== null && (from === null || to < from);

export const auditKindOf = (action: string): AuditKind | null =>
  AUDIT_KINDS.find((k) => (AUDIT_ACTIONS[k] as readonly string[]).includes(action)) ?? null;
