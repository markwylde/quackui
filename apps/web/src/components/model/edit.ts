import { humanize } from "@quackui/catalog/infer";
import { kindOfType, type SourceCatalogs } from "@quackui/catalog/validate";
import {
  type CatalogColumn,
  type Dimension,
  dimensionId,
  type Inference,
  keyPart,
  type Measure,
  type ModelDefinition,
  type ModelTable,
  refKey,
  type TableRef,
} from "@quackui/shared";

export const byYou: Inference = { confidence: "sure", reason: "added by you", reviewed: true };

export function catalogColumns(catalogs: SourceCatalogs | null, ref: TableRef): CatalogColumn[] {
  const t = catalogs?.[ref.alias]?.catalog.tables.find(
    (x) => x.schema === ref.schema && x.name === ref.table,
  );
  return t?.columns.filter((c) => c.supported) ?? [];
}

export function newDimension(table: ModelTable, column: CatalogColumn): Dimension {
  return {
    id: dimensionId(table.ref, column.name),
    label: humanize(column.name),
    table: table.ref,
    column: column.name,
    kind: kindOfType(column.type) ?? "text",
    folder: table.label,
    inference: byYou,
  };
}

export function newMeasure(
  table: ModelTable,
  column: string | null,
  aggregation: Measure["aggregation"],
): Measure {
  const label = column === null ? `${table.label} count` : `${humanize(column)} (${aggregation})`;
  return {
    id: `m:${refKey(table.ref)}.${column === null ? "*" : keyPart(column)}.${aggregation}`,
    label,
    table: table.ref,
    column,
    aggregation: column === null ? "count" : aggregation,
    additivity: {
      kind: aggregation === "sum" || aggregation === "count" ? "additive" : "non_additive",
    },
    folder: table.label,
    inference: byYou,
  };
}

/** Remove a table and everything that refers to it. */
export function removeTable(def: ModelDefinition, tableId: string): ModelDefinition {
  const table = def.tables.find((t) => t.id === tableId);
  if (!table) return def;
  const key = refKey(table.ref);
  return removeReferences(
    def,
    (ref) => refKey(ref) === key,
    (entry) => entry.id === tableId,
  );
}

/** Remove every reference to a source alias, even when its table is missing from the draft. */
export function removeAlias(def: ModelDefinition, alias: string): ModelDefinition {
  if (
    !def.tables.some((t) => t.ref.alias === alias) &&
    !def.dimensions.some((d) => d.table.alias === alias) &&
    !def.measures.some((m) => m.table.alias === alias) &&
    !def.joins.some((j) => j.from.table.alias === alias || j.to.table.alias === alias)
  )
    return def;
  const released = (ref: TableRef) => ref.alias === alias;
  return removeReferences(def, released, (table) => released(table.ref));
}

function removeReferences(
  def: ModelDefinition,
  removedRef: (ref: TableRef) => boolean,
  removedTable: (table: ModelTable) => boolean,
): ModelDefinition {
  const dims = def.dimensions.filter((d) => !removedRef(d.table));
  const keptDims = new Set(dims.map((d) => d.id));
  // Calculations stay: one left broken is flagged for repair, never removed silently.
  return {
    ...def,
    tables: def.tables.filter((t) => !removedTable(t)),
    dimensions: dims,
    measures: def.measures
      .filter((m) => !removedRef(m.table))
      .map((m) =>
        m.additivity.kind === "semi_additive" && !keptDims.has(m.additivity.over)
          ? { ...m, additivity: { kind: "non_additive" as const } }
          : m,
      ),
    joins: def.joins.filter((j) => !removedRef(j.from.table) && !removedRef(j.to.table)),
    hierarchies: def.hierarchies.filter((h) => h.levels.every((l) => keptDims.has(l))),
  };
}
