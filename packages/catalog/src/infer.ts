/** Deterministic model inference: a pure function of catalogs + statistics. Browser-safe. */
import {
  type CatalogColumn,
  type CatalogTable,
  type Dimension,
  dimensionId,
  type Hierarchy,
  type Inference,
  type Join,
  keyPart,
  type Measure,
  type ModelDefinition,
  type ModelTable,
  type TableRef,
  tableKey,
} from "@quackui/shared";
import { calendarChains, hierarchyChains, matchCalendar } from "./chains.ts";
import { joinGraphProblems, refKey } from "./graph.ts";
import { isIntegerType, joinCompatible, kindOfType } from "./types.ts";
import type { SourceCatalogs } from "./validate.ts";

const sure = (reason: string): Inference => ({ confidence: "sure", reason, reviewed: false });
const unsure = (reason: string): Inference => ({ confidence: "unsure", reason, reviewed: false });

const KEY_NAME = /(_id|_key)$/i;
const NOT_A_MEASURE =
  /(^|_)(id|key|code|number|year|yr|quarter|qtr|month|week|day|hour)(_|$)|postal|zip|phone/i;
const TRANSACTION_TABLE =
  /(^|_)(sales?|orders?|transactions?|events?|purchases?|payments?|invoices?|sessions?|clicks?|visits?|shipments?|returns?)(_|$)/i;
const TRANSACTION_COLUMN =
  /^(sale|order|transaction|event|purchase|payment|invoice|session|click|visit|shipment|return)_(id|key|date|time|timestamp|type|number|at)$/i;
const FOLDERS = [
  [/^(customer|buyer)_/i, "Customer"],
  [/^(store|location)_/i, "Store"],
  [/^(product|item|category|subcategory)_/i, "Product"],
  [
    /^(date|calendar|sale|order|event)_(year|quarter|month|week|day|date|time|timestamp)$/i,
    "Calendar",
  ],
] as const;
const PRICE_LIKE = /(price|rate|ratio|pct|percent|avg|average)/i;
const SNAPSHOT_TABLE = /(snapshot|inventory|balance)/i;
const SNAPSHOT_COLUMN = /(on_hand|balance|on_order|level)/i;
const DIM_PREFIX = /^(dim_|d_)/i;
const FACT_PREFIX = /^(fact_|fct_|f_)/i;
/** Minimum rows in a target dimension to propose a distinct-count measure on a fact's foreign key. */
export const MIN_DISTINCT_DIM_ROWS = 100;

type T = { ref: TableRef; key: string; cat: CatalogTable };
type Relationship = {
  from: T;
  to: T;
  fromColumns: string[];
  toColumns: string[];
  declared: boolean;
  reason: string;
};

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function humanize(name: string): string {
  const s = name.replace(DIM_PREFIX, "").replace(FACT_PREFIX, "").replaceAll("_", " ").trim();
  return s ? s[0]!.toUpperCase() + s.slice(1) : name;
}

export function infer(sources: SourceCatalogs): ModelDefinition {
  const aliases = Object.keys(sources).sort(cmp);
  const tables: T[] = [];
  for (const alias of aliases) {
    const cats = [...(sources[alias]?.catalog.tables ?? [])].sort((a, b) =>
      cmp(`${a.schema}.${a.name}`, `${b.schema}.${b.name}`),
    );
    for (const cat of cats) {
      const ref = { alias, schema: cat.schema, table: cat.name };
      tables.push({ ref, key: refKey(ref), cat });
    }
  }
  const byKey = new Map(tables.map((t) => [t.key, t]));
  const statsOf = (t: T) =>
    sources[t.ref.alias]?.stats?.columns[tableKey(t.cat.schema, t.cat.name)] ?? {};
  const isKey = (t: T, col: string) =>
    t.cat.primaryKey?.length === 1 && t.cat.primaryKey[0] === col
      ? "primary key"
      : t.cat.uniqueKeys.some((u) => u.length === 1 && u[0] === col)
        ? "unique key"
        : statsOf(t)[col]?.unique === true
          ? "verified unique"
          : null;

  // 1. Relationships.
  const rels: Relationship[] = [];
  for (const t of tables) {
    const covered = new Set<string>();
    for (const fk of t.cat.foreignKeys) {
      const to = byKey.get(
        refKey({ alias: t.ref.alias, schema: fk.refSchema, table: fk.refTable }),
      );
      if (!to) continue;
      for (const c of fk.columns) covered.add(c);
      rels.push({
        from: t,
        to,
        fromColumns: fk.columns,
        toColumns: fk.refColumns,
        declared: true,
        reason: "declared foreign key",
      });
    }
    for (const col of t.cat.columns) {
      if (!col.supported || covered.has(col.name) || !KEY_NAME.test(col.name)) continue;
      if (t.cat.primaryKey?.length === 1 && t.cat.primaryKey[0] === col.name) continue;
      const candidates = tables.filter((u) => {
        if (u === t) return false;
        const target = u.cat.columns.find((c) => c.name === col.name);
        return !!target && joinCompatible(col.type, target.type) && isKey(u, col.name) !== null;
      });
      if (!candidates.length) continue;
      const same = candidates.filter((u) => u.ref.alias === t.ref.alias);
      const pool = same.length ? same : candidates;
      // Prefer declared primary keys, then the first alias/table name.
      pool.sort((a, b) => {
        const ka = isKey(a, col.name) === "primary key" ? 0 : 1;
        const kb = isKey(b, col.name) === "primary key" ? 0 : 1;
        return ka - kb || cmp(a.key, b.key);
      });
      const to = pool[0] as T;
      const others = candidates.filter((u) => u !== to).map((u) => u.key);
      rels.push({
        from: t,
        to,
        fromColumns: [col.name],
        toColumns: [col.name],
        declared: false,
        reason:
          `${col.name} matches the ${isKey(to, col.name)} of ${to.key} by name` +
          (others.length ? `; also matched ${others.join(", ")}` : ""),
      });
    }
  }

  // 2. Table roles.
  const outgoing = (t: T) => rels.filter((r) => r.from === t);
  const incoming = (t: T) => rels.filter((r) => r.to === t);
  const keyColumns = (t: T) =>
    new Set([...outgoing(t).flatMap((r) => r.fromColumns), ...(t.cat.primaryKey ?? [])]);
  const standalone = new Set<string>();
  const hasNumericFacts = (t: T) => {
    const keys = keyColumns(t);
    return t.cat.columns.some(
      (c) =>
        c.supported &&
        !keys.has(c.name) &&
        kindOfType(c.type) === "number" &&
        !NOT_A_MEASURE.test(c.name),
    );
  };
  const roles = new Map<string, { role: ModelTable["role"]; inference: Inference }>();
  for (const t of tables) {
    const out = outgoing(t);
    const inc = incoming(t);
    let role: ModelTable["role"];
    let inference: Inference;
    if (out.length) {
      const numeric = hasNumericFacts(t);
      if (numeric || !inc.length) {
        role = "fact";
        const why = numeric
          ? "references other tables and has numeric columns"
          : "references other tables and nothing references it";
        inference = out.every((r) => r.declared)
          ? sure(why)
          : unsure(`${why} (relationships matched by name)`);
      } else {
        role = "dimension";
        inference = unsure(
          "references other tables but has no numeric columns: treated as a snowflaked dimension",
        );
      }
    } else if (inc.length) {
      role = "dimension";
      inference = inc.some((r) => r.declared)
        ? sure("referenced by a declared foreign key")
        : unsure("referenced by columns matched by name");
    } else {
      standalone.add(t.key);
      const numeric = t.cat.columns.some(
        (c) =>
          c.supported &&
          kindOfType(c.type) === "number" &&
          !NOT_A_MEASURE.test(c.name) &&
          !keyColumns(t).has(c.name) &&
          !t.cat.uniqueKeys.some((key) => key.length === 1 && key[0] === c.name) &&
          !(isIntegerType(c.type) && statsOf(t)[c.name]?.unique),
      );
      const signal = t.cat.columns.find((c) => c.supported && TRANSACTION_COLUMN.test(c.name));
      const reason = TRANSACTION_TABLE.test(t.cat.name)
        ? `transaction or event table name ${t.cat.name}`
        : signal
          ? `transaction or event column ${signal.name}`
          : null;
      role = numeric && reason ? "fact" : "dimension";
      inference = unsure(
        role === "fact"
          ? `numeric measure candidate and ${reason}`
          : reason
            ? `${reason}, but no numeric measure candidates`
            : "no transaction or event evidence",
      );
    }
    roles.set(t.key, { role, inference });
  }
  const roleOf = (t: T) => roles.get(t.key)?.role;

  // Labels (disambiguated across sources).
  const labelCounts = new Map<string, number>();
  for (const t of tables)
    labelCounts.set(humanize(t.cat.name), (labelCounts.get(humanize(t.cat.name)) ?? 0) + 1);
  const tableLabel = (t: T) => {
    const l = humanize(t.cat.name);
    return (labelCounts.get(l) ?? 0) > 1 ? `${l} (${t.ref.alias})` : l;
  };

  // 3. Joins (only to dimensions; other links become degenerate dimensions).
  const joins: Join[] = [];
  const degenerate = new Map<string, string>(); // "tableKey|column" -> reason
  const ordered = [...rels].sort(
    (a, b) =>
      Number(b.declared) - Number(a.declared) ||
      cmp(a.from.key, b.from.key) ||
      cmp(a.fromColumns.join(","), b.fromColumns.join(",")),
  );
  for (const r of ordered) {
    if (roleOf(r.to) !== "dimension" || roleOf(r.from) === undefined) {
      for (const c of r.fromColumns)
        degenerate.set(
          `${r.from.key}|${c}`,
          `links to fact ${r.to.key}; facts are combined through shared dimensions, not joined`,
        );
      continue;
    }
    const join: Join = {
      id: `j:${r.from.key}(${r.fromColumns.map(keyPart).join(",")})>${r.to.key}`,
      from: { table: r.from.ref, columns: r.fromColumns },
      to: { table: r.to.ref, columns: r.toColumns },
      inference: r.declared ? sure(r.reason) : unsure(r.reason),
    };
    if (joinGraphProblems([...joins, join]).length) {
      for (const c of r.fromColumns)
        degenerate.set(
          `${r.from.key}|${c}`,
          `a second path to ${r.to.key} would be ambiguous, so it is not joined`,
        );
      continue;
    }
    joins.push(join);
  }
  const hidden = new Set<string>();
  for (const j of joins) {
    for (const c of j.from.columns) hidden.add(`${refKey(j.from.table)}|${c}`);
    for (const c of j.to.columns) hidden.add(`${refKey(j.to.table)}|${c}`);
  }
  // Fact joins to substantial non-calendar dimensions get a distinct-count measure on the FK.
  const distinctJoins = joins.filter((j) => {
    if (j.from.columns.length !== 1) return false;
    const from = byKey.get(refKey(j.from.table));
    const to = byKey.get(refKey(j.to.table));
    if (!from || !to || roleOf(from) !== "fact") return false;
    if (matchCalendar(to.cat.columns)) return false;
    return to.cat.rowCount >= MIN_DISTINCT_DIM_ROWS;
  });
  const distinctTargetCounts = new Map<string, number>();
  for (const j of distinctJoins) {
    const k = refKey(j.to.table);
    distinctTargetCounts.set(k, (distinctTargetCounts.get(k) ?? 0) + 1);
  }

  // 4. Columns -> dimensions and measures.
  const modelTables: ModelTable[] = [];
  const dimensions: Dimension[] = [];
  const measures: Measure[] = [];
  const dimId = (t: T, c: string) => dimensionId(t.ref, c);
  for (const t of tables) {
    const { role, inference } = roles.get(t.key)!;
    const label = tableLabel(t);
    modelTables.push({
      id: `t:${t.key}`,
      ref: t.ref,
      role,
      label,
      ...(t.cat.comment ? { description: t.cat.comment } : {}),
      inference,
    });
    const stats = statsOf(t);
    const folder = (column: string) =>
      (standalone.has(t.key) && FOLDERS.find(([pattern]) => pattern.test(column))?.[1]) || label;
    const addDim = (c: CatalogColumn, inf: Inference) => {
      const kind = kindOfType(c.type);
      if (!kind) return;
      dimensions.push({
        id: dimId(t, c.name),
        label: humanize(c.name),
        table: t.ref,
        column: c.name,
        kind,
        folder: folder(c.name),
        inference: inf,
      });
    };
    const addMeasure = (
      c: CatalogColumn | null,
      aggregation: Measure["aggregation"],
      additivity: Measure["additivity"],
      inf: Inference,
      mLabel?: string,
    ) =>
      measures.push({
        id: `m:${t.key}.${c ? keyPart(c.name) : "*"}.${aggregation}`,
        label:
          mLabel ??
          (aggregation === "avg"
            ? `Average ${humanize(c?.name ?? "").toLowerCase()}`
            : humanize(c?.name ?? "")),
        table: t.ref,
        column: c?.name ?? null,
        aggregation,
        additivity,
        folder: c ? folder(c.name) : label,
        inference: inf,
      });
    for (const c of t.cat.columns) {
      if (!c.supported || hidden.has(`${t.key}|${c.name}`)) continue;
      const kind = kindOfType(c.type);
      const deg = degenerate.get(`${t.key}|${c.name}`);
      if (deg) {
        addDim(c, sure(deg));
        continue;
      }
      if (role === "dimension") {
        addDim(
          c,
          kind === "number" && NOT_A_MEASURE.test(c.name)
            ? sure(`attribute of ${label}; looks like a year, code or identifier`)
            : sure(`attribute of ${label}`),
        );
        if (!standalone.has(t.key) && kind === "number" && PRICE_LIKE.test(c.name))
          addMeasure(
            c,
            "avg",
            { kind: "non_additive" },
            unsure("looks non-additive (a price or rate): averaged"),
          );
        continue;
      }
      if (kind !== "number") {
        addDim(c, sure("not numeric"));
        continue;
      }
      const verifiedUnique = isIntegerType(c.type) && stats[c.name]?.unique === true;
      if (
        NOT_A_MEASURE.test(c.name) ||
        verifiedUnique ||
        (standalone.has(t.key) &&
          (t.cat.primaryKey?.includes(c.name) ||
            t.cat.uniqueKeys.some((key) => key.length === 1 && key[0] === c.name)))
      ) {
        addDim(
          c,
          unsure("numeric, but looks like a year, code or identifier rather than a quantity"),
        );
      } else if (PRICE_LIKE.test(c.name)) {
        addMeasure(
          c,
          "avg",
          { kind: "non_additive" },
          unsure("looks non-additive (a price or rate): averaged"),
        );
      } else {
        addMeasure(c, "sum", { kind: "additive" }, sure("numeric column on a fact table"));
      }
    }
    if (role === "fact") {
      addMeasure(null, "count", { kind: "additive" }, sure("row count"), `${label} count`);
      for (const j of distinctJoins) {
        if (refKey(j.from.table) !== t.key) continue;
        const col = t.cat.columns.find((c) => c.name === j.from.columns[0]);
        const to = byKey.get(refKey(j.to.table));
        if (!col || !col.supported || !to) continue;
        const toLabel = tableLabel(to);
        const mLabel =
          (distinctTargetCounts.get(to.key) ?? 0) > 1
            ? `Distinct ${toLabel.toLowerCase()} (${label})`
            : `Distinct ${toLabel.toLowerCase()}`;
        addMeasure(
          col,
          "count_distinct",
          { kind: "non_additive" },
          sure(`distinct ${toLabel.toLowerCase()} count via ${col.name}`),
          mLabel,
        );
      }
    }
  }

  // 5. Semi-additivity for snapshot-style facts.
  const dimsById = new Map(dimensions.map((d) => [d.id, d]));
  for (const t of tables) {
    if (roleOf(t) !== "fact") continue;
    const snapshot =
      SNAPSHOT_TABLE.test(t.cat.name) || t.cat.columns.some((c) => SNAPSHOT_COLUMN.test(c.name));
    if (!snapshot) continue;
    const isDateCol = (c: CatalogColumn) => /^DATE$/i.test(c.type.trim());
    const joined = joins
      .filter((j) => refKey(j.from.table) === t.key)
      .map((j) => byKey.get(refKey(j.to.table))!);
    joined.sort(
      (a, b) =>
        Number(!matchCalendar(a.cat.columns)) - Number(!matchCalendar(b.cat.columns)) ||
        cmp(a.key, b.key),
    );
    const candidates = [
      ...joined.flatMap((u) => u.cat.columns.filter(isDateCol).map((c) => dimId(u, c.name))),
      ...t.cat.columns.filter(isDateCol).map((c) => dimId(t, c.name)),
    ].filter((id) => dimsById.get(id)?.kind === "date");
    for (const m of measures) {
      if (refKey(m.table) !== t.key || m.aggregation !== "sum") continue;
      if (!candidates.length) {
        m.additivity = { kind: "non_additive" };
        m.inference = unsure("snapshot-style fact without a date: not additive");
        continue;
      }
      const over = candidates[0] as string;
      m.additivity = { kind: "semi_additive", over };
      const rest = candidates.slice(1);
      m.inference = unsure(
        `snapshot-style fact: adds up across everything except ${dimsById.get(over)?.label ?? over}` +
          (rest.length ? `; other dates: ${rest.join(", ")}` : ""),
      );
    }
  }

  // 6. Hierarchies.
  const hierarchies: Hierarchy[] = [];
  for (const t of tables) {
    if (roleOf(t) !== "dimension" && !standalone.has(t.key)) continue;
    const label = tableLabel(t);
    const present = (cols: string[]) => cols.every((c) => dimsById.has(dimId(t, c)));
    for (const cal of calendarChains(t.cat.columns)) {
      if (!present(cal.levels)) continue;
      hierarchies.push({
        id: `h:${t.key}.${cal.name}`,
        label: `${label} ${cal.label}`,
        levels: cal.levels.map((c) => dimId(t, c)),
        qualified: true,
        inference: cal.scoped
          ? unsure("matching prefixed calendar fields")
          : sure("calendar columns (year, quarter, month, date)"),
      });
    }
    const deps =
      sources[t.ref.alias]?.stats?.dependencies.filter(
        (d) => d.table === tableKey(t.cat.schema, t.cat.name),
      ) ?? [];
    for (const chain of hierarchyChains(t.cat.columns)) {
      const { levels } = chain;
      if (!present(levels)) continue;
      // Keep the longest prefix whose levels each map to exactly one parent.
      const checks = [];
      for (let i = 1; i < levels.length; i++) {
        const c = deps.find(
          (d) =>
            d.child === levels[i] &&
            d.parent === levels[i - 1] &&
            d.qualifiers.length === i - 1 &&
            d.qualifiers.every((qualifier, index) => qualifier === levels[index]),
        );
        if (!c?.holds) break;
        checks.push(c);
      }
      if (checks.length < 1) continue;
      const kept = levels.slice(0, checks.length + 1);
      const dropped = levels.slice(kept.length);
      if (chain.scoped && dropped.length) continue;
      const exact = checks.every((c) => c.exact);
      const reason = `each level maps to exactly one ${kept.slice(0, -1).join(" / ")} value`;
      hierarchies.push({
        id: `h:${t.key}.${chain.name}`,
        label: `${label} ${chain.label.toLowerCase()}`,
        levels: kept.map((c) => dimId(t, c)),
        ...(chain.scoped ? { qualified: true } : {}),
        inference:
          exact && !dropped.length
            ? sure(reason)
            : unsure(
                dropped.length
                  ? `${reason}; ${dropped.join(", ")} left out because it repeats under different parents`
                  : "dependency checked on a sample only",
              ),
      });
    }
  }

  return { tables: modelTables, dimensions, measures, joins, hierarchies };
}
