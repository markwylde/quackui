import type { Calculation } from "@quackui/shared";
import { Analyzer, type FormulaEnv } from "./check.ts";
import { referencedIds } from "./text.ts";

export {
  ANALYTIC_FUNCTIONS,
  type Analysis,
  type AnalyticFn,
  Analyzer,
  analyticUses,
  type Checked,
  type EnvDimension,
  type EnvMeasure,
  type Expr,
  type FormulaEnv,
  FUNCTION_NAMES,
  isValidDate,
  type Kind,
  type Leaf,
  MAX_DATE_ADD,
  type Role,
} from "./check.ts";
export {
  displayNames,
  type IdProblem,
  identityProblems,
  labelResolver,
  type ModelEnvOptions,
  modelEnv,
  type NamedField,
  namedFields,
  toIds,
  toLabels,
} from "./env.ts";
export { type FormulaError, type Node, parse, type Span, type Token, tokenize } from "./parse.ts";
export { mapRefs, print, referencedIds, refText, textLiteral } from "./text.ts";

/** The base id of a field ref: `<id>~<aggregation>` names `<id>`. */
export const baseId = (ref: string) => {
  const i = ref.lastIndexOf("~");
  return i > 0 ? ref.slice(0, i) : ref;
};

/**
 * The calculations, with every calculation they depend on, that a set of field ids needs, in
 * the order given by `calcs`. Ids that aren't calculations are ignored.
 */
export function calculationClosure<C extends Calculation>(
  ids: Iterable<string>,
  calcs: readonly C[],
): C[] {
  const byId = new Map(calcs.map((c) => [c.id, c]));
  const need = new Set<string>();
  const queue = [...ids].map(baseId);
  while (queue.length) {
    const id = queue.pop() as string;
    const c = byId.get(id);
    if (!c || need.has(id)) continue;
    need.add(id);
    for (const ref of referencedIds(c.formula)) queue.push(baseId(ref));
  }
  return calcs.filter((c) => need.has(c.id));
}

/** Each calculation's problem, if any, checked against one environment. */
export function calculationProblems(
  calcs: readonly Calculation[],
  env: FormulaEnv,
): { id: string; label: string; message: string; code: string }[] {
  const analyzer = new Analyzer(env);
  const out: { id: string; label: string; message: string; code: string }[] = [];
  for (const c of calcs) {
    const r = analyzer.calculation(c.id);
    if (r && !r.ok)
      out.push({ id: c.id, label: c.label, code: r.error.code, message: r.error.message });
  }
  return out;
}
