import { describe, expect, test } from "bun:test";
import type { DataBlock } from "@quackui/shared";
import {
  activeSelections,
  applySelections,
  blockQueries,
  fieldIndex,
  isSelected,
  type Selections,
  toggleSelection,
  turnInto,
} from "../src/index.ts";
import { anyReport, model } from "./helpers.ts";

const rect = { x: 0, y: 0, w: 480, h: 240 };
const def = anyReport({
  tabs: [
    { id: "a", name: "Sales" },
    { id: "b", name: "Other" },
  ],
  blocks: [
    {
      id: "chart",
      tabId: "a",
      type: "chart",
      chart: "column",
      category: "d:category",
      measures: ["m:qty"],
      crossFilter: true,
      layout: rect,
    },
    {
      id: "table",
      tabId: "a",
      type: "table",
      columns: ["d:year", "m:qty"],
      filters: [{ field: "d:year", op: "gt", values: [2000] }],
      layout: rect,
    },
    { id: "kpi", tabId: "a", type: "kpi", measure: "m:qty", layout: rect },
    {
      id: "deaf",
      tabId: "a",
      type: "table",
      columns: ["d:year"],
      ignoreCrossFilters: true,
      layout: rect,
    },
    { id: "text", tabId: "a", type: "text", markdown: "Hi", layout: rect },
    { id: "away", tabId: "b", type: "table", columns: ["d:year"], layout: rect },
  ],
});
const byId = (d: typeof def, id: string) => d.blocks.find((b) => b.id === id) as DataBlock;
const toys: Selections = { chart: [{ field: "d:category", value: "Toys" }] };

describe("selections", () => {
  test("toggle selects, replaces and clears one selection per block", () => {
    const one = toggleSelection({}, "chart", [{ field: "d:category", value: "Toys" }]);
    expect(one).toEqual(toys);
    expect(isSelected(one, "chart", "d:category", "Toys")).toBe(true);
    expect(isSelected(one, "chart", "d:category", "Games")).toBe(false);
    const other = toggleSelection(one, "chart", [{ field: "d:category", value: "Games" }]);
    expect(other).toEqual({ chart: [{ field: "d:category", value: "Games" }] });
    expect(toggleSelection(other, "chart", [{ field: "d:category", value: "Games" }])).toEqual({});
    expect(toggleSelection(one, "chart", [])).toEqual({});
  });

  test("receiving blocks on the source's tab get eq filters; others are untouched", () => {
    const viewed = applySelections(def, toys);
    expect(byId(viewed, "table").filters).toEqual([
      { field: "d:year", op: "gt", values: [2000] },
      { field: "d:category", op: "eq", values: ["Toys"] },
    ]);
    expect(byId(viewed, "kpi").filters).toEqual([
      { field: "d:category", op: "eq", values: ["Toys"] },
    ]);
    // The source, an opted-out block, content and other tabs keep their identity.
    for (const id of ["chart", "deaf", "text", "away"])
      expect(byId(viewed, id)).toBe(byId(def, id));
    expect(def.blocks.find((b) => b.id === "table")).not.toBe(byId(viewed, "table"));
  });

  test("selections in several blocks combine, never filtering their own block", () => {
    const twoWay = anyReport({
      ...def,
      blocks: def.blocks.map((b) => (b.id === "table" ? { ...b, crossFilter: true } : b)),
    });
    const s = { ...toys, table: [{ field: "d:year", value: 2024 }] };
    const viewed = applySelections(twoWay, s);
    expect(byId(viewed, "chart").filters).toEqual([{ field: "d:year", op: "eq", values: [2024] }]);
    expect(byId(viewed, "table").filters.slice(1)).toEqual([
      { field: "d:category", op: "eq", values: ["Toys"] },
    ]);
    expect(byId(viewed, "kpi").filters).toHaveLength(2);
    const q = blockQueries(byId(viewed, "kpi"), viewed, model);
    expect(q.kind === "ready" && q.specs.main.filters).toEqual([
      { field: "d:category", op: "eq", values: ["Toys"] },
      { field: "d:year", op: "eq", values: [2024] },
    ]);
  });

  test("stale selections, from gone or non-sending blocks, are ignored", () => {
    expect(applySelections(def, {})).toBe(def);
    expect(applySelections(def, { gone: toys.chart ?? [] })).toBe(def);
    expect(applySelections(def, { table: [{ field: "d:year", value: 2024 }] })).toBe(def);
    expect(activeSelections(def, { ...toys, table: [] }).map((a) => a.block.id)).toEqual(["chart"]);
    expect(activeSelections(def, toys, "b")).toEqual([]);
  });

  test("turn into keeps the settings", () => {
    const fields = fieldIndex(model);
    const chart = byId(def, "chart");
    expect(turnInto(chart, { type: "table" }, fields).block).toMatchObject({ crossFilter: true });
    const deaf = byId(def, "deaf");
    expect(turnInto(deaf, { type: "crosstab" }, fields).block).toMatchObject({
      ignoreCrossFilters: true,
    });
  });
});
