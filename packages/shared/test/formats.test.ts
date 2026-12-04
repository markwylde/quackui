import { expect, test } from "bun:test";
import {
  ChartBlockSchema,
  CrosstabBlockSchema,
  DimensionSchema,
  formatFits,
  inheritsFormat,
  MeasureSchema,
  parsePattern,
  ResultColumnSchema,
  spreadsheetPattern,
  ValueFormatSchema,
} from "../src/index.ts";

const problem = (p: string) => {
  const r = parsePattern(p);
  return r.ok ? null : r.problem;
};
const section = (p: string, i = 0) => {
  const r = parsePattern(p);
  if (!r.ok) throw new Error(r.problem);
  return r.sections[i];
};

test("a pattern's number placeholder sets digits, grouping, scale and percent", () => {
  expect(section("#,##0.00")).toMatchObject({
    minInt: 1,
    minFrac: 2,
    maxFrac: 2,
    grouping: true,
    scale: 0,
    percent: false,
  });
  expect(section("0.0#")).toMatchObject({ minFrac: 1, maxFrac: 2, grouping: false });
  expect(section('"£"#,##0.0,,"M"')).toMatchObject({
    scale: 2,
    grouping: true,
    prefix: [{ text: "£" }],
    suffix: [{ text: "M" }],
  });
  expect(section("0.0%")).toMatchObject({ percent: true, suffix: [{ percent: true }] });
  expect(section("000")).toMatchObject({ minInt: 3 });
  expect(section("#,##0;(#,##0)", 1)).toMatchObject({
    prefix: [{ text: "(" }],
    suffix: [{ text: ")" }],
  });
  expect(section('0 "units"')).toMatchObject({ suffix: [{ text: " units" }] });
  expect(section("$ 0")).toMatchObject({ prefix: [{ text: "$ " }] });
});

test("patterns a spreadsheet would show differently, or can't hold, are refused", () => {
  expect(problem("0.##")).toContain("0 before and after the decimal point");
  expect(problem("#,###")).toContain("0 before and after the decimal point");
  expect(problem("0.")).toContain("0 before and after the decimal point");
  expect(problem("0 units")).toContain("double quotes");
  expect(problem('"N/A"')).toContain("number placeholder");
  expect(problem('"N/A')).toContain("Close the quoted text");
  expect(problem("0 0")).toContain("only one number placeholder");
  expect(problem("0;0;0")).toContain("two sections");
  expect(problem("0.0000000")).toContain("6 decimal places");
  expect(problem(",0")).toContain("commas");
  expect(problem("0.0,0")).not.toBeNull();
  expect(problem("0%%")).toContain("%");
  expect(problem("")).not.toBeNull();
  expect(problem("0".repeat(65))).not.toBeNull();
  expect(problem("#,##0.00;(#,##0.00)")).toBeNull();
});

test("spreadsheet patterns quote every literal", () => {
  expect(spreadsheetPattern("£#,##0.00")).toBe('"£"#,##0.00');
  expect(spreadsheetPattern('#,##0.0,,"M"')).toBe('#,##0.0,,"M"');
  expect(spreadsheetPattern("0.0%")).toBe("0.0%");
  expect(spreadsheetPattern("#,##0;(#,##0)")).toBe('#,##0;"("#,##0")"');
  expect(spreadsheetPattern("0 units")).toBeUndefined();
});

test("value formats validate currency codes and patterns", () => {
  const ok = (v: unknown) => ValueFormatSchema.safeParse(v).success;
  expect(ok({ kind: "currency", currency: "GBP", decimals: 2 })).toBe(true);
  expect(ok({ kind: "currency", currency: "pounds", decimals: 2 })).toBe(false);
  expect(ok({ kind: "currency", currency: "GBP", decimals: 7 })).toBe(false);
  expect(ok({ kind: "compact", decimals: 1 })).toBe(true);
  expect(ok({ kind: "custom", pattern: '0 "units"' })).toBe(true);
  const bad = ValueFormatSchema.safeParse({ kind: "custom", pattern: "0 units" });
  expect(bad.success).toBe(false);
  expect(bad.error?.issues[0]?.message).toContain("double quotes");
  expect(ok({ kind: "number", decimals: 2, thousands: true })).toBe(true);
  expect(ok({ kind: "date", unit: "month" })).toBe(true);
});

test("formats fit dates or numbers", () => {
  expect(formatFits({ kind: "date", unit: "year" }, "date")).toBe(true);
  expect(formatFits({ kind: "date", unit: "year" }, "number")).toBe(false);
  expect(formatFits({ kind: "compact", decimals: 0 }, "number")).toBe(true);
  expect(formatFits({ kind: "compact", decimals: 0 }, "text")).toBe(false);
});

test("counts of other units don't inherit a default, a count measure's own does", () => {
  expect(inheritsFormat("sum", "sum")).toBe(true);
  expect(inheritsFormat("avg", "sum")).toBe(true);
  expect(inheritsFormat("max", "sum")).toBe(true);
  expect(inheritsFormat("count", "sum")).toBe(false);
  expect(inheritsFormat("count_distinct", "sum")).toBe(false);
  expect(inheritsFormat("count", "count")).toBe(true);
  expect(inheritsFormat("count", undefined)).toBe(false);
  expect(inheritsFormat(undefined, undefined)).toBe(true);
});

test("model items, crosstab and chart blocks and result columns hold value formats", () => {
  const currency = { kind: "currency", currency: "GBP", decimals: 2 } as const;
  const ref = { alias: "r", schema: "main", table: "sales" };
  const measure = MeasureSchema.parse({
    id: "m",
    label: "Net",
    table: ref,
    column: "net",
    aggregation: "sum",
    additivity: { kind: "additive" },
    format: currency,
  });
  expect(measure.format).toEqual(currency);
  expect(
    DimensionSchema.safeParse({
      id: "d",
      label: "D",
      table: ref,
      column: "d",
      kind: "date",
      format: { kind: "custom", pattern: "0 units" },
    }).success,
  ).toBe(false);
  const block = { id: "b", tabId: "t", layout: { x: 0, y: 0, w: 4, h: 4 } };
  const crosstab = CrosstabBlockSchema.parse({
    ...block,
    type: "crosstab",
    measures: ["m"],
    fieldFormats: { m: currency },
  });
  expect(crosstab.fieldFormats).toEqual({ m: currency });
  const chart = ChartBlockSchema.parse({ ...block, type: "chart", fieldFormats: { m: currency } });
  expect(chart.fieldFormats?.m).toEqual(currency);
  expect(
    ResultColumnSchema.parse({
      id: "m",
      label: "Net",
      role: "measure",
      kind: "number",
      type: "DOUBLE",
      format: currency,
    }).format,
  ).toEqual(currency);
});

test("a pattern pads to at most 21 digits, as Intl allows", () => {
  expect(parsePattern("0".repeat(21)).ok).toBe(true);
  expect(parsePattern("0".repeat(22))).toEqual({
    ok: false,
    problem: "Use at most 21 zeros before the decimal point",
  });
});
