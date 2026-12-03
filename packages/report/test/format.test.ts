import { expect, test } from "bun:test";
import type { DataBlock, ValueFormat } from "@quackui/shared";
import { axisValueText, blockFieldFormat, effectiveFormat, formatValue } from "../src/index.ts";

const show = (v: number | string, format: ValueFormat) =>
  formatValue(v, "number", "measure", format);
const custom = (pattern: string) => ({ kind: "custom", pattern }) as const;

test("currency shows the currency's symbol, grouping and decimals", () => {
  const gbp = { kind: "currency", currency: "GBP", decimals: 2 } as const;
  expect(show(1234567.5, gbp)).toBe("£1,234,567.50");
  expect(show(-42, gbp)).toBe("-£42.00");
  expect(show("1234.5", gbp)).toBe("£1,234.50");
  expect(show(1234.5, { kind: "currency", currency: "EUR", decimals: 0 })).toBe("€1,235");
});

test("compact scales with a short suffix and at most its decimals", () => {
  const compact = { kind: "compact", decimals: 1 } as const;
  expect(show(1234567, compact)).toBe("1.2M");
  expect(show(950, compact)).toBe("950");
  expect(show(-15300, compact)).toBe("-15.3K");
  expect(show(1200, { kind: "compact", decimals: 0 })).toBe("1K");
});

test("custom patterns", () => {
  expect(show(1234.5, custom("#,##0.00"))).toBe("1,234.50");
  expect(show(3.14159, custom("0.0#"))).toBe("3.14");
  expect(show(3.1, custom("0.0#"))).toBe("3.1");
  expect(show(3, custom("0.0#"))).toBe("3.0");
  expect(show(2500000, custom('"£"#,##0.0,,"M"'))).toBe("£2.5M");
  expect(show(-1234, custom("#,##0;(#,##0)"))).toBe("(1,234)");
  expect(show(-1234, custom("#,##0"))).toBe("-1,234");
  expect(show(-42, custom('"£"0'))).toBe("-£42");
  expect(show(-0.001, custom("0"))).toBe("0");
  expect(show(0.256, custom("0.0%"))).toBe("25.6%");
  expect(show(7, custom("000"))).toBe("007");
  expect(show(1234, custom('#,##0" orders"'))).toBe("1,234 orders");
  // An invalid pattern (only a stale or hand-edited definition can hold one) shows as Automatic.
  expect(show(1234.5, custom("0 units"))).toBe("1,234.5");
});

test("formats apply only to values they fit", () => {
  const gbp = { kind: "currency", currency: "GBP", decimals: 2 } as const;
  expect(formatValue("n/a", "text", "measure", gbp)).toBe("n/a");
  expect(formatValue(null, "number", "measure", gbp)).toBe("");
  expect(formatValue(true, "boolean", "measure", gbp)).toBe("Yes");
  expect(formatValue("2024-03-04", "date", "dimension", { kind: "date", unit: "month" })).toBe(
    "Mar 2024",
  );
  expect(formatValue("2024-03-04", "date", "dimension", gbp)).toBe("2024-03-04");
});

test("value axis labels are compact for numbers and currency", () => {
  expect(axisValueText(12345, undefined)).toBe("12.3K");
  expect(axisValueText(12345, { kind: "currency", currency: "GBP", decimals: 2 })).toBe("£12.3K");
  expect(axisValueText(0.25, { kind: "percent", decimals: 0 })).toBe("25%");
  expect(axisValueText(1500, custom('0" u"'))).toBe("1500 u");
});

test("a field's effective format is the block's, else its model default", () => {
  const gbp = { kind: "currency", currency: "GBP", decimals: 2 } as const;
  const compact = { kind: "compact", decimals: 1 } as const;
  const table = {
    type: "table",
    columns: [{ field: "m", format: compact }, { field: "d" }],
  } as unknown as DataBlock;
  const crosstab = {
    type: "crosstab",
    fieldFormats: { m: compact },
  } as unknown as DataBlock;
  expect(blockFieldFormat(table, "m")).toEqual(compact);
  expect(blockFieldFormat(table, "d")).toBeUndefined();
  expect(blockFieldFormat(crosstab, "m")).toEqual(compact);
  expect(blockFieldFormat(crosstab, "toString")).toBeUndefined();
  expect(effectiveFormat(undefined, { format: gbp })).toEqual(gbp);
  expect(effectiveFormat(compact, { format: gbp })).toEqual(compact);
  expect(effectiveFormat(undefined, undefined)).toBeUndefined();
});

test("a format that doesn't fit the values shows them as usual", () => {
  const gbp = { kind: "currency", currency: "GBP", decimals: 2 } as const;
  expect(formatValue("00123", "text", "dimension", gbp)).toBe("00123");
  expect(formatValue("2024-03-04", "date", "measure", gbp)).toBe("2024-03-04");
  expect(formatValue(5, "number", "measure", gbp)).toBe("£5.00");
  // A minus is kept unless the value rounds to zero in the pattern.
  expect(formatValue(-1234, "number", "measure", { kind: "custom", pattern: "#,##0" })).toBe(
    "-1,234",
  );
  expect(formatValue(-0.4, "number", "measure", { kind: "custom", pattern: "0" })).toBe("0");
});
