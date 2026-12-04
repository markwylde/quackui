/**
 * Drill-through: from a clicked cell, mark or KPI value to the rows behind it, or to another
 * report filtered to the same context (drill-through D3).
 */
import {
  type DataBlock,
  DEFAULT_DRILL_THROUGH_LIMIT,
  type Filter,
  type ThroughParam,
  ThroughParamSchema,
  MAX_QUERY_FILTERS,
  type ModelDefinition,
  type QuerySpec,
  type ReportDefinition,
  type ResolvedPeriodInfo,
  type ResultColumn,
  type ResultValue,
  refKey,
  type TableRef,
} from "@quackui/shared";
import { drillFilters } from "./drill.ts";
import { blockFields, type FieldIndex, type FieldInfo } from "./fields.ts";
import { type BlockContext, reportFilters, withCalculations } from "./queries.ts";

/** What was clicked: its measure (when the cell or mark has one) and its dimension values. */
export type ThroughPoint = { measure: string | null; values: Record<string, ResultValue> };

/** Where the block sits and what its result was computed with. */
export type ThroughContext = BlockContext & {
  /** The section the block is shown in: its field and value. */
  section?: { field: string; value: ResultValue };
  /** The block result's resolved periods, so the rows use the dates on screen. */
  resolvedPeriods?: ResolvedPeriodInfo[];
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The block's measures, in the order it shows them. */
const blockMeasures = (block: DataBlock, fields: FieldIndex) =>
  blockFields(block).filter((id) => fields.get(id)?.role === "measure");

/** The model measure a calculation lists rows of: the first one it uses. */
function calculationAnchor(id: string, fields: FieldIndex): string | null {
  const checked = fields.check(id);
  if (!checked?.ok) return null;
  for (const leaf of checked.analysis.leaves.values()) {
    if (leaf.kind !== "measure") continue;
    const base = leaf.ref.split("~")[0] as string;
    if (fields.measureMap().has(base)) return base;
  }
  return null;
}

/**
 * The model measure whose rows a click lists: the clicked measure (an aggregation of a measure
 * stands for the measure), a calculation's first model measure, or else the block's first
 * measure. Null when there's none: an aggregated dimension has no rows of its own.
 */
export function throughAnchor(
  block: DataBlock,
  measure: string | null,
  fields: FieldIndex,
): string | null {
  const id = measure ?? blockMeasures(block, fields)[0];
  if (!id) return null;
  const info = fields.get(id);
  if (!info || info.role !== "measure" || info.dimension) return null;
  if (info.calculation) return calculationAnchor(id, fields);
  return fields.measureMap().has(info.base.id) ? info.base.id : null;
}

/**
 * Whether a point's values can be matched exactly: none masked, and dates as whole days
 * (a timestamp would widen to its whole day).
 */
export function throughPointOk(
  values: Record<string, ResultValue>,
  columns: readonly ResultColumn[],
): boolean {
  const byId = new Map(columns.map((c) => [c.id, c]));
  return Object.entries(values).every(([id, v]) => {
    const c = byId.get(id);
    if (c?.masked) return false;
    return !(c?.kind === "date" && v !== null && !(typeof v === "string" && DAY.test(v)));
  });
}

const pointFilter = (field: string, value: ResultValue): Filter =>
  value === null ? { field, op: "is_null" } : { field, op: "eq", values: [value] };

/** `in_period` filters as the dates a result was computed with. */
function resolved(f: Filter, periods: ResolvedPeriodInfo[] = []): Filter {
  if (f.op !== "in_period") return f;
  const p = periods.find((r) => r.field === f.field && r.period === f.values?.[0]);
  return p ? { field: f.field, op: "between", values: [p.start, p.end] } : f;
}

/**
 * The filters a click stands for: report filters and prompt answers, the block's filters on
 * dimensions, its hierarchy drill and section, and the point's values. Filters on measures don't
 * apply to rows. Null when a required prompt is unanswered.
 */
export function throughFilters(
  original: DataBlock,
  report: ReportDefinition,
  fields: FieldIndex,
  ctx: ThroughContext,
  point: ThroughPoint,
): Filter[] | null {
  const { filters: rf, waiting } = reportFilters(report, ctx.answers);
  if (waiting.length) return null;
  const isMeasure = (id: string) => fields.get(id)?.role === "measure";
  const values = { ...point.values };
  if (ctx.section && !(ctx.section.field in values))
    values[ctx.section.field] = ctx.section.value;
  const all = [
    ...rf,
    ...original.filters.filter((f) => !isMeasure(f.field)),
    ...drillFilters(ctx.drill ?? null),
    ...(ctx.through ?? []),
    ...Object.entries(values)
      .filter(([id]) => !isMeasure(id))
      .map(([id, v]) => pointFilter(id, v)),
  ].map((f) => resolved(f, ctx.resolvedPeriods));
  const seen = new Set<string>();
  return all.filter((f) => {
    const key = JSON.stringify([f.field, f.op, f.values ?? [], f.ignoreCase ?? false]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Tables reachable from `root` along the model's many-to-one joins. */
export function reachableTables(model: ModelDefinition, root: TableRef): Set<string> {
  const out = new Map<string, TableRef[]>();
  for (const j of model.joins) {
    const k = refKey(j.from.table);
    out.set(k, [...(out.get(k) ?? []), j.to.table]);
  }
  const seen = new Set([refKey(root)]);
  const queue = [refKey(root)];
  for (let k = queue.shift(); k !== undefined; k = queue.shift())
    for (const t of out.get(k) ?? []) {
      const key = refKey(t);
      if (!seen.has(key)) {
        seen.add(key);
        queue.push(key);
      }
    }
  return seen;
}

const fieldTable = (info: FieldInfo): TableRef =>
  info.role === "measure" ? info.base.table : info.item.table;

/** Show rows columns the anchor's rows reach, and those they don't (left out and named). */
export function throughColumns(
  columns: readonly string[],
  anchor: string,
  model: ModelDefinition,
  fields: FieldIndex,
): { shown: string[]; dropped: string[] } {
  const m = fields.measureMap().get(anchor);
  if (!m) return { shown: [], dropped: [...columns] };
  const reach = reachableTables(model, m.table);
  const shown: string[] = [];
  const dropped: string[] = [];
  for (const id of columns) {
    const info = fields.get(id);
    if (info && reach.has(refKey(fieldTable(info)))) shown.push(id);
    else dropped.push(id);
  }
  return { shown, dropped };
}

export type ThroughRows =
  | {
      kind: "ready";
      spec: QuerySpec;
      /** The model measure whose table's rows are listed. */
      anchor: string;
      /** The table's label, for "Rows of Sales". */
      table: string;
      /** The context, as filters, for the dialog to show. */
      filters: Filter[];
      dropped: string[];
    }
  | { kind: "unavailable"; message: string };

/** The detail query for Show rows from a point of a block (drill-through D3). */
export function throughRows(
  original: DataBlock,
  report: ReportDefinition,
  model: ModelDefinition,
  fields: FieldIndex,
  ctx: ThroughContext,
  point: ThroughPoint,
): ThroughRows {
  const dt = original.drillThrough;
  if (!dt || !("columns" in dt))
    return { kind: "unavailable", message: "This block doesn't list rows" };
  const anchor = throughAnchor(original, point.measure, fields);
  if (!anchor) return { kind: "unavailable", message: "There are no rows behind this value" };
  const filters = throughFilters(original, report, fields, ctx, point);
  if (!filters) return { kind: "unavailable", message: "Answer the report's prompts first" };
  if (filters.length > MAX_QUERY_FILTERS)
    return {
      kind: "unavailable",
      message: `These rows would need ${filters.length} filters; the limit is ${MAX_QUERY_FILTERS}`,
    };
  const { shown, dropped } = throughColumns(dt.columns, anchor, model, fields);
  if (!shown.length)
    return { kind: "unavailable", message: "None of the columns can be listed for these rows" };
  const isMeasure = (id: string) => fields.get(id)?.role === "measure";
  const m = fields.measureMap().get(anchor);
  const table =
    model.tables.find((t) => m && refKey(t.ref) === refKey(m.table))?.label ?? m?.table.table;
  const timeZone = ctx.timeZone ?? report.timeZone;
  const spec = withCalculations(
    {
      dimensions: shown.filter((id) => !isMeasure(id)),
      measures: shown.filter(isMeasure),
      filters,
      sort: [],
      limit: dt.limit ?? DEFAULT_DRILL_THROUGH_LIMIT,
      ...(timeZone ? { timeZone } : {}),
      detail: { measure: anchor },
    },
    report,
  );
  return { kind: "ready", spec, anchor, table: table ?? "", filters, dropped };
}

const toBase64Url = (s: string) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(s)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

export function encodeThrough(param: ThroughParam): string {
  return toBase64Url(JSON.stringify(param));
}

/** The context in a target report's URL; null when it's missing or malformed. */
export function decodeThrough(raw: string | null): ThroughParam | null {
  if (!raw) return null;
  try {
    const b64 = raw.replaceAll("-", "+").replaceAll("_", "/");
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const parsed = ThroughParamSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Context filters a target report can apply: on fields it knows, as dimensions. */
export function targetFilters(
  filters: readonly Filter[],
  fields: FieldIndex,
): { applied: Filter[]; skipped: string[] } {
  const applied: Filter[] = [];
  const skipped: string[] = [];
  for (const f of filters) {
    if (fields.get(f.field)?.role === "dimension") applied.push(f);
    else skipped.push(f.field);
  }
  return { applied, skipped };
}
