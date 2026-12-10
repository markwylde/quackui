import { z } from "zod";
import { CALC_LIMITS, CalculationSchema } from "./calculations.ts";
import { ValueFormatSchema } from "./formats.ts";
import { isValidTimeZone } from "./periods.ts";

export const FILTER_OPS = [
  "eq",
  "ne",
  "in",
  "not_in",
  "lt",
  "lte",
  "gt",
  "gte",
  "between",
  "contains",
  "starts_with",
  "is_null",
  "not_null",
  "in_period",
] as const;
export type FilterOp = (typeof FILTER_OPS)[number];

/** How many values each operator takes: [min, max]. */
export const OP_ARITY: Record<FilterOp, [number, number]> = {
  eq: [1, 1],
  ne: [1, 1],
  in: [1, 1000],
  not_in: [1, 1000],
  lt: [1, 1],
  lte: [1, 1],
  gt: [1, 1],
  gte: [1, 1],
  between: [2, 2],
  contains: [1, 1],
  starts_with: [1, 1],
  is_null: [0, 0],
  not_null: [0, 0],
  in_period: [1, 1],
};

/** Operators that take `ignoreCase`. */
export const CASE_OPS: readonly FilterOp[] = ["contains", "starts_with"];

export const MAX_QUERY_FIELDS = 50;
export const MAX_QUERY_FILTERS = 50;

const FieldId = z.string().min(1).max(320);
export const FilterValueSchema = z.union([z.string().max(1000), z.number(), z.boolean()]);
export type FilterValue = z.infer<typeof FilterValueSchema>;

export const FilterSchema = z.object({
  field: FieldId,
  op: z.enum(FILTER_OPS),
  values: z.array(FilterValueSchema).max(1000).optional(),
  /** `contains` and `starts_with` only: match regardless of letter case. Absent means false. */
  ignoreCase: z.boolean().optional(),
});
export type Filter = z.infer<typeof FilterSchema>;

export const TimeZoneSchema = z
  .string()
  .min(1)
  .max(100)
  .refine(isValidTimeZone, { message: "Unknown time zone" });

export const ResolvedPeriodSchema = z.object({
  field: z.string(),
  period: z.string(),
  timeZone: z.string(),
  start: z.string(),
  end: z.string(),
});
export type ResolvedPeriodInfo = z.infer<typeof ResolvedPeriodSchema>;

export const SortSchema = z.object({ field: FieldId, dir: z.enum(["asc", "desc"]) });
export type Sort = z.infer<typeof SortSchema>;

export const MAX_FOLDS = 2;
export const MAX_FOLD_COUNT = 1000;

/**
 * Keep the first `count` values of a dimension in the result's sort order and combine every
 * other value into one "Other" value, aggregated from the underlying rows.
 */
export const FoldSchema = z.strictObject({
  field: FieldId,
  count: z.number().int().min(1).max(MAX_FOLD_COUNT),
});
export type Fold = z.infer<typeof FoldSchema>;

export const QuerySpecSchema = z
  .object({
    dimensions: z.array(FieldId).max(MAX_QUERY_FIELDS).default([]),
    measures: z.array(FieldId).max(MAX_QUERY_FIELDS).default([]),
    filters: z.array(FilterSchema).max(MAX_QUERY_FILTERS).default([]),
    sort: z.array(SortSchema).max(MAX_QUERY_FIELDS).default([]),
    limit: z.number().int().min(1).optional(),
    /**
     * A dimension to break the result by: rows are grouped and ordered by it first, and `limit`
     * applies within each of its values.
     */
    partition: FieldId.optional(),
    /** IANA zone deciding which date is "today" for `in_period` filters; UTC when absent. */
    timeZone: TimeZoneSchema.optional(),
    /** Report calculations the query's fields use, with their dependencies. */
    calculations: z.array(CalculationSchema).max(CALC_LIMITS.reportCalculations).optional(),
    /**
     * Detail rows instead of aggregates (drill-through): one row per row of the table `measure`
     * is aggregated from, with measures as each row's value.
     */
    detail: z.strictObject({ measure: FieldId }).optional(),
    /** Dimensions whose values past the first `count` are combined into "Other" rows. */
    folds: z.array(FoldSchema).min(1).max(MAX_FOLDS).optional(),
  })
  .refine((s) => s.dimensions.length + s.measures.length <= MAX_QUERY_FIELDS, {
    message: `A query can have at most ${MAX_QUERY_FIELDS} fields`,
  });
export type QuerySpec = z.infer<typeof QuerySpecSchema>;
export type QuerySpecInput = z.input<typeof QuerySpecSchema>;

export const RunQueryRequestSchema = z.object({
  spec: QuerySpecSchema,
  cache: z.enum(["use", "refresh"]).default("use"),
  /** The report the query is for: attributes it on File › Queries (admin-slow-queries). */
  reportId: z.uuid().optional(),
});
export type RunQueryRequest = z.infer<typeof RunQueryRequestSchema>;

export const ResultValueSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export type ResultValue = z.infer<typeof ResultValueSchema>;

export const ResultColumnSchema = z.object({
  id: z.string(),
  label: z.string(),
  role: z.enum(["dimension", "measure"]),
  kind: z.enum(["text", "number", "date", "boolean"]),
  type: z.string(),
  /** The caller may not see its values: every one is empty (column security). */
  masked: z.literal(true).optional(),
  /** The model default format the column inherits, if any (add-number-formats). */
  format: ValueFormatSchema.optional(),
});
export type ResultColumn = z.infer<typeof ResultColumnSchema>;

/** How much of a model's data the caller sees under row security (add-row-level-security). */
export const RowScopeSchema = z.enum(["unrestricted", "limited", "none"]);
export type RowScope = z.infer<typeof RowScopeSchema>;

/**
 * Per folded field, the rows (0-based) that are "Other" for it and how many distinct values of
 * the field each combines within its partition. Present, possibly with no rows, whenever the
 * spec folds; the folded column is empty on those rows.
 */
export const ResultFoldSchema = z.object({
  field: z.string(),
  rows: z.array(z.object({ row: z.number().int().min(0), values: z.number().int().min(0) })),
});
export type ResultFold = z.infer<typeof ResultFoldSchema>;

export const QueryResultSchema = z.object({
  columns: z.array(ResultColumnSchema),
  rows: z.array(z.array(ResultValueSchema)),
  rowCount: z.number().int(),
  truncated: z.boolean(),
  /** Partition values whose rows the query limit cut; set only for partitioned queries. */
  limitedPartitions: z.array(ResultValueSchema).optional(),
  folds: z.array(ResultFoldSchema).optional(),
  sql: z.string(),
  params: z.array(FilterValueSchema),
  durationMs: z.number(),
  cached: z.boolean(),
  modelVersion: z.number().int(),
  ranAt: z.string(),
  /** Each `in_period` filter with the dates it resolved to for this request. Never cached. */
  resolvedPeriods: z.array(ResolvedPeriodSchema).optional(),
  /** The caller's row scope for this request. Never cached. */
  rowScope: RowScopeSchema.optional(),
  /** Ids of the aggregate tables that answered any of its passes (pre-aggregated-tables). */
  aggregates: z.array(z.string()).optional(),
});
export type QueryResult = z.infer<typeof QueryResultSchema>;

export const SqlPreviewSchema = z.object({
  sql: z.string(),
  params: z.array(FilterValueSchema),
  modelVersion: z.number().int(),
  resolvedPeriods: z.array(ResolvedPeriodSchema).optional(),
  rowScope: RowScopeSchema.optional(),
});
export type SqlPreview = z.infer<typeof SqlPreviewSchema>;
