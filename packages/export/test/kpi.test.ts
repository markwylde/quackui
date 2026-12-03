import { describe, expect, test } from "bun:test";
import ExcelJS from "exceljs";
import { buildBlock, type ExportDocument, writeCsv, writeXlsx } from "../src/index.ts";
import { block, result } from "./helpers.ts";

const kpi = block({
  id: "k",
  type: "kpi",
  title: "Revenue",
  measure: "m:rev",
  target: { kind: "measure", field: "m:budget" },
  comparison: { field: "d:day", period: "this:month", against: "period" },
});

describe("KPI blocks in files (kpi-tiles D6)", () => {
  const main = result(
    [
      ["m:rev", "measure", "number", "Revenue"],
      ["m:budget", "measure", "number", "Budget"],
    ],
    [[120, 100]],
  );
  const comparison = result([["m:rev", "measure", "number", "Revenue"]], [[80]]);

  test("one row: value, target, % of target, previous, change and change %", () => {
    const out = buildBlock(kpi, 0, { status: "ok", results: { main, comparison } });
    expect(out.status).toBe("ok");
    expect(out.table?.header).toEqual([
      ["Revenue", "Target", "% of target", "Previous", "Change", "Change %"],
    ]);
    expect(out.table?.rows).toEqual([[120, 100, 1.2, 80, 40, 0.5]]);
    expect(out.table?.columns[2]).toMatchObject({ format: { kind: "percent" } });
    expect(
      writeCsv(out.table as NonNullable<typeof out.table>)
        .trim()
        .split(/\r?\n/),
    ).toEqual(["Revenue,Target,% of target,Previous,Change,Change %", "120,100,1.2,80,40,0.5"]);
  });

  test("only the value without a target or comparison", () => {
    const plain = block({ id: "p", type: "kpi", measure: "m:rev" });
    const out = buildBlock(plain, 0, { status: "ok", results: { main } });
    expect(out.table?.header).toEqual([["Revenue"]]);
    expect(out.table?.rows).toEqual([[120]]);
  });

  test("numeric cells in XLSX", async () => {
    const built = buildBlock(kpi, 0, { status: "ok", results: { main, comparison } });
    const doc: ExportDocument = {
      title: "R",
      source: "live",
      producedAt: "2026-01-01T00:00:00Z",
      facts: [],
      periods: [],
      blocks: [built],
    };
    const { bytes } = await writeXlsx(doc);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(bytes as unknown as ArrayBuffer);
    const ws = wb.getWorksheet("Revenue") as ExcelJS.Worksheet;
    const row = ws.getRow(2);
    for (let c = 1; c <= 6; c++) expect(row.getCell(c).type).toBe(ExcelJS.ValueType.Number);
    expect(row.getCell(3).numFmt).toContain("%");
  });

  test("one row per section, after the section column", () => {
    const sectioned = (rows: (string | number)[][], cols: boolean) =>
      result(
        [
          ["d:region", "dimension", "text", "Region"],
          ["m:rev", "measure", "number", "Revenue"],
          ...(cols ? [["m:budget", "measure", "number", "Budget"] as const] : []),
        ] as Parameters<typeof result>[0],
        rows,
      );
    const out = buildBlock(
      kpi,
      0,
      {
        status: "ok",
        results: {
          main: sectioned([["North", 10, 20]], true),
          comparison: sectioned(
            [
              ["North", 5],
              ["South", 4],
            ],
            false,
          ),
        },
      },
      { section: { field: "d:region", dir: "asc" } },
    );
    expect(out.table?.header[0]?.slice(0, 2)).toEqual(["Region", "Revenue"]);
    expect(out.table?.rows).toEqual([
      ["North", 10, 20, 0.5, 5, 5, 1],
      ["South", null, null, null, 4, null, null],
    ]);
  });
});
