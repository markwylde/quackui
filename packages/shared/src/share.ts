import { z } from "zod";
import { PASSWORD_MIN_LENGTH } from "./auth.ts";
import type { ExportFact } from "./export.ts";
import {
  ResolvedPeriodSchema,
  ResultColumnSchema,
  ResultFoldSchema,
  ResultValueSchema,
  RowScopeSchema,
} from "./query.ts";
import { ReportDefinitionReadSchema } from "./reports.ts";
import { RUN_PARTS, RunAnswersSchema } from "./runs.ts";

export const SHARE_MAX_DAYS = 365;
export const SHARE_DEFAULT_DAYS = 7;
export const MAX_SHARE_LINKS_PER_REPORT = 50;
/** Where a link's page lives; the secret follows in the fragment, which browsers never send. */
export const SHARE_PATH = "/share";

/** What view requests answer when there is no such link, or it doesn't work now. */
export const SHARE_PASSWORD_REQUIRED = "share_password_required";
export const SHARE_PASSWORD_WRONG = "share_password_wrong";
export const SHARE_LINKS_DISABLED = "share_links_disabled";

/** Why a link that hasn't expired doesn't work. */
export const SHARE_STOPPED = ["disabled", "creator", "group", "model", "answers"] as const;
export const ShareStoppedSchema = z.enum(SHARE_STOPPED);
export type ShareStopped = z.infer<typeof ShareStoppedSchema>;

export const ShareLinkSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  report: z.object({ id: z.uuid(), name: z.string() }),
  /** Null for callers who are neither admins nor in the group. */
  group: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  createdBy: z.object({ id: z.uuid(), displayName: z.string() }),
  createdAt: z.string(),
  expiresAt: z.string(),
  lastViewedAt: z.string().nullable(),
  hasPassword: z.boolean(),
  working: z.boolean(),
  /** Why it doesn't work, for admins and its creator. Null when it works or has expired. */
  stopped: ShareStoppedSchema.nullable(),
});
export type ShareLink = z.infer<typeof ShareLinkSchema>;

/** A group the caller may share as, and how it limits the model's data. */
export const ShareGroupSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  /** Absent when row security is off. */
  rowScope: RowScopeSchema.optional(),
  columnsLimited: z.boolean(),
});
export type ShareGroup = z.infer<typeof ShareGroupSchema>;

export const ReportShareLinksResponseSchema = z.object({
  enabled: z.boolean(),
  links: z.array(ShareLinkSchema),
  groups: z.array(ShareGroupSchema),
});
export type ReportShareLinksResponse = z.infer<typeof ReportShareLinksResponseSchema>;

export const ShareLinkListResponseSchema = z.object({ links: z.array(ShareLinkSchema) });

export const CreateShareLinkRequestSchema = z.object({
  name: z.string().trim().min(1).max(100),
  expiresInDays: z.number().int().min(1).max(SHARE_MAX_DAYS),
  groupId: z.uuid(),
  password: z
    .string()
    .min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters`)
    .max(200)
    .nullish(),
  answers: RunAnswersSchema.default({}),
});
export type CreateShareLinkRequest = z.input<typeof CreateShareLinkRequestSchema>;

/** The only response that holds the secret. */
export const CreateShareLinkResponseSchema = z.object({
  link: ShareLinkSchema,
  secret: z.string(),
});
export type CreateShareLinkResponse = z.infer<typeof CreateShareLinkResponseSchema>;

export const ShareSettingsSchema = z.object({ enabled: z.boolean() });
export type ShareSettings = z.infer<typeof ShareSettingsSchema>;

export const ShareViewRequestSchema = z.object({
  secret: z.string().min(1).max(100),
  password: z.string().max(200).optional(),
});
export type ShareViewRequest = z.infer<typeof ShareViewRequestSchema>;

const ShareResultSchema = z.object({
  columns: z.array(ResultColumnSchema),
  rows: z.array(z.array(ResultValueSchema)),
  rowCount: z.number().int(),
  truncated: z.boolean(),
  limitedPartitions: z.array(ResultValueSchema).optional(),
  folds: z.array(ResultFoldSchema).optional(),
});
export type ShareResult = z.infer<typeof ShareResultSchema>;

export const ShareBlockDataSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ok"),
    results: z.partialRecord(z.enum(RUN_PARTS), ShareResultSchema),
  }),
  z.object({ status: z.literal("unavailable"), message: z.string() }),
]);
export type ShareBlockData = z.infer<typeof ShareBlockDataSchema>;

const FactSchema = z.object({
  label: z.string(),
  value: z.string(),
}) satisfies z.ZodType<ExportFact>;

/**
 * All a link's viewer receives: every field is listed here and filled one by one. The definition
 * holds only layout, tabs and blocks; blocks that can't be shown are empty placeholders.
 */
export const ShareViewSchema = z.object({
  title: z.string(),
  producedAt: z.string(),
  facts: z.array(FactSchema),
  periods: z.array(ResolvedPeriodSchema),
  rowScope: RowScopeSchema.optional(),
  columnsMasked: z.boolean(),
  definition: ReportDefinitionReadSchema,
  blocks: z.record(z.string(), ShareBlockDataSchema),
  labels: z.record(z.string(), z.string()),
  maxRows: z.number().int(),
  assets: z.record(z.string(), z.object({ type: z.string(), data: z.string() })),
});
export type ShareView = z.infer<typeof ShareViewSchema>;
