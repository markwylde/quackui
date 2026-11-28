import type { SourceCatalogs } from "@quackui/catalog/validate";
import type { ModelDefinition, Problem, QuerySpec, ResolvedPeriod } from "@quackui/shared";
import { type PeriodClock, plan } from "./plan.ts";
import { type NormalisedSpec, normalise } from "./spec.ts";
import { type Compiled, render } from "./sql.ts";

export { joinsFor, joinTree, type Pass, type PeriodClock, type Plan, plan } from "./plan.ts";
export { type Kind, type NormalisedSpec, normalise } from "./spec.ts";
export { type Compiled, type CompiledColumn, ident, render } from "./sql.ts";

/** Bump when generated SQL or result semantics change, so cached results are not reused. */
export const ENGINE_VERSION = 2;

export function compile(
  def: ModelDefinition,
  catalogs: SourceCatalogs,
  spec: QuerySpec,
  opts: { maxRows: number; asOf?: Date },
):
  | { compiled: Compiled; spec: NormalisedSpec; resolvedPeriods: ResolvedPeriod[] }
  | { problems: Problem[] } {
  const normalised = normalise(spec, opts.maxRows);
  const clock: PeriodClock = { asOf: opts.asOf ?? new Date(), timeZone: spec.timeZone };
  const planned = plan(def, catalogs, normalised, clock);
  if ("problems" in planned) return planned;
  // The canonical spec has periods replaced by dates: it feeds both the SQL and the cache key.
  return {
    compiled: render(planned.plan),
    spec: planned.plan.spec,
    resolvedPeriods: planned.plan.resolvedPeriods,
  };
}
