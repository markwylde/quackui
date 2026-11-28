import {
  type BindingStamp,
  type Dimension,
  type InferenceReview,
  type InferenceSuggestion,
  type Measure,
  type ModelDefinition,
  type ModelDetailResponse,
  type ModelSourceBinding,
  refKey,
} from "@quackui/shared";

export type Draft = {
  name: string;
  description: string;
  sources: ModelSourceBinding[];
  definition: ModelDefinition;
  stamps?: BindingStamp[];
  review?: InferenceReview;
  suggestions?: InferenceSuggestion[];
  expectedVersion?: number;
  modelId?: string;
  lockedAliases?: string[];
};

export type ModelEditSession = { base: Draft; draft: Draft };

export function draftFromVersion({ model, version }: ModelDetailResponse): Draft {
  return {
    name: model.name,
    description: model.description ?? "",
    sources: version.sources.map(({ alias, sourceId }) => ({ alias, sourceId })),
    stamps: version.sources
      .filter((s) => s.fingerprint)
      .map(({ alias, sourceId, fingerprint }) => ({ alias, sourceId, fingerprint })),
    review: version.review,
    definition: version.definition,
    expectedVersion: version.version,
    modelId: model.id,
    lockedAliases: version.sources.map((s) => s.alias),
  };
}

export const sameBinding = (a: ModelSourceBinding, b: ModelSourceBinding) =>
  a.alias === b.alias && a.sourceId === b.sourceId;

export type FieldReplacement =
  | { kind: "dimensions"; field: Dimension }
  | { kind: "measures"; field: Measure };

/** A repair keeps the original ID. Fold an unpublished inference addition into that field. */
export function repairField(draft: Draft, base: Draft, replacement: FieldReplacement): Draft {
  const { kind, field } = replacement;
  const { definition, review } = draft;
  const before = definition[kind].find((entry) => entry.id === field.id);
  if (!before) return draft;

  const sameField = (entry: Dimension | Measure) =>
    refKey(entry.table) === refKey(field.table) &&
    entry.column === field.column &&
    (!("aggregation" in field) ||
      ("aggregation" in entry && entry.aggregation === field.aggregation));
  const matchingSuggestions =
    draft.suggestions?.filter(
      (s) =>
        s.kind === kind && (s.kind === "dimensions" || s.kind === "measures") && sameField(s.item),
    ) ?? [];
  const candidates = new Set(matchingSuggestions.map((s) => s.key));
  const suggestedIds = new Set(review?.offered.map((entry) => entry.itemId));
  const duplicates = new Set(
    definition[kind]
      .filter(
        (entry) =>
          entry.id !== field.id &&
          sameField(entry) &&
          suggestedIds.has(entry.id) &&
          !base.definition[kind].some((original) => original.id === entry.id),
      )
      .map((entry) => entry.id),
  );
  const redirect = new Set([...duplicates, ...matchingSuggestions.map((s) => s.item.id)]);
  const resolved = (id: string) => (redirect.has(id) ? field.id : id);
  const adopted = (review?.offered ?? []).map((entry) => {
    if ((entry.itemId && duplicates.has(entry.itemId)) || candidates.has(entry.key)) {
      candidates.add(entry.key);
      return { ...entry, itemId: field.id };
    }
    return entry;
  });
  const dismissed = new Set(review?.dismissed);
  for (const entry of review?.offered ?? []) {
    if (candidates.has(entry.key)) dismissed.delete(entry.key);
    else if (entry.itemId === field.id && before.column !== field.column) dismissed.add(entry.key);
  }
  const next: ModelDefinition = {
    ...definition,
    [kind]: definition[kind]
      .filter((entry) => !duplicates.has(entry.id))
      .map((entry) => (entry.id === field.id ? field : entry)),
  };
  if (kind === "dimensions" && duplicates.size) {
    next.hierarchies = next.hierarchies
      .map((hierarchy) => ({ ...hierarchy, levels: [...new Set(hierarchy.levels.map(resolved))] }))
      .filter((hierarchy) => hierarchy.levels.length >= 2);
    next.measures = next.measures.map((measure) =>
      measure.additivity.kind === "semi_additive"
        ? {
            ...measure,
            additivity: { ...measure.additivity, over: resolved(measure.additivity.over) },
          }
        : measure,
    );
  }
  const suggestions = draft.suggestions?.map((s): InferenceSuggestion => {
    if (kind !== "dimensions" || !redirect.size) return s;
    if (s.kind === "hierarchies")
      return { ...s, item: { ...s.item, levels: s.item.levels.map(resolved) } };
    if (s.kind === "measures" && s.item.additivity.kind === "semi_additive")
      return {
        ...s,
        item: {
          ...s.item,
          additivity: { ...s.item.additivity, over: resolved(s.item.additivity.over) },
        },
      };
    return s;
  });
  return {
    ...draft,
    definition: next,
    review: review && { ...review, offered: adopted, dismissed: [...dismissed] },
    suggestions,
  };
}
