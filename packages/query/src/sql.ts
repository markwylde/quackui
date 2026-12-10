/** Render a plan to DuckDB SQL. Identifiers are quoted; every value is a parameter. */
import { isIntegerType, kindOfType } from "@quackui/catalog/validate";
import { type Expr, MAX_DATE_ADD } from "@quackui/formula";
import {
  columnKey,
  type Dimension,
  type FilterValue,
  isNumberText,
  MASK,
  refKey,
  type ValueFormat,
} from "@quackui/shared";
import { type AggregateCandidate, baseMeasureId } from "./aggregates.ts";
import { exactFilterSql } from "./exact.ts";
import type { Pass, Plan } from "./plan.ts";
import {
  columnType,
  type Kind,
  measureKind,
  type NormalisedSpec,
  type Output,
  type QDim,
  type QMeasure,
} from "./spec.ts";

export const ident = (s: string) => `"${s.replaceAll('"', '""')}"`;

export type CompiledColumn = {
  id: string;
  label: string;
  role: "dimension" | "measure";
  kind: Kind;
  masked?: true;
  /** The model default format it inherits (add-number-formats). */
  format?: ValueFormat;
};

export type Compiled = {
  sql: string;
  params: FilterValue[];
  /** `params` as shown to the caller: values of row rules on columns withheld from them aren't. */
  shownParams: FilterValue[];
  /** `sql` as shown to the caller: without row rules on columns withheld from them. */
  shownSql: string;
  columns: CompiledColumn[];
  /** The most rows to return; the query reads one more to tell whether it was cut. */
  limit: number;
  /**
   * Partitioned queries: the partition's column, and whether the rows end with an extra column
   * saying that the row's partition was cut by the per-partition limit.
   */
  partition?: { column: number; cutColumn: boolean };
  /**
   * Folded queries: one trailing column per fold, after the result's columns, holding how many
   * values the row's "Other" combines, or empty when the row isn't "Other" for that field.
   */
  folds?: { field: string }[];
  /** Ids of the aggregates the SQL reads, attached as `_agg0`, `_agg1`, ... in this order. */
  aggregates: string[];
};

const isTimestamp = (type: string | null) => !!type && /^(TIMESTAMP|DATETIME)/i.test(type.trim());

export class Params {
  values: FilterValue[] = [];
  private index = new Map<string, number>();
  private secret = new Set<number>();
  private withholding = false;
  /** Values added by `fn` are never shown, nor shared with ones that are. */
  withheld<T>(fn: () => T): T {
    this.withholding = true;
    try {
      return fn();
    } finally {
      this.withholding = false;
    }
  }
  /** Predicates that name a withheld column; their parameters are theirs alone. */
  readonly redacted = new Set<string>();
  shownSql(sql: string): string {
    let out = sql;
    for (const r of this.redacted) out = out.replaceAll(r, "TRUE /* row security */");
    return out;
  }
  get shown(): FilterValue[] {
    return this.values.map((v, i) => (this.secret.has(i + 1) ? MASK : v));
  }
  add(v: FilterValue): string {
    const key = JSON.stringify([this.withholding, v]);
    let i = this.index.get(key);
    if (i === undefined) {
      this.values.push(v);
      i = this.values.length;
      this.index.set(key, i);
      if (this.withholding) this.secret.add(i);
    }
    return `$${i}`;
  }
}

/**
 * SQL for one filter on an expression of the given kind; `dateCast` compares calendar days. `type`
 * is its DuckDB type, for exact numbers; null when unknown or floating point.
 */
function filterSql(
  expr: string,
  kind: Kind,
  dateCast: boolean,
  type: string | null,
  f: NormalisedSpec["filters"][number],
  p: Params,
): string {
  if (kind === "number" && f.values.some(isNumberText))
    return exactFilterSql(expr, type, f.op, f.values, (v) => p.add(v));
  const x = dateCast ? `CAST(${expr} AS DATE)` : expr;
  const v = (value: FilterValue) =>
    kind === "date" ? `CAST(${p.add(value)} AS DATE)` : p.add(value);
  const [a, b] = f.values as [FilterValue, FilterValue];
  switch (f.op) {
    case "eq":
      return `${x} = ${v(a)}`;
    case "ne":
      return `${x} IS DISTINCT FROM ${v(a)}`;
    case "in":
      return `${x} IN (${f.values.map(v).join(", ")})`;
    case "not_in":
      return `(${x} IS NULL OR ${x} NOT IN (${f.values.map(v).join(", ")}))`;
    case "lt":
      return `${x} < ${v(a)}`;
    case "lte":
      return `${x} <= ${v(a)}`;
    case "gt":
      return `${x} > ${v(a)}`;
    case "gte":
      return `${x} >= ${v(a)}`;
    case "between":
      return `${x} BETWEEN ${v(a)} AND ${v(b)}`;
    case "contains":
      return f.ignoreCase ? `strpos(lower(${x}), lower(${v(a)})) > 0` : `strpos(${x}, ${v(a)}) > 0`;
    case "starts_with":
      return f.ignoreCase
        ? `starts_with(lower(${x}), lower(${v(a)}))`
        : `starts_with(${x}, ${v(a)})`;
    case "is_null":
      return `${expr} IS NULL`;
    case "not_null":
      return `${expr} IS NOT NULL`;
    case "in_period":
      throw new Error("in_period must be resolved by plan() before rendering");
  }
}

/** Longest SQL one calculation may render to; repeated arguments can't grow past it. */
export const MAX_EXPR_SQL = 200_000;

/** A calculation whose SQL would be too large; `compile` reports it as a problem. */
export class ExprTooLarge extends Error {
  constructor() {
    super("This calculation is too large to run; simplify its formula");
  }
}

/**
 * Renders a formula expression. `leaf` gives the SQL of an expanded reference: a column on a
 * row, or a pass measure in the outer query. Numbers are DOUBLE, division by zero is empty, and
 * every literal is a parameter.
 */
export function exprSql(
  e: Expr,
  p: Params,
  leaf: (e: Extract<Expr, { t: "dim" | "rowcol" | "leaf" }>) => string,
  /** An analytic function's SQL, in the layer over the result's rows (analytic-calculations). */
  analytic?: (e: Extract<Expr, { t: "analytic" }>) => string,
): string {
  const go = (x: Expr): string => {
    const sql = node(x);
    // Checked per node, so a nested repeat aborts before it can grow large.
    if (sql.length > MAX_EXPR_SQL) throw new ExprTooLarge();
    return sql;
  };
  /** A date argument; a bare `null` is typed, since DuckDB can't pick an overload for it. */
  const dateArg = (x: Expr): string => (exprKind(x) === "null" ? "CAST(NULL AS DATE)" : go(x));
  const node = (x: Expr): string => {
    switch (x.t) {
      case "lit":
        if (x.value === null) return "NULL";
        if (x.kind === "number") return `CAST(${p.add(x.value as number)} AS DOUBLE)`;
        if (x.kind === "date") return `CAST(${p.add(x.value as string)} AS DATE)`;
        if (x.kind === "boolean") return `CAST(${p.add(x.value as boolean)} AS BOOLEAN)`;
        return `CAST(${p.add(x.value as string)} AS VARCHAR)`;
      case "dim":
      case "rowcol":
      case "leaf":
        return leaf(x);
      case "analytic":
        if (!analytic) throw new Error("An analytic function can't appear here");
        return analytic(x);
      case "neg":
        return `(- ${go(x.arg)})`;
      case "not":
        return `(NOT ${go(x.arg)})`;
      case "bin": {
        const l = go(x.left);
        const r = go(x.right);
        switch (x.op) {
          case "/":
            return `(${l} / nullif(${r}, 0))`;
          case "!=":
            return `(${l} <> ${r})`;
          case "and":
            return `(${l} AND ${r})`;
          case "or":
            return `(${l} OR ${r})`;
          default:
            return `(${l} ${x.op} ${r})`;
        }
      }
      case "fn": {
        // A unit is a checked text literal: it picks a fixed SQL shape and is never rendered.
        if (x.name === "date_trunc") {
          const part = TRUNC_PART[unitOf(x.args[0] as Expr)];
          if (!part) throw new Error("Unknown date_trunc unit");
          return `CAST(date_trunc('${part}', ${dateArg(x.args[1] as Expr)}) AS DATE)`;
        }
        if (x.name === "date_add") {
          const u = unitOf(x.args[2] as Expr);
          const d = dateArg(x.args[0] as Expr);
          const c = go(x.args[1] as Expr);
          const n = `(CASE WHEN ${c} = floor(${c}) AND abs(${c}) <= ${MAX_DATE_ADD} THEN CAST(${c} AS INTEGER) END)`;
          switch (u) {
            case "day":
              return `(${d} + ${n})`;
            case "week":
              return `(${d} + ${n} * 7)`;
            case "month":
              return `CAST(${d} + to_months(${n}) AS DATE)`;
            case "quarter":
              return `CAST(${d} + to_months(${n} * 3) AS DATE)`;
            case "year":
              return `CAST(${d} + to_years(${n}) AS DATE)`;
          }
          throw new Error("Unknown date_add unit");
        }
        const a = x.args.map((arg, i) => (DATE_ARGS.has(x.name) && i < 2 ? dateArg(arg) : go(arg)));
        const [a0, a1, a2] = a as [string, string, string];
        switch (x.name) {
          case "if":
            return `(CASE WHEN ${a0} THEN ${a1} ELSE ${a.length > 2 ? a2 : "NULL"} END)`;
          case "coalesce":
            return `coalesce(${a.join(", ")})`;
          case "nullif":
            return `nullif(${a0}, ${a1})`;
          case "is_null":
            return `(${a0} IS NULL)`;
          case "abs":
          case "floor":
          case "ceil":
            return `${x.name}(${a0})`;
          case "round":
            // Halves round away from zero.
            return a.length > 1
              ? `round(${a0}, CAST(${a1} AS INTEGER))`
              : `CAST(round(${a0}) AS DOUBLE)`;
          case "concat":
            return `concat(${a.map((s, i) => (exprKind(x.args[i] as Expr) === "text" ? s : `CAST(${s} AS VARCHAR)`)).join(", ")})`;
          case "upper":
          case "lower":
          case "trim":
            return `${x.name}(${a0})`;
          case "length":
            return `CAST(length(${a0}) AS DOUBLE)`;
          case "substring": {
            const start = textCount(a1, 1);
            if (a.length < 3) return `substring(${a0}, ${start})`;
            return `substring(${a0}, ${start}, ${textCount(a2, 0)})`;
          }
          case "contains":
            return `contains(${a0}, ${a1})`;
          case "replace":
            // An empty `find` keeps the text; empty values stay empty.
            return `(CASE WHEN ${a1} = '' AND ${a2} IS NOT NULL THEN ${a0} ELSE replace(${a0}, ${a1}, ${a2}) END)`;
          case "left":
          case "right":
            return `${x.name}(${a0}, ${textCount(a1, 0)})`;
          case "year":
          case "quarter":
          case "month":
          case "day":
            return `CAST(${x.name}(${a0}) AS DOUBLE)`;
          case "days_between":
            return `CAST(date_diff('day', ${a0}, ${a1}) AS DOUBLE)`;
          case "weekday":
            return `CAST(isodow(${a0}) AS DOUBLE)`;
          case "iso_week":
            return `CAST(week(${a0}) AS DOUBLE)`;
          case "iso_year":
            return `CAST(isoyear(${a0}) AS DOUBLE)`;
        }
        throw new Error(`Unknown function ${x.name}`);
      }
    }
  };
  return go(e);
}

/**
 * A whole-number text position or count at least `min`, else empty. Huge counts are clamped
 * before the cast, so they mean "the rest of the text" instead of overflowing.
 */
const textCount = (sql: string, min: number) =>
  `(CASE WHEN ${sql} >= ${min} AND ${sql} = floor(${sql}) THEN CAST(least(${sql}, 2147483647) AS BIGINT) END)`;

/** Functions whose arguments are all dates. */
const DATE_ARGS = new Set([
  "year",
  "quarter",
  "month",
  "day",
  "days_between",
  "weekday",
  "iso_week",
  "iso_year",
]);

/** The unit of `date_trunc`/`date_add`: the checker only lets text literals through. */
const unitOf = (e: Expr): string => (e.t === "lit" && typeof e.value === "string" ? e.value : "");
const TRUNC_PART: Record<string, string> = {
  week: "week",
  month: "month",
  quarter: "quarter",
  year: "year",
};

/** The value kind of an expression node, as far as rendering needs it. */
function exprKind(e: Expr): Kind | "null" {
  switch (e.t) {
    case "lit":
      return e.kind;
    case "dim":
    case "rowcol":
    case "leaf":
      return e.kind;
    case "neg":
    case "analytic":
      return "number";
    case "not":
      return "boolean";
    case "bin":
      return ["+", "-", "*", "/"].includes(e.op) ? "number" : "boolean";
    case "fn":
      return FN_KIND[e.name] ?? exprKind(e.args[e.name === "if" ? 1 : 0] as Expr);
  }
}
const FN_KIND: Record<string, Kind> = {
  is_null: "boolean",
  contains: "boolean",
  concat: "text",
  upper: "text",
  lower: "text",
  trim: "text",
  substring: "text",
  replace: "text",
  left: "text",
  right: "text",
  abs: "number",
  round: "number",
  floor: "number",
  ceil: "number",
  length: "number",
  year: "number",
  quarter: "number",
  month: "number",
  day: "number",
  days_between: "number",
  weekday: "number",
  iso_week: "number",
  iso_year: "number",
  date_trunc: "date",
  date_add: "date",
};

/** A calculation's result: non-finite numbers become empty. */
const finite = (sql: string, kind: Kind) =>
  kind === "number" ? `(CASE WHEN isfinite(${sql}) THEN ${sql} END)` : sql;

/** A value of a kind as formulas see it: numbers DOUBLE, dates DATE. */
const asKind = (sql: string, kind: Kind) =>
  kind === "number"
    ? `CAST(${sql} AS DOUBLE)`
    : kind === "date"
      ? `CAST(${sql} AS DATE)`
      : kind === "text"
        ? `CAST(${sql} AS VARCHAR)`
        : sql;

const SQL_TYPE: Record<Kind, string> = {
  text: "VARCHAR",
  number: "DOUBLE",
  date: "DATE",
  boolean: "BOOLEAN",
};
/** Stands for a value the caller may not see. */
const maskedSql = (kind: Kind) => `CAST(NULL AS ${SQL_TYPE[kind]})`;

/** The kind of a measure's value on one row (detail rows). */
const rowKind = (m: QMeasure, catalogs: Plan["catalogs"]): Kind => {
  if (m.exprKind) return m.exprKind;
  const type = m.column ? columnType(catalogs, m.table, m.column) : null;
  return (type && kindOfType(type)) || "number";
};

/** The kind of a pass measure's values. */
const passKind = (m: QMeasure, catalogs: Plan["catalogs"]): Kind =>
  m.exprKind
    ? m.aggregation === "min" || m.aggregation === "max"
      ? m.exprKind
      : "number"
    : measureKind(m, catalogs);

function aggregate(m: QMeasure, arg: string): string {
  switch (m.aggregation) {
    case "count":
      return m.column === null ? "count(*)" : `count(${arg})`;
    case "count_distinct":
      return `count(DISTINCT ${arg})`;
    default:
      return `${m.aggregation}(${arg})`;
  }
}

/**
 * How a pass folds (design D2): each folded dimension is kept only when its value (with the
 * partition's) is in `top<k>`, otherwise empty, with `o<k>` saying it stands for "Other". With
 * measure filters, only base rows of the unfolded result's groups count.
 */
type PassFold = { dims: Map<number, number>; partition: number | null; semiJoin: boolean };

/**
 * The aggregate a pass reads, if any: never in a folded re-render of a distinct count, whose
 * "Other" rows merge aggregate groups (pre-aggregated-tables D5).
 */
function passAggregate(pass: Pass, fold?: PassFold): AggregateCandidate | undefined {
  if (!pass.aggregate) return undefined;
  if (fold && pass.measures.some(({ measure }) => measure.aggregation === "count_distinct"))
    return undefined;
  return pass.aggregate;
}

/** SQL type a rolled-up sum is computed in: exact for integers and decimals (D2). */
function exactSumType(type: string): string | null {
  if (isIntegerType(type)) return "DECIMAL(38,0)";
  const dec = /^DECIMAL\(\s*\d+\s*,\s*(\d+)\s*\)$/i.exec(type.trim());
  return dec ? `DECIMAL(38,${dec[1]})` : null;
}

/** A pass measure rolled up from an aggregate's parts, with an optional FILTER clause (D5). */
function rollup(plan: Plan, agg: AggregateCandidate, measure: QMeasure, filter = ""): string {
  const base = baseMeasureId(
    measure,
    plan.resolved.lookup.measures,
    plan.resolved.dimensionMeasureIds,
  ) as string;
  const parts = agg.layout.measures[base]?.parts ?? {};
  const part = (k: keyof typeof parts) => ident(parts[k] as string);
  const typeOf = (k: keyof typeof parts) => agg.layout.types[parts[k] as string] ?? "DOUBLE";
  switch (measure.aggregation) {
    case "sum": {
      const t = typeOf("s");
      const exact = exactSumType(t);
      return exact
        ? `CAST(sum(CAST(${part("s")} AS ${exact}))${filter} AS ${t})`
        : `CAST(sum(${part("s")})${filter} AS ${t})`;
    }
    case "count":
      return `CAST(coalesce(sum(${part("n")})${filter}, 0) AS BIGINT)`;
    case "avg":
      return `CAST(sum(${part("s")})${filter} AS DOUBLE) / nullif(sum(${part("n")})${filter}, 0)`;
    case "min":
      return `min(${part("x")})${filter}`;
    case "max":
      return `max(${part("y")})${filter}`;
    case "count_distinct":
      return `any_value(${part("d")})${filter}`;
  }
}

function renderPass(
  plan: Plan,
  pass: Pass,
  p: Params,
  fold?: PassFold,
  /** Aggregate ids read so far, in alias order (`_agg<k>`). */
  used: string[] = [],
): string {
  const agg = passAggregate(pass, fold);
  let aggAlias = "";
  if (agg) {
    let k = used.indexOf(agg.id);
    if (k < 0) k = used.push(agg.id) - 1;
    aggAlias = `_agg${k}`;
  }
  const grainCol = (r: Dimension["table"], c: string) => {
    const key = refKey(r);
    const g = agg?.layout.grain.find((x) => refKey(x.table) === key && x.column === c);
    if (!g) throw new Error(`${key}.${c} isn't in the aggregate's grain`);
    return `t0.${ident(g.name)}`;
  };
  const alias = new Map(pass.tableKeys.map((k, i) => [k, `t${i}`]));
  const table = (r: { alias: string; schema: string; table: string }) =>
    `${ident(r.alias)}.${ident(r.schema)}.${ident(r.table)}`;
  const col = (r: Dimension["table"], c: string) =>
    agg ? grainCol(r, c) : `${alias.get(refKey(r))}.${ident(c)}`;
  const physical = (d: Dimension) => {
    const raw = col(d.table, d.column);
    const type = columnType(plan.catalogs, d.table, d.column);
    return d.kind === "text" && kindOfType(type ?? "") !== "text" ? `CAST(${raw} AS VARCHAR)` : raw;
  };
  /** A row-level formula over this pass's tables. */
  const rowExpr = (e: Expr, kind: Kind) =>
    finite(
      exprSql(e, p, (x) => {
        if (x.t === "dim") {
          const d = plan.resolved.lookup.dims.get(x.id) as Dimension;
          return asKind(physical(d), x.kind);
        }
        if (x.t === "rowcol") {
          const m = plan.resolved.lookup.measures.get(x.measure);
          if (!m?.column) throw new Error(`row() of ${x.measure} has no column`);
          return asKind(col(m.table, m.column), x.kind);
        }
        throw new Error("An aggregate leaf can't appear in a row expression");
      }),
      kind,
    );
  const dimExpr = (d: QDim) =>
    d.masked ? maskedSql(d.kind) : d.expr ? rowExpr(d.expr, d.kind) : physical(d);
  const from = [agg ? `FROM ${ident(aggAlias)}.main.agg t0` : `FROM ${table(pass.root)} t0`];
  for (const j of agg ? [] : pass.joins) {
    const on = j.from.columns
      .map((c, i) => `${col(j.from.table, c)} = ${col(j.to.table, j.to.columns[i] as string)}`)
      .join(" AND ");
    from.push(`LEFT JOIN ${table(j.to.table)} ${alias.get(refKey(j.to.table))} ON ${on}`);
  }
  const dimFilter = (dim: QDim, filter: NormalisedSpec["filters"][number]) =>
    filterSql(
      dimExpr(dim),
      dim.kind,
      !dim.expr &&
        dim.kind === "date" &&
        isTimestamp(columnType(plan.catalogs, dim.table, dim.column)),
      dim.expr ? null : columnType(plan.catalogs, dim.table, dim.column),
      filter,
      p,
    );
  const where = plan.resolved.dimFilters.map(({ dim, filter }) => dimFilter(dim, filter));
  if (fold) {
    const part = fold.partition === null ? null : plan.resolved.dims[fold.partition];
    for (const [i, k] of fold.dims) {
      const on = [`tk${k}.v IS NOT DISTINCT FROM ${dimExpr(plan.resolved.dims[i] as QDim)}`];
      if (part) on.push(`tk${k}.pt IS NOT DISTINCT FROM ${dimExpr(part)}`);
      from.push(`LEFT JOIN top${k} tk${k} ON ${on.join(" AND ")}`);
    }
    if (fold.semiJoin)
      where.push(
        `EXISTS (SELECT 1 FROM fullrows fr WHERE ${plan.resolved.dims
          .map((d, i) => `fr.c${i} IS NOT DISTINCT FROM ${dimExpr(d)}`)
          .join(" AND ")})`,
      );
  }
  // The row filter: one predicate per pass, before aggregation and latest-date choice (D4).
  if (plan.row.kind === "none") where.push("FALSE");
  else if (plan.row.kind === "anyOf") {
    const rules = plan.row.rules.map((rule) => {
      const conds = rule.map(({ dim, values }) => {
        const predicate = () => dimFilter(dim, { field: dim.id, op: "in", values });
        if (!plan.withheld.has(columnKey(dim.table, dim.column))) return predicate();
        const secret = p.withheld(predicate);
        p.redacted.add(secret);
        return secret;
      });
      return conds.length === 1 ? (conds[0] as string) : `(${conds.join(" AND ")})`;
    });
    where.push(rules.length === 1 ? (rules[0] as string) : `(${rules.join(" OR ")})`);
  }
  const whereSql = where.length ? `\n  WHERE ${where.join("\n    AND ")}` : "";
  const dims = plan.resolved.dims.map((d, i) => {
    const k = fold?.dims.get(i);
    return k === undefined
      ? `${dimExpr(d)} AS d${i}`
      : `CASE WHEN tk${k}.kept THEN ${dimExpr(d)} END AS d${i}`;
  });
  const flagNames = fold ? [...fold.dims.values()].map((k) => `o${k}`) : [];
  if (fold) for (const k of fold.dims.values()) dims.push(`(tk${k}.kept IS NULL) AS o${k}`);
  const groupBy = dims.length ? `\n  GROUP BY ${dims.map((_, i) => i + 1).join(", ")}` : "";

  if (plan.dimensionsOnly)
    return `SELECT ${dims.join(", ")}\n  ${from.join("\n  ")}${whereSql}${groupBy}`;

  if (plan.detail) {
    // One row per row of the root table: no grouping, measures as row values (drill-through D1).
    const values = pass.measures.map(({ index, measure }) => {
      const kind = rowKind(measure, plan.catalogs);
      if (measure.masked) return `${maskedSql(kind)} AS m${index}`;
      return `${measure.expr ? rowExpr(measure.expr, kind) : col(measure.table, measure.column as string)} AS m${index}`;
    });
    const cols = [...dims, ...values];
    if (!pass.latestOver) return `SELECT ${cols.join(", ")}\n  ${from.join("\n  ")}${whereSql}`;
    // Only the rows at the latest date, as a semi-additive aggregate reads them.
    const names = [
      ...plan.resolved.dims.map((_, i) => `d${i}`),
      ...pass.measures.map(({ index }) => `m${index}`),
    ];
    const over = col(pass.latestOver.table, pass.latestOver.column);
    const inner = `SELECT ${[...cols, `${over} AS o`].join(", ")}\n    ${from.join("\n    ")}${whereSql.replaceAll("\n", "\n  ")}`;
    return `SELECT ${names.join(", ")}\n  FROM (SELECT *, max(o) OVER () AS lo FROM (\n    ${inner}\n  ) s) w\n  WHERE o IS NOT NULL AND o = lo`;
  }

  const argOf = (measure: QMeasure) =>
    measure.expr
      ? rowExpr(measure.expr, measure.exprKind as Kind)
      : measure.column
        ? col(measure.table, measure.column)
        : "*";
  if (!pass.latestOver) {
    const aggs = pass.measures.map(
      ({ index, measure }) =>
        `${measure.masked ? `max(${maskedSql(passKind(measure, plan.catalogs))})` : agg ? rollup(plan, agg, measure) : aggregate(measure, argOf(measure))} AS m${index}`,
    );
    return `SELECT ${[...dims, ...aggs].join(", ")}\n  ${from.join("\n  ")}${whereSql}${groupBy}`;
  }

  // Latest period: keep rows at the latest known `over` value within each group.
  const partition = [...plan.resolved.dims.map((_, i) => `d${i}`), ...flagNames].join(", ");
  const args = agg
    ? []
    : pass.measures
        .filter(({ measure }) => measure.column || measure.expr)
        .map(({ index, measure }) => `${argOf(measure)} AS a${index}`);
  if (agg) {
    // Aggregate parts keep their own names; the latest date is chosen among aggregate rows.
    const names = new Set<string>();
    for (const { measure } of pass.measures) {
      if (measure.masked) continue;
      const base = baseMeasureId(
        measure,
        plan.resolved.lookup.measures,
        plan.resolved.dimensionMeasureIds,
      ) as string;
      for (const n of Object.values(agg.layout.measures[base]?.parts ?? {})) names.add(n as string);
    }
    for (const n of names) args.push(`t0.${ident(n)} AS ${ident(n)}`);
  }
  const over = col(pass.latestOver.table, pass.latestOver.column);
  const inner = [
    `SELECT ${[...dims, ...args, `${over} AS o`].join(", ")}`,
    `  ${from.join("\n  ")}${whereSql}`,
  ].join("\n");
  const keep = "o IS NOT NULL AND o = lo";
  const outerDims = [...plan.resolved.dims.map((_, i) => `d${i}`), ...flagNames];
  const aggs = pass.measures.map(({ index, measure }) => {
    if (agg) {
      const value = measure.masked
        ? `max(${maskedSql(passKind(measure, plan.catalogs))})`
        : rollup(plan, agg, measure, ` FILTER (WHERE ${keep})`);
      return `CASE WHEN count(*) FILTER (WHERE ${keep}) > 0 THEN ${value} END AS m${index}`;
    }
    const value = aggregate(measure, measure.column || measure.expr ? `a${index}` : "*");
    return `CASE WHEN count(*) FILTER (WHERE ${keep}) > 0 THEN ${value} FILTER (WHERE ${keep}) END AS m${index}`;
  });
  const windowed = `SELECT *, max(o) OVER (${partition ? `PARTITION BY ${partition}` : ""}) AS lo FROM (\n  ${inner.replaceAll("\n", "\n  ")}\n  ) s`;
  return `SELECT ${[...outerDims, ...aggs].join(", ")}\n  FROM (${windowed}) w${outerDims.length ? `\n  GROUP BY ${outerDims.join(", ")}` : ""}`;
}

/** The rows of a plan's passes, joined, filtered and with analytic outputs, before order. */
type Assembly = {
  rows: string[];
  /** ORDER BY terms of the requested order and tie-breakers, without the partition. */
  order: string[];
  outputCount: number;
  partCol: string | null;
  fieldIndex: Map<string, number>;
};

/**
 * Assembles the rows from passes `<prefix>0..`. Folded passes (`flags` = their `o<k>` columns)
 * also group by the flags, carry them as columns, and skip measure filters (applied before
 * folding, D2).
 */
function assemble(
  plan: Plan,
  p: Params,
  ctes: string[],
  prefix: "p" | "f",
  flags: string[],
): Assembly {
  const { dims, measures } = plan.resolved;
  const folded = flags.length > 0;
  const passOf = new Map<number, number>();
  plan.passes.forEach((pass, i) => {
    for (const { index } of pass.measures) passOf.set(index, i);
  });

  const dimCols: string[] = [];
  const flagCols: string[] = [];
  let body: string;
  if (plan.passes.length === 1) {
    dimCols.push(...dims.map((_, i) => `${prefix}0.d${i}`));
    flagCols.push(...flags.map((o) => `${prefix}0.${o}`));
    body = `FROM ${prefix}0`;
  } else if (dims.length === 0) {
    body = `FROM ${plan.passes.map((_, i) => `${prefix}${i}`).join(" CROSS JOIN ")}`;
  } else {
    const key = folded ? "fk" : "k";
    const keyCols = [...dims.map((_, i) => `d${i}`), ...flags].join(", ");
    ctes.push(
      `${key} AS (\n  ${plan.passes.map((_, i) => `SELECT ${keyCols} FROM ${prefix}${i}`).join("\n  UNION\n  ")}\n)`,
    );
    dimCols.push(...dims.map((_, i) => `${key}.d${i}`));
    flagCols.push(...flags.map((o) => `${key}.${o}`));
    body = [
      `FROM ${key}`,
      ...plan.passes.map(
        (_, i) =>
          `LEFT JOIN ${prefix}${i} ON ${[
            ...dims.map((__, j) => `${key}.d${j} IS NOT DISTINCT FROM ${prefix}${i}.d${j}`),
            ...flags.map((o) => `${key}.${o} = ${prefix}${i}.${o}`),
          ].join(" AND ")}`,
      ),
    ].join("\n  ");
  }
  // With the partition as the only dimension, each value stands for an ungrouped query, whose
  // counts are 0 (not empty) for a fact table without rows.
  const partitionOnly = plan.spec.partitionAdded && dims.length === 1 && plan.passes.length > 1;
  const passCol = (k: number) => {
    const at = passOf.get(k) as number;
    const sql = `${prefix}${at}.m${k}`;
    const { aggregation: agg, masked } = measures[k] as QMeasure;
    return partitionOnly &&
      !masked &&
      !plan.passes[at]?.latestOver &&
      (agg === "count" || agg === "count_distinct")
      ? `coalesce(${sql}, 0)`
      : sql;
  };
  const { partition } = plan.spec;
  const fieldIndex = new Map<string, number>([
    ...plan.spec.dimensions.map((id, i) => [id, i] as const),
    ...plan.spec.measures.map((id, k) => [id, dims.length + k] as const),
  ]);
  const partCol = partition === undefined ? null : `c${fieldIndex.get(partition)}`;
  const foldCols = folded ? (plan.spec.folds ?? []).map((f) => `c${fieldIndex.get(f.field)}`) : [];
  // Analytic outputs are computed over the filtered rows (analytic-calculations D4): the rows
  // carry helper columns `h<n>` for the values they need, and an outer layer adds windows.
  // Folded rows: "Other" is a value of its own, apart from the empty value (D2).
  const helpers: string[] = [];
  const helper = (sql: string) => {
    helpers.push(`${sql} AS h${helpers.length}`);
    return `h${helpers.length - 1}`;
  };
  const analyticSql = (x: Extract<Expr, { t: "analytic" }>, h: string): string => {
    const NONE = "CAST(NULL AS DOUBLE)";
    const dimCol = (id: string | null) => {
      const i = id === null ? -1 : plan.spec.dimensions.indexOf(id);
      return i < 0 ? null : `c${i}`;
    };
    if (x.fn === "rank" || x.fn === "percent_of_total") {
      const parts = partCol === null ? [] : [partCol];
      if (x.dim !== null) {
        const c = dimCol(x.dim);
        if (c === null) return NONE;
        if (!parts.includes(c)) parts.push(c);
      }
      // A folded dimension's "Other" is apart from its empty value.
      flags.forEach((o, k) => {
        if (parts.includes(foldCols[k] as string)) parts.push(o);
      });
      if (x.fn === "rank")
        return `(CASE WHEN ${h} IS NOT NULL THEN CAST(rank() OVER (PARTITION BY ${[...parts, `${h} IS NULL`].join(", ")} ORDER BY ${h} DESC) AS DOUBLE) END)`;
      return `(${h} / nullif(sum(${h}) OVER (${parts.length ? `PARTITION BY ${parts.join(", ")}` : ""}), 0))`;
    }
    const along = dimCol(x.dim);
    if (along === null) return NONE;
    // The section stays a partition even as the along dimension: each section is its own result.
    const others = [
      ...plan.spec.dimensions.map((_, i) => `c${i}`).filter((c) => c !== along || c === partCol),
      ...flags,
    ];
    // Numbers as DOUBLE: a RANGE offset overflows on unsigned integer types.
    const key = x.dimKind === "number" ? `CAST(${along} AS DOUBLE)` : along;
    const over = `${others.length ? `PARTITION BY ${others.join(", ")} ` : ""}ORDER BY ${key} ASC NULLS LAST`;
    const step = x.dimKind === "number" ? "1" : "INTERVAL 1 YEAR";
    const win =
      x.fn === "running_total"
        ? `sum(${h}) OVER (${over} ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)`
        : x.fn === "previous"
          ? `lag(${h}) OVER (${over})`
          : `max(${h}) OVER (${over} RANGE BETWEEN ${step} PRECEDING AND ${step} PRECEDING)`;
    // Empty along values are peers in a frame: they neither get nor give a value.
    return `(CASE WHEN ${along} IS NOT NULL THEN ${win} END)`;
  };
  const leafOf = (o: Extract<Output, { kind: "calc" }>) => (x: Expr) => {
    if (x.t !== "leaf") throw new Error("A row reference can't appear in a measure expression");
    return asKind(passCol(o.leaves.get(x.key) as number), x.kind);
  };
  /** Per output: its SQL in the rows, or null when the analytic layer computes it. */
  const outputSql = plan.resolved.outputs.map((o) => {
    if (o.kind === "plain") return passCol(o.leaf);
    if (o.masked) return maskedSql(o.calcKind);
    if (o.analytic) return null;
    return finite(exprSql(o.expr, p, leafOf(o)), o.calcKind);
  });
  const analyticOut = plan.resolved.outputs.map((o) => {
    if (o.kind !== "calc" || o.masked || !o.analytic) return null;
    const sql = exprSql(
      o.expr,
      p,
      (x) => helper(leafOf(o)(x)),
      (x) => analyticSql(x, helper(finite(exprSql(x.arg, p, leafOf(o)), "number"))),
    );
    return finite(sql, o.calcKind);
  });
  const select = [
    ...dimCols.map((c, i) => `${c} AS c${i}`),
    ...outputSql.flatMap((sql, k) => (sql === null ? [] : [`${sql} AS c${dims.length + k}`])),
    ...flagCols.map((c, i) => `${c} AS ${flags[i]}`),
    ...helpers,
  ];
  const outputCount = dims.length + outputSql.length;

  const where = folded
    ? []
    : plan.resolved.measureFilters.map(({ index, kind, timestamp, type, filter }) =>
        filterSql(`c${dims.length + index}`, kind, timestamp, type, filter, p),
      );
  // No applicable rule: an ungrouped aggregate would still return one row (D3).
  if (plan.row.kind === "none") where.unshift("FALSE");
  const sort = plan.spec.sort.filter((s) => s.field !== partition);
  const order = sort.map((s) => `c${fieldIndex.get(s.field)} ${s.dir.toUpperCase()} NULLS LAST`);
  const sorted = new Set(sort.map((s) => s.field));
  if (partition !== undefined) sorted.add(partition);
  plan.spec.dimensions.forEach((id, i) => {
    if (!sorted.has(id)) order.push(`c${i} ASC NULLS LAST`);
  });
  // Detail rows aren't unique by their dimensions: every column breaks ties, so a cut is stable.
  if (plan.detail)
    plan.spec.measures.forEach((id, k) => {
      if (!sorted.has(id)) order.push(`c${dims.length + k} ASC NULLS LAST`);
    });

  let rows = [
    `SELECT * FROM (\n  SELECT ${select.join(", ")}\n  ${body}\n) r`,
    where.length ? `WHERE ${where.join("\n  AND ")}` : "",
  ].filter(Boolean);
  if (helpers.length) {
    // After measure filters, before the limit; outputs listed so helpers never reach the result.
    const outer = Array.from({ length: outputCount }, (_, i) => {
      const sql = i < dims.length ? null : analyticOut[i - dims.length];
      return sql ? `${sql} AS c${i}` : `c${i}`;
    });
    rows = [
      `SELECT ${[...outer, ...flags].join(", ")} FROM (`,
      ...rows.map((r) => `  ${r.replaceAll("\n", "\n  ")}`),
      ") a",
    ];
  }
  return { rows, order, outputCount, partCol, fieldIndex };
}

const indent = (lines: string[], by: string) =>
  lines.map((r) => `${by}${r.replaceAll("\n", `\n${by}`)}`);

/** Compile a plan to one SQL statement returning columns c0.. in the requested order. */
export function render(plan: Plan): Compiled {
  const p = new Params();
  const { dims, measures } = plan.resolved;
  const used: string[] = [];
  const ctes = plan.passes.map(
    (pass, i) => `p${i} AS (\n  ${renderPass(plan, pass, p, undefined, used)}\n)`,
  );
  const { rows, order, outputCount, partCol, fieldIndex } = assemble(plan, p, ctes, "p", []);
  const { partition, partitionLimit } = plan.spec;
  const folds = plan.spec.folds ?? [];

  let from = rows;
  if (folds.length) {
    // Folding (D2): the unfolded rows rank each folded dimension's values, then the passes run
    // again with the values past the first N combined.
    ctes.push(
      [
        "fullrows AS (",
        `  SELECT *, row_number() OVER (${order.length ? `ORDER BY ${order.join(", ")}` : ""}) AS rn FROM (`,
        ...indent(rows, "    "),
        "  ) z",
        ")",
      ].join("\n"),
    );
    folds.forEach((f, k) => {
      const c = `c${fieldIndex.get(f.field)}`;
      const pt = partCol === null ? [] : [`${partCol} AS pt`];
      ctes.push(
        `ranked${k} AS (\n  SELECT ${[`${c} AS v`, ...pt].join(", ")}, row_number() OVER (${partCol === null ? "" : `PARTITION BY ${partCol} `}ORDER BY min(rn)) AS r\n  FROM fullrows GROUP BY ${[c, ...(partCol === null ? [] : [partCol])].join(", ")}\n)`,
        `top${k} AS (\n  SELECT ${["v", ...(partCol === null ? [] : ["pt"])].join(", ")}, TRUE AS kept FROM ranked${k} WHERE r <= ${f.count}\n)`,
        `left${k} AS (\n  SELECT ${partCol === null ? "" : "pt, "}count(*) AS n FROM ranked${k} WHERE r > ${f.count}${partCol === null ? "" : " GROUP BY pt"}\n)`,
      );
    });
    const fold: PassFold = {
      dims: new Map(folds.map((f, k) => [fieldIndex.get(f.field) as number, k])),
      partition: partition === undefined ? null : (fieldIndex.get(partition) as number),
      semiJoin: plan.resolved.measureFilters.length > 0,
    };
    plan.passes.forEach((pass, i) => {
      ctes.push(`f${i} AS (\n  ${renderPass(plan, pass, p, fold, used)}\n)`);
    });
    const flags = folds.map((_, k) => `o${k}`);
    const folded = assemble(plan, p, ctes, "f", flags);
    // Per fold, the values its "Other" row combines; empty on other rows.
    const counts = folds.map((_, k) => `CASE WHEN a.o${k} THEN coalesce(l${k}.n, 0) END AS x${k}`);
    const joins = folds.map(
      (_, k) =>
        `LEFT JOIN left${k} l${k} ON ${partCol === null ? "TRUE" : `l${k}.pt IS NOT DISTINCT FROM a.${partCol}`}`,
    );
    from = [
      "SELECT * FROM (",
      `  SELECT ${[...Array.from({ length: outputCount }, (_, i) => `a.c${i}`), ...counts].join(", ")} FROM (`,
      ...indent(folded.rows, "    "),
      "  ) a",
      ...joins.map((j) => `  ${j}`),
      ") w",
    ];
    // Named rows first, in the query's order; a folded second dimension never reorders the first.
    order.splice(
      0,
      order.length,
      "x0 IS NOT NULL",
      ...folded.order,
      ...flags.slice(1).map((_, k) => `x${k + 1} IS NOT NULL`),
    );
  } else if (partCol !== null && partitionLimit !== undefined) {
    // The limit applies within each partition, after measure filters. `cut` marks the partitions
    // it shortened, without keeping their extra rows.
    const inPartition = `PARTITION BY ${partCol}${order.length ? ` ORDER BY ${order.join(", ")}` : ""}`;
    from = [
      `SELECT ${Array.from({ length: outputCount }, (_, i) => `c${i}`).join(", ")}, n > ${partitionLimit} AS cut FROM (`,
      `  SELECT *, row_number() OVER (${inPartition}) AS rn, count(*) OVER (PARTITION BY ${partCol}) AS n FROM (`,
      ...indent(rows, "    "),
      "  ) f",
      `) q WHERE rn <= ${partitionLimit}`,
    ];
  }
  if (partCol !== null) order.unshift(`${partCol} ASC NULLS LAST`);

  const sql = [
    `WITH ${ctes.join(",\n")}`,
    ...from,
    order.length ? `ORDER BY ${order.join(", ")}` : "",
    `LIMIT ${plan.spec.limit + 1}`,
  ]
    .filter(Boolean)
    .join("\n");

  const columns: CompiledColumn[] = [
    ...dims.map((d) => ({
      id: d.id,
      label: d.label,
      role: "dimension" as const,
      kind: d.kind,
      ...(d.masked ? { masked: true as const } : {}),
      ...(d.format && !d.calculation ? { format: d.format } : {}),
    })),
    ...plan.resolved.outputs.map((o, k) => {
      const id = plan.spec.measures[k] as string;
      if (o.kind === "calc")
        return {
          id,
          label: o.label,
          role: "measure" as const,
          kind: o.calcKind,
          ...(o.masked ? { masked: true as const } : {}),
        };
      const m = measures[o.leaf] as QMeasure;
      return {
        id,
        label: m.label,
        role: "measure" as const,
        kind: plan.detail ? rowKind(m, plan.catalogs) : passKind(m, plan.catalogs),
        ...(m.masked ? { masked: true as const } : {}),
        ...(m.format && !m.expr ? { format: m.format } : {}),
      };
    }),
  ];
  return {
    sql,
    params: p.values,
    shownParams: p.shown,
    shownSql: p.shownSql(sql),
    columns,
    limit: plan.spec.limit,
    aggregates: used,
    ...(folds.length ? { folds: folds.map((f) => ({ field: f.field })) } : {}),
    ...(partition === undefined
      ? {}
      : {
          partition: {
            column: fieldIndex.get(partition) as number,
            cutColumn: partitionLimit !== undefined,
          },
        }),
  };
}
