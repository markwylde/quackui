import { describe, expect, test } from "bun:test";
import type { QueryResult, ResultValue } from "@quackui/shared";
import { buildBlock, writeCsv } from "../src/index.ts";
import { block, result } from "./helpers.ts";

const section = { field: "d:region", dir: "asc" as const };
type Column = Parameters<typeof result>[0][number];
const region: Column = ["d:region", "dimension", "text", "Region"];
const product: Column = ["d:product", "dimension", "text", "Product"];
const year: Column = ["d:year", "dimension", "number", "Year"];
const qty: Column = ["m:qty", "measure", "number", "Qty"];
const sectioned = (
  columns: Parameters<typeof result>[0],
  rows: ResultValue[][],
  limited: ResultValue[] = [],
): QueryResult => ({ ...result(columns, rows), limitedPartitions: limited });
const ok = (results: Record<string, QueryResult>) => ({ status: "ok" as const, results });

describe("sectioned blocks", () => {
  test("a table gains the section column first, in section order, with every section", () => {
    const t = block({ id: "t", type: "table", columns: ["d:product", "m:qty"], limit: 3 });
    const rows: ResultValue[][] = Array.from({ length: 150 }, (_, i) => [
      i === 0 ? null : `R${String(i).padStart(3, "0")}`,
      "P",
      i,
    ]);
    const out = buildBlock(t, 0, ok({ main: sectioned([region, product, qty], rows, ["R001"]) }), {
      section: { ...section, dir: "desc" },
    });
    expect(out.table?.header).toEqual([["Region", "Product", "Qty"]]);
    expect(out.table?.rows).toHaveLength(150);
    expect(out.table?.rows[0]).toEqual(["R149", "P", 149]);
    expect(out.table?.rows.at(-1)).toEqual([null, "P", 0]);
    // Max rows in a section isn't incomplete data; the server's cap is.
    expect(out.notices).toEqual([]);
    const cut = { ...sectioned([region, product, qty], rows), truncated: true };
    expect(buildBlock(t, 0, ok({ main: cut }), { section }).notices[0]?.code).toBe(
      "query_row_limit",
    );
    expect(writeCsv(out.table!).split("\r\n")[0]).toContain("Region,Product,Qty");
  });

  test("a block already showing the dimension keeps its own column", () => {
    const t = block({ id: "t", type: "table", columns: ["m:qty", "d:region"] });
    const main = sectioned([region, qty], [["A", 1]]);
    expect(buildBlock(t, 0, ok({ main }), { section }).table?.header).toEqual([["Qty", "Region"]]);
  });

  test("a chart is a flat table led by the section", () => {
    const c = block({ id: "c", type: "chart", category: "d:product", measures: ["m:qty"] });
    const main = sectioned(
      [region, product, qty],
      [
        ["B", "P", 1],
        ["A", "Q", 2],
      ],
    );
    const out = buildBlock(c, 0, ok({ main }), { section });
    expect(out.table?.header).toEqual([["Region", "Product", "Qty"]]);
    expect(out.table?.rows).toEqual([
      ["A", "Q", 2],
      ["B", "P", 1],
    ]);
  });

  test("a crosstab unions columns; totals and Max rows are per section", () => {
    const x = block({
      id: "x",
      type: "crosstab",
      rows: ["d:product"],
      columns: ["d:year"],
      measures: ["m:qty"],
      totals: { rows: true, columns: true, grand: true },
      limit: 1,
      measureFormats: { "m:qty": { rules: [], scale: { scheme: "blue" } } },
    });
    const out = buildBlock(
      x,
      0,
      ok({
        main: sectioned(
          [region, product, year, qty],
          [
            ["A", "P", 2023, 1],
            ["A", "Q", 2023, 50],
            ["B", "P", 2024, 3],
          ],
        ),
        rowTotals: sectioned(
          [region, product, qty],
          [
            ["A", "P", 10],
            ["B", "P", 30],
          ],
        ),
        colTotals: sectioned(
          [region, year, qty],
          [
            ["A", 2023, 51],
            ["B", 2024, 3],
          ],
        ),
        grand: sectioned(
          [region, qty],
          [
            ["A", 60],
            ["B", 33],
          ],
        ),
      }),
      { section },
    );
    expect(out.table?.header).toEqual([
      ["", "", "2023", "2024", "Total"],
      ["Region", "Product", "Qty", "Qty", "Total"],
    ]);
    expect(out.table?.rows).toEqual([
      ["A", "P", 1, null, 10],
      ["A", "Total", 51, null, 60],
      ["B", "P", null, 3, 30],
      ["B", "Total", null, 3, 33],
    ]);
    expect(out.table?.footerRows).toBe(2);
    expect(out.table?.rowHeaderColumns).toBe(2);
    // The scale spans the rows shown across sections (1 to 3), not the cut 50 or totals.
    expect(out.table?.styleAt?.(2, 3)).toMatchObject({ kind: "scale", step: 8 });
    expect(out.table?.styleAt?.(0, 2)).toMatchObject({ kind: "scale", step: 0 });
    expect(out.table?.styleAt?.(0, 0)).toBeNull();
  });

  test("no sections: headers with no rows", () => {
    const x = block({ id: "x", type: "crosstab", rows: ["d:product"], measures: ["m:qty"] });
    const main = sectioned([region, product, qty], []);
    const out = buildBlock(x, 0, ok({ main }), { section });
    expect(out.table?.header).toEqual([["Region", "Product"]]);
    expect(out.table?.rows).toEqual([]);
  });
});
