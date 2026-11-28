/** Conditional formatting (add-conditional-formatting): highlight rules and colour scales. */
import { z } from "zod";

export const MAX_RULES = 10;
export const MAX_RULE_NOTE = 80;

/** Conditions on a cell's own value. Separate from query filter operators. */
export const CONDITION_OPS = [
  "eq",
  "ne",
  "lt",
  "lte",
  "gt",
  "gte",
  "between",
  "contains",
  "starts_with",
  "is_empty",
  "not_empty",
] as const;
export type ConditionOp = (typeof CONDITION_OPS)[number];

/** How many values a condition takes. */
export const conditionArity = (op: ConditionOp): 0 | 1 | 2 =>
  op === "is_empty" || op === "not_empty" ? 0 : op === "between" ? 2 : 1;

/** Named styles; colours belong to the theme. */
export const TONES = [
  "positive",
  "negative",
  "warning",
  "information",
  "neutral",
  "accent",
] as const;
export type Tone = (typeof TONES)[number];

export const RULE_ICONS = ["up", "down", "check", "cross", "warning", "dot"] as const;
export type RuleIcon = (typeof RULE_ICONS)[number];

export const SEQUENTIAL_SCHEMES = ["blue", "green", "amber"] as const;
export const DIVERGING_SCHEMES = ["red-green", "red-blue", "orange-blue"] as const;
export const SCALE_SCHEMES = [...SEQUENTIAL_SCHEMES, ...DIVERGING_SCHEMES] as const;
export type ScaleScheme = (typeof SCALE_SCHEMES)[number];
export const isDiverging = (s: ScaleScheme): boolean =>
  (DIVERGING_SCHEMES as readonly string[]).includes(s);
/** Colours in a scale, low to high. */
export const SCALE_STEPS = 9;

/** A plain decimal, for thresholds a JSON number can't hold exactly. */
export const DECIMAL_RE = /^[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d{1,4})?$/i;

export const MAX_CONDITION_TEXT = 200;
const ConditionValue = z.union([z.string().max(MAX_CONDITION_TEXT), z.number(), z.boolean()]);
export type ConditionValue = z.infer<typeof ConditionValue>;

export const RULE_CUE_MESSAGE =
  "A rule needs an icon or bold, so that it doesn't rely on colour alone";

const RuleId = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/, "Use letters, digits, _ or -");

const RuleObject = z.object({
  id: RuleId,
  op: z.enum(CONDITION_OPS),
  values: z.array(ConditionValue).max(2).default([]),
  tone: z.enum(TONES),
  apply: z.enum(["fill", "text"]).default("fill"),
  bold: z.boolean().default(false),
  icon: z.enum(RULE_ICONS).optional(),
  note: z.string().trim().max(MAX_RULE_NOTE).optional(),
});

function checkRule(rule: Omit<z.infer<typeof RuleObject>, "id">, ctx: z.core.$RefinementCtx) {
  if (!rule.bold && !rule.icon)
    ctx.addIssue({ code: "custom", path: ["bold"], message: RULE_CUE_MESSAGE });
  const n = conditionArity(rule.op);
  if (rule.values.length !== n)
    ctx.addIssue({
      code: "custom",
      path: ["values"],
      message: `"${rule.op}" takes ${n} value${n === 1 ? "" : "s"}`,
    });
}

export const HighlightRuleSchema = RuleObject.superRefine(checkRule);
export type HighlightRule = z.infer<typeof HighlightRuleSchema>;
/** A rule as a command gives it: the id may be left out. Unknown settings are refused. */
export const HighlightRuleInputSchema = z
  .strictObject({ ...RuleObject.shape, id: RuleId.optional() })
  .superRefine(checkRule);

const End = z.number().optional();
export const ColorScaleSchema = z
  .object({
    scheme: z.enum(SCALE_SCHEMES),
    /** Fixed ends; absent means the lowest and highest returned value. */
    min: End,
    max: End,
    /** Diverging schemes only; absent means 0. */
    mid: End,
  })
  .superRefine((s, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: "custom", path: [path], message });
    if (s.min !== undefined && s.max !== undefined && s.min >= s.max)
      issue("max", "The high end must be above the low end");
    if (!isDiverging(s.scheme)) {
      if (s.mid !== undefined) issue("mid", "Only diverging scales have a midpoint");
      return;
    }
    const mid = s.mid ?? 0;
    if (s.min !== undefined && s.min >= mid) issue("min", "The low end must be below the midpoint");
    if (s.max !== undefined && s.max <= mid)
      issue("max", "The high end must be above the midpoint");
  });
export type ColorScale = z.infer<typeof ColorScaleSchema>;

const Rules = z
  .array(HighlightRuleSchema)
  .max(MAX_RULES)
  .default([])
  .refine((rules) => new Set(rules.map((r) => r.id)).size === rules.length, {
    message: "Two rules share an id",
  });

/** A table column's formatting. */
export const ConditionalSchema = z.object({ rules: Rules, scale: ColorScaleSchema.optional() });
/** A crosstab measure's formatting. Totals never take part in its scale. */
export const MeasureFormatSchema = ConditionalSchema.extend({
  includeTotals: z.boolean().optional(),
});
export type MeasureFormat = z.infer<typeof MeasureFormatSchema>;
export type Conditional = MeasureFormat;
