/** Formula environments over a model definition, identity rules and label conversion. */
import {
  type Aggregation,
  aggregationsFor,
  type Calculation,
  type Measure,
  MODEL_CALC_PREFIX,
  type ModelDefinition,
  parseMeasureRef,
  REPORT_CALC_PREFIX,
  refKey,
} from "@quackui/shared";
import type { EnvMeasure, FormulaEnv, Kind } from "./check.ts";
import { mapRefs } from "./text.ts";

export type ModelEnvOptions = {
  /** A measure column's value kind; null when unknown here (the engine has the last word). */
  columnKind?: (m: Measure) => Kind | null;
  /** Report calculations in scope, besides the model's own. */
  extra?: readonly Calculation[];
};

/** Many-to-one reachability over the model's joins, memoised per source table. */
function reachability(def: ModelDefinition) {
  const out = new Map<string, string[]>();
  for (const j of def.joins) {
    const k = refKey(j.from.table);
    out.set(k, [...(out.get(k) ?? []), refKey(j.to.table)]);
  }
  const memo = new Map<string, Set<string>>();
  return (from: string, to: string) => {
    let seen = memo.get(from);
    if (!seen) {
      seen = new Set([from]);
      const queue = [from];
      while (queue.length) {
        for (const next of out.get(queue.shift() as string) ?? [])
          if (!seen.has(next)) {
            seen.add(next);
            queue.push(next);
          }
      }
      memo.set(from, seen);
    }
    return seen.has(to);
  };
}

export function modelEnv(def: ModelDefinition, opts: ModelEnvOptions = {}): FormulaEnv {
  const dims = new Map(def.dimensions.map((d) => [d.id, d]));
  const measures = new Map(def.measures.map((m) => [m.id, m]));
  const calcs = new Map<string, Calculation>();
  for (const c of def.calculations ?? []) calcs.set(c.id, c);
  for (const c of opts.extra ?? []) if (!calcs.has(c.id)) calcs.set(c.id, c);
  const tables = new Map(def.tables.map((t) => [refKey(t.ref), t.label]));
  const reaches = reachability(def);
  const columnKind = opts.columnKind ?? (() => null);
  return {
    dimension(id) {
      const d = dims.get(id);
      return d && { id: d.id, label: d.label, kind: d.kind, table: refKey(d.table) };
    },
    measure(id): EnvMeasure | undefined {
      const p = parseMeasureRef(id, measures);
      if (!p) return undefined;
      const base = p.measure;
      const known = base.column === null ? null : columnKind(base);
      const fallback: Kind | null =
        base.column === null
          ? null
          : base.aggregation === "sum" || base.aggregation === "avg"
            ? "number"
            : null;
      const rowKind = known ?? fallback;
      const allowed = aggregationsFor(base, known);
      if (!allowed.includes(p.aggregation)) return undefined;
      const ordered = p.aggregation === "min" || p.aggregation === "max";
      return {
        id,
        label: p.aggregation === base.aggregation ? base.label : `${base.label}~${p.aggregation}`,
        kind: ordered ? (rowKind ?? "number") : "number",
        table: refKey(base.table),
        rowKind: base.column === null ? null : (rowKind ?? "number"),
        plain: id === base.id,
      };
    },
    calculation: (id) => calcs.get(id),
    reaches: (from, to) => from === to || reaches(from, to),
    tableLabel: (key) => tables.get(key) ?? key,
  };
}

export type IdProblem = { id: string; code: string; message: string };

/**
 * Identity rules: the scope's prefix, no `~`, unique, and never equal to any model table,
 * field, join, hierarchy or (for report calculations) model calculation id.
 */
export function identityProblems(
  calcs: readonly Calculation[],
  def: ModelDefinition,
  scope: "model" | "report",
): IdProblem[] {
  const prefix = scope === "model" ? MODEL_CALC_PREFIX : REPORT_CALC_PREFIX;
  const taken = new Set<string>([
    ...def.tables.map((t) => t.id),
    ...def.dimensions.map((d) => d.id),
    ...def.measures.map((m) => m.id),
    ...def.joins.map((j) => j.id),
    ...def.hierarchies.map((h) => h.id),
    ...(scope === "report" ? (def.calculations ?? []).map((c) => c.id) : []),
  ]);
  // `<id>~<aggregation>` names an aggregation of `<id>`, so no model id may already read so.
  for (const id of [...taken]) if (id.includes("~")) taken.add(id.slice(0, id.lastIndexOf("~")));
  const problems: IdProblem[] = [];
  const seen = new Set<string>();
  for (const c of calcs) {
    if (!c.id.startsWith(prefix) || c.id.includes("~"))
      problems.push({
        id: c.id,
        code: "calculation_id",
        message: `Calculation id "${c.id}" must start ${prefix} and contain no ~`,
      });
    else if (taken.has(c.id))
      problems.push({
        id: c.id,
        code: "calculation_id",
        message: `Calculation id "${c.id}" is already used by the model`,
      });
    else if (seen.has(c.id))
      problems.push({
        id: c.id,
        code: "duplicate_id",
        message: `Two calculations share the id "${c.id}"`,
      });
    seen.add(c.id);
  }
  return problems;
}

/** A field that formulas can reference, for label conversion and the editor's field list. */
export type NamedField = { id: string; label: string; table?: string };

const fold = (s: string) => s.trim().toLowerCase();
const AGG_SUFFIX = /^(.*)~(sum|avg|min|max|count|count_distinct)$/;

/** Unique display text per field: its label, or `Table › Label` when labels clash. */
export function displayNames(fields: readonly NamedField[]): Map<string, string> {
  const byLabel = new Map<string, NamedField[]>();
  for (const f of fields) byLabel.set(fold(f.label), [...(byLabel.get(fold(f.label)) ?? []), f]);
  const out = new Map<string, string>();
  for (const f of fields) {
    const clash = (byLabel.get(fold(f.label)) ?? []).length > 1;
    out.set(f.id, clash && f.table ? `${f.table} › ${f.label}` : f.label);
  }
  return out;
}

/** Stored text (ids) to display text (labels); unknown ids are kept as they are. */
export function toLabels(text: string, fields: readonly NamedField[]): string {
  const names = displayNames(fields);
  return (
    mapRefs(text, (id) => {
      const hit = names.get(id);
      if (hit) return hit;
      const m = AGG_SUFFIX.exec(id);
      const base = m && names.get(m[1] as string);
      return base ? `${base}~${m[2]}` : null;
    }) ?? text
  );
}

/** Resolves text typed between brackets: a display name, a label, or an id. */
export function labelResolver(
  fields: readonly NamedField[],
): (inner: string) => string | { error: string } {
  const names = displayNames(fields);
  const byName = new Map<string, string[]>();
  const byId = new Set(fields.map((f) => f.id));
  const add = (key: string, id: string) => {
    const list = byName.get(key) ?? [];
    if (!list.includes(id)) byName.set(key, [...list, id]);
  };
  for (const f of fields) {
    add(fold(names.get(f.id) as string), f.id);
    add(fold(f.label), f.id);
  }
  const one = (inner: string): string | { error: string } | null => {
    if (byId.has(inner)) return inner;
    const ids = byName.get(fold(inner));
    if (!ids?.length) return null;
    if (ids.length > 1)
      return {
        error: `[${inner}] matches more than one field; name its table, like [${names.get(ids[0] as string)}]`,
      };
    return ids[0] as string;
  };
  return (inner) => {
    const hit = one(inner);
    if (hit) return hit;
    const m = AGG_SUFFIX.exec(inner);
    if (m) {
      const base = one(m[1] as string);
      if (typeof base === "string") return `${base}~${m[2] as Aggregation}`;
      if (base) return base;
    }
    return inner; // unknown: the checker reports it by name
  };
}

/** Display text (labels) to stored text (ids); null when the text can't be tokenized. */
export function toIds(text: string, fields: readonly NamedField[]): string | null {
  const resolve = labelResolver(fields);
  return mapRefs(text, (inner) => {
    const r = resolve(inner);
    return typeof r === "string" ? r : null;
  });
}

/** Model fields and calculations as formula fields, labelled for display. */
export function namedFields(
  def: ModelDefinition,
  extra: readonly Calculation[] = [],
): NamedField[] {
  const tables = new Map(def.tables.map((t) => [refKey(t.ref), t.label]));
  return [
    ...def.dimensions.map((d) => ({
      id: d.id,
      label: d.label,
      table: tables.get(refKey(d.table)),
    })),
    ...def.measures.map((m) => ({ id: m.id, label: m.label, table: tables.get(refKey(m.table)) })),
    ...(def.calculations ?? []).map((c) => ({ id: c.id, label: c.label, table: "Model" })),
    ...extra.map((c) => ({ id: c.id, label: c.label, table: "Report" })),
  ];
}
