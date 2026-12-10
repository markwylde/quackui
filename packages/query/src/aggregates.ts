/**
 * Aggregate tables (pre-aggregated-tables): validation, signature, build SQL, and which passes an
 * aggregate can answer with a result equivalent to reading base rows.
 */
import type { SourceCatalogs } from "@quackui/catalog/validate";
import type { Expr } from "@quackui/formula";
import {
  type AggregateDefinition,
  type AggregateProblem,
  type Aggregation,
  type Dimension,
  type Measure,
  type ModelDefinition,
  refKey,
  type TableRef,
} from "@quackui/shared";
import { joinsFor, joinTree, type Pass, type Plan } from "./plan.ts";
import type { QDim, QMeasure } from "./spec.ts";

/** Bump when the file layout or rollups change: builds of older formats are never used. */
export const AGGREGATE_FORMAT = 1;

/** Parts kept per measure: sum, non-null (or row) count, min, max, distinct count (D3). */
export type AggregatePart = "s" | "n" | "x" | "y" | "d";

export const PARTS_FOR: Record<Aggregation, AggregatePart[]> = {
  sum: ["s"],
  count: ["n"],
  avg: ["s", "n"],
  min: ["x"],
  max: ["y"],
  count_distinct: ["d"],
};

export type AggregateLayout = {
  /** One column per distinct physical column of the grain. */
  grain: { table: TableRef; column: string; name: string }[];
  /** Per kept measure id: its model aggregation and the column of each part. */
  measures: Record<
    string,
    { aggregation: Aggregation; parts: Partial<Record<AggregatePart, string>> }
  >;
  /** DuckDB type of every column, filled in after the build. */
  types: Record<string, string>;
};

/** A fresh, enabled build the planner may use. */
export type AggregateCandidate = {
  id: string;
  rows: number;
  table: TableRef;
  grain: string[];
  layout: AggregateLayout;
};

type Problems = AggregateProblem[];

/**
 * Check an aggregate against the model's current version. `sourceKinds` maps model aliases to
 * their source kind; any table read from a Postgres source is refused.
 */
export function validateAggregate(
  def: ModelDefinition,
  sourceKinds: ReadonlyMap<string, string>,
  agg: AggregateDefinition,
): Problems {
  const problems: Problems = [];
  const tableKey = refKey(agg.table);
  const table = def.tables.find((t) => refKey(t.ref) === tableKey);
  if (!table || table.role !== "fact") {
    problems.push({
      item: tableKey,
      message: table
        ? `"${table.label}" isn't a fact table`
        : `The table ${agg.table.table} isn't in the model`,
    });
    return problems;
  }
  const tree = joinTree(def, agg.table);
  const dims = new Map(def.dimensions.map((d) => [d.id, d]));
  const grainTables = new Set<string>();
  for (const id of agg.grain) {
    const d = dims.get(id);
    if (!d) {
      const calc = def.calculations?.find((c) => c.id === id);
      problems.push({
        item: id,
        message: calc
          ? `"${calc.label}" is a calculation; only model dimensions can be in the grain`
          : `${id} isn't a dimension of the model`,
      });
      continue;
    }
    if (!tree.refs.has(refKey(d.table))) {
      problems.push({
        item: id,
        message: `"${d.label}" can't be reached from ${table.label} through the model's joins`,
      });
      continue;
    }
    grainTables.add(refKey(d.table));
  }
  const measures = new Map(def.measures.map((m) => [m.id, m]));
  const grain = new Set(agg.grain);
  for (const id of agg.measures) {
    const m = measures.get(id);
    if (!m) {
      problems.push({ item: id, message: `${id} isn't a measure of the model` });
      continue;
    }
    if (refKey(m.table) !== tableKey) {
      problems.push({ item: id, message: `"${m.label}" isn't aggregated from ${table.label}` });
      continue;
    }
    if (m.additivity.kind === "semi_additive" && !grain.has(m.additivity.over)) {
      const over = dims.get(m.additivity.over);
      problems.push({
        item: id,
        message: `"${m.label}" is semi-additive over "${over?.label ?? m.additivity.over}", which must be in the grain`,
      });
    }
  }
  const joins = joinsFor(tree, [...grainTables]) ?? [];
  const read = [agg.table, ...joins.map((j) => j.to.table)];
  for (const r of read) {
    if (sourceKinds.get(r.alias) === "postgres") {
      const label = def.tables.find((t) => refKey(t.ref) === refKey(r))?.label ?? r.table;
      problems.push({
        item: refKey(r),
        message: `${label} comes from a Postgres source, whose changes can't be detected`,
      });
    }
  }
  return problems;
}

/** The aliases of the sources an aggregate reads: its table and the tables the grain joins. */
export function aggregateAliases(def: ModelDefinition, agg: AggregateDefinition): string[] {
  const tree = joinTree(def, agg.table);
  const dims = new Map(def.dimensions.map((d) => [d.id, d]));
  const targets = agg.grain
    .map((id) => dims.get(id))
    .filter((d): d is Dimension => !!d)
    .map((d) => refKey(d.table))
    .filter((k) => tree.refs.has(k));
  const joins = joinsFor(tree, targets) ?? [];
  return [...new Set([agg.table.alias, ...joins.map((j) => j.to.table.alias)])].sort();
}

/**
 * The canonical text an aggregate's builds are signed with: the parts of the model it reads.
 * Label edits and unrelated items leave it unchanged (D1). The API hashes it.
 */
export function aggregateSignatureInput(def: ModelDefinition, agg: AggregateDefinition): string {
  const tree = joinTree(def, agg.table);
  const dims = new Map(def.dimensions.map((d) => [d.id, d]));
  const measures = new Map(def.measures.map((m) => [m.id, m]));
  const grain = agg.grain.map((id) => {
    const d = dims.get(id);
    return d ? [id, refKey(d.table), d.column, d.kind] : [id, null];
  });
  const kept = agg.measures.map((id) => {
    const m = measures.get(id);
    return m ? [id, refKey(m.table), m.column, m.aggregation, m.additivity] : [id, null];
  });
  const targets = agg.grain
    .map((id) => dims.get(id))
    .filter((d): d is Dimension => !!d)
    .map((d) => refKey(d.table))
    .filter((k) => tree.refs.has(k));
  const joins = (joinsFor(tree, targets) ?? []).map((j) => [
    refKey(j.from.table),
    j.from.columns,
    refKey(j.to.table),
    j.to.columns,
  ]);
  return JSON.stringify([AGGREGATE_FORMAT, refKey(agg.table), grain, kept, joins]);
}

const quote = (s: string) => `"${s.replaceAll('"', '""')}"`;

/**
 * SQL that builds an aggregate: grain columns `g<j>` (raw physical columns, deduplicated) and
 * part columns per kept measure, grouped over the table's rows joined along the model's joins.
 * Run unrestricted; `limit` bounds the rows so an oversize build fails fast.
 */
export function buildAggregateSql(
  def: ModelDefinition,
  agg: AggregateDefinition,
  limit: number,
): { sql: string; layout: AggregateLayout; factSql: string } {
  const tree = joinTree(def, agg.table);
  const dims = new Map(def.dimensions.map((d) => [d.id, d]));
  const measures = new Map(def.measures.map((m) => [m.id, m]));
  const grainDims = agg.grain.map((id) => dims.get(id)).filter((d): d is Dimension => !!d);
  const joins =
    joinsFor(
      tree,
      grainDims.map((d) => refKey(d.table)),
    ) ?? [];
  const alias = new Map(
    [refKey(agg.table), ...joins.map((j) => refKey(j.to.table))].map((k, i) => [k, `t${i}`]),
  );
  const table = (r: TableRef) => `${quote(r.alias)}.${quote(r.schema)}.${quote(r.table)}`;
  const col = (r: TableRef, c: string) => `${alias.get(refKey(r))}.${quote(c)}`;
  const from = [`FROM ${table(agg.table)} t0`];
  for (const j of joins) {
    const on = j.from.columns
      .map((c, i) => `${col(j.from.table, c)} = ${col(j.to.table, j.to.columns[i] as string)}`)
      .join(" AND ");
    from.push(`LEFT JOIN ${table(j.to.table)} ${alias.get(refKey(j.to.table))} ON ${on}`);
  }
  const layout: AggregateLayout = { grain: [], measures: {}, types: {} };
  const select: string[] = [];
  const seen = new Map<string, string>();
  for (const d of grainDims) {
    const key = JSON.stringify([refKey(d.table), d.column]);
    if (seen.has(key)) continue;
    const name = `g${layout.grain.length}`;
    seen.set(key, name);
    layout.grain.push({ table: d.table, column: d.column, name });
    select.push(`${col(d.table, d.column)} AS ${name}`);
  }
  agg.measures.forEach((id, i) => {
    const m = measures.get(id) as Measure | undefined;
    if (!m) return;
    const arg = m.column ? col(m.table, m.column) : null;
    const parts: Partial<Record<AggregatePart, string>> = {};
    for (const part of PARTS_FOR[m.aggregation]) {
      const name = `${part}${i}`;
      parts[part] = name;
      const expr =
        part === "s"
          ? `sum(${arg})`
          : part === "n"
            ? arg
              ? `count(${arg})`
              : "count(*)"
            : part === "x"
              ? `min(${arg})`
              : part === "y"
                ? `max(${arg})`
                : `count(DISTINCT ${arg})`;
      select.push(`${expr} AS ${name}`);
    }
    layout.measures[id] = { aggregation: m.aggregation, parts };
  });
  const groupBy = layout.grain.length
    ? `\nGROUP BY ${layout.grain.map((_, i) => i + 1).join(", ")}`
    : "";
  const sql = `SELECT ${select.join(", ")}\n${from.join("\n")}${groupBy}\nLIMIT ${limit + 1}`;
  return { sql, layout, factSql: `SELECT count(*) FROM ${table(agg.table)}` };
}

/** Every node of an expression, for leaf checks. */
function walk(e: Expr, visit: (e: Expr) => void): void {
  visit(e);
  switch (e.t) {
    case "neg":
    case "not":
      walk(e.arg, visit);
      break;
    case "bin":
      walk(e.left, visit);
      walk(e.right, visit);
      break;
    case "fn":
      for (const a of e.args) walk(a, visit);
      break;
    case "analytic":
      walk(e.arg, visit);
      break;
  }
}

/** The physical dimension ids a query dimension reads, or null when it reads anything else. */
function dimReads(d: QDim): string[] | null {
  if (!d.expr) return [d.id];
  const ids: string[] = [];
  let other = false;
  walk(d.expr, (e) => {
    if (e.t === "dim") ids.push(e.id);
    else if (e.t === "rowcol" || e.t === "leaf" || e.t === "analytic") other = true;
  });
  return other ? null : ids;
}

/** Aggregations a request can derive from the parts a measure keeps (D3). */
function derivable(kept: Aggregation, requested: Aggregation): boolean {
  if (kept === requested) return true;
  return kept === "avg" && (requested === "sum" || requested === "count");
}

/**
 * The model measure a pass measure aggregates, by id (an exact id wins, as in a query), or null
 * when it is a dimension aggregation or an expression.
 */
export function baseMeasureId(
  m: QMeasure,
  measures: ReadonlyMap<string, Measure>,
  dimensionMeasureIds: ReadonlySet<string>,
): string | null {
  if (m.expr || dimensionMeasureIds.has(m.id)) return null;
  if (measures.has(m.id)) return m.id;
  const cut = m.id.lastIndexOf("~");
  if (cut < 0) return null;
  const base = measures.get(m.id.slice(0, cut));
  return base && base.column === m.column && refKey(base.table) === refKey(m.table)
    ? base.id
    : null;
}

/** Whether `candidate` can answer `pass` with the same result as base rows (D4). */
export function fits(plan: Plan, pass: Pass, candidate: AggregateCandidate): boolean {
  if (plan.detail || plan.dimensionsOnly || plan.row.kind === "none") return false;
  if (refKey(pass.root) !== refKey(candidate.table)) return false;
  const grain = new Set(candidate.grain);
  const covered = (d: QDim) => {
    const reads = dimReads(d);
    return reads !== null && reads.every((id) => grain.has(id));
  };
  if (!plan.resolved.dims.every(covered)) return false;
  if (!plan.resolved.dimFilters.every(({ dim }) => covered(dim))) return false;
  if (
    plan.row.kind === "anyOf" &&
    !plan.row.rules.every((r) => r.every((c) => grain.has(c.dim.id)))
  )
    return false;
  if (pass.latestOver && !grain.has(pass.latestOver.id)) return false;
  for (const { measure } of pass.measures) {
    const base = baseMeasureId(
      measure,
      plan.resolved.lookup.measures,
      plan.resolved.dimensionMeasureIds,
    );
    const kept = base ? candidate.layout.measures[base] : undefined;
    if (!kept || !derivable(kept.aggregation, measure.aggregation)) return false;
    if (measure.aggregation === "count_distinct" && !exactGrain(plan, candidate)) return false;
  }
  return true;
}

/** Every grain dimension is grouped directly and unmasked: one aggregate row per group (D6). */
function exactGrain(plan: Plan, candidate: AggregateCandidate): boolean {
  const grouped = new Set(plan.resolved.dims.filter((d) => !d.expr && !d.masked).map((d) => d.id));
  return candidate.grain.every((id) => grouped.has(id));
}

/** The fitting candidate with the fewest rows (ties by id), per pass. */
export function chooseAggregates(plan: Plan, candidates: AggregateCandidate[]): void {
  if (!candidates.length) return;
  const sorted = [...candidates].sort(
    (a, b) => a.rows - b.rows || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  for (const pass of plan.passes) {
    const found = sorted.find((c) => fits(plan, pass, c));
    if (found) pass.aggregate = found;
  }
}
