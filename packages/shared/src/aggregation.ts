import { inheritsFormat } from "./formats.ts";
import { AGGREGATIONS, type Dimension, type Measure } from "./models.ts";

export type Aggregation = (typeof AGGREGATIONS)[number];
export type ValueKind = "text" | "number" | "date" | "boolean";

export const AGGREGATION_LABEL: Record<Aggregation, string> = {
  sum: "Sum",
  avg: "Avg",
  min: "Min",
  max: "Max",
  count: "Count",
  count_distinct: "Count distinct",
};

/** Longer names for menus. */
export const AGGREGATION_NAME: Record<Aggregation, string> = {
  ...AGGREGATION_LABEL,
  avg: "Average",
};

const isAggregation = (s: string): s is Aggregation =>
  (AGGREGATIONS as readonly string[]).includes(s);

/**
 * Aggregations a measure's column allows. `kind` is the column's value kind, or null when it
 * is unknown; then Sum and Average are allowed only if the model already sums or averages it.
 */
export function aggregationsFor(
  m: Pick<Measure, "column" | "aggregation">,
  kind: ValueKind | null,
): Aggregation[] {
  if (m.column === null) return ["count"];
  const numeric = kind ? kind === "number" : m.aggregation === "sum" || m.aggregation === "avg";
  return AGGREGATIONS.filter((a) => numeric || (a !== "sum" && a !== "avg"));
}

/** Aggregations a dimension allows: all of them on numbers; otherwise Min, Max and counts. */
export function dimensionAggregations(d: Pick<Dimension, "kind">): Aggregation[] {
  return AGGREGATIONS.filter((a) => d.kind === "number" || (a !== "sum" && a !== "avg"));
}

/**
 * A dimension aggregated, as a measure on its column. Its id is the dimension's, so a ref of
 * `<dimensionId>~<aggregation>` names it; Sum, Min, Max and Count add up, the rest don't.
 */
export function dimensionMeasure(d: Dimension, aggregation: Aggregation): Measure {
  return {
    id: d.id,
    label: `${d.label} (${AGGREGATION_LABEL[aggregation]})`,
    table: d.table,
    column: d.column,
    aggregation,
    additivity: {
      kind: aggregation === "avg" || aggregation === "count_distinct" ? "non_additive" : "additive",
    },
    ...(d.folder ? { folder: d.folder } : {}),
    ...(d.format && inheritsFormat(aggregation) ? { format: d.format } : {}),
  };
}

/**
 * Reads a field id as a measure, possibly with an aggregation: `<measureId>~<aggregation>`, or,
 * given the dimensions, `<dimensionId>~<aggregation>`. An id that is itself a model measure
 * always wins. Returns null when it names no measure; `dimension` is set for a dimension.
 */
export function parseMeasureRef(
  id: string,
  measures: ReadonlyMap<string, Measure>,
  dimensions?: ReadonlyMap<string, Dimension>,
): { measure: Measure; aggregation: Aggregation; ref: string; dimension?: Dimension } | null {
  const exact = measures.get(id);
  if (exact) return { measure: exact, aggregation: exact.aggregation, ref: id };
  const i = id.lastIndexOf("~");
  if (i <= 0) return null;
  const agg = id.slice(i + 1);
  if (!isAggregation(agg)) return null;
  const baseId = id.slice(0, i);
  const base = measures.get(baseId);
  if (base) return { measure: base, aggregation: agg, ref: id };
  const d = dimensions?.get(baseId);
  if (!d) return null;
  return { measure: dimensionMeasure(d, agg), aggregation: agg, ref: id, dimension: d };
}

/**
 * The field id for a measure with an aggregation: the plain id for the model's own aggregation,
 * otherwise `<id>~<aggregation>`; null when that ref would collide with another model measure.
 */
export function measureRef(
  m: Measure,
  aggregation: Aggregation,
  /** Every model field id (dimensions and measures): a ref may not shadow one. */
  taken: { has(id: string): boolean },
): string | null {
  if (aggregation === m.aggregation) return m.id;
  const ref = `${m.id}~${aggregation}`;
  return taken.has(ref) ? null : ref;
}

/** A measure as a query sees it under a ref: same column and additivity, new aggregation. */
export function measureWithAggregation(m: Measure, aggregation: Aggregation, ref: string): Measure {
  if (aggregation === m.aggregation && ref === m.id) return m;
  const { format, ...rest } = m;
  return {
    ...rest,
    // A count of the measure's values has other units than the measure (add-number-formats D5).
    ...(format && inheritsFormat(aggregation, m.aggregation) ? { format } : {}),
    id: ref,
    aggregation,
    label:
      aggregation === m.aggregation ? m.label : `${m.label} (${AGGREGATION_LABEL[aggregation]})`,
  };
}
