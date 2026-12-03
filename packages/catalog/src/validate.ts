/** Browser-safe model validation: no DuckDB or Node imports. */

import { calculationProblems, identityProblems, type Kind, modelEnv } from "@quackui/formula";
import type {
  Catalog,
  CatalogStats,
  CatalogTable,
  ModelDefinition,
  ModelTable,
  Problem,
} from "@quackui/shared";
import { aggregationsFor, formatFits, tableKey, unreviewedItems } from "@quackui/shared";
import { joinGraphProblems, reachable, refKey } from "./graph.ts";
import { joinCompatible, kindOfType } from "./types.ts";

export type SourceCatalogs = Record<string, { catalog: Catalog; stats: CatalogStats | null }>;

export { refKey } from "./graph.ts";

export function validate(def: ModelDefinition, sources: SourceCatalogs): Problem[] {
  const problems: Problem[] = [];
  const add = (code: string, message: string, itemId?: string) =>
    problems.push(itemId ? { code, message, itemId } : { code, message });

  // Unique ids across every item.
  const ids = new Set<string>();
  for (const item of [
    ...def.tables,
    ...def.dimensions,
    ...def.measures,
    ...def.joins,
    ...def.hierarchies,
  ]) {
    if (ids.has(item.id))
      add("duplicate_id", `The id "${item.id}" is used more than once`, item.id);
    ids.add(item.id);
  }

  // Tables.
  const modelTables = new Map<string, ModelTable>();
  const catalogTables = new Map<string, CatalogTable>();
  for (const t of def.tables) {
    const key = refKey(t.ref);
    if (modelTables.has(key)) {
      add("duplicate_table", `Table ${key} is listed more than once`, t.id);
      continue;
    }
    modelTables.set(key, t);
    const src = sources[t.ref.alias];
    if (!src) {
      add("missing_source", `Source "${t.ref.alias}" is not part of this model`, t.id);
      continue;
    }
    const ct = src.catalog.tables.find((x) => x.schema === t.ref.schema && x.name === t.ref.table);
    if (!ct)
      add(
        "missing_table",
        `Table ${t.ref.schema}.${t.ref.table} no longer exists in "${t.ref.alias}"`,
        t.id,
      );
    else catalogTables.set(key, ct);
  }

  /** Resolve a table an item uses; reports a problem and returns null when unusable. */
  const useTable = (ref: ModelTable["ref"], itemId: string): CatalogTable | null => {
    const key = refKey(ref);
    const mt = modelTables.get(key);
    if (!mt) {
      add("missing_table", `Table ${key} is not part of the model's tables`, itemId);
      return null;
    }
    if (mt.role === "ignored") {
      add("ignored_table", `Table ${mt.label} is ignored but still used`, itemId);
      return null;
    }
    return catalogTables.get(key) ?? null;
  };
  const columnOf = (t: CatalogTable, name: string) => t.columns.find((c) => c.name === name);
  const statsOf = (alias: string, t: CatalogTable) =>
    sources[alias]?.stats?.columns[tableKey(t.schema, t.name)] ?? {};

  // Dimensions.
  const dimById = new Map(def.dimensions.map((d) => [d.id, d]));
  for (const d of def.dimensions) {
    if (d.format && !formatFits(d.format, d.kind))
      add(
        "format_mismatch",
        `${d.label} is a ${d.kind} dimension, so its default format must ${d.kind === "date" ? "be a date format" : d.kind === "number" ? "be a number format" : "be left as Automatic"}`,
        d.id,
      );
    const t = useTable(d.table, d.id);
    if (!t) continue;
    const col = columnOf(t, d.column);
    if (!col) {
      add("missing_column", `Column ${t.name}.${d.column} no longer exists`, d.id);
      continue;
    }
    const kind = kindOfType(col.type);
    if (kind === null)
      add(
        "unsupported_type",
        `Column ${t.name}.${d.column} has unsupported type ${col.type}`,
        d.id,
      );
    else if (d.kind !== kind && d.kind !== "text")
      add(
        "kind_mismatch",
        `${d.label} is a ${kind} column and cannot be a ${d.kind} dimension`,
        d.id,
      );
  }

  // Joins.
  for (const j of def.joins) {
    const from = useTable(j.from.table, j.id);
    const to = useTable(j.to.table, j.id);
    if (!from || !to) continue;
    if (!j.from.columns.length || j.from.columns.length !== j.to.columns.length) {
      add("join_columns", "Both sides of a join need the same, non-zero number of columns", j.id);
      continue;
    }
    let ok = true;
    j.from.columns.forEach((fc, i) => {
      const tc = j.to.columns[i] as string;
      const a = columnOf(from, fc);
      const b = columnOf(to, tc);
      if (!a || !b) {
        ok = false;
        add(
          "missing_column",
          `Join column ${!a ? `${from.name}.${fc}` : `${to.name}.${tc}`} no longer exists`,
          j.id,
        );
      } else if (!joinCompatible(a.type, b.type)) {
        ok = false;
        add(
          "join_type",
          `${from.name}.${fc} (${a.type}) cannot join ${to.name}.${tc} (${b.type})`,
          j.id,
        );
      }
    });
    if (!ok) continue;
    const target = modelTables.get(refKey(j.to.table));
    if (target?.role !== "dimension") {
      add(
        "join_target_not_dimension",
        `Joins must point at a dimension table; ${to.name} is a ${target?.role}`,
        j.id,
      );
      continue;
    }
    const cols = [...j.to.columns].sort();
    const keys = [to.primaryKey, ...to.uniqueKeys].filter((k): k is string[] => !!k);
    const declared = keys.some(
      (k) => k.length === cols.length && [...k].sort().every((c, i) => c === cols[i]),
    );
    const verified =
      cols.length === 1 && statsOf(j.to.table.alias, to)[cols[0] as string]?.unique === true;
    if (!declared && !verified)
      add(
        "join_target_not_unique",
        `${to.name}(${j.to.columns.join(", ")}) is not a key, so the join could repeat rows`,
        j.id,
      );
  }
  for (const p of joinGraphProblems(def.joins)) {
    if (p.kind === "cycle") add("join_cycle", "Joins form a cycle", p.joinId);
    else add("ambiguous_path", `${p.from} reaches ${p.to} by more than one join path`, p.joinId);
  }

  // Measures.
  for (const m of def.measures) {
    const t = useTable(m.table, m.id);
    if (!t) continue;
    if (m.column === null) {
      if (m.aggregation !== "count")
        add("invalid_count", "A row count must use the count aggregation", m.id);
    } else {
      const col = columnOf(t, m.column);
      if (!col) {
        add("missing_column", `Column ${t.name}.${m.column} no longer exists`, m.id);
        continue;
      }
      const kind = kindOfType(col.type);
      if (kind === null)
        add(
          "unsupported_type",
          `Column ${t.name}.${m.column} has unsupported type ${col.type}`,
          m.id,
        );
      else if (!aggregationsFor(m, kind).includes(m.aggregation))
        add(
          "non_numeric_aggregation",
          `${m.label}: cannot ${m.aggregation} a ${col.type} column`,
          m.id,
        );
    }
    if (m.additivity.kind === "semi_additive") {
      const over = dimById.get(m.additivity.over);
      const home = refKey(m.table);
      const ok =
        over &&
        over.kind === "date" &&
        (refKey(over.table) === home || reachable(def.joins, home).has(refKey(over.table)));
      if (!ok)
        add(
          "invalid_semi_additive",
          `${m.label}: semi-additive measures need a date dimension reachable from their table`,
          m.id,
        );
    }
  }

  // Hierarchies.
  for (const h of def.hierarchies) {
    const levels = h.levels.map((id) => dimById.get(id));
    const missing = h.levels.filter((_, i) => !levels[i]);
    if (missing.length) {
      add("missing_level", `${h.label}: level ${missing.join(", ")} is not a dimension`, h.id);
      continue;
    }
    for (let i = 0; i + 1 < levels.length; i++) {
      const coarse = refKey(levels[i]!.table);
      const fine = refKey(levels[i + 1]!.table);
      if (coarse !== fine && !reachable(def.joins, fine).has(coarse)) {
        add(
          "hierarchy_order",
          `${h.label}: ${levels[i]!.label} is not reachable from ${levels[i + 1]!.label}`,
          h.id,
        );
        break;
      }
    }
  }

  // Calculations: identity, then each formula against the model and its column types.
  const calcs = def.calculations ?? [];
  const idProblems = identityProblems(calcs, def, "model");
  for (const p of idProblems) add(p.code, p.message, p.id);
  if (!idProblems.length) {
    const columnKind = (m: { table: ModelTable["ref"]; column: string | null }): Kind | null => {
      if (!m.column) return null;
      const t = catalogTables.get(refKey(m.table));
      const type = t?.columns.find((c) => c.name === m.column)?.type;
      return type ? ((kindOfType(type) as Kind | null) ?? null) : null;
    };
    for (const p of calculationProblems(calcs, modelEnv(def, { columnKind })))
      add("invalid_calculation", `Calculation "${p.label}": ${p.message}`, p.id);
  }

  if (!def.measures.length) add("no_measures", "A model needs at least one measure");
  for (const u of unreviewedItems(def)) add("unreviewed", `Needs review: ${u.reason}`, u.id);
  return problems;
}

export { isIntegerType, isSupportedType, joinCompatible, kindOfType } from "./types.ts";
