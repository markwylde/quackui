/** User attributes that row rules refer to (add-row-security-attributes). */
import { z } from "zod";
import type { DIMENSION_KINDS } from "./models.ts";
import { type FilterValue, FilterValueSchema } from "./query.ts";
import { ROW_RULE_MAX_VALUES, rowValueFits } from "./row-security.ts";

export const ATTRIBUTE_KINDS = ["text", "number", "date", "boolean"] as const;
export type AttributeKind = (typeof ATTRIBUTE_KINDS)[number];

/** Every attribute kind is a dimension kind, so a rule compares like with like. */
ATTRIBUTE_KINDS satisfies readonly (typeof DIMENSION_KINDS)[number][];

export const ATTRIBUTE_MAX_VALUES = ROW_RULE_MAX_VALUES;
const MAX_TEXT = 1000;

/** Text jsonb can hold: no NUL and no lone surrogate. */
const storable = (s: string) => !s.includes("\0") && !/\p{Surrogate}/u.test(s);

/**
 * Whether a value may be stored for an attribute of this kind. Numbers are safe integers: a
 * fraction or a larger number isn't compared exactly with a column.
 */
export function attributeValueFits(kind: AttributeKind, v: unknown): v is FilterValue {
  if (!rowValueFits(kind, v)) return false;
  if (kind === "number") return Number.isSafeInteger(v);
  if (kind === "text") {
    const s = v as string;
    return s.length > 0 && s.length <= MAX_TEXT && storable(s);
  }
  return true;
}

/** One form per set of values: no duplicates, in one order. */
export function canonicalAttributeValues(values: FilterValue[]): FilterValue[] {
  const unique = new Map(values.map((v) => [JSON.stringify(v), v === 0 ? 0 : v]));
  return [...unique.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, v]) => v);
}

/**
 * A claim as attribute values, or null when it can't be used in full. An absent or empty claim
 * means no values.
 */
export function attributeValuesOfClaim(kind: AttributeKind, raw: unknown): FilterValue[] | null {
  if (raw === undefined || raw === null || raw === "") return [];
  const out: FilterValue[] = [];
  for (const item of Array.isArray(raw) ? raw : [raw]) {
    let v: unknown = item;
    if (kind === "number" && typeof v === "string" && /^-?(0|[1-9][0-9]*)$/.test(v)) v = Number(v);
    if (kind === "boolean" && (v === "true" || v === "false")) v = v === "true";
    if (!attributeValueFits(kind, v)) return null;
    out.push(v);
  }
  const values = canonicalAttributeValues(out);
  return values.length > ATTRIBUTE_MAX_VALUES ? null : values;
}

const NameSchema = z.string().trim().min(1).max(100).refine(storable, "Use other characters");
/** A claim name is used exactly as given. */
const ClaimSchema = z.string().min(1).max(300).refine(storable, "Use other characters");

export const CreateAttributeRequestSchema = z.strictObject({
  name: NameSchema,
  kind: z.enum(ATTRIBUTE_KINDS),
  claim: ClaimSchema.nullable().optional(),
});
export type CreateAttributeRequest = z.infer<typeof CreateAttributeRequestSchema>;

/** A claim left out stays as it is; null removes the mapping. */
export const UpdateAttributeRequestSchema = z.strictObject({
  name: NameSchema.optional(),
  claim: ClaimSchema.nullable().optional(),
});
export type UpdateAttributeRequest = z.infer<typeof UpdateAttributeRequestSchema>;

export const UserAttributeSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  kind: z.enum(ATTRIBUTE_KINDS),
  claim: z.string().nullable(),
  userCount: z.number().int(),
  /** Models with a row rule that uses it. */
  models: z.array(z.object({ id: z.uuid(), name: z.string() })),
  createdAt: z.string(),
});
export type UserAttribute = z.infer<typeof UserAttributeSchema>;

export const AttributeListResponseSchema = z.object({ attributes: z.array(UserAttributeSchema) });
export const AttributeResponseSchema = z.object({ attribute: UserAttributeSchema });

export const PutAttributeValuesRequestSchema = z.strictObject({
  values: z.array(FilterValueSchema).max(ATTRIBUTE_MAX_VALUES),
});
export type PutAttributeValuesRequest = z.infer<typeof PutAttributeValuesRequestSchema>;

/** Every attribute, with the user's values of it. */
export const UserAttributeValuesSchema = z.object({
  attributeId: z.uuid(),
  name: z.string(),
  kind: z.enum(ATTRIBUTE_KINDS),
  claim: z.string().nullable(),
  values: z.array(FilterValueSchema),
});
export type UserAttributeValues = z.infer<typeof UserAttributeValuesSchema>;

export const UserAttributesResponseSchema = z.object({
  attributes: z.array(UserAttributeValuesSchema),
});
export type UserAttributesResponse = z.infer<typeof UserAttributesResponseSchema>;
