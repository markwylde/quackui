import { z } from "zod";
import { TableRefSchema } from "./models.ts";

/** Limits on aggregate tables (pre-aggregated-tables). */
export const AGGREGATE_LIMITS = {
  perModel: 20,
  grain: 20,
  measures: 50,
  label: 120,
} as const;

const ItemId = z.string().min(1).max(300);

const unique = (items: string[]) => new Set(items).size === items.length;

export const AggregateDefinitionSchema = z.object({
  table: TableRefSchema,
  grain: z
    .array(ItemId)
    .min(1)
    .max(AGGREGATE_LIMITS.grain)
    .refine(unique, "Grain dimensions must be unique"),
  measures: z
    .array(ItemId)
    .min(1)
    .max(AGGREGATE_LIMITS.measures)
    .refine(unique, "Measures must be unique"),
});
export type AggregateDefinition = z.infer<typeof AggregateDefinitionSchema>;

const Label = z.string().trim().min(1).max(AGGREGATE_LIMITS.label);

export const CreateAggregateRequestSchema = AggregateDefinitionSchema.extend({
  label: Label,
  enabled: z.boolean().default(true),
  autoRefresh: z.boolean().default(true),
}).strict();
export type CreateAggregateRequest = z.infer<typeof CreateAggregateRequestSchema>;

export const UpdateAggregateRequestSchema = z
  .object({
    label: Label.optional(),
    table: TableRefSchema.optional(),
    grain: AggregateDefinitionSchema.shape.grain.optional(),
    measures: AggregateDefinitionSchema.shape.measures.optional(),
    enabled: z.boolean().optional(),
    autoRefresh: z.boolean().optional(),
  })
  .strict();
export type UpdateAggregateRequest = z.infer<typeof UpdateAggregateRequestSchema>;

export const AGGREGATE_STATUSES = [
  "disabled",
  "invalid",
  "ready",
  "building",
  "failed",
  "stale",
] as const;
export const AggregateStatusSchema = z.enum(AGGREGATE_STATUSES);
export type AggregateStatus = z.infer<typeof AggregateStatusSchema>;

export const AggregateProblemSchema = z.object({ item: z.string(), message: z.string() });
export type AggregateProblem = z.infer<typeof AggregateProblemSchema>;

export const AggregateBuildInfoSchema = z.object({
  builtAt: z.string(),
  rows: z.number().int(),
  bytes: z.number().int(),
  factRows: z.number().int().nullable(),
});

export const AggregateSchema = AggregateDefinitionSchema.extend({
  id: z.string(),
  modelId: z.string(),
  label: z.string(),
  enabled: z.boolean(),
  autoRefresh: z.boolean(),
  status: AggregateStatusSchema,
  /** A build is waiting or running. */
  building: z.boolean(),
  problems: z.array(AggregateProblemSchema),
  /** The build queries use now, if any is fresh; else the last successful one. */
  lastBuild: AggregateBuildInfoSchema.nullable(),
  lastError: z.string().nullable(),
  hits: z.number().int(),
  lastUsedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Aggregate = z.infer<typeof AggregateSchema>;

export const AggregateListSchema = z.object({ aggregates: z.array(AggregateSchema) });
export type AggregateList = z.infer<typeof AggregateListSchema>;
