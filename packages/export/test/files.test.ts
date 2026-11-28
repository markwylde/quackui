import { describe, expect, test } from "bun:test";
import { CONDITIONAL_PALETTE } from "@quackui/report";
import { TableBlockSchema } from "@quackui/shared";
import ExcelJS from "exceljs";
import {
  buildBlock,
  contentDisposition,
  csvField,
  type ExportBlock,
  type ExportDocument,
  type ExportTable,
  exportFileName,
  isRiskyText,
  plainNumber,
  sheetNames,
  writeCsv,
  writeXlsx,
  xlsxCell,
} from "../src/index.ts";
import { result } from "./helpers.ts";

const num = { kind: "number", role: "measure" } as const;
const text = { kind: "text", role: "dimension" } as const;
const date = { kind: "date", role: "dimension" } as const;

describe("CSV values", () => {
  test("numbers have a period and no grouping; dates ISO; booleans; nulls empty", () => {
    expect(csvField(1234567.891, num)).toBe("1234567.891");
    expect(csvField(-42, num)).toBe("-42");
    expect(csvField(1e21, num)).toBe("1000000000000000000000");
    expect(csvField(1.5e-7, num)).toBe("0.00000015");
    expect(csvField("2024-05-01", date)).toBe("2024-05-01");
    expect(csvField("2024-05-01T10:00:00Z", date)).toBe("2024-05-01T10:00:00Z");
    expect(csvField(true, text)).toBe("true");
    expect(csvField(false, text)).toBe("false");
    expect(csvField(null, num)).toBe("");
    expect(plainNumber(-1.23e-10)).toBe("-0.000000000123");
  });

  test("large integers and precise decimals sent as strings keep every digit, unguarded", () => {
    expect(csvField("9007199254740993", num)).toBe("9007199254740993");
    expect(csvField("-9007199254740993", num)).toBe("-9007199254740993");
    expect(csvField("-12345678901234567.123456789", num)).toBe("-12345678901234567.123456789");
  });

  test("non-numeric strings in numeric columns and non-finite numbers are guarded", () => {
    expect(csvField("-Infinity", num)).toBe(`"'-Infinity"`);
    expect(csvField("=1+1", num)).toBe(`"'=1+1"`);
    expect(csvField(Number.NEGATIVE_INFINITY, num)).toBe(`"'-Infinity"`);
    expect(csvField("-5", text)).toBe(`"'-5"`);
  });

  test("quoting follows RFC 4180", () => {
    expect(csvField('He said "hi"', text)).toBe(`"He said ""hi"""`);
    expect(csvField("a,b", text)).toBe(`"a,b"`);
    expect(csvField("two\nlines", text)).toBe(`"two\nlines"`);
    expect(csvField(" padded", text)).toBe(`" padded"`);
    expect(csvField("plain", text)).toBe("plain");
  });

  test("every risky leading character is guarded, also after leading spaces", () => {
    const risky = ["=", "+", "-", "@", "\t", "\r", "\n", "＝", "＋", "－", "＠"];
    for (const c of risky) {
      for (const lead of ["", "  ", " ", "　", " "]) {
        const v = `${lead}${c}cmd`;
        const out = csvField(v, text);
        expect(out.startsWith(`"'`), JSON.stringify(v)).toBe(true);
        expect(out).toBe(`"'${v.replaceAll('"', '""')}"`);
      }
    }
    expect(csvField('=HYPERLINK("http://evil.example","x")', text)).toBe(
      `"'=HYPERLINK(""http://evil.example"",""x"")"`,
    );
    expect(csvField("safe-text", text)).toBe("safe-text");
  });

  test("a file: BOM, CRLF, guarded headers, header rows first", () => {
    const csv = writeCsv({
      columns: [text, num],
      header: [["=Name", "Qty"]],
      rows: [
        ["Zoë", 1],
        ["@x", -2],
      ],
      rowHeaderColumns: 0,
    });
    expect(csv).toBe(`﻿"'=Name",Qty\r\nZoë,1\r\n"'@x",-2\r\n`);
  });
});

describe("file names", () => {
  test("names are cleaned, marked incomplete and sent with an ASCII fallback", () => {
    expect(exportFileName("Sales / 2024", "csv", { block: "By: region", incomplete: true })).toBe(
      "Sales 2024 - By region-incomplete.csv",
    );
    expect(contentDisposition("Zoë's report.xlsx")).toBe(
      `attachment; filename="Zoe's report.xlsx"; filename*=UTF-8''Zo%C3%AB%27s%20report.xlsx`,
    );
  });
});

describe("sheet names", () => {
  test("valid and unique, from titles", () => {
    const names = sheetNames([
      "Sales / region",
      "Sales / region",
      "Information",
      "'quoted'",
      "",
      "x".repeat(40),
      "x".repeat(40),
      "History",
    ]);
    expect(names).toEqual([
      "Sales region",
      "Sales region (2)",
      "Information (2)",
      "quoted",
      "Sheet",
      "x".repeat(31),
      `${"x".repeat(27)} (2)`,
      "History (2)",
    ]);
    for (const n of names) {
      expect(n.length).toBeLessThanOrEqual(31);
      expect(n).not.toMatch(/[[\]:*?/\\]/);
    }
  });
});

const tableBlock = (id: string, title: string, table: ExportBlock["table"]): ExportBlock => ({
  id,
  type: "table",
  title,
  status: "ok",
  table,
  notices: [],
});

async function read(bytes: Uint8Array) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(bytes) as unknown as ArrayBuffer);
  return wb;
}

describe("XLSX", () => {
  const doc: ExportDocument = {
    title: "=Sales",
    source: "live",
    producedAt: "2026-02-03T04:05:06.000Z",
    facts: [{ label: "Prompt: Year", value: "Year is 2024" }],
    periods: [
      {
        field: "Order date",
        period: "previous_month",
        timeZone: "Europe/Amsterdam",
        start: "2026-01-01",
        end: "2026-02-01",
      },
    ],
    rowScope: "limited",
    blocks: [
      tableBlock("a", "Sales / region", {
        columns: [
          text,
          { ...num, format: { kind: "number", decimals: 2, thousands: true } },
          { ...num, format: { kind: "percent", decimals: 1 } },
          { ...date, format: { kind: "date", unit: "month" } },
          { kind: "boolean", role: "dimension" },
          num,
        ],
        header: [["=Header", "Amount", "Share", "Month", "Flag", "Id"]],
        rows: [
          [
            '=HYPERLINK("http://evil.example","x")',
            1234567.891,
            0.125,
            "2024-05-01",
            true,
            "9007199254740993",
          ],
          [null, -42, null, "2024-06-01T10:30:00", false, 7],
        ],
        rowHeaderColumns: 0,
      }),
      tableBlock("b", "Sales / region", {
        columns: [text],
        header: [["X"]],
        rows: [["y"]],
        rowHeaderColumns: 0,
      }),
      { id: "c", type: "chart", title: "Broken", status: "error", message: "Boom", notices: [] },
    ],
  };

  test("reads back typed cells, formats, unique names, notices and text that starts with =", async () => {
    const { bytes, notices } = await writeXlsx(doc);
    expect(notices).toEqual([]);
    const wb = await read(bytes);
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      "Information",
      "Sales region",
      "Sales region (2)",
    ]);
    const ws = wb.getWorksheet("Sales region") as ExcelJS.Worksheet;
    const h = ws.getRow(1).getCell(1);
    expect(h.type).toBe(ExcelJS.ValueType.String);
    expect(h.value).toBe("=Header");
    expect(ws.getRow(1).font?.bold).toBe(true);
    const r = ws.getRow(2);
    expect(r.getCell(1).type).toBe(ExcelJS.ValueType.String);
    expect(r.getCell(1).value).toBe('=HYPERLINK("http://evil.example","x")');
    expect(r.getCell(1).formula).toBeUndefined();
    expect(r.getCell(2).type).toBe(ExcelJS.ValueType.Number);
    expect(r.getCell(2).value).toBe(1234567.891);
    expect(r.getCell(2).numFmt).toBe("#,##0.00");
    expect(r.getCell(3).numFmt).toBe("0.0%");
    expect(r.getCell(4).type).toBe(ExcelJS.ValueType.Date);
    expect((r.getCell(4).value as Date).toISOString()).toBe("2024-05-01T00:00:00.000Z");
    expect(r.getCell(4).numFmt).toBe("mmm yyyy");
    expect(r.getCell(5).type).toBe(ExcelJS.ValueType.Boolean);
    expect(r.getCell(6).type).toBe(ExcelJS.ValueType.String);
    expect(r.getCell(6).value).toBe("9007199254740993");
    const r2 = ws.getRow(3);
    expect(r2.getCell(1).type).toBe(ExcelJS.ValueType.Null);
    expect(r2.getCell(2).value).toBe(-42);
    expect((r2.getCell(4).value as Date).toISOString()).toBe("2024-06-01T10:30:00.000Z");

    const info = wb.getWorksheet("Information") as ExcelJS.Worksheet;
    const cells: string[] = [];
    info.eachRow((row) => {
      cells.push((row.values as unknown[]).slice(1).join(" | "));
    });
    expect(cells[0]).toBe("Report | =Sales");
    expect(info.getRow(1).getCell(2).type).toBe(ExcelJS.ValueType.String);
    const all = cells.join("\n");
    expect(all).toContain("Source | Live report");
    expect(all).toContain("Data produced | 2026-02-03T04:05:06.000Z");
    expect(all).toContain("Prompt: Year | Year is 2024");
    expect(all).toContain("Order date previous_month: 2026-01-01 to 2026-02-01 (Europe/Amsterdam)");
    expect(all).toContain("Limited by your data access");
    expect(all).toContain("Broken |  | Boom");
    expect(all).toContain("Sales / region | Sales region (2)");
  });

  test("the workbook holds no formulas or external links", async () => {
    const { bytes } = await writeXlsx(doc);
    const files = await unzip(bytes);
    for (const [name, xml] of Object.entries(files)) {
      expect(xml, name).not.toContain("<f>");
      expect(xml, name).not.toContain("<f ");
      expect(name).not.toContain("externalLink");
    }
  });

  test("conditional formatting: light styles, bold and comments; values untouched", async () => {
    const rule = { id: "r1", op: "lt", values: [0], tone: "negative", icon: "down", note: "Loss" };
    const formatted = buildBlock(
      TableBlockSchema.parse({
        tabId: "tab1",
        id: "t",
        type: "table",
        title: "Margins",
        layout: { x: 0, y: 0, w: 480, h: 240 },
        columns: [
          "d:cat",
          {
            field: "m:margin",
            format: { kind: "number", decimals: 2, thousands: true },
            conditional: { rules: [rule], scale: { scheme: "blue" } },
          },
          {
            field: "m:text",
            conditional: {
              rules: [
                {
                  id: "r1",
                  op: "contains",
                  values: ["A"],
                  tone: "accent",
                  apply: "text",
                  bold: true,
                },
              ],
            },
          },
        ],
      }),
      0,
      {
        status: "ok",
        results: {
          main: result(
            [
              ["d:cat", "dimension", "text"],
              ["m:margin", "measure", "number"],
              ["m:text", "measure", "text"],
            ],
            [
              ["Toys", -5.5, "=a"],
              ["Home", 7, "b"],
              ["Pets", null, null],
            ],
          ),
        },
      },
    );
    const { bytes } = await writeXlsx({ ...doc, blocks: [formatted, { ...formatted, id: "t2" }] });
    const wb = await read(bytes);
    const light = CONDITIONAL_PALETTE.light;
    const color = (hex: string) => ({ argb: `FF${hex.slice(1).toUpperCase()}` });
    for (const name of ["Margins", "Margins (2)"]) {
      const ws = wb.getWorksheet(name) as ExcelJS.Worksheet;
      const loss = ws.getCell("B2");
      expect(loss.type).toBe(ExcelJS.ValueType.Number);
      expect(loss.value).toBe(-5.5);
      expect(loss.numFmt).toBe("#,##0.00");
      expect(loss.fill).toMatchObject({ fgColor: color(light.tones.negative.fill) });
      expect(loss.font.color).toMatchObject(color(light.tones.negative.onFill));
      expect(loss.font.bold).toBeFalsy();
      expect(JSON.stringify(loss.note)).toContain("Loss");
      const scaled = ws.getCell("B3");
      expect(scaled.value).toBe(7);
      expect(scaled.fill).toMatchObject({ fgColor: color(light.scales.blue[8] as string) });
      expect(scaled.note).toBeUndefined();
      const text = ws.getCell("C2");
      expect(text.type).toBe(ExcelJS.ValueType.String);
      expect(text.value).toBe("=a");
      expect(text.font).toMatchObject({ bold: true, color: color(light.tones.accent.text) });
      expect(JSON.stringify(text.note)).toContain("Contains A");
      expect(ws.getCell("B4").value).toBeNull();
      expect(ws.getCell("A2").fill?.type).not.toBe("pattern");
    }
    expect(writeCsv(formatted.table as ExportTable)).toBe(
      writeCsv({ ...(formatted.table as ExportTable), styleAt: undefined }),
    );
    expect(writeCsv(formatted.table as ExportTable)).not.toContain("Loss");
  });

  test("many commented cells don't stall the stream", async () => {
    const { bytes } = await writeXlsx({
      ...doc,
      blocks: [
        tableBlock("big", "Big", {
          columns: [num],
          header: [["N"]],
          rows: Array.from({ length: 20_000 }, (_, i) => [i]),
          rowHeaderColumns: 0,
          styleAt: () => ({
            kind: "rule",
            ruleId: "r1",
            tone: "positive",
            apply: "fill",
            bold: true,
            cue: "All",
          }),
        }),
      ],
    });
    const ws = (await read(bytes)).getWorksheet("Big") as ExcelJS.Worksheet;
    expect(JSON.stringify(ws.getCell("A20001").note)).toContain("All");
  }, 60_000);

  test("a sheet is cut at the format's row limit and says so", async () => {
    const { XLSX_MAX_ROWS } = await import("../src/xlsx.ts");
    const many: ExportDocument = {
      ...doc,
      blocks: [
        tableBlock("big", "Big", {
          columns: [num],
          header: [["n"]],
          // A sparse array keeps the test light: only the length matters for the plan.
          rows: new Proxy([] as unknown as (number | null)[][], {
            get: (t, k) =>
              k === "length" ? XLSX_MAX_ROWS + 5 : k === "slice" ? () => [] : Reflect.get(t, k),
          }),
          rowHeaderColumns: 0,
        }),
      ],
    };
    const { planSheet } = await import("../src/xlsx.ts");
    const plan = planSheet("big", "Big", many.blocks[0]?.table as never);
    expect(plan.rows).toBe(XLSX_MAX_ROWS - 1);
    expect(plan.notices[0]).toMatchObject({ code: "sheet_limit", blockId: "big" });
  });

  test("stops past the size limit", async () => {
    const out = await writeXlsx(doc, { maxBytes: 1000 }).catch((e) => e);
    expect(out).toMatchObject({ code: "export_too_large" });
  });
});

/** The text parts of an XLSX (a zip), using Bun's inflate. */
async function unzip(bytes: Uint8Array): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = 0;
  while (p + 30 < bytes.length && view.getUint32(p, true) === 0x04034b50) {
    const method = view.getUint16(p + 8, true);
    const flags = view.getUint16(p + 6, true);
    let size = view.getUint32(p + 18, true);
    const nameLen = view.getUint16(p + 26, true);
    const extraLen = view.getUint16(p + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 30, p + 30 + nameLen));
    const start = p + 30 + nameLen + extraLen;
    if (flags & 8) {
      // Sizes follow the data: find the next signature.
      let q = start;
      while (q + 4 <= bytes.length && view.getUint32(q, true) !== 0x08074b50) q++;
      size = q - start;
      p = q + 16;
    } else p = start + size;
    const data = bytes.subarray(start, start + size);
    out[name] = new TextDecoder().decode(
      method === 8 ? Bun.inflateSync(new Uint8Array(data)) : data,
    );
  }
  return out;
}

describe("review edge cases", () => {
  test("NEXT LINE before a formula character is still guarded", () => {
    expect(isRiskyText("\u0085=1+1")).toBe(true);
    expect(csvField("\u0085=1+1", text)).toContain("'");
  });

  test("integers past Excel's 15 digits are written as text", () => {
    expect(xlsxCell(9007199254740991, num).value).toBe("9007199254740991");
    expect(xlsxCell(123456789012345, num).value).toBe(123456789012345);
    expect(xlsxCell(1.5e20 + 0.5, num).value).toBe(String(1.5e20));
  });
});

test("a cancelled workbook stops with the cancel reason and leaves no work behind", async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => unhandled.push(e);
  process.on("unhandledRejection", onUnhandled);
  const abort = new AbortController();
  const rows = Array.from({ length: 60_000 }, (_, i) => [i, `row ${i}`]);
  const block: ExportBlock = {
    id: "b",
    type: "table",
    title: "Big",
    status: "ok",
    notices: [],
    table: { columns: [num, text], header: [["n", "t"]], rows, rowHeaderColumns: 0 },
  };
  const writing = writeXlsx(
    { title: "R", source: "live", producedAt: "", facts: [], periods: [], blocks: [block] },
    { signal: abort.signal },
  );
  setImmediate(() => abort.abort(new Error("gone")));
  await expect(writing).rejects.toThrow("gone");
  await new Promise((r) => setTimeout(r, 100));
  process.off("unhandledRejection", onUnhandled);
  expect(unhandled).toEqual([]);
});
