/** Query spec normalisation and field checks. Pure and browser-safe. */
import { kindOfType, type SourceCatalogs } from "@quackui/catalog/validate";
import {
  AGGREGATION_NAME,
  aggregationsFor,
  type Dimension,
  type Filter,
  type FilterValue,
  type Measure,
  type ModelDefinition,
  measureWithAggregation,
  OP_ARITY,
  type Problem,
  parseMeasureRef,
  parsePeriod,
  type QuerySpec,
  type TableRef,
} from "@quackui/shared";

export type Kind = "text" | "number" | "date" | "boolean";

export type NormalisedSpec = {
  dimensions: string[];
  measures: string[];
  filters: { field: string; op: Filter["op"]; values: FilterValue[] }[];
  sort: { field: string; dir: "asc" | "desc" }[];
  /** Effective limit: min(spec.limit ?? maxRows, maxRows). */
  limit: number;
};

const stable = (v: unknown) => JSON.stringify(v);

export function sortFilters(filters: NormalisedSpec["filters"]) {
  return filters.sort((a, b) => {
    const x = stable(a);
    const y = stable(b);
    return x < y ? -1 : x > y ? 1 : 0;
  });
}

/**
 * Canonical form: `in` values sorted and de-duplicated first, then filters sorted.
 * `in_period` filters are left as they are; `plan()` replaces them with resolved dates.
 */
export function normalise(spec: QuerySpec, maxRows: number): NormalisedSpec {
  const filters = spec.filters.map((f) => {
    let values = [...(f.values ?? [])];
    if (f.op === "in" || f.op === "not_in") {
      const seen = new Map<string, FilterValue>();
      for (const v of values) seen.set(stable(v), v);
      values = [...seen.entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([, v]) => v);
    }
    return { field: f.field, op: f.op, values };
  });
  sortFilters(filters);
  return {
    dimensions: [...spec.dimensions],
    measures: [...spec.measures],
    filters,
    sort: spec.sort.map((s) => ({ field: s.field, dir: s.dir })),
    limit: Math.min(spec.limit ?? maxRows, maxRows),
  };
}

/** Physical column type from the catalogs, or null when it no longer exists. */
export function columnType(catalogs: SourceCatalogs, ref: TableRef, column: string): string | null {
  const t = catalogs[ref.alias]?.catalog.tables.find(
    (x) => x.schema === ref.schema && x.name === ref.table,
  );
  return t?.columns.find((c) => c.name === column)?.type ?? null;
}

export function measureKind(m: Measure, catalogs: SourceCatalogs): Kind {
  if (m.aggregation === "min" || m.aggregation === "max") {
    const type = m.column ? columnType(catalogs, m.table, m.column) : null;
    return (type && kindOfType(type)) || "number";
  }
  return "number";
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function isDateString(v: unknown): v is string {
  if (typeof v !== "string" || !DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

function valueFits(kind: Kind, v: FilterValue): boolean {
  switch (kind) {
    case "number":
      return typeof v === "number" && Number.isFinite(v);
    case "date":
      return isDateString(v);
    case "boolean":
      return typeof v === "boolean";
    case "text":
      return typeof v === "string";
  }
}

export type Resolved = {
  dims: Dimension[];
  measures: Measure[];
  dimensionMeasureIds: Set<string>;
  dimFilters: { dim: Dimension; filter: NormalisedSpec["filters"][number] }[];
  measureFilters: { measure: Measure; index: number; filter: NormalisedSpec["filters"][number] }[];
};

/** Resolve ids and check the spec against the definition; returns problems naming items. */
export function resolve(
  def: ModelDefinition,
  catalogs: SourceCatalogs,
  spec: NormalisedSpec,
): { resolved: Resolved; problems: Problem[] } {
  const problems: Problem[] = [];
  const add = (code: string, message: string, itemId?: string) =>
    problems.push(itemId ? { code, message, itemId } : { code, message });
  const dimById = new Map(def.dimensions.map((d) => [d.id, d]));
  const measureById = new Map(def.measures.map((m) => [m.id, m]));
  // A measure may be named with another aggregation: `<id>~<aggregation>`; so may a dimension.
  const dimensionMeasureIds = new Set<string>();
  const lookupMeasure = (id: string): Measure | undefined => {
    const p = parseMeasureRef(id, measureById, dimById);
    if (!p) return undefined;
    if (p.dimension) dimensionMeasureIds.add(p.ref);
    return measureWithAggregation(p.measure, p.aggregation, p.ref);
  };
  const resolved: Resolved = {
    dims: [],
    measures: [],
    dimensionMeasureIds,
    dimFilters: [],
    measureFilters: [],
  };

  if (spec.dimensions.length + spec.measures.length === 0)
    add("empty_query", "Pick at least one dimension or measure");

  const seen = new Set<string>();
  for (const id of spec.dimensions) {
    if (seen.has(id)) add("duplicate_field", `"${id}" is in the query twice`, id);
    seen.add(id);
    const d = dimById.get(id);
    if (!d) add("unknown_field", `No dimension "${id}" in this model`, id);
    else resolved.dims.push(d);
  }
  for (const id of spec.measures) {
    if (seen.has(id)) add("duplicate_field", `"${id}" is in the query twice`, id);
    seen.add(id);
    const m = lookupMeasure(id);
    if (!m) {
      add("unknown_field", `No measure "${id}" in this model`, id);
      continue;
    }
    const type = m.column ? columnType(catalogs, m.table, m.column) : null;
    const allowed = aggregationsFor(m, type ? kindOfType(type) : null);
    if (!allowed.includes(m.aggregation)) {
      add(
        "invalid_aggregation",
        m.column
          ? `"${m.label}" can't use ${AGGREGATION_NAME[m.aggregation].toLowerCase()} on a ${type ?? "non-numeric"} column`
          : `"${m.label}" counts rows, so it can only use count`,
        id,
      );
      continue;
    }
    resolved.measures.push(m);
  }
  for (const item of [...resolved.dims, ...resolved.measures]) {
    const column = "column" in item ? item.column : null;
    if (column && !columnType(catalogs, item.table, column))
      add("missing_column", `Column ${column} of "${item.label}" no longer exists`, item.id);
  }

  for (const f of spec.filters) {
    const d = dimById.get(f.field);
    const mIndex = spec.measures.indexOf(f.field);
    const m =
      mIndex >= 0 ? resolved.measures.find((x) => x.id === f.field) : lookupMeasure(f.field);
    let kind: Kind;
    if (d) {
      kind = d.kind;
      if (!columnType(catalogs, d.table, d.column))
        add("missing_column", `Column ${d.column} of "${d.label}" no longer exists`, d.id);
    } else if (m) {
      if (mIndex < 0) {
        add("filter_field", `Measure "${m.label}" must be in the query to filter on it`, m.id);
        continue;
      }
      kind = measureKind(m, catalogs);
    } else {
      add("unknown_field", `No field "${f.field}" in this model`, f.field);
      continue;
    }
    const label = (d ?? m)?.label ?? f.field;
    const [min, max] = OP_ARITY[f.op];
    if (f.values.length < min || f.values.length > max) {
      add(
        "filter_values",
        min === max
          ? `Filter "${f.op}" on "${label}" needs ${min} value${min === 1 ? "" : "s"}`
          : `Filter "${f.op}" on "${label}" needs ${min} to ${max} values`,
        f.field,
      );
      continue;
    }
    if (f.op === "in_period") {
      if (!d || kind !== "date") {
        add(
          "filter_op",
          `"In period" only works on date dimensions; "${label}" is ${d ? kind : "a measure"}`,
          f.field,
        );
        continue;
      }
      if (!parsePeriod(f.values[0])) {
        add(
          "filter_value",
          `${JSON.stringify(f.values[0])} is not a period for "${label}"`,
          f.field,
        );
        continue;
      }
      resolved.dimFilters.push({ dim: d, filter: f });
      continue;
    }
    if ((f.op === "contains" || f.op === "starts_with") && kind !== "text") {
      add("filter_op", `"${f.op}" only works on text; "${label}" is ${kind}`, f.field);
      continue;
    }
    if (
      (f.op === "lt" || f.op === "lte" || f.op === "gt" || f.op === "gte" || f.op === "between") &&
      kind === "boolean"
    ) {
      add("filter_op", `"${f.op}" doesn't work on yes/no field "${label}"`, f.field);
      continue;
    }
    const bad = f.values.find((v) => !valueFits(kind, v));
    if (bad !== undefined) {
      add(
        "filter_value",
        `${JSON.stringify(bad)} is not a valid ${kind === "date" ? "date (YYYY-MM-DD)" : kind} for "${label}"`,
        f.field,
      );
      continue;
    }
    if (d) resolved.dimFilters.push({ dim: d, filter: f });
    else if (m) resolved.measureFilters.push({ measure: m, index: mIndex, filter: f });
  }

  const sorted = new Set<string>();
  for (const s of spec.sort) {
    if (!seen.has(s.field))
      add("sort_field", `Sort field "${s.field}" is not in the query`, s.field);
    if (sorted.has(s.field)) add("duplicate_field", `"${s.field}" is sorted twice`, s.field);
    sorted.add(s.field);
  }
  return { resolved, problems };
}
