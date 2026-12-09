import { describe, expect, test } from "bun:test";
import type { QueryResult, ResultValue } from "@quackui/shared";
import { buildBlock, writeCsv, xlsxCell } from "../src/index.ts";
import { block, result } from "./helpers.ts";

type Column = Parameters<typeof result>[0][number];
const region: Column = ["d:region", "dimension", "text", "Region"];
const year: Column = ["d:year", "dimension", "number", "Year"];
const channel: Column = ["d:channel", "dimension", "text", "Channel"];
const qty: Column = ["m:qty", "measure", "number", "Qty"];
const ok = (main: QueryResult) => ({ status: "ok" as const, results: { main } });

describe("charts with Other", () => {
  test("a split chart's Other category and channel read Other; other cells keep their type", () => {
    const c = block({
      id: "c",
      type: "chart",
      chart: "column",
      category: "d:year",
      series: "d:channel",
      measures: ["m:qty"],
    });
    const rows: ResultValue[][] = [
      [2024, "Web", 1],
      [2024, null, 2],
      [null, "Web", 3],
      [null, null, 4],
    ];
    const main: QueryResult = {
      ...result([year, channel, qty], rows),
      folds: [
        {
          field: "d:year",
          rows: [
            { row: 2, values: 9 },
            { row: 3, values: 9 },
          ],
        },
        {
          field: "d:channel",
          rows: [
            { row: 1, values: 4 },
            { row: 3, values: 4 },
          ],
        },
      ],
    };
    const out = buildBlock(c, 0, ok(main));
    expect(out.table?.rows).toEqual([
      [2024, "Web", 1],
      [2024, "Other", 2],
      ["Other", "Web", 3],
      ["Other", "Other", 4],
    ]);
    if (!out.table) throw new Error("no table");
    expect(writeCsv(out.table).split("\r\n").slice(1, 4)).toEqual([
      "2024,Web,1",
      "2024,Other,2",
      "Other,Web,3",
    ]);
    const [yearColumn] = out.table?.columns ?? [];
    expect(xlsxCell("Other", yearColumn)).toEqual({ value: "Other" });
    expect(xlsxCell(2024, yearColumn).value).toBe(2024);
    expect(xlsxCell("Other", { kind: "date", role: "dimension" })).toEqual({ value: "Other" });
  });

  test("a sectioned chart in descending order keeps each section's Other", () => {
    const c = block({ id: "c", type: "chart", category: "d:channel", measures: ["m:qty"] });
    const main: QueryResult = {
      ...result(
        [region, channel, qty],
        [
          ["A", "Web", 1],
          ["A", null, 2],
          ["B", "Shop", 3],
          ["B", null, 4],
          ["B", null, 5],
        ],
      ),
      limitedPartitions: [],
      folds: [
        {
          field: "d:channel",
          rows: [
            { row: 1, values: 3 },
            { row: 3, values: 2 },
          ],
        },
      ],
    };
    const out = buildBlock(c, 0, ok(main), { section: { field: "d:region", dir: "desc" } });
    expect(out.table?.rows).toEqual([
      ["B", "Shop", 3],
      ["B", "Other", 4],
      ["B", null, 5],
      ["A", "Web", 1],
      ["A", "Other", 2],
    ]);
  });
});
