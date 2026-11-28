/** Render a plan to DuckDB SQL. Identifiers are quoted; every value is a parameter. */
import { kindOfType } from "@quackui/catalog/validate";
import { type Dimension, type FilterValue, type Measure, refKey } from "@quackui/shared";
import type { Pass, Plan } from "./plan.ts";
import { columnType, type Kind, measureKind, type NormalisedSpec } from "./spec.ts";

export const ident = (s: string) => `"${s.replaceAll('"', '""')}"`;

export type CompiledColumn = {
  id: string;
  label: string;
  role: "dimension" | "measure";
  kind: Kind;
};

export type Compiled = {
  sql: string;
  params: FilterValue[];
  columns: CompiledColumn[];
  limit: number;
};

const isTimestamp = (type: string | null) => !!type && /^(TIMESTAMP|DATETIME)/i.test(type.trim());

class Params {
  values: FilterValue[] = [];
  private index = new Map<string, number>();
  add(v: FilterValue): string {
    const key = JSON.stringify(v);
    let i = this.index.get(key);
    if (i === undefined) {
      this.values.push(v);
      i = this.values.length;
      this.index.set(key, i);
    }
    return `$${i}`;
  }
}

/** SQL for one filter on an expression of the given kind; `dateCast` compares calendar days. */
function filterSql(
  expr: string,
  kind: Kind,
  dateCast: boolean,
  f: NormalisedSpec["filters"][number],
  p: Params,
): string {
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
      return `strpos(${x}, ${v(a)}) > 0`;
    case "starts_with":
      return `starts_with(${x}, ${v(a)})`;
    case "is_null":
      return `${expr} IS NULL`;
    case "not_null":
      return `${expr} IS NOT NULL`;
    case "in_period":
      throw new Error("in_period must be resolved by plan() before rendering");
  }
}

function aggregate(m: Measure, arg: string): string {
  switch (m.aggregation) {
    case "count":
      return m.column === null ? "count(*)" : `count(${arg})`;
    case "count_distinct":
      return `count(DISTINCT ${arg})`;
    default:
      return `${m.aggregation}(${arg})`;
  }
}

function renderPass(plan: Plan, pass: Pass, p: Params): string {
  const alias = new Map(pass.tableKeys.map((k, i) => [k, `t${i}`]));
  const table = (r: { alias: string; schema: string; table: string }) =>
    `${ident(r.alias)}.${ident(r.schema)}.${ident(r.table)}`;
  const col = (r: Dimension["table"], c: string) => `${alias.get(refKey(r))}.${ident(c)}`;
  const dimExpr = (d: Dimension) => {
    const raw = col(d.table, d.column);
    const type = columnType(plan.catalogs, d.table, d.column);
    return d.kind === "text" && kindOfType(type ?? "") !== "text" ? `CAST(${raw} AS VARCHAR)` : raw;
  };
  const from = [`FROM ${table(pass.root)} t0`];
  for (const j of pass.joins) {
    const on = j.from.columns
      .map((c, i) => `${col(j.from.table, c)} = ${col(j.to.table, j.to.columns[i] as string)}`)
      .join(" AND ");
    from.push(`LEFT JOIN ${table(j.to.table)} ${alias.get(refKey(j.to.table))} ON ${on}`);
  }
  const dimFilter = (dim: Dimension, filter: NormalisedSpec["filters"][number]) =>
    filterSql(
      dimExpr(dim),
      dim.kind,
      dim.kind === "date" && isTimestamp(columnType(plan.catalogs, dim.table, dim.column)),
      filter,
      p,
    );
  const where = plan.resolved.dimFilters.map(({ dim, filter }) => dimFilter(dim, filter));
  // The row filter: one predicate per pass, before aggregation and latest-date choice (D4).
  if (plan.row.kind === "none") where.push("FALSE");
  else if (plan.row.kind === "anyOf") {
    const rules = plan.row.rules.map((rule) => {
      const conds = rule.map(({ dim, values }) =>
        dimFilter(dim, { field: dim.id, op: "in", values }),
      );
      return conds.length === 1 ? (conds[0] as string) : `(${conds.join(" AND ")})`;
    });
    where.push(rules.length === 1 ? (rules[0] as string) : `(${rules.join(" OR ")})`);
  }
  const whereSql = where.length ? `\n  WHERE ${where.join("\n    AND ")}` : "";
  const dims = plan.resolved.dims.map((d, i) => `${dimExpr(d)} AS d${i}`);
  const groupBy = dims.length ? `\n  GROUP BY ${dims.map((_, i) => i + 1).join(", ")}` : "";

  if (plan.dimensionsOnly)
    return `SELECT ${dims.join(", ")}\n  ${from.join("\n  ")}${whereSql}${groupBy}`;

  if (!pass.latestOver) {
    const aggs = pass.measures.map(
      ({ index, measure }) =>
        `${aggregate(measure, measure.column ? col(measure.table, measure.column) : "*")} AS m${index}`,
    );
    return `SELECT ${[...dims, ...aggs].join(", ")}\n  ${from.join("\n  ")}${whereSql}${groupBy}`;
  }

  // Latest period: keep rows at the latest known `over` value within each group.
  const partition = plan.resolved.dims.map((_, i) => `d${i}`).join(", ");
  const args = pass.measures
    .filter(({ measure }) => measure.column)
    .map(({ index, measure }) => `${col(measure.table, measure.column as string)} AS a${index}`);
  const over = col(pass.latestOver.table, pass.latestOver.column);
  const inner = [
    `SELECT ${[...dims, ...args, `${over} AS o`].join(", ")}`,
    `  ${from.join("\n  ")}${whereSql}`,
  ].join("\n");
  const keep = "o IS NOT NULL AND o = lo";
  const outerDims = plan.resolved.dims.map((_, i) => `d${i}`);
  const aggs = pass.measures.map(({ index, measure }) => {
    const agg = aggregate(measure, measure.column ? `a${index}` : "*");
    return `CASE WHEN count(*) FILTER (WHERE ${keep}) > 0 THEN ${agg} FILTER (WHERE ${keep}) END AS m${index}`;
  });
  const windowed = `SELECT *, max(o) OVER (${partition ? `PARTITION BY ${partition}` : ""}) AS lo FROM (\n  ${inner.replaceAll("\n", "\n  ")}\n  ) s`;
  return `SELECT ${[...outerDims, ...aggs].join(", ")}\n  FROM (${windowed}) w${outerDims.length ? `\n  GROUP BY ${outerDims.join(", ")}` : ""}`;
}

/** Compile a plan to one SQL statement returning columns c0.. in the requested order. */
export function render(plan: Plan): Compiled {
  const p = new Params();
  const { dims, measures } = plan.resolved;
  const ctes = plan.passes.map((pass, i) => `p${i} AS (\n  ${renderPass(plan, pass, p)}\n)`);
  const passOf = new Map<number, number>();
  plan.passes.forEach((pass, i) => {
    for (const { index } of pass.measures) passOf.set(index, i);
  });

  const dimCols: string[] = [];
  let body: string;
  if (plan.passes.length === 1) {
    dimCols.push(...dims.map((_, i) => `p0.d${i}`));
    body = "FROM p0";
  } else if (dims.length === 0) {
    body = `FROM ${plan.passes.map((_, i) => `p${i}`).join(" CROSS JOIN ")}`;
  } else {
    const keyCols = dims.map((_, i) => `d${i}`).join(", ");
    ctes.push(
      `k AS (\n  ${plan.passes.map((_, i) => `SELECT ${keyCols} FROM p${i}`).join("\n  UNION\n  ")}\n)`,
    );
    dimCols.push(...dims.map((_, i) => `k.d${i}`));
    body = [
      "FROM k",
      ...plan.passes.map(
        (_, i) =>
          `LEFT JOIN p${i} ON ${dims.map((__, j) => `k.d${j} IS NOT DISTINCT FROM p${i}.d${j}`).join(" AND ")}`,
      ),
    ].join("\n  ");
  }
  const select = [
    ...dimCols.map((c, i) => `${c} AS c${i}`),
    ...measures.map((_, k) => `p${passOf.get(k)}.m${k} AS c${dims.length + k}`),
  ];

  const where = plan.resolved.measureFilters.map(({ measure, index, filter }) => {
    const kind = measureKind(measure, plan.catalogs);
    const type = measure.column ? columnType(plan.catalogs, measure.table, measure.column) : null;
    return filterSql(
      `c${dims.length + index}`,
      kind,
      kind === "date" && isTimestamp(type),
      filter,
      p,
    );
  });
  // No applicable rule: an ungrouped aggregate would still return one row (D3).
  if (plan.row.kind === "none") where.unshift("FALSE");
  const fieldIndex = new Map<string, number>([
    ...plan.spec.dimensions.map((id, i) => [id, i] as const),
    ...plan.spec.measures.map((id, k) => [id, dims.length + k] as const),
  ]);
  const order = plan.spec.sort.map(
    (s) => `c${fieldIndex.get(s.field)} ${s.dir.toUpperCase()} NULLS LAST`,
  );
  const sorted = new Set(plan.spec.sort.map((s) => s.field));
  plan.spec.dimensions.forEach((id, i) => {
    if (!sorted.has(id)) order.push(`c${i} ASC NULLS LAST`);
  });

  const sql = [
    `WITH ${ctes.join(",\n")}`,
    `SELECT * FROM (\n  SELECT ${select.join(", ")}\n  ${body}\n) r`,
    where.length ? `WHERE ${where.join("\n  AND ")}` : "",
    order.length ? `ORDER BY ${order.join(", ")}` : "",
    `LIMIT ${plan.spec.limit + 1}`,
  ]
    .filter(Boolean)
    .join("\n");

  const columns: CompiledColumn[] = [
    ...dims.map((d) => ({ id: d.id, label: d.label, role: "dimension" as const, kind: d.kind })),
    ...measures.map((m) => ({
      id: m.id,
      label: m.label,
      role: "measure" as const,
      kind: measureKind(m, plan.catalogs),
    })),
  ];
  return { sql, params: p.values, columns, limit: plan.spec.limit };
}
