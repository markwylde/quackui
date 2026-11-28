import {
  appendModelItem,
  type BindingStamp,
  type DraftResponse,
  emptyInferenceReview,
  emptyModelDefinition,
  type InferenceReview,
  type InferenceSuggestion,
  type ModelDefinition,
  type ModelItem,
  type ModelSourceBinding,
  modelItems,
  modelItemTables,
  type Problem,
  type RefreshModelResponse,
  refKey,
  remapModelItem,
  scopedTable,
  semanticItemKey,
  uniqueModelItemId,
} from "@quackui/shared";
import { infer } from "./infer.ts";
import { type SourceCatalogs, validate } from "./validate.ts";

export type PublishedDefinition = { definition: ModelDefinition; sources: ModelSourceBinding[] };

const tableIdentity = (schema: string, table: string) => JSON.stringify(["table", schema, table]);
const columnIdentity = (schema: string, table: string, column: string) =>
  JSON.stringify(["column", schema, table, column]);

const keyIdentity = (schema: string, table: string, columns: string[]) =>
  JSON.stringify(["key", schema, table, [...columns].sort()]);

function inventories(
  catalogs: SourceCatalogs,
  stamps: BindingStamp[],
): InferenceReview["inventories"] {
  return stamps.map((stamp) => ({
    ...stamp,
    items: (catalogs[stamp.alias]?.catalog.tables ?? [])
      .flatMap((table) => [
        tableIdentity(table.schema, table.name),
        ...table.columns.map((c) => columnIdentity(table.schema, table.name, c.name)),
        ...[table.primaryKey, ...table.uniqueKeys].flatMap((columns) =>
          columns ? [keyIdentity(table.schema, table.name, columns)] : [],
        ),
        ...table.foreignKeys.map((fk) =>
          JSON.stringify([
            "foreign_key",
            table.schema,
            table.name,
            fk.columns,
            fk.refSchema,
            fk.refTable,
            fk.refColumns,
          ]),
        ),
      ])
      .sort(),
  }));
}

export function initialDraft(catalogs: SourceCatalogs, stamps: BindingStamp[]): DraftResponse {
  const sources = stamps.map(({ alias, sourceId }) => ({ alias, sourceId }));
  const definition = infer(catalogs);
  return {
    sources,
    definition,
    stamps,
    review: {
      offered: modelItems(definition).map((entry) => ({
        key: semanticItemKey(entry, definition, sources),
        itemId: entry.item.id,
      })),
      dismissed: [],
      inventories: inventories(catalogs, stamps),
    },
  };
}

function physicalIdentities(entry: ModelItem, inferred: ModelDefinition): [string, string][] {
  const column = (
    ref: { alias: string; schema: string; table: string },
    name: string,
  ): [string, string] => [ref.alias, columnIdentity(ref.schema, ref.table, name)];
  switch (entry.kind) {
    case "tables": {
      const { alias, schema, table } = entry.item.ref;
      return [[alias, tableIdentity(schema, table)]];
    }
    case "dimensions":
      return [column(entry.item.table, entry.item.column)];
    case "measures": {
      const { alias, schema, table } = entry.item.table;
      return entry.item.column === null
        ? [[alias, tableIdentity(schema, table)]]
        : [column(entry.item.table, entry.item.column)];
    }
    case "joins": {
      const { from, to } = entry.item;
      const { alias, schema, table } = from.table;
      return [
        ...from.columns.map((c) => column(from.table, c)),
        ...to.columns.map((c) => column(to.table, c)),
        [to.table.alias, keyIdentity(to.table.schema, to.table.table, to.columns)],
        ...(alias === to.table.alias
          ? [
              [
                alias,
                JSON.stringify([
                  "foreign_key",
                  schema,
                  table,
                  from.columns,
                  to.table.schema,
                  to.table.table,
                  to.columns,
                ]),
              ] as [string, string],
            ]
          : []),
      ];
    }
    case "hierarchies":
      if (!entry.item.levels.length) return [];
      return entry.item.levels.flatMap((level) => {
        const dimension = inferred.dimensions.find((d) => d.id === level);
        return dimension ? [column(dimension.table, dimension.column)] : [];
      });
  }
}

export function sourceOwners(
  entry: ModelItem,
  definition: ModelDefinition,
  sources: ModelSourceBinding[],
) {
  return [
    ...new Set(
      modelItemTables(entry, definition).map(
        (t) => sources.find((b) => b.alias === t.alias)?.sourceId ?? "",
      ),
    ),
  ]
    .sort()
    .join(",");
}

const problemKey = (problem: Problem) => JSON.stringify(problem);

/** Validate the proposed item with only the table/level context it depends on. */
function proposalProblems(
  proposal: ModelItem,
  definition: ModelDefinition,
  tablesByRef: Map<string, ModelDefinition["tables"][number]>,
  dimensionsById: Map<string, ModelDefinition["dimensions"][number]>,
  catalogs: SourceCatalogs,
): Problem[] {
  const candidate = emptyModelDefinition();
  if (proposal.kind === "tables") return [];
  const levelIds =
    proposal.kind === "hierarchies"
      ? proposal.item.levels
      : proposal.kind === "measures" && proposal.item.additivity.kind === "semi_additive"
        ? [proposal.item.additivity.over]
        : [];
  for (const id of new Set(levelIds)) {
    const dimension = dimensionsById.get(id);
    if (dimension) candidate.dimensions.push(dimension);
  }
  const tableRefs = [...new Set(modelItemTables(proposal, candidate).map(refKey))];
  for (const key of tableRefs) {
    const table = tablesByRef.get(key);
    if (table) candidate.tables.push(table);
  }
  let baseline: Set<string> | undefined;
  if (proposal.kind === "joins") {
    candidate.joins = [...definition.joins];
    baseline = new Set(validate(candidate, catalogs).map(problemKey));
  } else if (levelIds.length) {
    candidate.joins = definition.joins;
  }
  appendModelItem(candidate, proposal);
  return validate(candidate, catalogs).filter(
    (problem) =>
      problem.code !== "unreviewed" &&
      problem.code !== "no_measures" &&
      (problem.itemId === proposal.item.id || (baseline && !baseline.has(problemKey(problem)))),
  );
}

export function reconcileInference({
  draft,
  sources,
  catalogs,
  stamps,
  review = emptyInferenceReview(),
  history = [],
  base,
  previousSources,
}: {
  draft: ModelDefinition;
  sources: ModelSourceBinding[];
  catalogs: SourceCatalogs;
  stamps: BindingStamp[];
  review?: InferenceReview;
  history?: PublishedDefinition[];
  base?: PublishedDefinition;
  previousSources?: ModelSourceBinding[];
}): RefreshModelResponse {
  const inferred = infer(catalogs);
  const definition = emptyModelDefinition();
  const replacedAliases = (priorSources: ModelSourceBinding[]) =>
    new Set(
      sources
        .filter((current) => {
          const prior = priorSources.find((binding) => binding.alias === current.alias);
          return prior && prior.sourceId !== current.sourceId;
        })
        .map((binding) => binding.alias),
    );
  const reviewedSources = [...review.inventories, ...(base?.sources ?? [])];
  const stale = replacedAliases(previousSources ?? reviewedSources);
  const replaced = replacedAliases(reviewedSources);
  const retained = modelItems(draft).filter(
    (entry) => !modelItemTables(entry, draft).some((ref) => stale.has(ref.alias)),
  );
  for (const entry of retained) appendModelItem(definition, entry);
  // Calculations are kept as they are, ids and all: a broken one is flagged, never removed.
  if (draft.calculations?.length) definition.calculations = [...draft.calculations];
  const reserved = new Set([
    ...modelItems(draft).map((entry) => entry.item.id),
    ...review.offered.flatMap((entry) => entry.itemId ?? []),
    ...history.flatMap(({ definition }) => modelItems(definition).map((entry) => entry.item.id)),
  ]);
  const tablesByRef = new Map(definition.tables.map((table) => [refKey(table.ref), table]));
  const inferredRoles = new Map(inferred.tables.map((table) => [refKey(table.ref), table.role]));
  const byId = new Map(retained.map((entry) => [entry.item.id, entry]));
  const dimensionsById = new Map(
    definition.dimensions.map((dimension) => [dimension.id, dimension]),
  );
  const byKey = new Map(
    retained.map((entry) => [semanticItemKey(entry, definition, sources), entry]),
  );
  const adopted = new Map(review.offered.map((entry) => [entry.key, entry.itemId]));
  const dismissed = new Set(review.dismissed);
  const inventory = inventories(catalogs, stamps);
  const old = new Map(review.inventories.map((entry) => [entry.alias, entry]));
  const current = new Map(inventory.map((entry) => [entry.alias, new Set(entry.items)]));
  const oldItems = new Map(review.inventories.map((entry) => [entry.alias, new Set(entry.items)]));
  const bindingIds = new Map(sources.map(({ alias, sourceId }) => [alias, sourceId]));
  const suggestions: InferenceSuggestion[] = [];
  const dimensions = new Map<string, string>();
  const blockedDimensions = new Set<string>();
  const ignoredTables = new Set(
    definition.tables.filter((t) => t.role === "ignored").map((t) => refKey(t.ref)),
  );
  const previousItems = new Map(
    base
      ? modelItems(base.definition).map(
          (entry) => [semanticItemKey(entry, base.definition, base.sources), entry] as const,
        )
      : [],
  );
  const inferredItems = modelItems(inferred);
  const inferKeys = new Set(
    inferredItems.map((entry) => semanticItemKey(entry, inferred, sources)),
  );
  // Establish table, dimension and join dependencies before measures and hierarchies.
  const proposals = [
    ...inferredItems.filter((entry) => entry.kind !== "measures" && entry.kind !== "hierarchies"),
    ...inferredItems.filter((entry) => entry.kind === "measures" || entry.kind === "hierarchies"),
  ];
  for (const entry of proposals) {
    const { item, kind } = entry;
    const key = semanticItemKey(entry, inferred, sources);
    const knownId = adopted.get(key);
    const recorded = knownId && byId.get(knownId);
    const original =
      recorded &&
      sourceOwners(recorded, definition, sources) === sourceOwners(entry, inferred, sources)
        ? recorded
        : undefined;
    const exact = byKey.get(key);
    const occupied = byId.get(item.id);
    // Legacy drafts do not have origins. A same-source, same-column occupant of the generated
    // ID can represent a deliberate aggregation edit, but an unrelated ID collision cannot.
    const editedMeasure =
      kind === "measures" &&
      occupied?.kind === "measures" &&
      occupied.item.column === entry.item.column &&
      refKey(occupied.item.table) === refKey(entry.item.table)
        ? occupied
        : undefined;
    const dimensionKey =
      kind === "measures" && entry.item.column !== null
        ? JSON.stringify(["dimension", scopedTable(entry.item.table, sources), entry.item.column])
        : undefined;
    const converted =
      dimensionKey && !inferKeys.has(dimensionKey) ? byKey.get(dimensionKey) : undefined;
    const matched = original || exact || editedMeasure || converted;
    if (matched) {
      adopted.set(key, matched.item.id);
      if (kind === "dimensions" && matched.kind === "dimensions")
        dimensions.set(item.id, matched.item.id);
      continue;
    }
    const tables = modelItemTables(entry, inferred);
    if (kind !== "tables" && tables.some((table) => ignoredTables.has(refKey(table)))) {
      if (kind === "dimensions") blockedDimensions.add(item.id);
      continue;
    }
    if (kind === "hierarchies" && entry.item.levels.some((id) => blockedDimensions.has(id)))
      continue;
    if (
      kind === "measures" &&
      entry.item.additivity.kind === "semi_additive" &&
      blockedDimensions.has(entry.item.additivity.over)
    )
      continue;

    const lastAdopted =
      knownId && tables.every((ref) => old.get(ref.alias)?.sourceId === bindingIds.get(ref.alias))
        ? knownId
        : undefined;
    const removedId = lastAdopted ?? previousItems.get(key)?.item.id;
    if (removedId && !byId.has(removedId)) dismissed.add(key);
    const id = uniqueModelItemId(item.id, reserved);
    reserved.add(id);
    if (kind === "dimensions") dimensions.set(item.id, id);
    const proposal = remapModelItem(entry, id, dimensions);
    const confirmed = physicalIdentities(entry, inferred).some(
      ([alias, identity]) =>
        old.get(alias)?.sourceId === bindingIds.get(alias) &&
        current.get(alias)?.has(identity) &&
        !oldItems.get(alias)?.has(identity),
    );
    const failures = proposalProblems(proposal, definition, tablesByRef, dimensionsById, catalogs);
    const home = kind === "measures" && tablesByRef.get(refKey(entry.item.table));
    if (home && home.role !== inferredRoles.get(refKey(home.ref))) {
      failures.push({
        code: "table_role_changed",
        message: `Review the measure against the retained ${home.role} role of ${home.label}`,
        itemId: id,
      });
    }
    if (
      (confirmed || tables.some((table) => replaced.has(table.alias))) &&
      !dismissed.has(key) &&
      !adopted.has(key) &&
      !failures.length
    ) {
      appendModelItem(definition, proposal);
      if (proposal.kind === "tables") tablesByRef.set(refKey(proposal.item.ref), proposal.item);
      if (proposal.kind === "dimensions") dimensionsById.set(proposal.item.id, proposal.item);
      adopted.set(key, id);
      continue;
    }
    suggestions.push({
      ...proposal,
      key,
      ...(failures.length ? { problems: failures } : {}),
    } as InferenceSuggestion);
    if (!adopted.has(key)) adopted.set(key, undefined);
  }

  return {
    sources,
    definition,
    stamps,
    suggestions,
    review: {
      offered: [...adopted].map(([key, itemId]) => ({ key, ...(itemId ? { itemId } : {}) })),
      dismissed: [...dismissed],
      inventories: inventory,
    },
    problems: validate(definition, catalogs),
  };
}
