/** Column access: the part of a model a user may see, and which of its fields are masked. */
import { mapRefs } from "@quackui/formula";
import {
  type Calculation,
  type ColumnAccess,
  type ColumnRef,
  columnKey,
  columnRefKey,
  type ModelDefinition,
  type TableRef,
} from "@quackui/shared";

/** One form per meaning: sorted and de-duplicated, and a hidden column isn't also masked. */
export function canonicalColumnAccess(access: ColumnAccess): ColumnAccess {
  const sorted = (cols: ColumnRef[], skip = new Set<string>()) => {
    const byKey = new Map(
      cols.map((c) => [
        columnRefKey(c),
        { alias: c.alias, schema: c.schema, table: c.table, column: c.column },
      ]),
    );
    return [...byKey]
      .filter(([k]) => !skip.has(k))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, c]) => c);
  };
  const hidden = sorted(access.hidden);
  return { hidden, masked: sorted(access.masked, new Set(hidden.map(columnRefKey))) };
}

/** The field ids a formula's text names; null when it can't be tokenized. */
function references(formula: string): string[] | null {
  const ids: string[] = [];
  const read = mapRefs(formula, (id) => {
    ids.push(id);
    return null;
  });
  return read === null ? null : ids;
}

/** `<id>~<aggregation>` names an aggregation of `<id>`. */
const withBase = (id: string) => {
  const at = id.lastIndexOf("~");
  return at > 0 ? [id, id.slice(0, at)] : [id];
};

/**
 * The calculations that depend on a field of `seeds`, directly or through each other. Read from
 * the formula text, so one that fails to check is still covered; one that can't be read counts
 * as depending on everything.
 */
export function dependentCalculations(
  calcs: readonly Calculation[],
  seeds: ReadonlySet<string>,
): Set<string> {
  const out = new Set<string>();
  if (!seeds.size) return out;
  const refs = calcs.map((c) => [c.id, references(c.formula)] as const);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [id, ids] of refs) {
      if (out.has(id)) continue;
      const hit =
        ids === null || ids.some((r) => withBase(r).some((x) => seeds.has(x) || out.has(x)));
      if (!hit) continue;
      out.add(id);
      grew = true;
    }
  }
  return out;
}

/** Whether a field id, or the field it aggregates, is in `fields`. */
export const namesField = (fields: ReadonlySet<string>, id: string) =>
  withBase(id).some((x) => fields.has(x));

export type VisibleModel = {
  /** The definition without hidden fields. */
  definition: ModelDefinition;
  hidden: Set<string>;
  masked: Set<string>;
};

/** Dimensions, measures and calculations that read one of `columns`, directly or not. */
function fieldsReading(def: ModelDefinition, columns: readonly ColumnRef[]): Set<string> {
  const out = new Set<string>();
  if (!columns.length) return out;
  const keys = new Set(columns.map(columnRefKey));
  const reads = (t: TableRef, c: string | null) => c !== null && keys.has(columnKey(t, c));
  for (const d of def.dimensions) if (reads(d.table, d.column)) out.add(d.id);
  for (const m of def.measures) {
    // A semi-additive measure's value is chosen by its date column.
    const over = m.additivity.kind === "semi_additive" ? m.additivity.over : null;
    if (reads(m.table, m.column) || (over !== null && out.has(over))) out.add(m.id);
  }
  for (const id of dependentCalculations(def.calculations ?? [], out)) out.add(id);
  return out;
}

/**
 * What a user sees of a model. Hidden fields are gone, so whatever reads the definition treats
 * them like fields that don't exist. Joins stay: queries need them.
 */
export function visibleModel(def: ModelDefinition, access: ColumnAccess): VisibleModel {
  if (!access.hidden.length && !access.masked.length)
    return { definition: def, hidden: new Set(), masked: new Set() };
  const hidden = fieldsReading(def, access.hidden);
  const masked = fieldsReading(def, access.masked);
  for (const id of hidden) masked.delete(id);
  if (!hidden.size) return { definition: def, hidden, masked };
  const seen = <T extends { id: string }>(items: T[]) => items.filter((i) => !hidden.has(i.id));
  const definition: ModelDefinition = {
    ...def,
    dimensions: seen(def.dimensions),
    measures: seen(def.measures),
    hierarchies: def.hierarchies
      .map((h) => ({ ...h, levels: h.levels.filter((l) => !hidden.has(l)) }))
      .filter((h) => h.levels.length >= 2),
    ...(def.calculations ? { calculations: seen(def.calculations) } : {}),
  };
  return { definition, hidden, masked };
}
