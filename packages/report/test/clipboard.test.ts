import { describe, expect, test } from "bun:test";
import { CALC_LIMITS, type Calculation, GRID_MAX_Y } from "@quackui/shared";
import {
  blockCalculations,
  convertRect,
  copyEnvelope,
  parseEnvelope,
  preparePaste,
  reduce,
} from "../src/index.ts";
import { anyReport } from "./helpers.ts";

const mk = (r: object) => anyReport({ blocks: [], ...r } as never);

const calc = (
  id: string,
  label: string,
  formula: string,
  role: "measure" | "dimension" = "measure",
) => ({ id, label, formula, role }) as Calculation;
const margin = calc("rc:margin", "Margin", "[rc:base] * 2");
const base = calc("rc:base", "Base", "[m:qty~sum]");
const big = calc("rc:big", "Big", "[m:qty] > 10", "dimension");
const unused = calc("rc:unused", "Unused", "[m:qty]");

const src = anyReport({
  tabs: [
    { id: "tab1", name: "Page 1" },
    { id: "tab2", name: "Page 2" },
  ],
  calculations: [margin, base, big, unused],
  blocks: [
    {
      id: "b1",
      tabId: "tab1",
      type: "table",
      columns: [{ field: "d:category" }, { field: "rc:margin~sum" }],
      filters: [{ field: "rc:big", op: "eq", values: [true] }],
      layout: { x: 0, y: 0, w: 480, h: 240 },
    },
    {
      id: "t1",
      tabId: "tab1",
      type: "text",
      markdown: "Hi",
      layout: { x: 0, y: 260, w: 200, h: 80 },
    },
  ],
} as never);
const meta = { reportId: "r1", modelId: "model-a", modelName: "Sales" };
const envOf = (id: string) => {
  const e = copyEnvelope(src, id, meta);
  if (!e) throw new Error("no envelope");
  return e;
};
const target = (over: Partial<Parameters<typeof preparePaste>[2]> = {}) => ({
  reportId: "r1",
  tabId: "tab1",
  modelId: "model-a",
  newId: "b9",
  ...over,
});

describe("copy", () => {
  test("brings the calculations a block uses through fields and filters, transitively", () => {
    const ids = blockCalculations(src, src.blocks[0] as never)
      .map((c) => c.id)
      .sort();
    expect(ids).toEqual(["rc:base", "rc:big", "rc:margin"]);
  });
  test("round-trips through text and rejects junk", () => {
    const e = envOf("b1");
    expect(parseEnvelope(JSON.stringify(e))).toEqual(e);
    expect(parseEnvelope("hello")).toBeNull();
    expect(parseEnvelope(JSON.stringify({ ...e, kind: "other" }))).toBeNull();
    expect(parseEnvelope(JSON.stringify({ ...e, block: { type: "table", id: 3 } }))).toBeNull();
    expect(copyEnvelope(src, "nope", meta)).toBeNull();
  });
});

describe("paste", () => {
  test("on its own tab, offset from the original with a new id", () => {
    const p = preparePaste(src, envOf("b1"), target());
    expect(p.ok && p.block).toMatchObject({ id: "b9", tabId: "tab1", layout: { x: 24, y: 24 } });
    expect(p.ok && p.calculations).toEqual([]);
  });
  test("on another tab, below its blocks at the block's size", () => {
    const p = preparePaste(src, envOf("b1"), target({ tabId: "tab2" }));
    expect(p.ok && p.block.layout).toEqual({ x: 0, y: 0, w: 480, h: 240 });
  });
  test("into another report brings missing calculations and keeps identical ones", () => {
    const other = mk({ calculations: [base] });
    const p = preparePaste(other, envOf("b1"), target({ reportId: "r2" }));
    expect(p.ok && p.calculations.map((c) => c.id).sort()).toEqual(["rc:big", "rc:margin"]);
    if (!p.ok) throw new Error(p.problem);
    const next = reduce(other, { type: "paste", block: p.block, calculations: p.calculations });
    expect(next.blocks.map((b) => b.id)).toEqual(["b9"]);
    expect(next.calculations?.map((c) => c.id).sort()).toEqual(["rc:base", "rc:big", "rc:margin"]);
  });
  test("refuses a data block on another model, but not a text block", () => {
    const other = mk({});
    expect(
      preparePaste(other, envOf("b1"), target({ reportId: "r2", modelId: "model-b" })),
    ).toEqual({
      ok: false,
      problem: "This block needs the Sales model",
    });
    expect(
      preparePaste(other, envOf("t1"), target({ reportId: "r2", modelId: "model-b" })).ok,
    ).toBe(true);
  });
  test("refuses clashing calculations by id or label", () => {
    const byId = mk({ calculations: [{ ...base, formula: "[m:cust]" }] });
    expect(preparePaste(byId, envOf("b1"), target({ reportId: "r2" }))).toEqual({
      ok: false,
      problem: "Base differs in this report",
    });
    const byLabel = mk({ calculations: [calc("rc:margin2", "margin", "[m:qty]")] });
    expect(preparePaste(byLabel, envOf("b1"), target({ reportId: "r2" }))).toEqual({
      ok: false,
      problem: "Margin differs in this report",
    });
  });
  test("refuses past the calculation limit", () => {
    const many = Array.from({ length: CALC_LIMITS.reportCalculations - 1 }, (_, i) =>
      calc(`rc:c${i}`, `C${i}`, "[m:qty]"),
    );
    const full = mk({ calculations: many });
    expect(preparePaste(full, envOf("b1"), target({ reportId: "r2" }))).toEqual({
      ok: false,
      problem: `A report holds at most ${CALC_LIMITS.reportCalculations} calculations`,
    });
  });
  test("refuses on a full tab", () => {
    const blocks = Array.from({ length: 20 }, (_, i) => ({
      id: `x${i}`,
      type: "text",
      layout: { x: 0, y: i * 10, w: 100, h: 10 },
    }));
    const full = mk({ blocks });
    expect(preparePaste(full, envOf("t1"), target({ reportId: "r2" }))).toEqual({
      ok: false,
      problem: "A tab holds at most 20 blocks",
    });
  });
  test("converts a free-form block for a grid report", () => {
    const grid = mk({ layout: { mode: "grid", snap: true } });
    const p = preparePaste(grid, envOf("b1"), target({ reportId: "r2" }));
    const { w, h } = convertRect({ x: 0, y: 0, w: 480, h: 240 }, "free", "grid");
    expect(p.ok && p.block.layout).toEqual({ x: 0, y: 0, w, h });
    expect(w).toBeLessThan(12);
  });
  test("refuses when the tab has no room below its blocks", () => {
    const grid = mk({
      layout: { mode: "grid", snap: true },
      blocks: [{ id: "z", type: "text", layout: { x: 0, y: GRID_MAX_Y - 2, w: 12, h: 4 } }],
    });
    expect(preparePaste(grid, envOf("b1"), target({ reportId: "r2" }))).toEqual({
      ok: false,
      problem: "There's no room left on this tab",
    });
  });
  test("on its own tab after the report switched layout, offsets the converted rect", () => {
    const grid = { ...src, layout: { mode: "grid" as const, snap: true } };
    const p = preparePaste(grid, envOf("b1"), target());
    const r = convertRect({ x: 0, y: 0, w: 480, h: 240 }, "free", "grid");
    expect(p.ok && p.block.layout).toEqual({ ...r, y: r.y + r.h });
  });
  test("the reducer refuses a stale paste", () => {
    const p = preparePaste(src, envOf("b1"), target());
    if (!p.ok) throw new Error(p.problem);
    const once = reduce(src, { type: "paste", block: p.block, calculations: [] });
    expect(reduce(once, { type: "paste", block: p.block, calculations: [] })).toBe(once);
    expect(reduce(src, { type: "paste", block: p.block, calculations: [margin] })).toBe(src);
  });
});
