import { z } from "zod";
import { CALC_ROLES } from "./calculations.ts";
import { CHART_TYPES } from "./chart-templates.ts";
import { ProblemSchema } from "./models.ts";
import { FILTER_OPS } from "./query.ts";
import { ReportDefinitionReadSchema } from "./reports.ts";

/** Ask your data (ask-your-data): a question about a model, answered as a one-block report. */

export const MAX_ASK_QUESTION = 1000;
export const MAX_ASK_CALCULATIONS = 5;
/** Provider attempts per question: the first plan plus two repairs. */
export const MAX_ASK_ATTEMPTS = 3;
/** Questions each user may ask in `ASK_RATE_WINDOW_MS`. */
export const ASK_RATE_LIMIT = 20;
export const ASK_RATE_WINDOW_MS = 10 * 60 * 1000;

export const ASK_VISUALS = ["table", "chart", "crosstab", "kpi"] as const;
export type AskVisual = (typeof ASK_VISUALS)[number];
/** Charts an answer may use: the simple category/series/values ones. */
export const ASK_CHARTS = CHART_TYPES;

/** A plan field reference to one of the plan's own calculations: `calc:<key>`. */
export const ASK_CALC_REF = "calc:";

export const AskPlanFilterSchema = z.object({
  field: z.string().min(1).max(320),
  op: z.enum(FILTER_OPS),
  values: z.array(z.union([z.string().max(1000), z.number(), z.boolean()])).max(1000),
  ignoreCase: z.boolean().optional(),
});
export type AskPlanFilter = z.infer<typeof AskPlanFilterSchema>;

export const AskPlanCalculationSchema = z.object({
  key: z
    .string()
    .min(1)
    .max(40)
    .regex(/^[a-z0-9_]+$/, "Use lower-case letters, digits and _"),
  label: z.string().trim().min(1).max(200),
  role: z.enum(CALC_ROLES),
  formula: z.string().min(1).max(2000),
});
export type AskPlanCalculation = z.infer<typeof AskPlanCalculationSchema>;

/**
 * What the provider answers with (design D1). Kept to plain JSON Schema features so both
 * providers' structured outputs accept it; counts are checked when the plan is turned into a report.
 */
export const AskPlanSchema = z.object({
  /** False when the model can't answer the question; `reason` says why. */
  answerable: z.boolean(),
  reason: z.string().max(1000).optional(),
  title: z.string().max(200),
  explanation: z.string().max(1000),
  visual: z.enum(ASK_VISUALS),
  chart: z.enum(ASK_CHARTS).optional(),
  /** Table/crosstab row dimensions; a chart's category (first only). */
  rows: z.array(z.string().max(320)).max(50),
  /** Crosstab column dimensions; a chart's series (first only). */
  columns: z.array(z.string().max(320)).max(50),
  measures: z.array(z.string().max(320)).max(50),
  filters: z.array(AskPlanFilterSchema).max(40),
  sort: z.array(z.object({ field: z.string().max(320), dir: z.enum(["asc", "desc"]) })).max(50),
  limit: z.number().int().min(1).max(10_000).optional(),
  calculations: z.array(AskPlanCalculationSchema).max(20),
});
export type AskPlan = z.infer<typeof AskPlanSchema>;

export const AskRequestSchema = z.object({
  question: z
    .string()
    .trim()
    .min(1, "Type a question")
    .max(MAX_ASK_QUESTION, `Ask in at most ${MAX_ASK_QUESTION} characters`),
});
export type AskRequest = z.infer<typeof AskRequestSchema>;

export const InterpretationSchema = z.object({
  visual: z.string(),
  fields: z.array(z.object({ id: z.string(), label: z.string(), role: z.enum(CALC_ROLES) })),
  filters: z.array(z.string()),
  calculations: z.array(
    z.object({ id: z.string(), label: z.string(), role: z.enum(CALC_ROLES), formula: z.string() }),
  ),
});
export type Interpretation = z.infer<typeof InterpretationSchema>;

export const AskResponseSchema = z.object({
  definition: ReportDefinitionReadSchema,
  modelVersion: z.number().int(),
  title: z.string(),
  explanation: z.string(),
  interpretation: InterpretationSchema,
  attempts: z.number().int().min(1).max(MAX_ASK_ATTEMPTS),
});
export type AskResponse = z.infer<typeof AskResponseSchema>;

export const AskAvailabilitySchema = z.object({ available: z.boolean() });
export type AskAvailability = z.infer<typeof AskAvailabilitySchema>;

/** Error codes of the ask route, besides the usual ones. */
export const ASK_ERRORS = {
  unavailable: "ai_unavailable",
  unanswerable: "ai_unanswerable",
  invalid: "ai_invalid",
  failed: "ai_failed",
} as const;

/** `details` of a 422 `ai_invalid`. */
export const AskInvalidDetailsSchema = z.object({ problems: z.array(ProblemSchema) });

export const ASK_OUTCOMES = ["answered", "unanswerable", "invalid", "failed", "cancelled"] as const;
export type AskOutcome = (typeof ASK_OUTCOMES)[number];
