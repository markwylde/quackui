import { expect, test } from "bun:test";
import { chartData, MAX_CROSSTAB_COLUMNS, pivot } from "../src/index.ts";
import { block, result } from "./helpers.ts";

const xt = block({
  id: "x",
  type: "crosstab",
  rows: ["d:category"],
  columns: ["d:year"],
  measures: ["m:qty"],
  totals: { rows: true, columns: true, grand: true },
});

test("pivot: rows in result order, columns sorted with nulls last, missing vs null, totals", () => {
  if (xt.type !== "crosstab") throw new Error();
  const main = result(
    [
      ["d:category", "dimension", "text"],
      ["d:year", "dimension"],
      ["m:qty", "measure"],
    ],
    [
      ["B", 2024, 5],
      ["A", null, 1],
      ["A", 2023, null],
      [null, 2024, 7],
      ["null", 2024, 8],
    ],
  );
  const g = pivot(xt, {
    main,
    rowTotals: result(
      [
        ["d:category", "dimension", "text"],
        ["m:qty", "measure"],
      ],
      [
        ["A", 9],
        ["B", 5],
      ],
    ),
    colTotals: result(
      [
        ["d:year", "dimension"],
        ["m:qty", "measure"],
      ],
      [[2024, 20]],
    ),
    grand: result([["m:qty", "measure"]], [[21]]),
  });
  expect(g.rowKeys).toEqual([["B"], ["A"], [null], ["null"]]);
  expect(g.colKeys).toEqual([[2023], [2024], [null]]);
  expect(g.cell(0, 1, 0)).toBe(5);
  expect(g.cell(0, 0, 0)).toBeUndefined(); // no row
  expect(g.cell(1, 0, 0)).toBeNull(); // a null measure
  expect(g.cell(2, 1, 0)).toBe(7);
  expect(g.cell(3, 1, 0)).toBe(8); // "null" and null stay distinct
  expect(g.rowTotal?.(1, 0)).toBe(9);
  expect(g.colTotal?.(1, 0)).toBe(20);
  expect(g.colTotal?.(0, 0)).toBeUndefined();
  expect(g.grand?.(0)).toBe(21);
  expect(g.incomplete).toBe(false);
});

test("pivot: max rows keeps the first rows; totals still cover every row", () => {
  if (xt.type !== "crosstab") throw new Error();
  const cols: Parameters<typeof result>[0] = [
    ["d:category", "dimension", "text"],
    ["d:year", "dimension"],
    ["m:qty", "measure"],
  ];
  const results = {
    main: result(cols, [
      ["A", 2023, 1],
      ["A", 2024, 2],
      ["B", 2023, 3],
      ["C", 2024, 4],
    ]),
    rowTotals: result(
      [
        ["d:category", "dimension", "text"],
        ["m:qty", "measure"],
      ],
      [
        ["A", 3],
        ["B", 3],
        ["C", 4],
      ],
    ),
    colTotals: result(
      [
        ["d:year", "dimension"],
        ["m:qty", "measure"],
      ],
      [
        [2023, 4],
        [2024, 6],
      ],
    ),
    grand: result([["m:qty", "measure"]], [[10]]),
  };
  const cut = pivot({ ...xt, limit: 2 }, results);
  expect(cut.rowKeys).toEqual([["A"], ["B"]]);
  expect(cut.totalRows).toBe(3);
  expect(cut.rowsCut).toBe(true);
  expect(cut.cell(1, 0, 0)).toBe(3);
  expect(cut.rowTotal?.(1, 0)).toBe(3);
  // Columns come from every row, and the totals are the engine's over all of them.
  expect(cut.colKeys).toEqual([[2023], [2024]]);
  expect(cut.colTotal?.(1, 0)).toBe(6);
  expect(cut.grand?.(0)).toBe(10);

  for (const limit of [3, 50]) {
    const whole = pivot({ ...xt, limit }, results);
    expect(whole.rowKeys).toHaveLength(3);
    expect(whole.rowsCut).toBe(false);
  }
  expect(pivot(xt, results).rowsCut).toBe(false);
});

test("pivot caps columns and flags truncated results", () => {
  if (xt.type !== "crosstab") throw new Error();
  const rows = Array.from({ length: 250 }, (_, i) => ["A", i, i]);
  const g = pivot(xt, {
    main: result(
      [
        ["d:category", "dimension", "text"],
        ["d:year", "dimension"],
        ["m:qty", "measure"],
      ],
      rows,
    ),
    grand: result([["m:qty", "measure"]], [[1]], true),
  });
  expect(g.colKeys).toHaveLength(MAX_CROSSTAB_COLUMNS);
  expect(g.totalColumns).toBe(250);
  expect(g.columnsTruncated).toBe(true);
  expect(g.incomplete).toBe(true);
});

test("chart: series by dimension, caps, numeric strings, gaps", () => {
  const c = block({
    id: "c",
    type: "chart",
    category: "d:year",
    series: "d:category",
    measures: ["m:qty"],
  });
  if (c.type !== "chart") throw new Error();
  const d = chartData(
    c,
    result(
      [
        ["d:year", "dimension"],
        ["d:category", "dimension", "text"],
        ["m:qty", "measure"],
      ],
      [
        [2023, "A", 1],
        [2023, "B", "9007199254740993"],
        [2024, "A", null],
        [2024, "B", "NaN"],
      ],
      true,
    ),
  );
  expect(d.categories.map((x) => x.label)).toEqual(["2023", "2024"]);
  expect(d.series.map((s) => s.label)).toEqual(["A", "B"]);
  expect(d.series[1]?.points[0]).toEqual({ value: 9007199254740992, text: "9007199254740993" });
  expect(d.series[0]?.points[1]).toEqual({ value: null, text: "" });
  expect(d.series[1]?.points[1]?.value).toBeNull();
  expect(d.incomplete).toBe(true);
  expect(d.truncated).toBe(false);

  const many = chartData(
    c,
    result(
      [
        ["d:year", "dimension"],
        ["d:category", "dimension", "text"],
        ["m:qty", "measure"],
      ],
      Array.from({ length: 150 }, (_, i) => [i, `s${i % 20}`, i]),
    ),
  );
  expect(many.categories).toHaveLength(100);
  expect(many.series).toHaveLength(12);
  expect([many.totalCategories, many.totalSeries, many.truncated]).toEqual([150, 20, true]);
});

test("chart: one series per measure; pie drops negatives; non-numeric measures flagged", () => {
  const c = block({ id: "c", type: "chart", category: "d:year", measures: ["m:qty", "m:max"] });
  if (c.type !== "chart") throw new Error();
  const d = chartData(
    c,
    result(
      [
        ["d:year", "dimension"],
        ["m:qty", "measure"],
        ["m:max", "measure", "text"],
      ],
      [[2024, "3", "007"]],
    ),
  );
  // A numeric string from a number column is plotted; a numeric-looking text measure is not.
  expect(d.series.map((s) => s.key)).toEqual(["m:qty"]);
  expect(d.series[0]?.points[0]?.value).toBe(3);
  expect(d.nonNumeric).toEqual(["m:max"]);
  const pie = block({
    id: "p",
    type: "chart",
    chart: "pie",
    category: "d:year",
    measures: ["m:qty"],
  });
  if (pie.type !== "chart") throw new Error();
  const p = chartData(
    pie,
    result(
      [
        ["d:year", "dimension"],
        ["m:qty", "measure"],
      ],
      [
        [1, 5],
        [2, -3],
        [3, 2],
      ],
    ),
  );
  expect(p.series[0]?.points.map((x) => x.value)).toEqual([5, null, 2]);
  expect(p.dropped).toBe(1);
});

test("chart: values and names use each field's effective format", () => {
  const gbp = { kind: "currency", currency: "GBP", decimals: 2 } as const;
  const c = block({
    id: "c",
    type: "chart",
    category: "d:day",
    measures: ["m:net", "m:qty"],
    fieldFormats: { "m:qty": { kind: "compact", decimals: 1 } },
  });
  if (c.type !== "chart") throw new Error();
  const r = result(
    [
      ["d:day", "dimension", "date"],
      ["m:net", "measure"],
      ["m:qty", "measure"],
    ],
    [["2024-03-04", 12345, 1500]],
  );
  // Model defaults travel on the result's columns.
  (r.columns[0] as { format?: unknown }).format = { kind: "date", unit: "month" };
  (r.columns[1] as { format?: unknown }).format = gbp;
  const d = chartData(c, r);
  expect(d.categories[0]?.label).toBe("Mar 2024");
  expect(d.series.map((s) => s.points[0]?.text)).toEqual(["£12,345.00", "1.5K"]);
  expect(d.series.map((s) => s.format?.kind)).toEqual(["currency", "compact"]);
  expect(d.series[0]?.points[0]?.value).toBe(12345);
});
