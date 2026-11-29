import { expect, test } from "bun:test";
import { MASK, type QueryResult } from "@quackui/shared";
import { buildBlock, type ExportTable, writeCsv } from "../src/index.ts";
import { block, result } from "./helpers.ts";

const masked = (r: QueryResult, ...ids: string[]): QueryResult => ({
  ...r,
  columns: r.columns.map((c) => (ids.includes(c.id) ? { ...c, masked: true as const } : c)),
});
const table = (b: Parameters<typeof block>[0], results: Record<string, QueryResult>) =>
  buildBlock(block(b), 0, { status: "ok", results }).table as ExportTable;

test("masked cells are dots in tables and chart data, not blanks", () => {
  const main = masked(
    result(
      [
        ["d", "dimension"],
        ["m", "measure"],
        ["n", "measure"],
      ],
      [[null, null, 2]],
    ),
    "d",
    "m",
  );
  const t = table({ id: "t", type: "table", columns: ["d", "m", "n"] }, { main });
  expect(t.rows).toEqual([[MASK, MASK, 2]]);
  expect(writeCsv(t)).toContain(`${MASK},${MASK},2`);
  const c = table(
    { id: "c", type: "chart", chart: "bar", category: "d", measures: ["m"] },
    { main },
  );
  expect(c.rows).toEqual([[MASK, MASK]]);
});

test("a crosstab masks its headers, cells and totals, and leaves combinations without rows empty", () => {
  const main = masked(
    result(
      [
        ["d", "dimension"],
        ["k", "dimension"],
        ["m", "measure"],
      ],
      [
        ["x", "a", null],
        ["y", "b", null],
      ],
    ),
    "m",
  );
  const t = table(
    { id: "x", type: "crosstab", rows: ["d"], columns: ["k"], measures: ["m"] },
    { main },
  );
  expect(t.rows.slice(0, 2)).toEqual([
    ["x", MASK, null],
    ["y", null, MASK],
  ]);
});
