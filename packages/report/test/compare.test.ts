import { expect, test } from "bun:test";
import { ReportDefinitionReadSchema } from "@quackui/shared";
import { compareRevisions, type RevisionContent, sameValue } from "../src/compare.ts";

const def = (over: object = {}) =>
  ReportDefinitionReadSchema.parse({
    filters: [],
    tabs: [{ id: "tab1", name: "Overview" }],
    blocks: [
      {
        id: "t",
        type: "table",
        tabId: "tab1",
        title: "Top products",
        columns: ["d:a"],
        layout: { x: 0, y: 0, w: 480, h: 240 },
      },
      {
        id: "c",
        type: "chart",
        tabId: "tab1",
        title: "Revenue by month",
        chart: "column",
        category: "d:a",
        measures: ["m:b"],
        layout: { x: 0, y: 260, w: 480, h: 240 },
      },
    ],
    ...over,
  });
const rev = (over: Partial<RevisionContent> = {}): RevisionContent => ({
  name: "Sales",
  description: null,
  definition: def(),
  ...over,
});

test("identical revisions have no changes, whatever their key order", () => {
  expect(compareRevisions(rev(), rev())).toEqual([]);
  const shuffled = JSON.parse(
    JSON.stringify(def(), (_k, v) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).reverse())
        : v,
    ),
  );
  expect(compareRevisions(rev(), rev({ definition: shuffled }))).toEqual([]);
  expect(sameValue({ a: 1, b: undefined }, { a: 1 })).toBe(true);
  expect(sameValue([1, 2], [2, 1])).toBe(false);
});

test("a legacy revision compares as the report reads it", () => {
  const legacy = ReportDefinitionReadSchema.parse({
    filters: [],
    blocks: [{ id: "t", type: "table", columns: ["d:a"] }],
  });
  const upgraded = ReportDefinitionReadSchema.parse(JSON.parse(JSON.stringify(legacy)));
  expect(compareRevisions(rev({ definition: legacy }), rev({ definition: upgraded }))).toEqual([]);
});

test("name, description, layout and settings", () => {
  const changes = compareRevisions(
    rev(),
    rev({
      name: "Sales 2",
      description: "New",
      definition: def({ layout: { mode: "grid", snap: true }, timeZone: "Europe/London" }),
    }),
  );
  expect(changes).toEqual([
    { kind: "changed", area: "name", label: "Sales 2", detail: "was “Sales”" },
    { kind: "changed", area: "description", label: "Description" },
    { kind: "changed", area: "layout", label: "Layout", detail: "now grid" },
    { kind: "changed", area: "settings", label: "Time zone" },
  ]);
});

test("tabs and blocks added, removed, renamed, moved and changed", () => {
  const before = def();
  const after = def({
    tabs: [
      { id: "tab1", name: "Summary" },
      { id: "tab2", name: "Detail" },
    ],
    blocks: [
      { ...before.blocks[0], layout: { x: 8, y: 0, w: 480, h: 240 } },
      { id: "x", type: "text", tabId: "tab2", text: "Hi", layout: { x: 0, y: 0, w: 200, h: 80 } },
    ],
  });
  expect(compareRevisions(rev({ definition: before }), rev({ definition: after }))).toEqual([
    { kind: "changed", area: "tab", label: "Summary", detail: "renamed from “Overview”" },
    { kind: "added", area: "tab", label: "Detail" },
    {
      kind: "changed",
      area: "block",
      label: "Top products",
      detail: "moved or resized on Summary",
    },
    { kind: "added", area: "block", label: "Text", detail: "on Detail" },
    { kind: "removed", area: "block", label: "Revenue by month", detail: "on Summary" },
  ]);
  const moved = def({
    tabs: [
      { id: "tab1", name: "Overview" },
      { id: "tab2", name: "Detail" },
    ],
    blocks: [{ ...before.blocks[0], tabId: "tab2", columns: [] }, before.blocks[1]],
  });
  const settings = def({ blocks: [{ ...before.blocks[0], limit: 5 }, before.blocks[1]] });
  expect(
    compareRevisions(rev(), rev({ definition: moved })).filter((c) => c.area === "block"),
  ).toEqual([{ kind: "changed", area: "block", label: "Top products", detail: "moved to Detail" }]);
  expect(compareRevisions(rev(), rev({ definition: settings }))).toEqual([
    {
      kind: "changed",
      area: "block",
      label: "Top products",
      detail: "settings changed on Overview",
    },
  ]);
});

test("filters, prompts and calculations", () => {
  const before = def({
    filters: [{ id: "f", field: "d:a", op: "eq", values: ["x"] }],
    calculations: [{ id: "rc:a", label: "Margin", role: "measure", formula: "1" }],
  });
  const after = def({
    filters: [
      { id: "f", field: "d:a", op: "eq", values: ["y"] },
      { id: "p", field: "d:b", op: "eq", values: [], prompt: { label: "Year", required: false } },
    ],
    calculations: [],
  });
  expect(
    compareRevisions(rev({ definition: before }), rev({ definition: after }), (f) =>
      f === "d:a" ? "Category" : f,
    ),
  ).toEqual([
    { kind: "changed", area: "filter", label: "Category" },
    { kind: "added", area: "prompt", label: "Year" },
    { kind: "removed", area: "calculation", label: "Margin" },
  ]);
});
