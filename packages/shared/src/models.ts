import { z } from "zod";
import { CALC_LIMITS, CalculationSchema } from "./calculations.ts";
import { ValueFormatSchema } from "./formats.ts";
import { AcknowledgeOverlapSchema } from "./overlap.ts";
import { RowScopeSchema } from "./query.ts";
import { keyPart, SourceLocationSchema } from "./sources.ts";

export const ALIAS_PATTERN = /^[a-z][a-z0-9_]{0,62}$/;
export const AliasSchema = z.string().regex(ALIAS_PATTERN, "Use a lowercase identifier");

export const TableRefSchema = z.object({
  alias: AliasSchema,
  schema: z.string().min(1),
  table: z.string().min(1),
});
export type TableRef = z.infer<typeof TableRefSchema>;

/** Unambiguous key of a model table: alias.schema.table with each part escaped. */
export const refKey = (r: TableRef) => `${r.alias}.${keyPart(r.schema)}.${keyPart(r.table)}`;

/** Deterministic id of a dimension on a column. */
export const dimensionId = (r: TableRef, column: string) => `d:${refKey(r)}.${keyPart(column)}`;

export const InferenceSchema = z.object({
  confidence: z.enum(["sure", "unsure"]),
  reason: z.string(),
  reviewed: z.boolean(),
});
export type Inference = z.infer<typeof InferenceSchema>;

const ItemId = z.string().min(1).max(300);
const Label = z.string().trim().min(1).max(200);

export const TABLE_ROLES = ["fact", "dimension", "ignored"] as const;
export const DIMENSION_KINDS = ["text", "number", "date", "boolean"] as const;
export const AGGREGATIONS = ["sum", "avg", "min", "max", "count", "count_distinct"] as const;

export const ModelTableSchema = z.object({
  id: ItemId,
  ref: TableRefSchema,
  role: z.enum(TABLE_ROLES),
  label: Label,
  description: z.string().max(2000).optional(),
  inference: InferenceSchema.optional(),
});
export type ModelTable = z.infer<typeof ModelTableSchema>;

export const DimensionSchema = z.object({
  id: ItemId,
  label: Label,
  table: TableRefSchema,
  column: z.string().min(1),
  kind: z.enum(DIMENSION_KINDS),
  folder: z.string().max(200).optional(),
  /** How reports show it unless they set their own format (add-number-formats). */
  format: ValueFormatSchema.optional(),
  inference: InferenceSchema.optional(),
});
export type Dimension = z.infer<typeof DimensionSchema>;

export const AdditivitySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("additive") }),
  z.object({ kind: z.literal("semi_additive"), over: ItemId }),
  z.object({ kind: z.literal("non_additive") }),
]);
export type Additivity = z.infer<typeof AdditivitySchema>;

export const MeasureSchema = z
  .object({
    id: ItemId,
    label: Label,
    table: TableRefSchema,
    /** null = count of rows. */
    column: z.string().min(1).nullable(),
    aggregation: z.enum(AGGREGATIONS),
    additivity: AdditivitySchema,
    folder: z.string().max(200).optional(),
    /** How reports show it unless they set their own format (add-number-formats). */
    format: ValueFormatSchema.optional(),
    inference: InferenceSchema.optional(),
  })
  .refine((m) => m.column !== null || m.aggregation === "count", {
    message: "A row-count measure must use the count aggregation",
    path: ["aggregation"],
  });
export type Measure = z.infer<typeof MeasureSchema>;

export const JoinSchema = z
  .object({
    id: ItemId,
    from: z.object({ table: TableRefSchema, columns: z.array(z.string().min(1)).min(1) }),
    to: z.object({ table: TableRefSchema, columns: z.array(z.string().min(1)).min(1) }),
    inference: InferenceSchema.optional(),
  })
  .refine((j) => j.from.columns.length === j.to.columns.length, {
    message: "Both sides of a join need the same number of columns",
  });
export type Join = z.infer<typeof JoinSchema>;

export const HierarchySchema = z.object({
  id: ItemId,
  label: Label,
  levels: z.array(ItemId).min(2),
  /** Periodic levels (quarter, month) are only unique within their ancestors. */
  qualified: z.boolean().optional(),
  inference: InferenceSchema.optional(),
});
export type Hierarchy = z.infer<typeof HierarchySchema>;

export const ModelDefinitionSchema = z.object({
  tables: z.array(ModelTableSchema),
  dimensions: z.array(DimensionSchema),
  measures: z.array(MeasureSchema),
  joins: z.array(JoinSchema),
  hierarchies: z.array(HierarchySchema),
  /** Model calculations (add-calculated-fields); absent reads as none. */
  calculations: z.array(CalculationSchema).max(CALC_LIMITS.modelCalculations).optional(),
});
export type ModelDefinition = z.infer<typeof ModelDefinitionSchema>;

export const ModelSourceBindingSchema = z.object({
  alias: AliasSchema,
  sourceId: z.uuid(),
});
export type ModelSourceBinding = z.infer<typeof ModelSourceBindingSchema>;

export const ProblemSchema = z.object({
  /** Machine-readable kind, e.g. "missing_column", "unreviewed". */
  code: z.string(),
  message: z.string(),
  /** Id of the definition item the problem is about, when there is one. */
  itemId: z.string().optional(),
});
export type Problem = z.infer<typeof ProblemSchema>;

export const BindingStampSchema = ModelSourceBindingSchema.extend({
  fingerprint: z.string().min(1),
});
export type BindingStamp = z.infer<typeof BindingStampSchema>;

export const ReviewedInventorySchema = BindingStampSchema.extend({
  items: z.array(z.string()),
});
export type ReviewedInventory = z.infer<typeof ReviewedInventorySchema>;

export const ReviewCandidateSchema = z.object({
  key: z.string(),
  itemId: ItemId.optional(),
});
export type ReviewCandidate = z.infer<typeof ReviewCandidateSchema>;

export const InferenceReviewSchema = z.object({
  offered: z.array(ReviewCandidateSchema),
  dismissed: z.array(z.string()),
  inventories: z.array(ReviewedInventorySchema),
});
export type InferenceReview = z.infer<typeof InferenceReviewSchema>;

const suggestionSchema = <K extends string, S extends z.ZodType>(kind: K, item: S) =>
  z.object({
    kind: z.literal(kind),
    item,
    key: z.string(),
    problems: z.array(ProblemSchema).optional(),
  });

export const InferenceSuggestionSchema = z.discriminatedUnion("kind", [
  suggestionSchema("tables", ModelTableSchema),
  suggestionSchema("dimensions", DimensionSchema),
  suggestionSchema("measures", MeasureSchema),
  suggestionSchema("joins", JoinSchema),
  suggestionSchema("hierarchies", HierarchySchema),
]);
export type InferenceSuggestion = z.infer<typeof InferenceSuggestionSchema>;

export const ModelStatusSchema = z.enum(["ok", "needs_review"]);
export type ModelStatus = z.infer<typeof ModelStatusSchema>;

export const VersionSourceSchema = z.object({
  alias: z.string(),
  sourceId: z.string(),
  sourceName: z.string(),
  fingerprint: z.string(),
  /** Where the source file lives, for grouping its tables by directory. */
  sourceLocation: SourceLocationSchema.optional(),
  sourcePath: z.string().optional(),
});
export type VersionSource = z.infer<typeof VersionSourceSchema>;

export const ModelSummarySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string().nullable(),
  currentVersion: z.number().int(),
  status: ModelStatusSchema,
  sources: z.array(VersionSourceSchema),
  /** Admins only: how many groups have use of the model (0 means only admins can use it). */
  grantCount: z.number().int().optional(),
  updatedAt: z.string(),
  createdAt: z.string(),
});
export type ModelSummary = z.infer<typeof ModelSummarySchema>;

export const SourceChangeSchema = z.object({
  alias: z.string(),
  sourceId: z.string(),
  reason: z.enum(["schema_changed", "missing", "error", "not_ready"]),
});
export type SourceChange = z.infer<typeof SourceChangeSchema>;

export const ModelVersionSchema = z.object({
  version: z.number().int(),
  definition: ModelDefinitionSchema,
  review: InferenceReviewSchema.optional(),
  sources: z.array(VersionSourceSchema),
  createdBy: z.string().nullable(),
  createdAt: z.string(),
});
export type ModelVersion = z.infer<typeof ModelVersionSchema>;

export const ModelDetailResponseSchema = z.object({
  model: ModelSummarySchema,
  version: ModelVersionSchema,
  changes: z.array(SourceChangeSchema),
  problems: z.array(ProblemSchema),
  /** The caller's row scope, present when row security is on for the model. */
  rowScope: RowScopeSchema.optional(),
  /** Present when some fields are hidden from the caller or masked; hidden ones aren't listed. */
  columnScope: z.object({ masked: z.array(z.string()) }).optional(),
});
export type ModelDetailResponse = z.infer<typeof ModelDetailResponseSchema>;

export const ModelListResponseSchema = z.object({ models: z.array(ModelSummarySchema) });

export const VersionListResponseSchema = z.object({
  versions: z.array(
    z.object({
      version: z.number().int(),
      createdBy: z.string().nullable(),
      createdAt: z.string(),
    }),
  ),
});

export const DraftRequestSchema = z.object({
  sources: z
    .array(z.object({ sourceId: z.uuid(), alias: AliasSchema.optional() }))
    .min(1)
    .max(20),
});
export type DraftRequest = z.infer<typeof DraftRequestSchema>;

export const DraftResponseSchema = z.object({
  sources: z.array(ModelSourceBindingSchema),
  definition: ModelDefinitionSchema,
  stamps: z.array(BindingStampSchema),
  review: InferenceReviewSchema,
});
export type DraftResponse = z.infer<typeof DraftResponseSchema>;

export const RefreshModelRequestSchema = z.object({
  sources: z.array(ModelSourceBindingSchema).min(1).max(20),
  previousSources: z.array(ModelSourceBindingSchema).max(20).optional(),
  definition: ModelDefinitionSchema,
  review: InferenceReviewSchema.optional(),
  base: z.object({ modelId: z.uuid(), expectedVersion: z.number().int().min(1) }).optional(),
});
export type RefreshModelRequest = z.infer<typeof RefreshModelRequestSchema>;

export const RefreshModelResponseSchema = DraftResponseSchema.extend({
  suggestions: z.array(InferenceSuggestionSchema),
  problems: z.array(ProblemSchema),
});
export type RefreshModelResponse = z.infer<typeof RefreshModelResponseSchema>;

export const CreateModelRequestSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).optional(),
  sources: z.array(ModelSourceBindingSchema).min(1).max(20),
  definition: ModelDefinitionSchema,
  stamps: z.array(BindingStampSchema).max(20).optional(),
  review: InferenceReviewSchema.optional(),
  /** Model features the saving client can round-trip (see `writeFeatures` on reports). */
  writeFeatures: z.array(z.string().min(1).max(64)).max(64).optional(),
});
export type CreateModelRequest = z.infer<typeof CreateModelRequestSchema>;

export const UpdateModelRequestSchema = CreateModelRequestSchema.extend({
  expectedVersion: z.number().int().min(1),
  /** Rule dimensions whose table, column or kind changed: the rules apply to the new column. */
  confirmRowRules: z.array(z.string().min(1).max(300)).max(100).optional(),
  acknowledgeOverlap: AcknowledgeOverlapSchema.optional(),
});
export type UpdateModelRequest = z.infer<typeof UpdateModelRequestSchema>;

/** Default alias for a source file name: `Sales 2024.duckdb` -> `sales_2024`. */
export function defaultAlias(fileName: string): string {
  const base = (fileName.split("/").pop() ?? fileName).replace(
    /\.(duckdb|ddb|db|parquet|csv|tsv)$/i,
    "",
  );
  let a = base
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!a) a = "source";
  if (!/^[a-z]/.test(a)) a = `s_${a}`;
  return a.slice(0, 63);
}

/** Make `alias` unique against `taken` by appending _2, _3, ... */
export function uniqueAlias(alias: string, taken: Set<string>): string {
  if (!taken.has(alias)) return alias;
  for (let n = 2; ; n++) {
    const suffix = `_${n}`;
    const candidate = `${alias.slice(0, 63 - suffix.length)}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** Unsure items that still need a person to look at them. */
export function unreviewedItems(def: ModelDefinition): { id: string; reason: string }[] {
  const all = [...def.tables, ...def.dimensions, ...def.measures, ...def.joins, ...def.hierarchies];
  return all
    .filter((i) => i.inference?.confidence === "unsure" && !i.inference.reviewed)
    .map((i) => ({ id: i.id, reason: i.inference?.reason ?? "" }));
}
