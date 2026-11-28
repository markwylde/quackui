import type {
  InferenceSuggestion,
  ModelDefinition,
  ModelSourceBinding,
  TableRef,
} from "./models.ts";

type ItemOf<T> = T extends InferenceSuggestion ? Pick<T, "kind" | "item"> : never;
export type ModelItem = ItemOf<InferenceSuggestion>;

export function modelItems(def: ModelDefinition): ModelItem[] {
  return [
    ...def.tables.map((item) => ({ kind: "tables" as const, item })),
    ...def.dimensions.map((item) => ({ kind: "dimensions" as const, item })),
    ...def.measures.map((item) => ({ kind: "measures" as const, item })),
    ...def.joins.map((item) => ({ kind: "joins" as const, item })),
    ...def.hierarchies.map((item) => ({ kind: "hierarchies" as const, item })),
  ];
}

export function appendModelItem(def: ModelDefinition, entry: ModelItem) {
  switch (entry.kind) {
    case "tables":
      def.tables.push(entry.item);
      break;
    case "dimensions":
      def.dimensions.push(entry.item);
      break;
    case "measures":
      def.measures.push(entry.item);
      break;
    case "joins":
      def.joins.push(entry.item);
      break;
    case "hierarchies":
      def.hierarchies.push(entry.item);
      break;
  }
}

export function modelItemTables(entry: ModelItem, def: ModelDefinition): TableRef[] {
  switch (entry.kind) {
    case "tables":
      return [entry.item.ref];
    case "joins":
      return [entry.item.from.table, entry.item.to.table];
    case "hierarchies":
      return entry.item.levels.flatMap((id) => {
        const level = def.dimensions.find((dimension) => dimension.id === id);
        return level ? [level.table] : [];
      });
    default:
      return [entry.item.table];
  }
}

type ScopedTable = ["table", string | null, string, string, string];

export function scopedTable(ref: TableRef, sources: ModelSourceBinding[]): ScopedTable {
  return [
    "table",
    sources.find((b) => b.alias === ref.alias)?.sourceId ?? null,
    ref.alias,
    ref.schema,
    ref.table,
  ];
}

export function semanticItemKey(
  entry: ModelItem,
  def: ModelDefinition,
  sources: ModelSourceBinding[],
) {
  const table = (ref: TableRef) => scopedTable(ref, sources);
  switch (entry.kind) {
    case "tables":
      return JSON.stringify(table(entry.item.ref));
    case "dimensions":
      return JSON.stringify(["dimension", table(entry.item.table), entry.item.column]);
    case "measures":
      return JSON.stringify([
        "measure",
        table(entry.item.table),
        entry.item.column,
        entry.item.aggregation,
      ]);
    case "joins":
      return JSON.stringify([
        "join",
        table(entry.item.from.table),
        entry.item.from.columns,
        table(entry.item.to.table),
        entry.item.to.columns,
      ]);
    case "hierarchies":
      return JSON.stringify([
        "hierarchy",
        entry.item.levels.map((id) => {
          const level = def.dimensions.find((dimension) => dimension.id === id);
          return level ? [table(level.table), level.column] : ["missing", id];
        }),
      ]);
  }
}

export function uniqueModelItemId(id: string, reserved: Set<string>): string {
  if (id.length <= 300 && !reserved.has(id)) return id;
  for (let n = 2; ; n++) {
    const suffix = `~${n}`;
    const candidate = id.slice(0, 300 - suffix.length) + suffix;
    if (!reserved.has(candidate)) return candidate;
  }
}

export function emptyModelDefinition(): ModelDefinition {
  return { tables: [], dimensions: [], measures: [], joins: [], hierarchies: [] };
}

export function emptyInferenceReview() {
  return { offered: [], dismissed: [], inventories: [] };
}

/** Remap references to a dimension while leaving the published side untouched. */
export function remapModelItem(
  entry: ModelItem,
  id: string,
  dimensions: Map<string, string>,
): ModelItem {
  switch (entry.kind) {
    case "hierarchies":
      return {
        ...entry,
        item: {
          ...entry.item,
          id,
          levels: entry.item.levels.map((level) => dimensions.get(level) ?? level),
        },
      };
    case "measures": {
      const additivity = entry.item.additivity;
      return {
        ...entry,
        item: {
          ...entry.item,
          id,
          additivity:
            additivity.kind === "semi_additive"
              ? { ...additivity, over: dimensions.get(additivity.over) ?? additivity.over }
              : additivity,
        },
      };
    }
    default:
      return { ...entry, item: { ...entry.item, id } } as ModelItem;
  }
}
