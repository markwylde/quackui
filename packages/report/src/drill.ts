import {
  type DataBlock,
  type Filter,
  type FilterValue,
  type Hierarchy,
  isLegacyChartType,
  type ModelDefinition,
  type ResultValue,
} from "@quackui/shared";
import { chartCanReplaceDrillField, chartDrillFields } from "./chart-roles.ts";
import { blockFields, fieldIndex } from "./fields.ts";

export type DrillStep = { value: ResultValue; filters: { field: string; value: FilterValue }[] };

/** One active drill path per block. Never saved. */
export type DrillState = {
  hierarchyId: string;
  /** The saved field the drill started from. */
  field: string;
  startIndex: number;
  steps: DrillStep[];
};

const hierarchyOf = (model: ModelDefinition, id: string): Hierarchy | undefined =>
  model.hierarchies.find((h) => h.id === id);

/** The level currently shown in place of the drilled field. */
export function currentLevel(state: DrillState, model: ModelDefinition): string {
  const h = hierarchyOf(model, state.hierarchyId);
  return h?.levels[state.startIndex + state.steps.length] ?? state.field;
}

/**
 * Whether `field` (as shown in the effective block) can be drilled. With a drill active only its
 * current level can; it needs a next level that the block doesn't already show.
 */
export function drillable(
  effective: DataBlock,
  field: string,
  model: ModelDefinition,
  state: DrillState | null,
  /** The dimension of the block's section, which can't be drilled. */
  sectionField?: string,
): { hierarchy: Hierarchy; index: number } | null {
  if (field === sectionField || effective.type === "kpi") return null;
  const shown = new Set(blockFields(effective));
  const chart =
    effective.type === "chart" && !isLegacyChartType(effective.chart) ? effective : null;
  if (chart && !chartDrillFields(chart).includes(field)) return null;
  const compatible = (next: string | undefined): next is string =>
    !!next &&
    !shown.has(next) &&
    (!chart || chartCanReplaceDrillField(chart, field, fieldIndex(model).get(next)));
  if (state) {
    const h = hierarchyOf(model, state.hierarchyId);
    const index = state.startIndex + state.steps.length;
    if (!h || h.levels[index] !== field) return null;
    const next = h.levels[index + 1];
    return compatible(next) ? { hierarchy: h, index } : null;
  }
  for (const h of model.hierarchies) {
    const index = h.levels.indexOf(field);
    if (index < 0 || index >= h.levels.length - 1) continue;
    return compatible(h.levels[index + 1]) ? { hierarchy: h, index } : null;
  }
  return null;
}

/**
 * Drill into `value` of `field` on a row. `row` maps the effective block's field ids to the row's
 * values, so the same hierarchy's other levels shown on the row become filters too.
 */
export function drillInto(
  state: DrillState | null,
  effective: DataBlock,
  field: string,
  value: ResultValue,
  row: Record<string, ResultValue>,
  model: ModelDefinition,
): DrillState | null {
  if (value === null) return state;
  const d = drillable(effective, field, model, state);
  if (!d) return state;
  const filters: DrillStep["filters"] = [{ field, value }];
  for (const level of d.hierarchy.levels) {
    if (level === field) continue;
    const v = row[level];
    if (v !== undefined && v !== null) filters.push({ field: level, value: v });
  }
  const base: DrillState = state ?? {
    hierarchyId: d.hierarchy.id,
    field,
    startIndex: d.index,
    steps: [],
  };
  return { ...base, steps: [...base.steps, { value, filters }] };
}

/** Back up to `depth` steps (0 = no drill). */
export function drillUp(state: DrillState | null, depth: number): DrillState | null {
  if (!state || depth <= 0) return null;
  return { ...state, steps: state.steps.slice(0, depth) };
}

/** Drill filters, later steps overriding earlier values of the same field. */
export function drillFilters(state: DrillState | null): Filter[] {
  if (!state) return [];
  const byField = new Map<string, FilterValue>();
  for (const step of state.steps) for (const f of step.filters) byField.set(f.field, f.value);
  return [...byField].map(([field, value]) => ({ field, op: "eq", values: [value] }));
}

/** The block as the viewer shows it: the drilled field replaced by its current level. */
export function applyDrill(
  block: DataBlock,
  state: DrillState | null,
  model: ModelDefinition,
): DataBlock {
  if (!state || state.steps.length === 0) return block;
  const to = currentLevel(state, model);
  const swap = (id: string) => (id === state.field ? to : id);
  const sort = block.sort.map((s) => ({ ...s, field: swap(s.field) }));
  // A level's format (Year, say) doesn't fit the next level's values.
  if (
    (block.type === "chart" || block.type === "crosstab") &&
    block.fieldFormats &&
    Object.hasOwn(block.fieldFormats, state.field)
  ) {
    const { [state.field]: _old, ...rest } = block.fieldFormats;
    block = { ...block, fieldFormats: rest };
  }
  switch (block.type) {
    case "table":
      return {
        ...block,
        sort,
        columns: block.columns.map((c) => {
          if (c.field !== state.field) return c;
          // The next level's values aren't the ones the formatting was written for.
          const { conditional: _old, format: _format, ...rest } = c;
          return { ...rest, field: to };
        }),
      };
    case "chart":
      if (!isLegacyChartType(block.chart)) {
        const bindings = Object.fromEntries(
          Object.entries(block.bindings ?? {}).map(([role, slots]) => [
            role,
            slots.map((slot) => ({ ...slot, field: swap(slot.field) })),
          ]),
        );
        return { ...block, sort, bindings };
      }
      return {
        ...block,
        sort,
        category: block.category && swap(block.category),
        series: block.series && swap(block.series),
      };
    case "crosstab":
      return { ...block, sort, rows: block.rows.map(swap), columns: block.columns.map(swap) };
    case "kpi":
      return block;
  }
}
