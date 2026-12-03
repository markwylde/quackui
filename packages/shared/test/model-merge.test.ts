import { expect, test } from "bun:test";
import {
  type Dimension,
  emptyInferenceReview,
  emptyModelDefinition,
  type Measure,
  type MergeDraft,
  mergeModelDrafts,
  semanticItemKey,
} from "../src/index.ts";

const source = { alias: "reporting", sourceId: "00000000-0000-4000-8000-000000000001" };
const otherSource = { alias: "lookup", sourceId: "00000000-0000-4000-8000-000000000002" };
const ref = { alias: source.alias, schema: "main", table: "sales" };
const day = (id: string, column: string, table = ref): Dimension => ({
  id,
  table,
  column,
  kind: "date",
  label: column,
});
const measure = (id: string, over: string, table = ref): Measure => ({
  id,
  table,
  label: "Sales",
  column: "amount",
  aggregation: "sum",
  additivity: { kind: "semi_additive", over },
});
const draft = (): MergeDraft => ({
  name: "Sales",
  definition: {
    ...emptyModelDefinition(),
    tables: [{ id: "sales-table", ref, role: "fact", label: "Sales" }],
  },
  sources: [source],
  stamps: [{ ...source, fingerprint: "same" }],
  review: emptyInferenceReview(),
});

test("matches equivalent additions, remaps both kinds of ID collision and keeps one-sided edits", () => {
  const base = draft();
  const local = structuredClone(base);
  const published = structuredClone(base);
  const localDay = { ...day("local-day", "date"), label: "My date" };
  const localMonth = day("overlap", "month");
  local.name = "Monthly sales";
  local.definition.dimensions.push(localDay, localMonth);
  local.definition.measures.push(measure("measure", localMonth.id));
  local.definition.hierarchies.push({
    id: "hierarchy",
    label: "Calendar",
    levels: [localMonth.id, localDay.id],
  });
  const key = semanticItemKey(
    { kind: "dimensions", item: localMonth },
    local.definition,
    local.sources,
  );
  local.review?.offered.push({ key, itemId: localMonth.id });
  published.description = "Approved description";
  const publishedDay = { ...day("pub-day", "date"), label: "Published date" };
  published.definition.dimensions.push(publishedDay, day("overlap", "week"));

  const first = mergeModelDrafts(base, local, published);
  expect(first.conflicts).toHaveLength(1);
  const conflict = first.conflicts[0];
  if (!conflict) throw new Error("Expected an equivalent field conflict");
  const result = mergeModelDrafts(base, local, published, { [conflict.key]: "local" });
  expect(result.conflicts).toEqual([]);
  expect(result.draft).toMatchObject({
    name: "Monthly sales",
    description: "Approved description",
  });
  expect(result.draft.definition.dimensions).toEqual([
    { ...localDay, id: "pub-day" },
    day("overlap", "week"),
    { ...localMonth, id: "overlap~2" },
  ]);
  expect(result.draft.definition.hierarchies[0]?.levels).toEqual(["overlap~2", "pub-day"]);
  expect(result.draft.definition.measures[0]?.additivity).toEqual({
    kind: "semi_additive",
    over: "overlap~2",
  });
  expect(result.draft.review?.offered).toContainEqual({ key, itemId: "overlap~2" });
  expect(local.definition.dimensions[1]?.id).toBe("overlap");
});

test("keeps latest inventory and requires current schema review when stamps or inventories differ", () => {
  const base = draft();
  const local = structuredClone(base);
  const published = structuredClone(base);
  local.review?.inventories.push({ ...source, fingerprint: "same", items: ["local"] });
  published.review?.inventories.push({ ...source, fingerprint: "same", items: ["latest"] });
  local.sources.push(otherSource);
  const stamp = { ...otherSource, fingerprint: "exclusive" };
  local.stamps.push(stamp);
  const result = mergeModelDrafts(base, local, published);
  expect(result.unreviewedSources).toEqual([source]);
  expect(result.draft.stamps).toEqual([stamp]);
  expect(result.draft.review?.inventories).toEqual(published.review?.inventories);
  local.review = published.review;
  published.stamps = [{ ...source, fingerprint: "new" }];
  expect(mergeModelDrafts(base, local, published).unreviewedSources).toEqual([source]);
});

test("resolves competing source aliases before fields and rewrites only local references and review", () => {
  const base = draft();
  const local = structuredClone(base);
  const published = structuredClone(base);
  const newerSource = { ...otherSource, sourceId: "00000000-0000-4000-8000-000000000003" };
  const lookup = { ...ref, alias: otherSource.alias, table: "dates" };
  local.sources.push(otherSource);
  local.stamps.push({ ...otherSource, fingerprint: "local" });
  local.review?.inventories.push({ ...otherSource, fingerprint: "local", items: ["tables"] });
  local.definition.tables.push({
    id: "lookup-table",
    ref: lookup,
    label: "Dates",
    role: "dimension",
  });
  published.sources.push(newerSource);
  published.stamps.push({ ...newerSource, fingerprint: "published" });
  published.definition.tables.push({
    id: "lookup-table",
    ref: lookup,
    label: "Dates",
    role: "dimension",
  });
  const lookupDay = day("lookup-day", "date", lookup);
  const lookupMonth = day("lookup-month", "month", lookup);
  local.definition.dimensions.push(lookupDay, lookupMonth);
  published.definition.dimensions.push(lookupDay);
  local.definition.joins.push({
    id: "join",
    from: { table: ref, columns: ["date"] },
    to: { table: lookup, columns: ["date"] },
  });
  local.definition.hierarchies.push({
    id: "hierarchy",
    label: "Local hierarchy",
    levels: [lookupMonth.id, lookupDay.id],
  });
  local.definition.measures.push(measure("measure", lookupDay.id));
  const localKey = semanticItemKey(
    { kind: "dimensions", item: lookupDay },
    local.definition,
    local.sources,
  );
  local.review?.offered.push({ key: localKey, itemId: lookupDay.id });
  local.review?.dismissed.push(
    semanticItemKey({ kind: "dimensions", item: lookupMonth }, local.definition, local.sources),
  );

  const kept = { id: "mc:kept", label: "Kept", role: "measure" as const, formula: "1" };
  for (const d of [base, local, published]) d.definition.calculations = [kept];
  const first = mergeModelDrafts(base, local, published);
  const conflict = first.conflicts[0];
  if (!conflict) throw new Error("Expected a source alias collision");
  expect(conflict.kind).toBe("alias");
  const discarded = mergeModelDrafts(base, local, published, { [conflict.key]: "published" });
  expect(discarded.draft.sources).toEqual([source, newerSource]);
  expect(discarded.draft.definition.dimensions).toEqual([lookupDay]);
  expect(discarded.draft.definition.measures).toEqual([]);
  expect(discarded.draft.review?.offered).toEqual([]);
  expect(discarded.draft.review?.dismissed).toEqual([]);
  expect(discarded.conflicts).toEqual([]);
  // Remapping aliases never drops calculations.
  expect(discarded.draft.definition.calculations).toEqual([kept]);

  const restored = mergeModelDrafts(base, local, published, {
    [conflict.key]: { alias: "local_lookup" },
  });
  expect(restored.conflicts).toEqual([]);
  expect(restored.draft.definition.calculations).toEqual([kept]);
  expect(restored.draft.definition.joins[0]?.to.table.alias).toBe("local_lookup");
  expect(restored.draft.definition.dimensions).toContainEqual(lookupDay);
  expect(restored.draft.definition.dimensions).toContainEqual(
    day("lookup-day~2", "date", { ...lookup, alias: "local_lookup" }),
  );
  expect(restored.draft.definition.hierarchies[0]?.levels).toEqual([
    lookupMonth.id,
    "lookup-day~2",
  ]);
  expect(restored.draft.definition.measures[0]?.additivity).toEqual({
    kind: "semi_additive",
    over: "lookup-day~2",
  });
  expect(restored.draft.review?.offered[0]).toEqual({
    key: localKey.replace('"lookup"', '"local_lookup"'),
    itemId: "lookup-day~2",
  });
  expect(restored.draft.review?.dismissed[0]).toContain('"local_lookup"');
  expect(restored.draft.review?.inventories[0]).toMatchObject({
    alias: "local_lookup",
    sourceId: otherSource.sourceId,
    fingerprint: "local",
  });
});

test("lists overlapping dismissal and adoption but carries independent restorations and offers", () => {
  const base = draft();
  const local = structuredClone(base);
  const published = structuredClone(base);
  const candidate = day("date", "date");
  const key = semanticItemKey(
    { kind: "dimensions", item: candidate },
    base.definition,
    base.sources,
  );
  base.review?.offered.push({ key });
  base.review?.dismissed.push("restore");
  local.review?.offered.push({ key }, { key: "local-offer" });
  local.review?.dismissed.push(key);
  published.review?.offered.push({ key, itemId: candidate.id }, { key: "published-offer" });
  published.review?.dismissed.push("restore");
  published.definition.dimensions.push(candidate);

  const first = mergeModelDrafts(base, local, published);
  expect(first.conflicts).toMatchObject([{ key: `review:${key}`, kind: "review" }]);
  const merged = mergeModelDrafts(base, local, published, { [`review:${key}`]: "local" });
  expect(merged.draft.review?.dismissed).toEqual([key]);
  expect(merged.draft.review?.offered.map((entry) => entry.key)).toEqual([
    key,
    "restore",
    "local-offer",
    "published-offer",
  ]);
  expect(merged.draft.definition.dimensions).toEqual([]);
  const adopt = mergeModelDrafts(base, local, published, { [`review:${key}`]: "published" });
  expect(adopt.draft.definition.dimensions).toEqual([candidate]);
  expect(adopt.draft.review?.dismissed).toEqual([]);
});

test("canonicalizes parallel bindings of the same source to the published alias", () => {
  const base = draft();
  const local = structuredClone(base);
  const published = structuredClone(base);
  const localBinding = { ...otherSource, alias: "one" };
  const publishedBinding = { ...otherSource, alias: "two" };
  const localRef = { ...ref, alias: localBinding.alias };
  const publishedRef = { ...ref, alias: publishedBinding.alias };
  local.sources.push(localBinding);
  published.sources.push(publishedBinding);
  local.stamps.push({ ...localBinding, fingerprint: "same" });
  published.stamps.push({ ...publishedBinding, fingerprint: "same" });
  local.definition.dimensions.push(day("local-day", "date", localRef));
  published.definition.dimensions.push(day("pub-day", "date", publishedRef));

  const result = mergeModelDrafts(base, local, published);
  expect(result.conflicts).toEqual([]);
  expect(result.draft.sources).toEqual([source, publishedBinding]);
  expect(result.draft.definition.dimensions).toEqual([day("pub-day", "date", publishedRef)]);
});

test("discarding a competing binding retains edits to an existing dependent field", () => {
  const base = draft();
  const existing = {
    id: "amount",
    table: ref,
    label: "Amount",
    column: "amount",
    aggregation: "sum",
    additivity: { kind: "additive" },
  } as const;
  base.definition.measures.push(existing);
  const local = structuredClone(base);
  const published = structuredClone(base);
  const publishedBinding = { ...otherSource, sourceId: "00000000-0000-4000-8000-000000000003" };
  local.sources.push(otherSource);
  published.sources.push(publishedBinding);
  local.definition.dimensions.push(day("day", "day", { ...ref, alias: otherSource.alias }));
  local.definition.measures = [
    { ...existing, label: "Revised amount", additivity: { kind: "semi_additive", over: "day" } },
  ];

  const first = mergeModelDrafts(base, local, published);
  const conflict = first.conflicts[0];
  if (!conflict) throw new Error("Expected a binding conflict");
  const resolved = mergeModelDrafts(base, local, published, { [conflict.key]: "published" });
  expect(resolved.conflicts).toEqual([]);
  expect(resolved.draft.definition.measures).toEqual([{ ...existing, label: "Revised amount" }]);
});

test("calculations merge by id: one-sided edits and additions are kept, clashes conflict", () => {
  const base = draft();
  const calc = (id: string, formula: string) => ({
    id,
    label: id,
    role: "measure" as const,
    formula,
  });
  base.definition.calculations = [calc("mc:a", "[m:x]"), calc("mc:b", "[m:y]")];
  const local = structuredClone(base);
  const published = structuredClone(base);
  local.definition.calculations = [
    calc("mc:a", "[m:x] * 2"),
    calc("mc:b", "[m:y] + 1"),
    calc("mc:new", "[m:z]"),
  ];
  published.definition.calculations = [calc("mc:a", "[m:x]"), calc("mc:b", "[m:y] - 1")];
  const merged = mergeModelDrafts(base, local, published);
  const byId = new Map(merged.draft.definition.calculations?.map((c) => [c.id, c.formula]));
  expect(byId.get("mc:a")).toBe("[m:x] * 2");
  expect(byId.get("mc:new")).toBe("[m:z]");
  expect(merged.conflicts.map((c) => c.key)).toContain("calculation:mc:b");
  const chosen = mergeModelDrafts(base, local, published, { "calculation:mc:b": "local" });
  expect(chosen.draft.definition.calculations?.find((c) => c.id === "mc:b")?.formula).toBe(
    "[m:y] + 1",
  );
});

test("a default format set on one side merges with the other side's edits", () => {
  const base = draft();
  const sales = { ...measure("m", "d"), additivity: { kind: "additive" as const } };
  base.definition.dimensions.push(day("d", "date"));
  base.definition.measures.push(sales);
  const local = structuredClone(base);
  const published = structuredClone(base);
  const currency = { kind: "currency", currency: "GBP", decimals: 2 } as const;
  (local.definition.measures[0] as Measure).format = currency;
  (published.definition.measures[0] as Measure).label = "Net sales";
  (local.definition.dimensions[0] as Dimension).format = { kind: "date", unit: "month" };
  const result = mergeModelDrafts(base, local, published);
  expect(result.conflicts).toEqual([]);
  expect(result.draft.definition.measures[0]).toMatchObject({
    label: "Net sales",
    format: currency,
  });
  expect(result.draft.definition.dimensions[0]?.format).toEqual({ kind: "date", unit: "month" });
});
