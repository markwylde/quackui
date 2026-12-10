import type { SourceCatalogs } from "@quackui/catalog/validate";
import type {
  ColumnAccess,
  ModelDefinition,
  Problem,
  QuerySpec,
  ResolvedPeriod,
  RowFilter,
} from "@quackui/shared";
import { type AggregateCandidate, chooseAggregates } from "./aggregates.ts";
import { type PeriodClock, plan, type Refusal } from "./plan.ts";
import { type NormalisedSpec, normalise } from "./spec.ts";
import { type Compiled, ExprTooLarge, render } from "./sql.ts";

export {
  AGGREGATE_FORMAT,
  type AggregateCandidate,
  type AggregateLayout,
  aggregateAliases,
  aggregateSignatureInput,
  buildAggregateSql,
  validateAggregate,
} from "./aggregates.ts";
export {
  canonicalColumnAccess,
  dependentCalculations,
  namesField,
  type VisibleModel,
  visibleModel,
} from "./columns.ts";
export {
  joinsFor,
  joinTree,
  type Pass,
  type PeriodClock,
  type Plan,
  plan,
  type Refusal,
} from "./plan.ts";
export {
  canonicalRowFilter,
  type ResolvedRowFilter,
  resolveRowFilter,
} from "./rowfilter.ts";
export {
  type Kind,
  type NormalisedSpec,
  normalise,
  type Output,
  type QDim,
  type QMeasure,
} from "./spec.ts";
export { type Compiled, type CompiledColumn, ident, render } from "./sql.ts";

/** Bump when generated SQL or result semantics change, so cached results are not reused. */
export const ENGINE_VERSION = 9;

export function compile(
  def: ModelDefinition,
  catalogs: SourceCatalogs,
  spec: QuerySpec,
  /** `rowFilter` and `columns` are required: there is no compile path without them (D3). */
  opts: {
    maxRows: number;
    asOf?: Date;
    rowFilter: RowFilter;
    columns: ColumnAccess;
    /** Fresh aggregate builds passes may read instead of base rows (pre-aggregated-tables). */
    aggregates?: AggregateCandidate[];
  },
):
  | { compiled: Compiled; spec: NormalisedSpec; resolvedPeriods: ResolvedPeriod[] }
  | { problems: Problem[] }
  | { refusal: Refusal } {
  const normalised = normalise(spec, opts.maxRows);
  const clock: PeriodClock = { asOf: opts.asOf ?? new Date(), timeZone: spec.timeZone };
  const planned = plan(def, catalogs, normalised, clock, opts.rowFilter, opts.columns);
  if (!("plan" in planned)) return planned;
  chooseAggregates(planned.plan, opts.aggregates ?? []);
  // The canonical spec has periods replaced by dates: it feeds both the SQL and the cache key.
  let compiled: Compiled;
  try {
    compiled = render(planned.plan);
  } catch (e) {
    if (e instanceof ExprTooLarge)
      return { problems: [{ code: "calculation_too_large", message: e.message }] };
    throw e;
  }
  return {
    compiled,
    spec: planned.plan.spec,
    resolvedPeriods: planned.plan.resolvedPeriods,
  };
}
