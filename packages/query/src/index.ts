import type { SourceCatalogs } from "@quackui/catalog/validate";
import type { ModelDefinition, Problem, QuerySpec } from "@quackui/shared";
import { plan } from "./plan.ts";
import { type NormalisedSpec, normalise } from "./spec.ts";
import { type Compiled, render } from "./sql.ts";

export { joinsFor, joinTree, type Pass, type Plan, plan } from "./plan.ts";
export { type Kind, type NormalisedSpec, normalise } from "./spec.ts";
export { type Compiled, type CompiledColumn, ident, render } from "./sql.ts";

/** Bump when generated SQL or result semantics change, so cached results are not reused. */
export const ENGINE_VERSION = 1;

export function compile(
  def: ModelDefinition,
  catalogs: SourceCatalogs,
  spec: QuerySpec,
  opts: { maxRows: number },
): { compiled: Compiled; spec: NormalisedSpec } | { problems: Problem[] } {
  const normalised = normalise(spec, opts.maxRows);
  const planned = plan(def, catalogs, normalised);
  if ("problems" in planned) return planned;
  return { compiled: render(planned.plan), spec: normalised };
}
