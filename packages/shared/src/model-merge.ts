import {
  appendModelItem,
  emptyInferenceReview,
  emptyModelDefinition,
  type ModelItem,
  modelItems,
  modelItemTables,
  remapModelItem,
  semanticItemKey,
  uniqueModelItemId,
} from "./inference-identity.ts";
import {
  ALIAS_PATTERN,
  type BindingStamp,
  type InferenceReview,
  type ModelDefinition,
  type ModelSourceBinding,
  type TableRef,
} from "./models.ts";

export type MergeDraft = {
  name: string;
  description?: string | null;
  definition: ModelDefinition;
  sources: ModelSourceBinding[];
  stamps: BindingStamp[];
  review?: InferenceReview;
};
export type MergeConflict = {
  key: string;
  label: string;
  kind: "edit" | "alias" | "review";
  alias?: string;
  local?: unknown;
  published?: unknown;
};
export type MergeChoices = Record<string, "local" | "published" | { alias: string }>;
export type MergeResult = {
  draft: MergeDraft;
  conflicts: MergeConflict[];
  unreviewedSources: ModelSourceBinding[];
};

function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((v, i) => equal(v, b[i]));
  if (
    !a ||
    !b ||
    typeof a !== "object" ||
    typeof b !== "object" ||
    Array.isArray(a) ||
    Array.isArray(b)
  )
    return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].every((key) =>
    equal(left[key], right[key]),
  );
}

const sameBinding = (a: ModelSourceBinding, b: ModelSourceBinding) =>
  a.alias === b.alias && a.sourceId === b.sourceId;

function mapReviewKey(
  key: string,
  binding: ModelSourceBinding,
  alias?: string,
): string | undefined {
  let removed = false;
  const visit = (value: unknown): unknown => {
    if (!Array.isArray(value)) return value;
    if (value[0] === "table" && value[1] === binding.sourceId && value[2] === binding.alias) {
      if (!alias) removed = true;
      return [value[0], value[1], alias, ...value.slice(3)];
    }
    return value.map(visit);
  };
  try {
    const scoped = visit(JSON.parse(key));
    return removed ? undefined : JSON.stringify(scoped);
  } catch {
    return key;
  }
}

function bindingRefs(entry: ModelItem, definition: ModelDefinition) {
  const refs = modelItemTables(entry, definition);
  if (entry.kind === "measures" && entry.item.additivity.kind === "semi_additive") {
    const { over } = entry.item.additivity;
    const date = definition.dimensions.find((dimension) => dimension.id === over);
    if (date) refs.push(date.table);
  }
  return refs;
}

function changeLocalBinding(
  draft: MergeDraft,
  binding: ModelSourceBinding,
  alias?: string,
  base?: ModelDefinition,
): MergeDraft {
  const definition: ModelDefinition = {
    ...emptyModelDefinition(),
    // Calculations reference fields by id, never aliases, so they carry over unchanged.
    ...(draft.definition.calculations ? { calculations: draft.definition.calculations } : {}),
  };
  const rewrite = (ref: TableRef): TableRef =>
    alias && ref.alias === binding.alias ? { ...ref, alias } : ref;
  const baseItems = base && new Map(modelItems(base).map((entry) => [entry.item.id, entry]));
  for (const entry of modelItems(draft.definition)) {
    if (!alias && bindingRefs(entry, draft.definition).some((ref) => ref.alias === binding.alias)) {
      const original = baseItems?.get(entry.item.id);
      if (
        base &&
        original?.kind === entry.kind &&
        !bindingRefs(original, base).some((ref) => ref.alias === binding.alias)
      ) {
        // Discard a reference to the local binding without discarding edits to an existing item.
        if (entry.kind === "measures" && original.kind === "measures") {
          appendModelItem(definition, {
            ...entry,
            item: {
              ...entry.item,
              table: original.item.table,
              additivity: original.item.additivity,
            },
          });
        } else if (entry.kind === "hierarchies" && original.kind === "hierarchies") {
          appendModelItem(definition, {
            ...entry,
            item: { ...entry.item, levels: original.item.levels },
          });
        } else if (entry.kind === "joins") {
          appendModelItem(definition, original);
        }
      }
      continue;
    }
    switch (entry.kind) {
      case "tables":
        appendModelItem(definition, {
          ...entry,
          item: { ...entry.item, ref: rewrite(entry.item.ref) },
        });
        break;
      case "joins":
        appendModelItem(definition, {
          ...entry,
          item: {
            ...entry.item,
            from: { ...entry.item.from, table: rewrite(entry.item.from.table) },
            to: { ...entry.item.to, table: rewrite(entry.item.to.table) },
          },
        });
        break;
      case "dimensions":
      case "measures":
        appendModelItem(definition, {
          ...entry,
          item: { ...entry.item, table: rewrite(entry.item.table) },
        } as ModelItem);
        break;
      default:
        appendModelItem(definition, entry);
    }
  }
  const rewriteBindings = <T extends ModelSourceBinding>(bindings: T[]): T[] =>
    bindings.flatMap((entry) =>
      sameBinding(entry, binding) ? (alias ? [{ ...entry, alias }] : []) : [entry],
    );
  const review = draft.review;
  return {
    ...draft,
    definition,
    sources: rewriteBindings(draft.sources),
    stamps: rewriteBindings(draft.stamps),
    ...(review && {
      review: {
        offered: review.offered.flatMap((entry) => {
          const key = mapReviewKey(entry.key, binding, alias);
          return key ? [{ ...entry, key }] : [];
        }),
        dismissed: review.dismissed.flatMap((entry) => mapReviewKey(entry, binding, alias) ?? []),
        inventories: rewriteBindings(review.inventories),
      },
    }),
  };
}

function usePublishedSourceAliases(local: MergeDraft, published: MergeDraft): MergeDraft {
  for (const binding of local.sources) {
    const latest = published.sources.find((entry) => entry.sourceId === binding.sourceId);
    if (
      latest &&
      latest.alias !== binding.alias &&
      !local.sources.some((entry) => entry.alias === latest.alias)
    ) {
      local = changeLocalBinding(local, binding, latest.alias);
    }
  }
  return local;
}

function itemLabel(entry: ModelItem) {
  return entry.kind === "joins"
    ? `Join from ${entry.item.from.table.table} to ${entry.item.to.table.table}`
    : entry.item.label;
}

export function mergeModelDrafts(
  base: MergeDraft,
  initialLocal: MergeDraft,
  published: MergeDraft,
  choices: MergeChoices = {},
): MergeResult {
  const conflicts: MergeConflict[] = [];
  const pick = <T>(
    key: string,
    label: string,
    original: T,
    local: T,
    latest: T,
    kind: MergeConflict["kind"] = "edit",
  ): T => {
    if (equal(local, latest) || equal(local, original)) return latest;
    if (equal(latest, original)) return local;
    if (choices[key] === "local") return local;
    if (choices[key] !== "published")
      conflicts.push({ key, label, kind, local, published: latest });
    return latest;
  };

  let local = usePublishedSourceAliases(initialLocal, published);
  const keepPublishedAliases = new Set<string>();
  const occupiedAliases = new Set(
    [...local.sources, ...published.sources].map((binding) => binding.alias),
  );
  for (const binding of local.sources) {
    const other = published.sources.find(
      (candidate) => candidate.alias === binding.alias && candidate.sourceId !== binding.sourceId,
    );
    const original = base.sources.find((candidate) => candidate.alias === binding.alias);
    if (!other || (original && (sameBinding(original, binding) || sameBinding(original, other))))
      continue;
    keepPublishedAliases.add(binding.alias);
    const key = `alias:${binding.alias}:${binding.sourceId}`;
    const choice = choices[key];
    if (
      typeof choice === "object" &&
      ALIAS_PATTERN.test(choice.alias) &&
      !occupiedAliases.has(choice.alias)
    ) {
      local = changeLocalBinding(local, binding, choice.alias);
      occupiedAliases.add(choice.alias);
    } else {
      local = changeLocalBinding(local, binding, undefined, base.definition);
      if (choice !== "published")
        conflicts.push({
          key,
          label: `Both sources use alias "${binding.alias}"`,
          kind: "alias",
          alias: binding.alias,
          local: binding,
          published: other,
        });
    }
  }

  local = usePublishedSourceAliases(local, published);
  const aliases = new Set(
    [...published.sources, ...local.sources, ...base.sources].map((binding) => binding.alias),
  );
  const sources = [...aliases].flatMap((alias) => {
    const original = base.sources.find((binding) => binding.alias === alias);
    const mine = local.sources.find((binding) => binding.alias === alias);
    const latest = published.sources.find((binding) => binding.alias === alias);
    if (keepPublishedAliases.has(alias)) return latest ? [latest] : [];
    const itemsAt = (draft: MergeDraft) =>
      modelItems(draft.definition).filter((entry) =>
        bindingRefs(entry, draft.definition).some((ref) => ref.alias === alias),
      );
    if (original && equal(mine, original) !== equal(latest, original)) {
      const unchangedBinding = equal(mine, original) ? local : published;
      if (!equal(itemsAt(base), itemsAt(unchangedBinding))) {
        const key = `binding:${alias}`;
        if (!choices[key])
          conflicts.push({
            key,
            label: `Source "${alias}" was edited and replaced or removed`,
            kind: "edit",
            local: mine,
            published: latest,
          });
        const selected = choices[key] === "local" ? mine : latest;
        return selected ? [selected] : [];
      }
    }
    const selected = pick(`binding:${alias}`, `Source binding "${alias}"`, original, mine, latest);
    return selected ? [selected] : [];
  });

  const usable = (entry: ModelItem, branch: MergeDraft) =>
    bindingRefs(entry, branch.definition).every((ref) => {
      const onBranch = branch.sources.find((binding) => binding.alias === ref.alias);
      return !onBranch || sources.some((binding) => sameBinding(binding, onBranch));
    });
  const baseItems = modelItems(base.definition).filter((entry) => usable(entry, base));
  const localItems = modelItems(local.definition).filter((entry) => usable(entry, local));
  const publishedItems = modelItems(published.definition).filter((entry) =>
    usable(entry, published),
  );
  const originalById = new Map(baseItems.map((entry) => [entry.item.id, entry]));
  const publishedById = new Map(publishedItems.map((entry) => [entry.item.id, entry]));
  const publishedAdditions = new Map(
    publishedItems
      .filter((entry) => !originalById.has(entry.item.id))
      .map((entry) => [semanticItemKey(entry, published.definition, published.sources), entry]),
  );
  const reserved = new Set(
    [
      ...modelItems(initialLocal.definition),
      ...modelItems(published.definition),
      ...modelItems(base.definition),
    ].map((entry) => entry.item.id),
  );
  const localIds = new Map<string, string>();
  const localDimensions = new Map<string, string>();
  for (const entry of localItems) {
    const oldId = entry.item.id;
    if (originalById.has(oldId)) continue;
    const key = semanticItemKey(entry, local.definition, local.sources);
    const equivalent = publishedAdditions.get(key);
    const id =
      equivalent?.item.id ??
      (publishedById.has(oldId) ? uniqueModelItemId(oldId, reserved) : oldId);
    reserved.add(id);
    localIds.set(oldId, id);
    if (entry.kind === "dimensions") localDimensions.set(oldId, id);
  }
  const localById = new Map(
    localItems.map((entry) => {
      const id = localIds.get(entry.item.id) ?? entry.item.id;
      return [id, remapModelItem(entry, id, localDimensions)];
    }),
  );

  const definition = emptyModelDefinition();
  const itemIds = new Set([...publishedById.keys(), ...localById.keys(), ...originalById.keys()]);
  for (const id of itemIds) {
    const original = originalById.get(id);
    const mine = localById.get(id);
    const latest = publishedById.get(id);
    const around = latest ?? mine ?? original;
    if (!around) continue;
    const label = itemLabel(around);
    if (mine && latest && original && mine.kind === latest.kind && original.kind === mine.kind) {
      const originalFields = original.item as Record<string, unknown>;
      const localFields = mine.item as Record<string, unknown>;
      const publishedFields = latest.item as Record<string, unknown>;
      const fields = new Set([
        ...Object.keys(originalFields),
        ...Object.keys(localFields),
        ...Object.keys(publishedFields),
      ]);
      const item = { ...latest.item } as Record<string, unknown>;
      for (const property of fields) {
        const selected = pick(
          `item:${id}:${property}`,
          `${label} · ${property}`,
          originalFields[property],
          localFields[property],
          publishedFields[property],
        );
        if (selected === undefined) delete item[property];
        else item[property] = selected;
      }
      appendModelItem(definition, { kind: latest.kind, item } as ModelItem);
    } else {
      const entry = pick(`item:${id}`, label, original, mine, latest);
      if (entry) appendModelItem(definition, entry);
    }
  }

  // Calculations merge by id: each side's edit wins over an unchanged other side (D3).
  const calcsOf = (draft: MergeDraft) =>
    new Map((draft.definition.calculations ?? []).map((c) => [c.id, c]));
  const baseCalcs = calcsOf(base);
  const localCalcs = calcsOf(local);
  const publishedCalcs = calcsOf(published);
  const calculations = [
    ...new Set([...publishedCalcs.keys(), ...localCalcs.keys(), ...baseCalcs.keys()]),
  ]
    .map((id) => {
      const around = publishedCalcs.get(id) ?? localCalcs.get(id) ?? baseCalcs.get(id);
      return pick(
        `calculation:${id}`,
        `Calculation ${around?.label ?? id}`,
        baseCalcs.get(id),
        localCalcs.get(id),
        publishedCalcs.get(id),
      );
    })
    .filter((c) => c !== undefined);
  if (calculations.length) definition.calculations = calculations;

  const baseReview = base.review ?? emptyInferenceReview();
  const localReview = local.review ?? emptyInferenceReview();
  const publishedReview = published.review ?? emptyInferenceReview();
  const review: InferenceReview = emptyInferenceReview();
  const offered = new Set(
    [baseReview, localReview, publishedReview].flatMap((value) =>
      value.offered.map((entry) => entry.key).concat(value.dismissed),
    ),
  );
  const baseById = new Map(modelItems(base.definition).map((entry) => [entry.item.id, entry]));
  const localOriginalById = new Map(
    modelItems(local.definition).map((entry) => [entry.item.id, entry]),
  );
  const publishedOriginalById = new Map(
    modelItems(published.definition).map((entry) => [entry.item.id, entry]),
  );
  const decisionFor = (
    value: InferenceReview,
    key: string,
    byId: Map<string, ModelItem>,
    remap = false,
  ) => {
    const origin = value.offered.find((entry) => entry.key === key)?.itemId;
    const itemId = origin && (remap ? (localIds.get(origin) ?? origin) : origin);
    if (value.dismissed.includes(key)) return { decision: "dismissed", itemId };
    if (origin && byId.has(origin)) return { decision: "adopted", itemId };
    return { decision: "available", itemId: undefined };
  };
  const rejectedIds = new Set<string>();
  const adoptedIds = new Set<string>();
  for (const key of offered) {
    const original = decisionFor(baseReview, key, baseById);
    const mine = decisionFor(localReview, key, localOriginalById, true);
    const latest = decisionFor(publishedReview, key, publishedOriginalById);
    const decision = pick(`review:${key}`, "Suggestion decision", original, mine, latest, "review");
    const adoptedId =
      mine.decision === "adopted"
        ? mine.itemId
        : latest.decision === "adopted"
          ? latest.itemId
          : undefined;
    const itemId =
      decision.itemId ??
      (decision.decision === "dismissed" ? (adoptedId ?? original.itemId) : undefined);
    review.offered.push({ key, ...(itemId && { itemId }) });
    if (decision.decision === "adopted" && itemId) adoptedIds.add(itemId);
    if (decision.decision === "dismissed") {
      review.dismissed.push(key);
      if (adoptedId && original.decision !== "adopted") rejectedIds.add(adoptedId);
    }
  }
  for (const kind of ["tables", "dimensions", "measures", "joins", "hierarchies"] as const) {
    const items = definition[kind];
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (item && rejectedIds.has(item.id) && !adoptedIds.has(item.id)) items.splice(i, 1);
    }
  }

  const stamps: BindingStamp[] = [];
  const unreviewedSources: ModelSourceBinding[] = [];
  for (const binding of sources) {
    const mine = local.stamps.find((stamp) => sameBinding(stamp, binding));
    const latest = published.stamps.find((stamp) => sameBinding(stamp, binding));
    const myInventory = localReview.inventories.find((entry) => sameBinding(entry, binding));
    const latestInventory = publishedReview.inventories.find((entry) =>
      sameBinding(entry, binding),
    );
    const shared = [local, published].every((draft) =>
      draft.sources.some((entry) => sameBinding(entry, binding)),
    );
    const inventory = shared ? latestInventory : (latestInventory ?? myInventory);
    if (inventory) review.inventories.push(inventory);
    const stamp = latest ?? mine;
    if (!stamp || (shared && (!equal(mine, latest) || !equal(myInventory, latestInventory))))
      unreviewedSources.push(binding);
    else stamps.push(stamp);
  }
  return {
    draft: {
      name: pick("name", "Model name", base.name, local.name, published.name),
      description: pick(
        "description",
        "Model description",
        base.description ?? undefined,
        local.description ?? undefined,
        published.description ?? undefined,
      ),
      definition,
      sources,
      stamps,
      review,
    },
    conflicts,
    unreviewedSources,
  };
}
