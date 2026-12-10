import { describe, expect, test } from "bun:test";
import type { ChartBlock, QueryResult } from "@quackui/shared";
import {
  alertRows,
  chartData,
  chartFolds,
  cutByServer,
  deliveryRows,
  fieldIndex,
  foldIndex,
  isOther,
  labelOther,
  OTHER_KEY,
  otherRows,
  remapFolds,
  returnedRows,
  sectionCut,
  sectionSplitter,
  turnInto,
} from "../src/index.ts";
import { block, model, result } from "./helpers.ts";

const column = (b: Partial<ChartBlock> = {}) =>
  block({
    id: "c",
    type: "chart",
    chart: "column",
    category: "d:category",
    measures: ["m:qty"],
    ...b,
  }) as ChartBlock;

const folded = (
  rows: QueryResult["rows"],
  folds: NonNullable<QueryResult["folds"]>,
  cols: [string, "dimension" | "measure", ("text" | "number")?][] = [
    ["d:category", "dimension", "text"],
    ["m:qty", "measure"],
  ],
  truncated = false,
): QueryResult => ({ ...result(cols, rows, truncated), folds });

describe("fold helpers", () => {
  const r = folded(
    [
      ["A", 5],
      [null, 2],
      [null, 9],
    ],
    [{ field: "d:category", rows: [{ row: 2, values: 7 }] }],
  );

  test("tell Other apart from the empty value", () => {
    expect(isOther(r, 1, "d:category")).toBe(false);
    expect(isOther(r, 2, "d:category")).toBe(true);
    expect(isOther(r, 2, "d:other")).toBe(false);
    expect(otherRows(r, "d:category")).toEqual(new Map([[2, 7]]));
    const index = foldIndex(r);
    expect(index.any).toBe(true);
    expect([0, 1, 2].map((row) => index.is(row, "d:category"))).toEqual([false, false, true]);
    expect([0, 1, 2].map((row) => index.row(row))).toEqual([false, false, true]);
    expect(index.count(2, "d:category")).toBe(7);
    expect(index.key(1, "d:category", null)).toBe("null");
    expect(index.key(2, "d:category", null)).toBe(OTHER_KEY);
    expect(foldIndex({}).any).toBe(false);
  });

  test("label Other in folded cells only", () => {
    expect(labelOther(r)).toEqual([
      ["A", 5],
      [null, 2],
      ["Other", 9],
    ]);
    const plain = folded([["A", 5]], []);
    expect(labelOther(plain)).toBe(plain.rows);
  });

  test("remap row indexes after picking or reordering rows", () => {
    expect(remapFolds(r.folds, [2, 0])).toEqual([
      { field: "d:category", rows: [{ row: 0, values: 7 }] },
    ]);
    expect(remapFolds(r.folds, [0, 1])).toEqual([{ field: "d:category", rows: [] }]);
    expect(remapFolds(undefined, [0])).toBeUndefined();
  });

  test("category charts fold the category and series; other charts don't", () => {
    expect(chartFolds(column({ limit: 15 }))).toEqual([{ field: "d:category", count: 15 }]);
    expect(chartFolds(column())).toEqual([{ field: "d:category", count: 100 }]);
    expect(chartFolds(column({ limit: 250 }))).toEqual([{ field: "d:category", count: 100 }]);
    expect(chartFolds(column({ category: "d:year", series: "d:category" }))).toEqual([
      { field: "d:year", count: 100 },
      { field: "d:category", count: 12 },
    ]);
    expect(chartFolds(column({ category: "d:year", series: "d:category" }), "d:category")).toEqual([
      { field: "d:year", count: 100 },
    ]);
    // With a series, a saved Max categories is ignored: the category folds at 100 (D4).
    expect(chartFolds(column({ category: "d:year", series: "d:category", limit: 5 }))).toEqual([
      { field: "d:year", count: 100 },
      { field: "d:category", count: 12 },
    ]);
    const heat = block({ id: "h", type: "chart", chart: "heatmap", limit: 10 });
    expect(chartFolds(heat)).toEqual([]);
  });
});

describe("charts with Other", () => {
  test("Other is labelled, drawn last and counted, apart from (empty)", () => {
    const r = folded(
      [
        ["B", 5],
        [null, 3],
        [null, 40],
      ],
      [{ field: "d:category", rows: [{ row: 2, values: 7 }] }],
    );
    const data = chartData(column(), r);
    expect(data.categories.map((c) => c.label)).toEqual(["B", "(empty)", "Other"]);
    expect(data.categories[2]?.other).toBe(true);
    expect(data.categories[1]?.other).toBeUndefined();
    expect(data.series[0]?.points.map((p) => p.value)).toEqual([5, 3, 40]);
    expect(data.other).toEqual({ categories: 7, series: 0 });
    expect(data.truncated).toBe(false);
  });

  test("caps apply to named values only and always keep Other", () => {
    const rows: QueryResult["rows"] = Array.from({ length: 100 }, (_, i) => [`c${i}`, 1]);
    rows.push([null, 50]);
    const r = folded(rows, [{ field: "d:category", rows: [{ row: 100, values: 50 }] }]);
    const data = chartData(column(), r);
    expect(data.categories).toHaveLength(101);
    expect(data.categories.at(-1)?.label).toBe("Other");
    expect(data.truncated).toBe(false);
  });

  test("an Other series combines the series past the first 12", () => {
    const cols: [string, "dimension" | "measure", ("text" | "number")?][] = [
      ["d:year", "dimension", "number"],
      ["d:category", "dimension", "text"],
      ["m:qty", "measure"],
    ];
    const rows: QueryResult["rows"] = [
      [2024, "A", 1],
      [2024, null, 2],
      [2024, null, 8],
    ];
    const r = folded(rows, [{ field: "d:category", rows: [{ row: 2, values: 8 }] }], cols);
    const data = chartData(column({ category: "d:year", series: "d:category" }), r);
    expect(data.series.map((s) => [s.label, s.other ?? false])).toEqual([
      ["A", false],
      ["(empty)", false],
      ["Other", true],
    ]);
    expect(data.series[2]?.key).toBe(OTHER_KEY);
    expect(data.series[2]?.points[0]?.value).toBe(8);
    expect(data.other.series).toBe(8);
  });

  test("a negative Other slice is left out like any other", () => {
    const r = folded(
      [
        ["A", 5],
        [null, -3],
      ],
      [{ field: "d:category", rows: [{ row: 1, values: 4 }] }],
    );
    const data = chartData(column({ chart: "pie" }), r);
    expect(data.dropped).toBe(1);
    expect(data.series[0]?.points[1]?.value).toBeNull();
  });
});

describe("cut results", () => {
  test("a truncated folded chart result is a server cut", () => {
    const r = folded([["A", 5]], [{ field: "d:category", rows: [] }], undefined, true);
    expect(cutByServer(column({ limit: 1 }), r)).toBe(true);
  });

  test("a run stored before folding that stopped at its own Max rows still draws", () => {
    const rows: QueryResult["rows"] = Array.from({ length: 15 }, (_, i) => [`c${i}`, 1]);
    const old = result(
      [
        ["d:category", "dimension", "text"],
        ["m:qty", "measure"],
      ],
      rows,
      true,
    );
    expect(cutByServer(column({ limit: 15 }), old)).toBe(false);
    expect(cutByServer(column({ limit: 20 }), old)).toBe(true);
  });
});

test("sections keep each section's own Other rows", () => {
  const cols: [string, "dimension" | "measure", ("text" | "number")?][] = [
    ["d:year", "dimension", "number"],
    ["d:category", "dimension", "text"],
    ["m:qty", "measure"],
  ];
  const r = folded(
    [
      [2023, "A", 1],
      [2023, null, 2],
      [2024, "B", 3],
      [2024, null, 4],
    ],
    [
      {
        field: "d:category",
        rows: [
          { row: 1, values: 5 },
          { row: 3, values: 6 },
        ],
      },
    ],
    cols,
  );
  const split = sectionSplitter(column(), "d:year", { main: r });
  expect(split(2024).main?.folds).toEqual([{ field: "d:category", rows: [{ row: 1, values: 6 }] }]);
  expect(split(2023).main?.folds).toEqual([{ field: "d:category", rows: [{ row: 1, values: 5 }] }]);
});

test("turning a table into charts caps or drops its Max rows", () => {
  const table = block({ id: "t", type: "table", columns: ["d:category", "m:qty"], limit: 250 });
  const fields = fieldIndex(model);
  expect(turnInto(table, { type: "chart", chart: "column" }, fields).block).toMatchObject({
    limit: 100,
  });
  const scatter = turnInto(table, { type: "chart", chart: "scatter" }, fields);
  expect(scatter.block).not.toHaveProperty("limit");
  expect(scatter.dropped).toContain("top 250");
});

test("alerts skip Other rows and call the result incomplete; deliveries keep them", () => {
  const r = folded(
    [
      ["A", 5],
      [null, 9],
    ],
    [{ field: "d:category", rows: [{ row: 1, values: 4 }] }],
  );
  expect(alertRows(column(), r)).toEqual({ rows: [["A", 5]], incomplete: true });
  expect(returnedRows(column(), r)).toEqual({ rows: r.rows, incomplete: false });
  expect(deliveryRows(column(), r)).toEqual({
    rows: [
      ["A", 5],
      ["Other", 9],
    ],
    incomplete: false,
  });
  expect(deliveryRows(column(), { ...r, truncated: true }).incomplete).toBe(true);
  const none = folded([["A", 5]], [{ field: "d:category", rows: [] }]);
  expect(alertRows(column(), none)).toEqual({ rows: none.rows, incomplete: false });
});

test("a server cut of a sectioned chart is only in its last section and missing ones", () => {
  const cols: [string, "dimension" | "measure", ("text" | "number")?][] = [
    ["d:year", "dimension", "number"],
    ["d:category", "dimension", "text"],
    ["m:qty", "measure"],
  ];
  const r = folded(
    [
      [2023, "A", 1],
      [2023, null, 2],
      [2024, "B", 3],
    ],
    [{ field: "d:category", rows: [{ row: 1, values: 5 }] }],
    cols,
    true,
  );
  expect(sectionCut(r, "d:year", 2023)).toBe(false);
  expect(sectionCut(r, "d:year", 2024)).toBe(true);
  expect(sectionCut(r, "d:year", 2025)).toBe(true);
  expect(sectionCut({ ...r, truncated: false }, "d:year", 2024)).toBe(false);
  const split = sectionSplitter(column(), "d:year", { main: r });
  expect(cutByServer(column(), split(2023).main as QueryResult)).toBe(false);
  expect(cutByServer(column(), split(2024).main as QueryResult)).toBe(true);
  // A table's sections keep the whole result's cut, as before.
  const table = block({ id: "t", type: "table", columns: ["d:category", "m:qty"] });
  expect(sectionSplitter(table, "d:year", { main: r })(2023).main?.truncated).toBe(true);
});
