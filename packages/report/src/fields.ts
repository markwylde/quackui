import {
  type Aggregation,
  aggregationsFor,
  type Block,
  CHART_TEMPLATES,
  type Dimension,
  dimensionAggregations,
  isLegacyChartType,
  type Measure,
  type ModelDefinition,
  measureWithAggregation,
  parseMeasureRef,
  type TableBlock,
  type ValueKind,
} from "@quackui/shared";
import { chartNeeds, chartRoleFields } from "./chart-roles.ts";

export type MeasureInfo = {
  role: "measure";
  id: string;
  label: string;
  kind: ValueKind;
  /** False for a Min or Max whose column kind isn't known here: the engine checks filters. */
  kindKnown: boolean;
  item: Measure;
  /** The model measure this field aggregates, and how. */
  base: Measure;
  aggregation: Aggregation;
  /** Aggregations its column allows. */
  aggregations: Aggregation[];
  /** Set when this aggregates a dimension (`<dimensionId>~<aggregation>`), not a model measure. */
  dimension?: Dimension;
};
export type FieldInfo =
  | { role: "dimension"; id: string; label: string; kind: Dimension["kind"]; item: Dimension }
  | MeasureInfo;

/** Value kinds of measure columns, by measure id; from the source catalogs when known. */
export type MeasureKinds = Record<string, ValueKind | null>;

/**
 * Every dimension and measure of a model by id. Lookups also resolve measure refs
 * (`<measureId>~<aggregation>`) to that measure aggregated another way, and dimension refs
 * (`<dimensionId>~<aggregation>`) to that dimension's column aggregated.
 */
export class FieldIndex extends Map<string, FieldInfo> {
  private readonly measures: Map<string, Measure>;
  private readonly dimensions: Map<string, Dimension>;
  constructor(
    model: ModelDefinition,
    private readonly kinds: MeasureKinds = {},
  ) {
    super();
    this.measures = new Map(model.measures.map((m) => [m.id, m]));
    this.dimensions = new Map(model.dimensions.map((d) => [d.id, d]));
    for (const d of model.dimensions)
      super.set(d.id, { role: "dimension", id: d.id, label: d.label, kind: d.kind, item: d });
    for (const m of model.measures) super.set(m.id, this.info(m, m.aggregation, m.id));
  }
  private info(
    base: Measure,
    aggregation: Aggregation,
    ref: string,
    dimension?: Dimension,
  ): MeasureInfo {
    const column = dimension ? dimension.kind : (this.kinds[base.id] ?? null);
    const item = measureWithAggregation(base, aggregation, ref);
    const ordered = aggregation === "min" || aggregation === "max";
    return {
      role: "measure",
      id: ref,
      label: item.label,
      kind: ordered ? (column ?? "number") : "number",
      kindKnown: !ordered || column !== null,
      item,
      base,
      aggregation,
      aggregations: dimension ? dimensionAggregations(dimension) : aggregationsFor(base, column),
      ...(dimension ? { dimension } : {}),
    };
  }
  override get(id: string): FieldInfo | undefined {
    const hit = super.get(id);
    if (hit) return hit;
    const p = parseMeasureRef(id, this.measures, this.dimensions);
    if (!p || !p.aggregation) return undefined;
    if (p.dimension) {
      const info = this.info(p.measure, p.aggregation, id, p.dimension);
      return info.aggregations.includes(p.aggregation) ? info : undefined;
    }
    const info = this.info(p.measure, p.aggregation, id);
    // Without the column's kind the query engine has the last word; only row counts are certain.
    const ok =
      p.measure.id in this.kinds
        ? info.aggregations.includes(p.aggregation)
        : p.measure.column !== null || p.aggregation === "count";
    return ok ? info : undefined;
  }
  override has(id: string): boolean {
    return this.get(id) !== undefined;
  }
  /** The model's measures, by id. */
  measureMap(): ReadonlyMap<string, Measure> {
    return this.measures;
  }
}

export function fieldIndex(model: ModelDefinition, kinds?: MeasureKinds): FieldIndex {
  return new FieldIndex(model, kinds);
}

/** A table's field ids, in column order. */
export function tableFields(block: TableBlock): string[] {
  return block.columns.map((c) => c.field);
}

export type Zone = "columns" | "category" | "series" | "measures" | "rows" | "crossColumns";

/** The fields a block shows, by zone, in display order. */
export function blockZones(block: Block): { zone: Zone; ids: string[] }[] {
  switch (block.type) {
    case "table":
      return [{ zone: "columns", ids: tableFields(block) }];
    case "chart":
      return [
        { zone: "category", ids: block.category ? [block.category] : [] },
        { zone: "series", ids: block.series ? [block.series] : [] },
        { zone: "measures", ids: block.measures },
      ];
    case "crosstab":
      return [
        { zone: "rows", ids: block.rows },
        { zone: "crossColumns", ids: block.columns },
        { zone: "measures", ids: block.measures },
      ];
  }
}

export function blockFields(block: Block): string[] {
  if (block.type === "chart" && !isLegacyChartType(block.chart))
    return CHART_TEMPLATES[block.chart].roles.flatMap((role) => chartRoleFields(block, role.id));
  return blockZones(block).flatMap((z) => z.ids);
}

/** What each zone accepts. */
export const ZONE_ROLE: Record<Zone, "dimension" | "measure" | "any"> = {
  columns: "any",
  category: "dimension",
  series: "dimension",
  measures: "measure",
  rows: "dimension",
  crossColumns: "dimension",
};

export const ZONE_LABEL: Record<Zone, string> = {
  columns: "Columns",
  category: "Axis",
  series: "Legend",
  measures: "Values",
  rows: "Rows",
  crossColumns: "Columns",
};

/** What a block still needs before it can run; empty when ready. */
export function readiness(block: Block): string[] {
  switch (block.type) {
    case "table":
      return block.columns.length ? [] : ["a column"];
    case "chart":
      if (!isLegacyChartType(block.chart)) return chartNeeds(block);
      return [
        ...(block.category ? [] : ["a category"]),
        ...(block.measures.length ? [] : ["a value"]),
      ];
    case "crosstab":
      return [
        ...(block.rows.length ? [] : ["a row"]),
        ...(block.measures.length ? [] : ["a value"]),
      ];
  }
}
