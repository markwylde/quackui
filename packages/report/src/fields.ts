import { Analyzer, type Checked, type Kind, modelEnv } from "@quackui/formula";
import {
  type Aggregation,
  aggregationsFor,
  type Calculation,
  CHART_TEMPLATES,
  type DataBlock,
  type Dimension,
  dimensionAggregations,
  isLegacyChartType,
  type Measure,
  type ModelDefinition,
  measureWithAggregation,
  parseMeasureRef,
  type ReportDefinition,
  refKey,
  type TableBlock,
  type TableRef,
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
  /** Set for a measure calculation; it offers no aggregation choice and isn't additive. */
  calculation?: Calculation;
  /** A calculation using an analytic function: computed over the result, never filtered on. */
  analytic?: true;
};
export type FieldInfo =
  | {
      role: "dimension";
      id: string;
      label: string;
      kind: Dimension["kind"];
      item: Dimension;
      /** Set for a dimension calculation (`item` then has no column). */
      calculation?: Calculation;
    }
  | MeasureInfo;

/** Where a calculation comes from. */
export const calculationScope = (c: Calculation): "model" | "report" =>
  c.id.startsWith("mc:") ? "model" : "report";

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
  private readonly analyzer: Analyzer;
  /** Model and report calculations in scope, by id. */
  readonly calculations: ReadonlyMap<string, Calculation>;
  constructor(
    model: ModelDefinition,
    private readonly kinds: MeasureKinds = {},
    reportCalculations: readonly Calculation[] = [],
  ) {
    super();
    this.measures = new Map(model.measures.map((m) => [m.id, m]));
    this.dimensions = new Map(model.dimensions.map((d) => [d.id, d]));
    for (const d of model.dimensions)
      super.set(d.id, { role: "dimension", id: d.id, label: d.label, kind: d.kind, item: d });
    for (const m of model.measures) super.set(m.id, this.info(m, m.aggregation, m.id));
    const calcs = new Map<string, Calculation>();
    for (const c of [...(model.calculations ?? []), ...reportCalculations])
      if (!calcs.has(c.id)) calcs.set(c.id, c);
    this.calculations = calcs;
    const env = modelEnv(model, {
      columnKind: (m) => (this.kinds[m.id] as Kind | null | undefined) ?? null,
      extra: reportCalculations,
    });
    this.analyzer = new Analyzer(env);
    const tables = new Map(model.tables.map((t) => [refKeyOf(t.ref), t.ref]));
    for (const c of calcs.values()) {
      if (super.has(c.id)) continue; // never shadows a model item
      const checked = this.analyzer.calculation(c.id);
      if (!checked?.ok) continue;
      const a = checked.analysis;
      if (a.role === "dimension") {
        const item: Dimension = {
          id: c.id,
          label: c.label,
          table: tables.get(a.base as string) as TableRef,
          column: "",
          kind: a.kind,
          ...(c.folder ? { folder: c.folder } : {}),
        };
        this.dimensions.set(c.id, item);
        super.set(c.id, {
          role: "dimension",
          id: c.id,
          label: c.label,
          kind: a.kind,
          item,
          calculation: c,
        });
      } else {
        const first = [...a.leaves.values()][0];
        const table =
          first?.kind === "aggregate"
            ? tables.get(first.base)
            : first
              ? this.measures.get(first.ref.split("~")[0] as string)?.table
              : undefined;
        const item: Measure = {
          id: c.id,
          label: c.label,
          table: (table ?? model.tables[0]?.ref) as TableRef,
          column: null,
          aggregation: "count",
          additivity: { kind: "non_additive" },
          ...(c.folder ? { folder: c.folder } : {}),
        };
        super.set(c.id, {
          role: "measure",
          id: c.id,
          label: c.label,
          kind: a.kind,
          kindKnown: true,
          item,
          base: item,
          aggregation: "count",
          aggregations: [],
          calculation: c,
          ...(a.analytic ? { analytic: true as const } : {}),
        });
      }
    }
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
  /** A calculation's check result against this index's model and report. */
  check(id: string): Checked | undefined {
    return this.analyzer.calculation(id);
  }
}

const refKeyOf = refKey;

export function fieldIndex(
  model: ModelDefinition,
  kinds?: MeasureKinds,
  calculations?: readonly Calculation[],
): FieldIndex {
  return new FieldIndex(model, kinds, calculations);
}

/** The fields a report can use: the model's, its calculations and the report's own. */
export function reportFieldIndex(
  model: ModelDefinition,
  report: Pick<ReportDefinition, "calculations">,
  kinds?: MeasureKinds,
): FieldIndex {
  return new FieldIndex(model, kinds, report.calculations ?? []);
}

/** A table's field ids, in column order. */
export function tableFields(block: TableBlock): string[] {
  return block.columns.map((c) => c.field);
}

export type Zone =
  | "columns"
  | "category"
  | "series"
  | "measures"
  | "rows"
  | "crossColumns"
  | "value";

/** The fields a block shows, by zone, in display order. */
export function blockZones(block: DataBlock): { zone: Zone; ids: string[] }[] {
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
    case "kpi":
      return [{ zone: "value", ids: block.measure ? [block.measure] : [] }];
  }
}

/** Every field a block uses: what it shows, and a KPI's target measure and comparison field. */
export function blockFields(block: DataBlock): string[] {
  if (block.type === "chart" && !isLegacyChartType(block.chart))
    return CHART_TEMPLATES[block.chart].roles.flatMap((role) => chartRoleFields(block, role.id));
  if (block.type === "kpi")
    return [
      ...(block.measure ? [block.measure] : []),
      ...(block.target?.kind === "measure" ? [block.target.field] : []),
      ...(block.comparison ? [block.comparison.field] : []),
    ];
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
  value: "measure",
};

export const ZONE_LABEL: Record<Zone, string> = {
  columns: "Columns",
  category: "Axis",
  series: "Legend",
  measures: "Values",
  rows: "Rows",
  crossColumns: "Columns",
  value: "Value",
};

/** What a block still needs before it can run; empty when ready. */
export function readiness(block: DataBlock): string[] {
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
    case "kpi":
      return block.measure ? [] : ["a measure"];
  }
}
