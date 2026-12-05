/** Builder notes for analytic calculations (analytic-calculations D7). Pure and browser-safe. */
import { type AnalyticFn, analyticUses } from "@quackui/formula";
import type { Calculation, DataBlock, ModelDefinition, QuerySpec } from "@quackui/shared";
import { FieldIndex } from "./fields.ts";

const FN_LABEL: Record<AnalyticFn, string> = {
  running_total: "running total",
  rank: "rank",
  percent_of_total: "percent of total",
  previous: "previous value",
  year_ago: "year ago value",
};

/** Field indexes by model and report calculations, so blocks don't each re-check every one. */
const indexes = new WeakMap<ModelDefinition, Map<string, FieldIndex>>();
function indexFor(model: ModelDefinition, calculations: Calculation[]): FieldIndex {
  let byCalcs = indexes.get(model);
  if (!byCalcs) {
    byCalcs = new Map();
    indexes.set(model, byCalcs);
  }
  const key = JSON.stringify(calculations);
  let index = byCalcs.get(key);
  if (!index) {
    if (byCalcs.size >= 50) byCalcs.clear();
    index = new FieldIndex(model, {}, calculations);
    byCalcs.set(key, index);
  }
  return index;
}

/**
 * Why a block's analytic calculations show empty values: each `[Along]` or `[Within]` dimension
 * missing from the block's query. The section's dimension counts as present.
 */
export function analyticNotes(
  block: DataBlock,
  spec: Pick<QuerySpec, "dimensions" | "measures" | "calculations" | "partition">,
  model: ModelDefinition,
  label: (id: string) => string,
): string[] {
  const index = indexFor(model, spec.calculations ?? []);
  const present = new Set(spec.dimensions);
  if (spec.partition !== undefined) present.add(spec.partition);
  const notes = new Set<string>();
  for (const id of spec.measures) {
    const checked = index.check(id);
    if (!checked?.ok || !checked.analysis.analytic) continue;
    for (const use of analyticUses(checked.analysis.expr)) {
      if (use.dim === null || present.has(use.dim)) continue;
      notes.add(
        block.type === "kpi"
          ? `${label(id)} (${FN_LABEL[use.fn]}) needs ${label(use.dim)}, which a KPI can't show, so it is empty.`
          : `${label(id)} (${FN_LABEL[use.fn]}) needs ${label(use.dim)} in this ${block.type}, so it is empty.`,
      );
    }
  }
  return [...notes];
}
