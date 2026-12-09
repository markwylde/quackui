import { expect, test } from "bun:test";
import type { DataBlock } from "@quackui/shared";
import {
  applyDrill,
  blockQueries,
  drillable,
  drillFilters,
  drillInto,
  drillUp,
  reportFilters,
} from "../src/index.ts";
import { block, model, report, specOf } from "./helpers.ts";

const prompts = report({
  filters: [
    { id: "f", field: "d:category", op: "in", values: ["A"] },
    { id: "req", field: "d:year", op: "eq", values: [], prompt: { label: "Year", required: true } },
    {
      id: "opt",
      field: "d:month",
      op: "eq",
      values: [1],
      prompt: { label: "Month", required: false },
    },
  ],
  blocks: [{ id: "t", type: "table", columns: ["d:category", "m:qty"] }],
});

test("prompts: answer, else default, else none; required waits; optional can be cleared", () => {
  expect(reportFilters(prompts, {})).toEqual({
    filters: [
      { field: "d:category", op: "in", values: ["A"] },
      { field: "d:month", op: "eq", values: [1] },
    ],
    waiting: ["req"],
  });
  expect(reportFilters(prompts, { req: [2024], opt: [3] }).filters).toEqual([
    { field: "d:category", op: "in", values: ["A"] },
    { field: "d:year", op: "eq", values: [2024] },
    { field: "d:month", op: "eq", values: [3] },
  ]);
  expect(reportFilters(prompts, { req: [2024], opt: null }).filters).toHaveLength(2);
  // A required prompt can't be cleared.
  expect(reportFilters(prompts, { req: null }).waiting).toEqual(["req"]);
});

test("blocks wait on prompts, are incomplete until set up, and merge filters in order", () => {
  const t = prompts.blocks[0]!;
  expect(blockQueries(t, prompts, model).kind).toBe("waiting");
  expect(blockQueries(block({ id: "e", type: "table" }), prompts, model).kind).toBe("incomplete");
  const withBlockFilter = block({
    id: "t",
    type: "table",
    columns: ["d:category", "m:qty"],
    filters: [{ field: "m:qty", op: "gt", values: [5] }],
    sort: [{ field: "m:qty", dir: "desc" }],
    limit: 5,
  });
  expect(
    specOf(blockQueries(withBlockFilter, prompts, model, { answers: { req: [2024] } })),
  ).toEqual({
    dimensions: ["d:category"],
    measures: ["m:qty"],
    filters: [
      { field: "d:category", op: "in", values: ["A"] },
      { field: "d:year", op: "eq", values: [2024] },
      { field: "d:month", op: "eq", values: [1] },
      { field: "m:qty", op: "gt", values: [5] },
    ],
    sort: [{ field: "m:qty", dir: "desc" }],
    limit: 5,
  });
});

const plain = report({ blocks: [{ id: "x", type: "table" }] });

test("charts: category and series as dimensions, default sorts", () => {
  const col = block({
    id: "c",
    type: "chart",
    category: "d:year",
    series: "d:category",
    measures: ["m:qty"],
  });
  expect(specOf(blockQueries(col, plain, model))).toEqual({
    dimensions: ["d:year", "d:category"],
    measures: ["m:qty"],
    filters: [],
    sort: [{ field: "d:year", dir: "asc" }],
    folds: [
      { field: "d:year", count: 100 },
      { field: "d:category", count: 12 },
    ],
  });
  const pie = block({
    id: "p",
    type: "chart",
    chart: "pie",
    category: "d:category",
    measures: ["m:qty"],
    limit: 3,
  });
  expect(specOf(blockQueries(pie, plain, model))).toMatchObject({
    sort: [{ field: "m:qty", dir: "desc" }],
    folds: [{ field: "d:category", count: 3 }],
  });
  expect(specOf(blockQueries(pie, plain, model))).not.toHaveProperty("limit");
  const big = { ...pie, limit: 250 } as DataBlock;
  expect(specOf(blockQueries(big, plain, model))).toMatchObject({
    folds: [{ field: "d:category", count: 100 }],
  });
});

test("charts: no fold on the tab's section field", () => {
  const sectioned = report({
    tabs: [{ id: "tab1", name: "Main", section: { field: "d:category", dir: "asc" } }],
    blocks: [],
  });
  const col = block({
    id: "c",
    type: "chart",
    category: "d:year",
    series: "d:category",
    measures: ["m:qty"],
    limit: 5,
  });
  expect(specOf(blockQueries(col, sectioned, model))).toMatchObject({
    partition: "d:category",
    // With a series, Max categories doesn't apply (design D4).
    folds: [{ field: "d:year", count: 100 }],
  });
});

test("crosstab totals query the coarser grain without sort or limit", () => {
  const x = block({
    id: "x",
    type: "crosstab",
    rows: ["d:category"],
    columns: ["d:year"],
    measures: ["m:qty", "m:cust"],
    sort: [{ field: "d:year", dir: "desc" }],
    totals: { rows: true, columns: true, grand: true },
  });
  const q = blockQueries(x, plain, model);
  if (q.kind !== "ready") throw new Error(q.kind);
  expect(q.specs.main).toMatchObject({
    dimensions: ["d:category", "d:year"],
    sort: [{ field: "d:year", dir: "desc" }],
  });
  expect(q.specs.rowTotals).toEqual({
    dimensions: ["d:category"],
    measures: ["m:qty", "m:cust"],
    filters: [],
    sort: [],
  });
  expect(q.specs.colTotals).toEqual({
    dimensions: ["d:year"],
    measures: ["m:qty", "m:cust"],
    filters: [],
    sort: [],
  });
  expect(q.specs.grand).toEqual({
    dimensions: [],
    measures: ["m:qty", "m:cust"],
    filters: [],
    sort: [],
  });
  // Default sort: row then column dimensions ascending.
  const y = block({
    id: "y",
    type: "crosstab",
    rows: ["d:category"],
    measures: ["m:qty"],
    totals: { rows: true, columns: true, grand: false },
  });
  const qy = blockQueries(y, plain, model);
  if (qy.kind !== "ready") throw new Error(qy.kind);
  expect(qy.specs.main.sort).toEqual([{ field: "d:category", dir: "asc" }]);
  // Without column dimensions, there's no row total; the column total is the grand total.
  expect(qy.specs.rowTotals).toBeUndefined();
  expect(qy.specs.colTotals).toBeUndefined();
  expect(qy.specs.grand?.dimensions).toEqual([]);
});

test("drill: year to quarter to month with breadcrumb back up", () => {
  const t = block({
    id: "t",
    type: "table",
    columns: ["d:year", "m:qty"],
    sort: [{ field: "d:year", dir: "asc" }],
  });
  expect(drillable(t, "d:year", model, null)?.index).toBe(0);
  expect(drillable(t, "d:category", model, null)).toBeNull();
  let s = drillInto(null, t, "d:year", 2024, { "d:year": 2024, "m:qty": 5 }, model);
  let eff = applyDrill(t, s, model);
  expect(eff.type === "table" && eff.columns.map((c) => c.field)).toEqual(["d:quarter", "m:qty"]);
  expect(eff.sort).toEqual([{ field: "d:quarter", dir: "asc" }]);
  expect(drillFilters(s)).toEqual([{ field: "d:year", op: "eq", values: [2024] }]);
  // Only the current level drills further.
  expect(drillable(eff, "d:year", model, s)).toBeNull();
  s = drillInto(s, eff, "d:quarter", 2, { "d:quarter": 2 }, model);
  eff = applyDrill(t, s, model);
  expect(eff.type === "table" && eff.columns.map((c) => c.field)).toEqual(["d:month", "m:qty"]);
  expect(drillFilters(s)).toEqual([
    { field: "d:year", op: "eq", values: [2024] },
    { field: "d:quarter", op: "eq", values: [2] },
  ]);
  // Month is the finest level.
  expect(drillable(eff, "d:month", model, s)).toBeNull();
  expect(drillUp(s, 1)?.steps).toHaveLength(1);
  expect(drillUp(s, 0)).toBeNull();
  const q = blockQueries(t, plain, model, { drill: s });
  expect(specOf(q).dimensions).toEqual(["d:month"]);
  expect(specOf(q).filters).toHaveLength(2);
});

test("drill keeps numbers returned as strings, clicked and from the row", () => {
  const yq = block({ id: "t", type: "table", columns: ["d:year", "d:quarter", "m:qty"] });
  const row = { "d:year": "9007199254740995", "d:quarter": "9007199254740993" };
  const s = drillInto(null, yq, "d:quarter", "9007199254740993", row, model);
  const filters = [
    { field: "d:quarter", op: "eq", values: ["9007199254740993"] },
    { field: "d:year", op: "eq", values: ["9007199254740995"] },
  ];
  expect<unknown>(drillFilters(s)).toEqual(filters);
  expect<unknown>(specOf(blockQueries(yq, plain, model, { drill: s })).filters).toEqual(filters);
});

test("drill takes ancestors from the row and isn't offered onto a shown level", () => {
  const yq = block({ id: "t", type: "table", columns: ["d:year", "d:quarter", "m:qty"] });
  // Year's next level (quarter) is shown: not drillable. Quarter is.
  expect(drillable(yq, "d:year", model, null)).toBeNull();
  const s = drillInto(null, yq, "d:quarter", 1, { "d:year": 2024, "d:quarter": 1 }, model);
  expect(drillFilters(s)).toEqual([
    { field: "d:quarter", op: "eq", values: [1] },
    { field: "d:year", op: "eq", values: [2024] },
  ]);
  const eff = applyDrill(yq, s, model);
  expect(eff.type === "table" && eff.columns.map((c) => c.field)).toEqual([
    "d:year",
    "d:month",
    "m:qty",
  ]);
  // Nulls aren't drillable.
  expect(drillInto(null, yq, "d:quarter", null, {}, model)).toBeNull();
});

test("drill replaces the field in chart and crosstab roles", () => {
  const c = block({ id: "c", type: "chart", category: "d:year", measures: ["m:qty"] });
  const s = drillInto(null, c, "d:year", 2023, {}, model);
  const eff = applyDrill(c, s, model);
  expect(eff.type === "chart" && eff.category).toBe("d:quarter");
  const x = block({
    id: "x",
    type: "crosstab",
    rows: ["d:category"],
    columns: ["d:year"],
    measures: ["m:qty"],
  });
  const sx = drillInto(null, x, "d:year", 2023, {}, model);
  const ex = applyDrill(x, sx, model);
  expect(ex.type === "crosstab" && ex.columns).toEqual(["d:quarter"]);
});

test("filters keep their case setting: report, block, answered and defaulted prompts", () => {
  const contains = { field: "d:category", op: "contains" as const };
  const r = report({
    filters: [
      { id: "f", ...contains, values: ["a"], ignoreCase: true },
      { id: "old", ...contains, values: ["b"] },
      { id: "off", ...contains, values: ["c"], ignoreCase: false },
      {
        id: "p",
        ...contains,
        values: ["d"],
        ignoreCase: true,
        prompt: { label: "Category", required: false },
      },
    ],
    blocks: [
      {
        id: "t",
        type: "table",
        columns: ["d:category", "m:qty"],
        filters: [{ ...contains, values: ["e"], ignoreCase: true }],
      },
    ],
  });
  const fixed = [
    { ...contains, values: ["a"], ignoreCase: true },
    { ...contains, values: ["b"] },
    { ...contains, values: ["c"] },
  ];
  expect(reportFilters(r, {}).filters).toEqual([
    ...fixed,
    { ...contains, values: ["d"], ignoreCase: true },
  ]);
  expect(reportFilters(r, { p: ["z"] }).filters).toEqual([
    ...fixed,
    { ...contains, values: ["z"], ignoreCase: true },
  ]);
  expect(specOf(blockQueries(r.blocks[0]!, r, model, { answers: { p: ["z"] } })).filters).toEqual([
    ...fixed,
    { ...contains, values: ["z"], ignoreCase: true },
    { ...contains, values: ["e"], ignoreCase: true },
  ]);
});
