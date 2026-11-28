import { describe, expect, test } from "bun:test";
import { MAX_REPORT_TABS, MAX_TAB_BLOCKS, type ReportDefinition } from "@quackui/shared";
import {
  type Action,
  alertProblem,
  blockLimitProblem,
  convertLayout,
  duplicateTabProblem,
  freeTabName,
  layoutProblems,
  newBlock,
  orderedBlocks,
  reduce,
  tabBlocks,
  tabNameProblem,
  validateReport,
} from "../src/index.ts";
import { anyReport, model } from "./helpers.ts";

const rect = { x: 0, y: 0, w: 480, h: 240 };
const two = (mode: "free" | "grid" = "free"): ReportDefinition =>
  anyReport({
    layout: { mode },
    tabs: [
      { id: "a", name: "Sales" },
      { id: "b", name: "Returns", section: { field: "d:category", dir: "asc" } },
    ],
    blocks: [
      { id: "b1", tabId: "b", type: "table", layout: { x: 0, y: 0, w: 5, h: 6 } },
      { id: "b2", tabId: "a", type: "table", layout: { x: 0, y: 8, w: 5, h: 6 } },
      { id: "b3", tabId: "a", type: "text", markdown: "Hi", layout: { x: 0, y: 0, w: 5, h: 6 } },
    ],
  });
const run = (def: ReportDefinition, ...actions: Action[]) => actions.reduce(reduce, def);
const ids = (def: ReportDefinition) => def.tabs.map((t) => t.id);

describe("tabs", () => {
  test("add, rename, reorder; names are unique ignoring case", () => {
    const d = two();
    const added = run(d, { type: "addTab", tab: { id: "c", name: "Notes" }, index: 1 });
    expect(ids(added)).toEqual(["a", "c", "b"]);
    expect(run(d, { type: "addTab", tab: { id: "c", name: " SALES " } })).toBe(d);
    expect(run(d, { type: "renameTab", tabId: "a", name: "returns" })).toBe(d);
    expect(run(d, { type: "renameTab", tabId: "a", name: " SALES " }).tabs[0]?.name).toBe("SALES");
    expect(ids(run(d, { type: "moveTab", tabId: "b", index: 0 }))).toEqual(["b", "a"]);
    expect(run(d, { type: "moveTab", tabId: "a", index: 0 })).toBe(d);
    expect(tabNameProblem(d, "")).toContain("needs a name");
    expect(tabNameProblem(d, "x".repeat(101))).toContain("100");
    expect(freeTabName(d)).toBe("Page 3");
    let full = d;
    for (let i = 0; i < 12; i++)
      full = reduce(full, { type: "addTab", tab: { id: `n${i}`, name: freeTabName(full) } });
    expect(full.tabs).toHaveLength(MAX_REPORT_TABS);
  });

  test("duplicate copies the blocks and section under new ids, after the original", () => {
    const d = run(two(), { type: "duplicateTab", tabId: "b", newId: "c" });
    expect(d.tabs[2]).toEqual({
      id: "c",
      name: "Returns (copy)",
      section: { field: "d:category", dir: "asc" },
    });
    expect(tabBlocks(d, "c").map((b) => b.id)).toEqual(["b4"]);
    expect(run(d, { type: "duplicateTab", tabId: "b", newId: "e" }).tabs[2]?.name).toBe(
      "Returns (copy 2)",
    );
  });

  test("delete takes the blocks along; the last tab stays", () => {
    const d = run(two(), { type: "removeTab", tabId: "a" });
    expect(d.blocks.map((b) => b.id)).toEqual(["b1"]);
    expect(run(d, { type: "removeTab", tabId: "b" })).toBe(d);
  });

  test("set and remove a section", () => {
    const d = run(two(), {
      type: "section",
      tabId: "a",
      section: { field: "d:year", dir: "desc" },
    });
    expect(d.tabs[0]?.section).toEqual({ field: "d:year", dir: "desc" });
    expect(
      run(d, { type: "section", tabId: "a", section: undefined }).tabs[0]?.section,
    ).toBeUndefined();
    expect(run(two(), { type: "section", tabId: "a", section: undefined })).toEqual(two());
  });

  test("move and copy blocks between tabs", () => {
    const d = run(two(), { type: "moveBlock", id: "b2", tabId: "b", layout: rect });
    expect(tabBlocks(d, "b").map((b) => b.id)).toEqual(["b1", "b2"]);
    const copy = run(two(), {
      type: "duplicate",
      id: "b2",
      newId: "b9",
      layout: rect,
      tabId: "b",
    });
    expect(tabBlocks(copy, "b").map((b) => b.id)).toEqual(["b1", "b9"]);
    expect(tabBlocks(copy, "a")).toHaveLength(2);
    const same = two();
    expect(run(same, { type: "moveBlock", id: "b2", tabId: "a", layout: rect })).toBe(same);
    expect(run(same, { type: "moveBlock", id: "b2", tabId: "nope", layout: rect })).toBe(same);
  });
});

describe("limits", () => {
  const fill = (perTab: number[]) =>
    anyReport({
      tabs: perTab.map((_, i) => ({ id: `t${i}`, name: `T${i}` })),
      blocks: perTab.flatMap((n, t) =>
        Array.from({ length: n }, (_, i) => ({
          id: `b${t}_${i}`,
          tabId: `t${t}`,
          type: "text" as const,
        })),
      ),
    });

  test("20 blocks a tab and 60 a report, with the reason", () => {
    const d = fill([MAX_TAB_BLOCKS, 3]);
    const place = (tabId: string): Action => ({
      type: "place",
      block: newBlock("image", "new", rect, tabId),
    });
    expect(blockLimitProblem(d, "t0")).toBe("A tab holds at most 20 blocks");
    expect(reduce(d, place("t0"))).toBe(d);
    expect(reduce(d, place("t1")).blocks).toHaveLength(24);
    expect(reduce(d, { type: "moveBlock", id: "b1_0", tabId: "t0", layout: rect })).toBe(d);

    const full = fill([20, 20, 18, 2]);
    expect(blockLimitProblem(full, "t3")).toBe("A report holds at most 60 blocks");
    expect(reduce(full, place("t3"))).toBe(full);
    // Moving within a full report is fine.
    expect(
      reduce(full, { type: "moveBlock", id: "b3_0", tabId: "t2", layout: rect }).blocks,
    ).toHaveLength(60);
    expect(duplicateTabProblem(full, "t3")).toBe("A report holds at most 60 blocks");
    expect(reduce(full, { type: "duplicateTab", tabId: "t3", newId: "x" })).toBe(full);
    expect(() => fill([21])).toThrow();
    expect(() => fill([20, 20, 20, 1])).toThrow();
  });
});

describe("layout is per tab", () => {
  test("blocks at the same place on different tabs don't overlap", () => {
    const d = two("grid");
    expect(layoutProblems(d)).toEqual([]);
    const clash = run(d, { type: "moveBlock", id: "b3", tabId: "b", layout: d.blocks[0]!.layout });
    expect(layoutProblems(clash)).toEqual([]);
    expect(clash.blocks.find((b) => b.id === "b1")?.layout.y).toBe(6);
    expect(clash.blocks.find((b) => b.id === "b2")?.layout).toEqual({ x: 0, y: 8, w: 5, h: 6 });
  });

  test("conversion and reading order go tab by tab", () => {
    const free = convertLayout(two("grid"), "free");
    expect(free.blocks.filter((b) => b.layout.y === 0).map((b) => b.id)).toEqual(["b1", "b3"]);
    const back = convertLayout(free, "grid");
    expect(back.blocks.filter((b) => b.layout.y === 0).map((b) => b.id)).toEqual(["b1", "b3"]);
    expect(orderedBlocks(two()).map((b) => b.id)).toEqual(["b3", "b2", "b1"]);
  });

  test("stacking changes only count within the tab", () => {
    const d = two();
    // b3 is already on top of its own tab.
    expect(reduce(d, { type: "front", id: "b1" })).toBe(d);
    expect(reduce(d, { type: "back", id: "b3" })).not.toBe(d);
  });
});

describe("validation", () => {
  test("ids, names, unknown tabs and alternative text", () => {
    const image = "7b0d1c2e-0000-4000-8000-000000000001";
    const d: ReportDefinition = {
      ...anyReport({ blocks: [] }),
      tabs: [
        { id: "a", name: "One" },
        { id: "a", name: "one" },
      ],
      blocks: [
        { ...newBlock("image", "b1", rect, "a"), imageId: image },
        { ...newBlock("image", "b2", rect, "a"), imageId: image, decorative: true },
        newBlock("image", "b3", rect, "a"),
        newBlock("text", "b4", rect, "zz"),
      ],
    };
    expect(validateReport(d, model).map((p) => [p.code, p.tabId ?? p.blockId])).toEqual([
      ["duplicate_id", "a"],
      ["duplicate_tab_name", "a"],
      ["image_alt", "b1"],
      ["unknown_tab", "b4"],
    ]);
  });

  test("alerts are only for data blocks", () => {
    const alert = { blockId: "b3", measure: "m:qty", op: "gt", values: [1], mode: "every" };
    expect(alertProblem(alert as never, two(), model)).toContain("data blocks");
  });
});
