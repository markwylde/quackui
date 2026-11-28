import { z } from "zod";

/** Limits from the calculated-fields spec. */
export const CALC_LIMITS = {
  formulaChars: 2000,
  /** Expanded operations (AST nodes) per calculation. */
  ops: 200,
  depth: 20,
  aggregates: 20,
  modelCalculations: 200,
  reportCalculations: 30,
  /** Expanded operations of every calculation a query uses, together. */
  queryOps: 1000,
  /** Hidden aggregate leaves per query. */
  hiddenLeaves: 100,
} as const;

export const CALC_ROLES = ["dimension", "measure"] as const;
export type CalculationRole = (typeof CALC_ROLES)[number];

export const MODEL_CALC_PREFIX = "mc:";
export const REPORT_CALC_PREFIX = "rc:";

/** Calculation ids: `mc:` (model) or `rc:` (report), and never a `~`. */
export const CalculationIdSchema = z
  .string()
  .min(4)
  .max(300)
  .regex(/^(mc|rc):[^~]+$/, "Calculation ids start mc: or rc: and contain no ~");

export const CalculationSchema = z.object({
  id: CalculationIdSchema,
  label: z.string().trim().min(1).max(200),
  role: z.enum(CALC_ROLES),
  /** Stored text: references are `[<fieldId>]`, with `]` doubled inside brackets. */
  formula: z.string().min(1).max(CALC_LIMITS.formulaChars),
  description: z.string().max(2000).optional(),
  folder: z.string().max(200).optional(),
});
export type Calculation = z.infer<typeof CalculationSchema>;

export const isCalculationId = (id: string) =>
  id.startsWith(MODEL_CALC_PREFIX) || id.startsWith(REPORT_CALC_PREFIX);

/** A fresh calculation id with the given prefix, unique against `taken`. */
export function newCalculationId(
  prefix: typeof MODEL_CALC_PREFIX | typeof REPORT_CALC_PREFIX,
  label: string,
  taken: { has(id: string): boolean },
): string {
  const slug =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 40) || "calc";
  let id = `${prefix}${slug}`;
  for (let n = 2; taken.has(id); n++) id = `${prefix}${slug}_${n}`;
  return id;
}
