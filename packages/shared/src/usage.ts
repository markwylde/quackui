import { z } from "zod";

/** The windows usage can be read for, in UTC days with today included. */
export const USAGE_WINDOWS = [7, 30, 90, 365] as const;
export type UsageWindow = (typeof USAGE_WINDOWS)[number];
export const DEFAULT_USAGE_WINDOW: UsageWindow = 30;

/** `?days=` of the usage endpoints: one of the windows, 30 when absent. */
export const UsageQuerySchema = z.strictObject({
  days: z
    .enum(USAGE_WINDOWS.map(String) as ["7", "30", "90", "365"])
    .default(String(DEFAULT_USAGE_WINDOW) as "30")
    .transform((d) => Number(d) as UsageWindow),
});

const Window = {
  days: z.number().int(),
  /** The window's first UTC day, `YYYY-MM-DD`. */
  from: z.string(),
  /** When usage recording began (views and queries count from here). */
  recordingSince: z.string(),
};

export const ReportUsageSchema = z.object({
  id: z.string(),
  name: z.string(),
  folderId: z.string(),
  modelId: z.string(),
  modelName: z.string(),
  createdAt: z.string(),
  views: z.number().int(),
  runs: z.number().int(),
  lastViewedAt: z.string().nullable(),
  lastRunAt: z.string().nullable(),
  unused: z.boolean(),
});
export type ReportUsage = z.infer<typeof ReportUsageSchema>;

export const ReportUsageResponseSchema = z.object({
  ...Window,
  reports: z.array(ReportUsageSchema),
});
export type ReportUsageResponse = z.infer<typeof ReportUsageResponseSchema>;

export const ModelUsageSchema = z.object({
  id: z.string(),
  name: z.string(),
  createdAt: z.string(),
  reports: z.number().int(),
  views: z.number().int(),
  runs: z.number().int(),
  queries: z.number().int(),
  lastUsedAt: z.string().nullable(),
  unused: z.boolean(),
});
export type ModelUsage = z.infer<typeof ModelUsageSchema>;

export const ModelUsageResponseSchema = z.object({
  ...Window,
  models: z.array(ModelUsageSchema),
});
export type ModelUsageResponse = z.infer<typeof ModelUsageResponseSchema>;
