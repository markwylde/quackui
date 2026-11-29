/** Row-level security: rules, effective row filters and the admin API (add-row-level-security). */
import { z } from "zod";
import { DIMENSION_KINDS, TableRefSchema } from "./models.ts";
import { AcknowledgeOverlapSchema } from "./overlap.ts";
import { FilterValueSchema, RowScopeSchema } from "./query.ts";

export { type AcknowledgeOverlap, AcknowledgeOverlapSchema } from "./overlap.ts";

export { type RowScope, RowScopeSchema } from "./query.ts";

export const ROW_RULE_MAX_CONDITIONS = 10;
export const ROW_RULE_MAX_VALUES = 1000;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Whether a rule value fits a dimension kind; a rule with one that doesn't can't be applied. */
export function rowValueFits(kind: (typeof DIMENSION_KINDS)[number], v: unknown): boolean {
  switch (kind) {
    case "number":
      return typeof v === "number" && Number.isFinite(v);
    case "boolean":
      return typeof v === "boolean";
    case "date":
      return (
        typeof v === "string" &&
        DATE_RE.test(v) &&
        !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) &&
        new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v
      );
    case "text":
      return typeof v === "string";
  }
  return false;
}

/** One allow-list condition, bound to the table, column and kind of its model dimension (D9). */
export const RowConditionSchema = z.object({
  dimension: z.string().min(1).max(300),
  table: TableRefSchema,
  column: z.string().min(1),
  kind: z.enum(DIMENSION_KINDS),
  values: z.array(FilterValueSchema).min(1).max(ROW_RULE_MAX_VALUES),
});
export type RowCondition = z.infer<typeof RowConditionSchema>;

/**
 * A condition as a rule stores it: fixed values, or an attribute whose values are the user's.
 * Only resolved conditions (`RowCondition`) reach a row filter or the compiler.
 */
export const RowRuleConditionSchema = z.union([
  RowConditionSchema,
  RowConditionSchema.omit({ values: true }).extend({ attribute: z.uuid() }),
]);
export type RowRuleCondition = z.infer<typeof RowRuleConditionSchema>;

/**
 * The effective row filter: a required input of the query compiler (D3), never part of a spec.
 * `anyOf` rows match any rule; a rule matches when every condition matches. `openTables` are
 * the refKeys of tables marked open reference data (D5).
 */
export const RowFilterSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("unrestricted") }),
  z.object({ kind: z.literal("none") }),
  z.object({
    kind: z.literal("anyOf"),
    rules: z.array(z.array(RowConditionSchema).min(1).max(ROW_RULE_MAX_CONDITIONS)).min(1),
    openTables: z.array(z.string()),
  }),
]);
export type RowFilter = z.infer<typeof RowFilterSchema>;

export const UNRESTRICTED: RowFilter = { kind: "unrestricted" };

/** A condition as an admin sends it: the binding is taken from the current model version. */
export const RowConditionInputSchema = z.union([
  z.strictObject({
    dimension: z.string().min(1).max(300),
    values: z.array(FilterValueSchema).min(1).max(ROW_RULE_MAX_VALUES),
  }),
  z.strictObject({
    dimension: z.string().min(1).max(300),
    /** The id of a user attribute of the dimension's kind. */
    attribute: z.uuid(),
  }),
]);

export const PutRowRuleRequestSchema = z.union([
  z.strictObject({ unrestricted: z.literal(true) }),
  z.strictObject({
    conditions: z.array(RowConditionInputSchema).min(1).max(ROW_RULE_MAX_CONDITIONS),
  }),
]);
export type PutRowRuleRequest = z.infer<typeof PutRowRuleRequestSchema>;

export const RowRuleSchema = z.object({
  groupId: z.uuid(),
  groupName: z.string(),
  unrestricted: z.boolean(),
  conditions: z.array(RowRuleConditionSchema),
  /** Condition dimensions missing or rebound in the current version: limited users are refused. */
  invalidDimensions: z.array(z.string()),
});
export type RowRule = z.infer<typeof RowRuleSchema>;

export const OverlapTableSchema = z.object({
  sourceId: z.uuid(),
  sourceName: z.string(),
  schema: z.string(),
  table: z.string(),
});
export type OverlapTable = z.infer<typeof OverlapTableSchema>;

/** A table a secured model shares with an unsecured model that some group can use (D11). */
export const OverlapSchema = OverlapTableSchema.extend({
  securedModelId: z.uuid(),
  securedModelName: z.string(),
  otherModelId: z.uuid(),
  otherModelName: z.string(),
  acknowledgedBy: z.string().nullable().optional(),
  acknowledgedAt: z.string().nullable().optional(),
});
export type Overlap = z.infer<typeof OverlapSchema>;

/** A fact that can't reach a rule dimension: its queries are refused for users with that rule. */
export const RowWarningSchema = z.object({
  groupId: z.uuid(),
  dimension: z.string(),
  factTable: z.string(),
});
export type RowWarning = z.infer<typeof RowWarningSchema>;

export const RowSecurityResponseSchema = z.object({
  enabled: z.boolean(),
  openTables: z.array(z.string()),
  policyRevision: z.number().int(),
  rules: z.array(RowRuleSchema),
  overlaps: z.object({ acknowledged: z.array(OverlapSchema), pending: z.array(OverlapSchema) }),
  warnings: z.array(RowWarningSchema),
});
export type RowSecurityResponse = z.infer<typeof RowSecurityResponseSchema>;

export const PutRowSecurityRequestSchema = z.object({
  /** Left out, it stays as it is (so saving open tables can't undo another admin's switch). */
  enabled: z.boolean().optional(),
  openTables: z.array(z.string().min(1).max(1000)).max(500).optional(),
  acknowledgeOverlap: AcknowledgeOverlapSchema.optional(),
});
export type PutRowSecurityRequest = z.infer<typeof PutRowSecurityRequestSchema>;

export const RowPreviewResponseSchema = z.object({
  userId: z.uuid(),
  scope: RowScopeSchema,
  filter: RowFilterSchema,
  /** Attributes without usable values, which make one of the user's rules not apply to them. */
  missingAttributes: z.array(z.object({ id: z.uuid(), name: z.string() })),
});
export type RowPreviewResponse = z.infer<typeof RowPreviewResponseSchema>;
