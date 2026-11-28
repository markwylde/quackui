import { expect, test } from "bun:test";
import {
  clampRect,
  compact,
  convertLayout,
  guides,
  layoutProblems,
  placeNew,
  readingOrder,
  snapTo,
  toFree,
  toGrid,
} from "../src/index.ts";
import { report } from "./helpers.ts";

test("snapping and clamping", () => {
  expect(snapTo(13, true)).toBe(16);
  expect(snapTo(13, false)).toBe(13);
  expect(clampRect({ x: 1100, y: -5, w: 200, h: 10 }, "free")).toEqual({
    x: 920,
    y: 0,
    w: 200,
    h: 64,
  });
  expect(clampRect({ x: 10, y: 0, w: 4, h: 1 }, "grid")).toEqual({ x: 8, y: 0, w: 4, h: 2 });
});

test("free to grid: side-by-side halves take columns 1-6 and 7-12", () => {
  expect(
    toGrid([
      { x: 0, y: 0, w: 552, h: 360 },
      { x: 568, y: 0, w: 552, h: 360 },
      { x: 0, y: 376, w: 1120, h: 120 },
    ]),
  ).toEqual([
    { x: 0, y: 0, w: 6, h: 9 },
    { x: 6, y: 0, w: 6, h: 9 },
    { x: 0, y: 9, w: 12, h: 3 },
  ]);
});

test("grid to free and back keeps cells", () => {
  const cells = [
    { x: 0, y: 0, w: 1, h: 2 },
    { x: 1, y: 0, w: 11, h: 5 },
    { x: 0, y: 5, w: 12, h: 4 },
  ];
  const free = toFree(cells);
  expect(free).toEqual([
    { x: 0, y: 0, w: 79, h: 64 },
    { x: 95, y: 0, w: 1025, h: 184 },
    { x: 0, y: 200, w: 1120, h: 144 },
  ]);
  expect(toGrid(free)).toEqual(cells);
});

test("compaction pushes overlapping grid blocks down, keeping the pinned one", () => {
  expect(
    compact(
      [
        { x: 0, y: 0, w: 8, h: 4 },
        { x: 6, y: 0, w: 6, h: 4 },
        { x: 6, y: 4, w: 6, h: 2 },
      ],
      0,
    ),
  ).toEqual([
    { x: 0, y: 0, w: 8, h: 4 },
    { x: 6, y: 4, w: 6, h: 4 },
    { x: 6, y: 8, w: 6, h: 2 },
  ]);
});

test("reading order, placement and guides", () => {
  expect(
    readingOrder([
      { x: 500, y: 0, w: 10, h: 10 },
      { x: 0, y: 100, w: 10, h: 10 },
      { x: 0, y: 0, w: 10, h: 10 },
    ]),
  ).toEqual([2, 0, 1]);
  expect(placeNew([], "table", "free", true, { x: 101, y: 45 })).toEqual({
    x: 104,
    y: 48,
    w: 480,
    h: 240,
  });
  expect(placeNew([{ x: 0, y: 0, w: 100, h: 100 }], "chart", "free", true)).toEqual({
    x: 0,
    y: 116,
    w: 520,
    h: 320,
  });
  const g = guides({ x: 203, y: 50, w: 100, h: 100 }, [{ x: 200, y: 400, w: 300, h: 50 }]);
  expect(g.rect.x).toBe(200);
  expect(g.guides.x).toEqual([200]);
  expect(g.guides.y).toEqual([]);
});

test("switching a report's layout converts blocks; bounds are validated", () => {
  const def = report({
    blocks: [
      { id: "a", type: "table", layout: { x: 0, y: 0, w: 552, h: 360 } },
      { id: "b", type: "table", layout: { x: 568, y: 0, w: 552, h: 360 } },
    ],
  });
  const grid = convertLayout(def, "grid");
  expect(grid.layout.mode).toBe("grid");
  expect(grid.blocks.map((b) => b.layout.x)).toEqual([0, 6]);
  expect(layoutProblems(grid)).toEqual([]);
  const off = report({
    blocks: [{ id: "a", type: "table", layout: { x: 1100, y: 0, w: 200, h: 100 } }],
  });
  expect(layoutProblems(off)).toMatchObject([{ code: "layout_bounds", blockId: "a" }]);
});
