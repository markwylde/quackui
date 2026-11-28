import { z } from "zod";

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
};

export const MAX_QUERY_FIELDS = 50;
export const MAX_QUERY_FILTERS = 50;

const FieldId = z.string().min(1).max(320);
export const FilterValueSchema = z.union([z.string().max(1000), z.number(), z.boolean()]);
export type FilterValue = z.infer<typeof FilterValueSchema>;

export const FilterSchema = z.object({
  field: FieldId,
  op: z.enum(FILTER_OPS),
  values: z.array(FilterValueSchema).max(1000).optional(),
});
export type Filter = z.infer<typeof FilterSchema>;

export const SortSchema = z.object({ field: FieldId, dir: z.enum(["asc", "desc"]) });
export type Sort = z.infer<typeof SortSchema>;

export const QuerySpecSchema = z
  .object({
    dimensions: z.array(FieldId).max(MAX_QUERY_FIELDS).default([]),
    measures: z.array(FieldId).max(MAX_QUERY_FIELDS).default([]),
    filters: z.array(FilterSchema).max(MAX_QUERY_FILTERS).default([]),
    sort: z.array(SortSchema).max(MAX_QUERY_FIELDS).default([]),
    limit: z.number().int().min(1).optional(),
  })
  .refine((s) => s.dimensions.length + s.measures.length <= MAX_QUERY_FIELDS, {
    message: `A query can have at most ${MAX_QUERY_FIELDS} fields`,
  });
export type QuerySpec = z.infer<typeof QuerySpecSchema>;
export type QuerySpecInput = z.input<typeof QuerySpecSchema>;

export const RunQueryRequestSchema = z.object({
  spec: QuerySpecSchema,
  cache: z.enum(["use", "refresh"]).default("use"),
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
});
export type ResultColumn = z.infer<typeof ResultColumnSchema>;

export const QueryResultSchema = z.object({
  columns: z.array(ResultColumnSchema),
  rows: z.array(z.array(ResultValueSchema)),
  rowCount: z.number().int(),
  truncated: z.boolean(),
  sql: z.string(),
  params: z.array(FilterValueSchema),
  durationMs: z.number(),
  cached: z.boolean(),
  modelVersion: z.number().int(),
  ranAt: z.string(),
});
export type QueryResult = z.infer<typeof QueryResultSchema>;

export const SqlPreviewSchema = z.object({
  sql: z.string(),
  params: z.array(FilterValueSchema),
  modelVersion: z.number().int(),
});
export type SqlPreview = z.infer<typeof SqlPreviewSchema>;
