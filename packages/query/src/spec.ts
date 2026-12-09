/** Query spec normalisation and field checks. Pure and browser-safe. */
import { isIntegerType, kindOfType, type SourceCatalogs } from "@quackui/catalog/validate";
import {
  type Analysis,
  Analyzer,
  type Expr,
  type Kind as FormulaKind,
  identityProblems,
  type Leaf,
  modelEnv,
} from "@quackui/formula";
import {
  AGGREGATION_LABEL,
  AGGREGATION_NAME,
  type Aggregation,
  aggregationsFor,
  CALC_LIMITS,
  CASE_OPS,
  type Calculation,
  type Dimension,
  dimensionMeasure,
  type Filter,
  type FilterValue,
  isNumberFilterValue,
  type Measure,
  type ModelDefinition,
  measureWithAggregation,
  OP_ARITY,
  type Problem,
  parseMeasureRef,
  parseQueryPeriod,
  type QuerySpec,
  refKey,
  type TableRef,
} from "@quackui/shared";
import { dependentCalculations, namesField } from "./columns.ts";

export type Kind = "text" | "number" | "date" | "boolean";

export type NormalisedSpec = {
  dimensions: string[];
  measures: string[];
  /** `ignoreCase` is present only when true, so false and absent share a canonical form. */
  filters: { field: string; op: Filter["op"]; values: FilterValue[]; ignoreCase?: true }[];
  sort: { field: string; dir: "asc" | "desc" }[];
  /**
   * The dimension the result is broken by, always one of `dimensions` (added first when it wasn't
   * requested), so grouping, planning and row security treat it as requested.
   */
  partition?: string;
  /** The partition was added to `dimensions`, not requested there. */
  partitionAdded?: true;
  /** Partitioned queries: the most rows per partition value; absent means no limit. */
  partitionLimit?: number;
  /** Effective limit: min(spec.limit ?? maxRows, maxRows); for partitioned queries, maxRows. */
  limit: number;
  /** Report calculations carried by the query, sorted by id (part of the cache key). */
  calculations: Calculation[];
  /** Detail rows of the table this measure is aggregated from; absent for aggregate queries. */
  detail?: { measure: string };
  /** Dimensions whose values past the first `count` combine into "Other"; absent when none. */
  folds?: { field: string; count: number }[];
  /** A folded query also asked for a limit (refused); set only with `folds`. */
  limitSet?: true;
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
    return {
      field: f.field,
      op: f.op,
      values,
      ...(f.ignoreCase ? { ignoreCase: true as const } : {}),
    };
  });
  sortFilters(filters);
  const { partition } = spec;
  return {
    dimensions:
      partition === undefined || spec.dimensions.includes(partition)
        ? [...spec.dimensions]
        : [partition, ...spec.dimensions],
    measures: [...spec.measures],
    filters,
    sort: spec.sort.map((s) => ({ field: s.field, dir: s.dir })),
    ...(partition === undefined
      ? {}
      : {
          partition,
          ...(spec.dimensions.includes(partition) ? {} : { partitionAdded: true as const }),
          ...(spec.limit !== undefined ? { partitionLimit: spec.limit } : {}),
        }),
    limit: partition === undefined ? Math.min(spec.limit ?? maxRows, maxRows) : maxRows,
    calculations: [...(spec.calculations ?? [])]
      .map((c) => ({ ...c }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    // Only when set, so aggregate queries keep their cache keys.
    ...(spec.detail ? { detail: { measure: spec.detail.measure } } : {}),
    // Only when set, so unfolded queries keep their cache keys.
    ...(spec.folds
      ? {
          folds: spec.folds.map((f) => ({ field: f.field, count: f.count })),
          ...(spec.limit !== undefined ? { limitSet: true as const } : {}),
        }
      : {}),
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

/** DuckDB type of a measure's values; null when floating point. */
function measureType(m: Measure, column: string | null): string | null {
  switch (m.aggregation) {
    case "count":
    case "count_distinct":
      return "BIGINT";
    case "min":
    case "max":
      return column;
    case "sum": {
      const scale = /^(?:DECIMAL|NUMERIC)\(\d+,\s*(\d+)\)$/i.exec(column ?? "")?.[1];
      if (scale !== undefined) return `DECIMAL(38,${scale})`;
      return column && isIntegerType(column) && !/^UHUGEINT$/i.test(column) ? "HUGEINT" : null;
    }
    default:
      return null;
  }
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
      return isNumberFilterValue(v);
    case "date":
      return isDateString(v);
    case "boolean":
      return typeof v === "boolean";
    case "text":
      return typeof v === "string";
  }
}

/** A dimension as a query uses it; a calculation has an expression over its tables. */
export type QDim = Dimension & {
  expr?: Expr;
  tables?: TableRef[];
  calculation?: true;
  /** Its values are withheld from the caller: rendered as empty, its columns never read. */
  masked?: true;
};
/** A pass measure; an aggregate of a dimension calculation has an expression at its base. */
export type QMeasure = Measure & {
  expr?: Expr;
  exprTables?: TableRef[];
  exprKind?: Kind;
  masked?: true;
};

/** One requested measure: a pass measure, or a calculation over pass measures. */
export type Output =
  | { kind: "plain"; leaf: number }
  | {
      kind: "calc";
      id: string;
      label: string;
      calcKind: Kind;
      expr: Expr;
      leaves: Map<string, number>;
      masked?: true;
      /** The expression holds an analytic function, computed over the result's rows. */
      analytic?: true;
    };

export type Resolved = {
  dims: QDim[];
  /** Measures computed in passes: requested ones first, then hidden aggregates. */
  measures: QMeasure[];
  /** Per requested measure, in spec order. */
  outputs: Output[];
  /** Pass measure index -> label of the calculation that needs it, when hidden. */
  owners: Map<number, string>;
  dimensionMeasureIds: Set<string>;
  dimFilters: { dim: QDim; filter: NormalisedSpec["filters"][number] }[];
  /** Filters on requested measures, by spec index, applied in the outer query. */
  measureFilters: {
    index: number;
    kind: Kind;
    timestamp: boolean;
    /** DuckDB type of its values; null when unknown or floating point. */
    type: string | null;
    filter: NormalisedSpec["filters"][number];
  }[];
  /** Label of the first field filtered on whose values the caller may not see. */
  maskedFilter?: string;
  /** Physical model items by id, for rendering expressions. */
  lookup: { dims: Map<string, Dimension>; measures: Map<string, Measure> };
};

const isTimestampType = (type: string | null) =>
  !!type && /^(TIMESTAMP|DATETIME)/i.test(type.trim());

/**
 * Resolve ids and check the spec against the definition (the part the caller may see); returns
 * problems naming items. `masked` are the fields whose values the caller may not see.
 */
export function resolve(
  def: ModelDefinition,
  catalogs: SourceCatalogs,
  spec: NormalisedSpec,
  masked: ReadonlySet<string> = new Set(),
): { resolved: Resolved; problems: Problem[] } {
  const problems: Problem[] = [];
  const add = (code: string, message: string, itemId?: string) =>
    problems.push(itemId ? { code, message, itemId } : { code, message });
  const dimById = new Map(def.dimensions.map((d) => [d.id, d]));
  const measureById = new Map(def.measures.map((m) => [m.id, m]));
  const tableByKey = new Map(def.tables.map((t) => [refKey(t.ref), t.ref]));
  const refOf = (key: string) => tableByKey.get(key) as TableRef;

  // Calculations: the model's, plus report calculations carried by the query (design D5).
  for (const p of identityProblems(spec.calculations, def, "report")) add(p.code, p.message, p.id);
  const env = modelEnv(def, {
    columnKind: (m) => {
      const type = m.column ? columnType(catalogs, m.table, m.column) : null;
      return type ? (kindOfType(type) as FormulaKind | null) : null;
    },
    extra: spec.calculations,
  });
  const analyzer = new Analyzer(env);
  const maskedFields = new Set([
    ...masked,
    ...dependentCalculations([...(def.calculations ?? []), ...spec.calculations], masked),
  ]);
  const isMasked = (id: string) => namesField(maskedFields, id);
  const usedCalcs = new Map<string, Analysis>();
  const calcAnalysis = (id: string): Analysis | null | undefined => {
    const checked = analyzer.calculation(id);
    if (!checked) return undefined;
    const label = env.calculation(id)?.label ?? id;
    if (!checked.ok) {
      add("invalid_calculation", `Calculation "${label}": ${checked.error.message}`, id);
      return null;
    }
    usedCalcs.set(id, checked.analysis);
    for (const dep of checked.analysis.dependsOn) {
      const d = analyzer.calculation(dep);
      if (d?.ok) usedCalcs.set(dep, d.analysis);
    }
    return checked.analysis;
  };

  const resolved: Resolved = {
    dims: [],
    measures: [],
    outputs: [],
    owners: new Map(),
    dimensionMeasureIds: new Set(),
    dimFilters: [],
    measureFilters: [],
    lookup: { dims: dimById, measures: measureById },
  };
  const passIndex = new Map<string, number>();
  const addPass = (measure: QMeasure, owner?: string): number => {
    // Without its additivity, so the date that would pick its rows isn't read either.
    const m: QMeasure = isMasked(measure.id)
      ? { ...measure, masked: true, additivity: { kind: "non_additive" } }
      : measure;
    let i = passIndex.get(m.id);
    if (i === undefined) {
      i = resolved.measures.length;
      resolved.measures.push(m);
      passIndex.set(m.id, i);
      if (owner) resolved.owners.set(i, owner);
    }
    return i;
  };

  /** A calculated dimension as a query dimension at its base table. */
  const calcDim = (id: string, a: Analysis): QDim => ({
    id,
    label: env.calculation(id)?.label ?? id,
    table: refOf(a.base as string),
    column: "",
    kind: a.kind,
    expr: a.expr,
    tables: a.tables.map(refOf),
    calculation: true,
  });

  /** An aggregation of a dimension calculation: a measure over its expression. */
  const exprMeasure = (id: string, a: Analysis, agg: Aggregation): QMeasure => ({
    id: `${id}~${agg}`,
    label: `${env.calculation(id)?.label ?? id} (${AGGREGATION_LABEL[agg]})`,
    table: refOf(a.base as string),
    column: "",
    aggregation: agg,
    additivity: { kind: "non_additive" },
    expr: a.expr,
    exprTables: a.tables.map(refOf),
    exprKind: a.kind,
  });

  // A measure may be named with another aggregation: `<id>~<aggregation>`; so may a dimension.
  const lookupMeasure = (id: string): Measure | undefined => {
    const p = parseMeasureRef(id, measureById, dimById);
    if (!p) return undefined;
    if (p.dimension) resolved.dimensionMeasureIds.add(p.ref);
    return measureWithAggregation(p.measure, p.aggregation, p.ref);
  };

  /** Checks a physical measure's aggregation against its column. */
  const measureOk = (m: Measure, id: string): boolean => {
    const type = m.column ? columnType(catalogs, m.table, m.column) : null;
    const allowed = aggregationsFor(m, type ? kindOfType(type) : null);
    if (allowed.includes(m.aggregation)) return true;
    add(
      "invalid_aggregation",
      m.column
        ? `"${m.label}" can't use ${AGGREGATION_NAME[m.aggregation].toLowerCase()} on a ${type ?? "non-numeric"} column`
        : `"${m.label}" counts rows, so it can only use count`,
      id,
    );
    return false;
  };

  /** A hidden aggregate a measure calculation needs, as a pass measure. */
  const leafMeasure = (leaf: Leaf): QMeasure | null => {
    if (leaf.kind === "measure") {
      const m = lookupMeasure(leaf.ref);
      return m && measureOk(m, leaf.ref) ? m : null;
    }
    const dim = dimById.get(leaf.ofId);
    if (dim) {
      const ref = `${dim.id}~${leaf.aggregation}`;
      resolved.dimensionMeasureIds.add(ref);
      return measureWithAggregation(dimensionMeasure(dim, leaf.aggregation), leaf.aggregation, ref);
    }
    const a = usedCalcs.get(leaf.ofId) ?? calcAnalysis(leaf.ofId);
    if (!a) return null;
    const m = exprMeasure(leaf.ofId, a, leaf.aggregation);
    resolved.dimensionMeasureIds.add(m.id);
    return m;
  };

  if (spec.dimensions.length - (spec.partitionAdded ? 1 : 0) + spec.measures.length === 0)
    add("empty_query", "Pick at least one dimension or measure");

  const seen = new Set<string>();
  for (const id of spec.dimensions) {
    if (seen.has(id)) add("duplicate_field", `"${id}" is in the query twice`, id);
    seen.add(id);
    const d = dimById.get(id);
    if (d) {
      resolved.dims.push(isMasked(id) ? { ...d, masked: true } : d);
      continue;
    }
    const a = calcAnalysis(id);
    if (a === undefined) add("unknown_field", `No dimension "${id}" in this model`, id);
    else if (a && a.role !== "dimension")
      add("wrong_role", `"${env.calculation(id)?.label}" is a measure calculation`, id);
    else if (a)
      resolved.dims.push(isMasked(id) ? { ...calcDim(id, a), masked: true } : calcDim(id, a));
  }

  for (const id of spec.measures) {
    if (seen.has(id)) add("duplicate_field", `"${id}" is in the query twice`, id);
    seen.add(id);
    const calc = env.calculation(id);
    if (calc) {
      const a = calcAnalysis(id);
      if (!a) {
        resolved.outputs.push({ kind: "plain", leaf: -1 });
        continue;
      }
      if (a.role !== "measure") {
        add("wrong_role", `"${calc.label}" is a dimension calculation`, id);
        resolved.outputs.push({ kind: "plain", leaf: -1 });
        continue;
      }
      const leaves = new Map<string, number>();
      for (const leaf of a.leaves.values()) {
        const m = leafMeasure(leaf);
        if (m) leaves.set(leaf.key, addPass(m, calc.label));
      }
      resolved.outputs.push({
        kind: "calc",
        id,
        label: calc.label,
        calcKind: a.kind,
        expr: a.expr,
        leaves,
        ...(isMasked(id) ? { masked: true as const } : {}),
        ...(a.analytic ? { analytic: true as const } : {}),
      });
      continue;
    }
    // `<dimension calculation>~<aggregation>`: the calculation aggregated per group.
    const tilde = id.lastIndexOf("~");
    const baseCalc = tilde > 0 ? env.calculation(id.slice(0, tilde)) : undefined;
    if (baseCalc) {
      const agg = id.slice(tilde + 1) as Aggregation;
      const a = calcAnalysis(baseCalc.id);
      const okAgg =
        Object.hasOwn(AGGREGATION_LABEL, agg) &&
        a?.role === "dimension" &&
        (a.kind === "number" || (agg !== "sum" && agg !== "avg"));
      if (a && !okAgg) {
        add("unknown_field", `No measure "${id}" in this model`, id);
        resolved.outputs.push({ kind: "plain", leaf: -1 });
        continue;
      }
      if (!a) {
        resolved.outputs.push({ kind: "plain", leaf: -1 });
        continue;
      }
      const m = exprMeasure(baseCalc.id, a, agg);
      resolved.dimensionMeasureIds.add(m.id);
      const leaf = addPass(m);
      // Requested directly too: errors about it name the measure, not a calculation.
      resolved.owners.delete(leaf);
      resolved.outputs.push({ kind: "plain", leaf });
      continue;
    }
    const m = lookupMeasure(id);
    if (!m) {
      add("unknown_field", `No measure "${id}" in this model`, id);
      resolved.outputs.push({ kind: "plain", leaf: -1 });
      continue;
    }
    if (!measureOk(m, id)) {
      resolved.outputs.push({ kind: "plain", leaf: -1 });
      continue;
    }
    const leaf = addPass(m);
    // Requested directly too: errors about it name the measure, not a calculation.
    resolved.owners.delete(leaf);
    resolved.outputs.push({ kind: "plain", leaf });
  }
  for (const item of [...resolved.dims, ...resolved.measures]) {
    const column = "column" in item ? item.column : null;
    if (column && !columnType(catalogs, item.table, column))
      add("missing_column", `Column ${column} of "${item.label}" no longer exists`, item.id);
  }
  const hidden =
    resolved.measures.length - resolved.outputs.filter((o) => o.kind === "plain").length;
  if (hidden > CALC_LIMITS.hiddenLeaves)
    add(
      "too_large",
      `This query's calculations need more than ${CALC_LIMITS.hiddenLeaves} aggregates`,
    );

  /** Kind of a requested measure, for filters. */
  const outputKind = (index: number): { kind: Kind; timestamp: boolean; type: string | null } => {
    const o = resolved.outputs[index] as Output;
    if (o.kind === "calc") return { kind: o.calcKind, timestamp: false, type: null };
    const m = resolved.measures[o.leaf] as QMeasure;
    if (m.exprKind) {
      const ordered = m.aggregation === "min" || m.aggregation === "max";
      return { kind: ordered ? m.exprKind : "number", timestamp: false, type: null };
    }
    const kind = measureKind(m, catalogs);
    const type = m.column ? columnType(catalogs, m.table, m.column) : null;
    return {
      kind,
      timestamp: kind === "date" && isTimestampType(type),
      type: measureType(m, type),
    };
  };
  const labelOf = (id: string) =>
    env.calculation(id)?.label ?? dimById.get(id)?.label ?? measureById.get(id)?.label ?? id;

  for (const f of spec.filters) {
    let d: QDim | undefined = dimById.get(f.field);
    const mIndex = spec.measures.indexOf(f.field);
    let kind: Kind;
    if (!d && mIndex < 0 && env.calculation(f.field)) {
      const a = usedCalcs.get(f.field) ?? calcAnalysis(f.field);
      if (!a) continue;
      if (a.role === "measure") {
        add(
          "filter_field",
          `Measure "${labelOf(f.field)}" must be in the query to filter on it`,
          f.field,
        );
        continue;
      }
      d = resolved.dims.find((x) => x.id === f.field) ?? calcDim(f.field, a);
    }
    if (d) {
      kind = d.kind;
      if (!d.expr && !columnType(catalogs, d.table, d.column))
        add("missing_column", `Column ${d.column} of "${d.label}" no longer exists`, d.id);
    } else if (mIndex >= 0) {
      const o = resolved.outputs[mIndex];
      if (!o || (o.kind === "plain" && o.leaf < 0)) continue;
      if (o.kind === "calc" && o.analytic) {
        add(
          "filter_field",
          `"${o.label}" compares rows of the result, so it can't be filtered on`,
          f.field,
        );
        continue;
      }
      kind = outputKind(mIndex).kind;
    } else if (lookupMeasure(f.field) || f.field.includes("~")) {
      add(
        "filter_field",
        `Measure "${labelOf(f.field)}" must be in the query to filter on it`,
        f.field,
      );
      continue;
    } else {
      add("unknown_field", `No field "${f.field}" in this model`, f.field);
      continue;
    }
    const label = d?.label ?? labelOf(f.field);
    if (isMasked(f.field)) resolved.maskedFilter ??= label;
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
    if (f.ignoreCase && !CASE_OPS.includes(f.op)) {
      add(
        "filter_op",
        `Ignoring case only works with "contains" and "starts_with", not "${f.op}" on "${label}"`,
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
      if (!parseQueryPeriod(f.values[0])) {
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
    else resolved.measureFilters.push({ index: mIndex, ...outputKind(mIndex), filter: f });
  }
  // After filters, so calculations used only to filter count too.
  // Columns read row by row inside calculations, so a dropped column is a problem, not a
  // DuckDB error.
  const missing = new Set<string>();
  const walk = (e: Expr, owner: string) => {
    switch (e.t) {
      case "dim":
      case "rowcol": {
        const item = e.t === "dim" ? dimById.get(e.id) : measureById.get(e.measure);
        const column = item?.column;
        if (item && column && !columnType(catalogs, item.table, column) && !missing.has(item.id)) {
          missing.add(item.id);
          add(
            "missing_column",
            `Column ${column} of "${item.label}", used by "${labelOf(owner)}", no longer exists`,
            owner,
          );
        }
        return;
      }
      case "neg":
      case "not":
        return walk(e.arg, owner);
      case "bin":
        walk(e.left, owner);
        return walk(e.right, owner);
      case "fn":
        for (const x of e.args) walk(x, owner);
        return;
      case "analytic":
        return walk(e.arg, owner);
      default:
        return;
    }
  };
  for (const [id, a] of usedCalcs) {
    walk(a.expr, id);
    for (const leaf of a.leaves.values()) if (leaf.kind === "aggregate") walk(leaf.of, id);
  }
  const ops = [...usedCalcs.values()].reduce((n, a) => n + a.ops, 0);
  if (ops > CALC_LIMITS.queryOps)
    add(
      "too_large",
      `This query's calculations are too large: over ${CALC_LIMITS.queryOps} operations`,
    );

  const folded = new Set<string>();
  for (const f of spec.folds ?? []) {
    const label = labelOf(f.field);
    if (folded.has(f.field)) add("duplicate_field", `"${label}" is folded twice`, f.field);
    else if (f.field === spec.partition)
      add(
        "fold_field",
        `"${label}" splits the result into sections, so it can't be folded`,
        f.field,
      );
    else if (!spec.dimensions.includes(f.field))
      add(
        "fold_field",
        `Only a dimension of the query can be folded; "${label}" isn't one`,
        f.field,
      );
    folded.add(f.field);
  }
  if (spec.folds && spec.limitSet)
    add(
      "fold_limit",
      "A query that folds values into Other can't also set a limit",
      spec.folds[0]?.field,
    );
  if (spec.folds && spec.detail)
    add("not_in_detail", "Detail rows can't be folded into Other", spec.folds[0]?.field);

  const sorted = new Set<string>();
  for (const s of spec.sort) {
    if (!seen.has(s.field))
      add("sort_field", `Sort field "${s.field}" is not in the query`, s.field);
    if (sorted.has(s.field)) add("duplicate_field", `"${s.field}" is sorted twice`, s.field);
    sorted.add(s.field);
  }
  return { resolved, problems };
}
