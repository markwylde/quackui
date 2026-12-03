import { expect, test } from "bun:test";
import {
  type BindingStamp,
  emptyModelDefinition,
  type ModelDefinition,
  semanticItemKey,
} from "@quackui/shared";
import { initialDraft, reconcileInference, type SourceCatalogs } from "../src/index.ts";
import { smallSamples } from "./fixtures.ts";

const binding = { alias: "store", sourceId: "00000000-0000-4000-8000-000000000001" };
const stamp: BindingStamp = { ...binding, fingerprint: "old" };

function requireItem<T>(items: T[], predicate: (item: T) => boolean) {
  const item = items.find(predicate);
  if (!item) throw new Error("Missing fixture item");
  return item;
}

test("preserves legacy manual properties and remaps new hierarchies to retained manual dimensions", async () => {
  const { retail } = await smallSamples();
  const catalogs = { store: retail };
  const initial = initialDraft(catalogs, [stamp]);
  const draft = structuredClone(initial.definition);
  const amount = requireItem(
    draft.measures,
    (m) => m.column === "net_amount" && m.table.table === "sales",
  );
  amount.aggregation = "avg";
  amount.label = "Manual average";
  amount.folder = "Custom";
  const converted = requireItem(draft.measures, (m) => m.column === "on_hand_qty");
  draft.measures = draft.measures.filter((m) => m !== converted);
  draft.dimensions.push({
    id: converted.id,
    table: converted.table,
    column: "on_hand_qty",
    label: "Inventory band",
    kind: "number",
  });
  const calendar = requireItem(draft.hierarchies, (h) => h.id.endsWith(".calendar"));
  const year = requireItem(draft.dimensions, (d) => d.id === calendar.levels[0]);
  year.id = "manual-year-id";
  year.label = "Fiscal year";
  draft.hierarchies = draft.hierarchies.filter((h) => h !== calendar);
  const removedJoin = requireItem(
    draft.joins,
    (j) => j.from.table.table === "sales" && j.to.table.table === "dim_customer",
  );
  draft.joins = draft.joins.filter((j) => j !== removedJoin);
  requireItem(draft.tables, (t) => t.ref.table === "returns").role = "ignored";
  const base = {
    definition: {
      ...initial.definition,
      hierarchies: initial.definition.hierarchies.filter((h) => h.id !== calendar.id),
    },
    sources: [binding],
  };

  const result = reconcileInference({ draft, sources: [binding], catalogs, stamps: [stamp], base });
  expect(result.definition.measures).toContainEqual(amount);
  expect(result.definition.dimensions).toContainEqual(
    expect.objectContaining({ id: converted.id, column: "on_hand_qty" }),
  );
  expect(
    result.suggestions.some((s) => s.item.id === amount.id || s.item.id === converted.id),
  ).toBe(false);
  expect(
    result.suggestions.some((s) => s.kind === "measures" && s.item.column === "on_hand_qty"),
  ).toBe(false);
  expect(result.definition.joins).not.toContainEqual(removedJoin);
  const removedKey = semanticItemKey({ kind: "joins", item: removedJoin }, initial.definition, [
    binding,
  ]);
  expect(result.review.dismissed).toContain(removedKey);
  expect(result.suggestions).toContainEqual(expect.objectContaining({ key: removedKey }));
  expect(
    result.suggestions.some((s) => s.kind === "measures" && s.item.table.table === "returns"),
  ).toBe(false);
  expect(result.suggestions).toContainEqual(
    expect.objectContaining({
      kind: "hierarchies",
      item: expect.objectContaining({
        id: calendar.id,
        levels: ["manual-year-id", ...calendar.levels.slice(1)],
      }),
    }),
  );
});

test("uses recorded origins for edited columns and resolves new semi-additive measures to a retained date ID", async () => {
  const { retail } = await smallSamples();
  const catalogs = { store: structuredClone(retail) };
  const initial = initialDraft(catalogs, [stamp]);
  const draft: ModelDefinition = structuredClone(initial.definition);
  const date = requireItem(
    draft.dimensions,
    (d) => d.table.table === "dim_date" && d.column === "full_date",
  );
  const oldId = date.id;
  date.id = "manual-snapshot-date";
  const adopted = requireItem(initial.review.offered, (entry) => entry.itemId === oldId);
  adopted.itemId = date.id;
  for (const h of draft.hierarchies) h.levels = h.levels.map((id) => (id === oldId ? date.id : id));
  for (const m of draft.measures) {
    if (m.additivity.kind === "semi_additive" && m.additivity.over === oldId) {
      m.additivity = { kind: "semi_additive", over: date.id };
    }
  }
  const snapshot = requireItem(
    catalogs.store.catalog.tables,
    (t) => t.name === "inventory_snapshots",
  );
  snapshot.columns.push({
    name: "new_balance",
    type: "DOUBLE",
    nullable: false,
    comment: null,
    supported: true,
  });
  const removed = requireItem(draft.measures, (m) => m.column === "on_hand_qty");
  snapshot.columns = snapshot.columns.filter((c) => c.name !== removed.column);
  const result = reconcileInference({
    draft,
    sources: [binding],
    catalogs,
    stamps: [{ ...stamp, fingerprint: "changed" }],
    review: initial.review,
  });
  expect(result.definition.measures).toContainEqual(
    expect.objectContaining({
      column: "new_balance",
      additivity: { kind: "semi_additive", over: date.id },
    }),
  );
  expect(result.definition.measures).toContainEqual(removed);
  expect(result.problems).toContainEqual(
    expect.objectContaining({ code: "missing_column", itemId: removed.id }),
  );
});

test("keeps new rule candidates optional, separates occupied IDs, and preserves legacy alternatives", async () => {
  const { retail } = await smallSamples();
  const catalogs: SourceCatalogs = { store: retail };
  const initial = initialDraft(catalogs, [stamp]);
  const draft = structuredClone(initial.definition);
  const candidate = requireItem(
    draft.measures,
    (m) => m.table.table === "sales" && m.column === "net_amount",
  );
  const alternative = requireItem(
    draft.measures,
    (m) => m.table.table === "sales" && m.column === "unit_price",
  );
  const recordedId = candidate.id;
  draft.measures = draft.measures.filter((m) => m.id !== recordedId);
  const occupied = {
    ...alternative,
    id: recordedId,
    label: "Custom prices",
    aggregation: "max" as const,
  };
  draft.measures.push(occupied);

  const result = reconcileInference({
    draft,
    sources: [binding],
    catalogs,
    stamps: [stamp],
    review: { offered: [], dismissed: [], inventories: initial.review.inventories },
    history: [
      {
        sources: [binding],
        definition: {
          ...emptyModelDefinition(),
          measures: [{ ...candidate, id: `${recordedId}~2` }],
        },
      },
    ],
  });
  expect(result.definition.measures).toContainEqual(occupied);
  expect(
    result.definition.measures.some((m) => m.column === "net_amount" && m.table.table === "sales"),
  ).toBe(false);
  expect(result.suggestions).toContainEqual(
    expect.objectContaining({
      kind: "measures",
      item: expect.objectContaining({ id: `${recordedId}~3`, column: "net_amount" }),
    }),
  );
});

test("a replacement in an unsaved first draft starts with fresh source-scoped field identities", async () => {
  const { retail } = await smallSamples();
  const catalogs = { store: retail };
  const initial = initialDraft(catalogs, [stamp]);
  const replacing = { ...binding, sourceId: "00000000-0000-4000-8000-000000000002" };
  const firstMeasure = initial.definition.measures[0];
  if (!firstMeasure) throw new Error("Expected an initial measure");
  const dismissed = semanticItemKey({ kind: "measures", item: firstMeasure }, initial.definition, [
    binding,
  ]);
  initial.review.dismissed.push(dismissed);

  const result = reconcileInference({
    draft: emptyModelDefinition(),
    sources: [replacing],
    previousSources: [replacing],
    catalogs,
    stamps: [{ ...replacing, fingerprint: "replacement" }],
    review: initial.review,
  });
  const oldIds = new Set(initial.definition.measures.map((measure) => measure.id));
  expect(result.definition.measures).toHaveLength(initial.definition.measures.length);
  expect(result.definition.measures.every((measure) => !oldIds.has(measure.id))).toBe(true);
  expect(result.review.dismissed).toEqual([dismissed]);
  expect(result.suggestions.some((entry) => entry.key === dismissed)).toBe(false);
});

test("re-inference keeps calculations and their ids; a broken one is flagged, not removed", async () => {
  const { retail } = await smallSamples();
  const catalogs = { store: retail };
  const initial = initialDraft(catalogs, [stamp]);
  const draft = structuredClone(initial.definition);
  const amount = requireItem(
    draft.measures,
    (m) => m.column === "net_amount" && m.table.table === "sales",
  );
  const calc = {
    id: "mc:double",
    label: "Double net",
    role: "measure" as const,
    formula: `[${amount.id}] * 2`,
  };
  draft.calculations = [calc];
  const currency = { kind: "currency", currency: "GBP", decimals: 2 } as const;
  amount.format = currency;
  const kept = reconcileInference({ draft, sources: [binding], catalogs, stamps: [stamp] });
  expect(kept.definition.calculations).toEqual([calc]);
  // Default formats are kept through re-inference too (add-number-formats).
  expect(kept.definition.measures.find((m) => m.id === amount.id)?.format).toEqual(currency);
  expect(kept.problems.filter((p) => p.itemId === calc.id)).toEqual([]);

  // The field is renamed to a column that doesn't exist: the calculation is flagged.
  const renamed = structuredClone(draft);
  requireItem(renamed.measures, (m) => m.id === amount.id).column = "net_amount_old";
  const flagged = reconcileInference({
    draft: renamed,
    sources: [binding],
    catalogs,
    stamps: [stamp],
  });
  expect(flagged.definition.calculations).toEqual([calc]);
  const removed = structuredClone(draft);
  removed.measures = removed.measures.filter((m) => m.id !== amount.id);
  const broken = reconcileInference({
    draft: removed,
    sources: [binding],
    catalogs,
    stamps: [stamp],
  });
  expect(broken.definition.calculations).toEqual([calc]);
  expect(
    broken.problems.some((p) => p.itemId === calc.id && p.code === "invalid_calculation"),
  ).toBe(true);
});
