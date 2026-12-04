import { expect, test } from "bun:test";
import ExcelJS from "exceljs";
import { buildBlock, csvField, numberFormatOf, writeXlsx } from "../src/index.ts";
import { block, result } from "./helpers.ts";

const gbp = { kind: "currency", currency: "GBP", decimals: 2 } as const;
const month = { kind: "date", unit: "month" } as const;
const withDefault = <R extends ReturnType<typeof result>>(r: R, id: string, format: object): R => {
  const c = r.columns.find((x) => x.id === id) as { format?: unknown };
  c.format = format;
  return r;
};

test("value formats become spreadsheet number formats", () => {
  expect(numberFormatOf(gbp)).toBe('"£"#,##0.00;-"£"#,##0.00');
  expect(numberFormatOf({ kind: "currency", currency: "CHF", decimals: 0 })).toBe(
    '"CHF "#,##0;-"CHF "#,##0',
  );
  expect(numberFormatOf({ kind: "compact", decimals: 1 })).toBe("#,##0.0");
  expect(numberFormatOf({ kind: "compact", decimals: 0 })).toBe("#,##0");
  expect(numberFormatOf({ kind: "custom", pattern: '#,##0.0,,"M"' })).toBe('#,##0.0,,"M"');
  expect(numberFormatOf({ kind: "custom", pattern: "£0" })).toBe('"£"0');
});

test("a table column without its own format exports its model default; CSV is unformatted", () => {
  const t = block({ id: "t", type: "table", columns: ["m:net", { field: "m:qty", format: gbp }] });
  const main = withDefault(
    result(
      [
        ["m:net", "measure"],
        ["m:qty", "measure"],
      ],
      [[1234.5, 3]],
    ),
    "m:net",
    gbp,
  );
  const out = buildBlock(t, 0, { status: "ok", results: { main } });
  expect(out.table?.columns.map((c) => c.format)).toEqual([gbp, gbp]);
  expect(csvField(1234.5, out.table?.columns[0])).toBe("1234.5");
});

test("crosstab cells, totals and headers use their fields' effective formats", async () => {
  const xt = block({
    id: "x",
    type: "crosstab",
    title: "Money",
    rows: ["d:region"],
    columns: ["d:day"],
    measures: ["m:net"],
    totals: { rows: true, columns: false, grand: false },
    fieldFormats: { "m:net": { kind: "custom", pattern: '#,##0.0,,"M"' } },
  });
  const main = withDefault(
    result(
      [
        ["d:region", "dimension"],
        ["d:day", "dimension", "date"],
        ["m:net", "measure"],
      ],
      [
        ["N", "2024-03-04", 2500000],
        ["N", "2024-03-05", 1000000],
      ],
    ),
    "d:day",
    month,
  );
  const rowTotals = result(
    [
      ["d:region", "dimension"],
      ["m:net", "measure"],
    ],
    [["N", 3500000]],
  );
  const out = buildBlock(xt, 0, { status: "ok", results: { main, rowTotals } });
  // A date format changes how a day reads, not how days are grouped.
  expect(out.table?.header[0]).toEqual(["", "Mar 2024", "Mar 2024", "Total"]);
  expect(out.table?.columns.slice(1).map((c) => c.format?.kind)).toEqual([
    "custom",
    "custom",
    "custom",
  ]);
  const { bytes } = await writeXlsx({
    title: "R",
    source: "live",
    producedAt: "2026-01-01T00:00:00Z",
    facts: [],
    periods: [],
    blocks: [
      { id: "x", type: "crosstab", title: "Money", status: "ok", table: out.table, notices: [] },
    ],
  });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes as unknown as ArrayBuffer);
  const ws = wb.getWorksheet("Money") as ExcelJS.Worksheet;
  const row = ws.getRow(3);
  expect(row.getCell(2).value).toBe(2500000);
  expect(row.getCell(2).numFmt).toBe('#,##0.0,,"M"');
  expect(row.getCell(4).value).toBe(3500000);
  expect(row.getCell(4).numFmt).toBe('#,##0.0,,"M"');
});

test("chart sheets use each field's effective format", () => {
  const c = block({
    id: "c",
    type: "chart",
    category: "d:region",
    measures: ["m:net"],
    fieldFormats: { "m:net": { kind: "compact", decimals: 1 } },
  });
  const main = result(
    [
      ["d:region", "dimension"],
      ["m:net", "measure"],
    ],
    [["N", 1234567]],
  );
  const out = buildBlock(c, 0, { status: "ok", results: { main } });
  expect(out.table?.columns.map((x) => x.format)).toEqual([
    undefined,
    { kind: "compact", decimals: 1 },
  ]);
});
