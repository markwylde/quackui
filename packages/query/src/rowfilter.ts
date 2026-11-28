/** Row filters: canonical form (D6) and resolution against a model definition (D3). */
import {
  type Dimension,
  type FilterValue,
  type ModelDefinition,
  type RowCondition,
  type RowFilter,
  refKey,
  rowValueFits,
} from "@quackui/shared";

const stable = (v: unknown) => JSON.stringify(v);
const byStable = <T>(a: T, b: T) => {
  const x = stable(a);
  const y = stable(b);
  return x < y ? -1 : x > y ? 1 : 0;
};
const unique = <T>(items: T[]) => {
  const seen = new Map<string, T>();
  for (const i of items) seen.set(stable(i), i);
  return [...seen.values()];
};

/**
 * One form per meaning: values, conditions and rules sorted and de-duplicated, open tables
 * sorted. Unrestricted and none each have a single form whatever produced them.
 */
export function canonicalRowFilter(filter: RowFilter): RowFilter {
  if (filter.kind !== "anyOf") return { kind: filter.kind };
  const rules = unique(
    filter.rules.map((rule) =>
      unique(
        rule.map(
          (c): RowCondition => ({
            dimension: c.dimension,
            table: { alias: c.table.alias, schema: c.table.schema, table: c.table.table },
            column: c.column,
            kind: c.kind,
            values: unique<FilterValue>(c.values).sort(byStable),
          }),
        ),
      ).sort(byStable),
    ),
  ).sort(byStable);
  if (!rules.length) return { kind: "none" };
  return { kind: "anyOf", rules, openTables: [...new Set(filter.openTables)].sort() };
}

/** A rule condition with its dimension resolved from the model definition. */
export type ResolvedCondition = { dim: Dimension; values: FilterValue[] };

export type ResolvedRowFilter =
  | { kind: "unrestricted" }
  | { kind: "none" }
  | { kind: "anyOf"; rules: ResolvedCondition[][]; tables: string[]; openTables: Set<string> };

/**
 * Resolve rule dimensions against the definition's own dimensions only, never anything a query
 * or report supplies. A missing dimension, or one whose table, column or kind differs from the
 * binding recorded with the rule, makes the filter invalid.
 */
export function resolveRowFilter(
  def: ModelDefinition,
  filter: RowFilter,
): ResolvedRowFilter | { invalid: true } {
  if (filter.kind !== "anyOf") return { kind: filter.kind };
  const dims = new Map(def.dimensions.map((d) => [d.id, d]));
  const rules: ResolvedCondition[][] = [];
  const tables = new Set<string>();
  for (const rule of filter.rules) {
    const out: ResolvedCondition[] = [];
    for (const c of rule) {
      const dim = dims.get(c.dimension);
      if (
        !dim ||
        refKey(dim.table) !== refKey(c.table) ||
        dim.column !== c.column ||
        dim.kind !== c.kind ||
        !c.values.every((v) => rowValueFits(dim.kind, v))
      )
        return { invalid: true };
      tables.add(refKey(dim.table));
      out.push({ dim, values: c.values });
    }
    rules.push(out);
  }
  if (!rules.length) return { kind: "none" };
  return { kind: "anyOf", rules, tables: [...tables], openTables: new Set(filter.openTables) };
}
