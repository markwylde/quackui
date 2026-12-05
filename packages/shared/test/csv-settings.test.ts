import { expect, test } from "bun:test";
import {
  CsvDialectSchema,
  CsvSettingsSchema,
  SourceDetailResponseSchema,
  UpdateCsvSettingsRequestSchema,
} from "../src/index.ts";

const ok = (v: unknown) => CsvSettingsSchema.safeParse(v).success;

test("CSV settings accept every option within its bounds", () => {
  expect(ok({})).toBe(true);
  expect(
    ok({
      delimiter: "\t",
      quote: "'",
      escape: "'",
      header: false,
      skipRows: 1000,
      nullString: "NA",
      decimalSeparator: ",",
      dateFormat: "%d/%m/%Y",
      timestampFormat: "%d/%m/%Y %H:%M",
      encoding: "latin-1",
      allText: true,
    }),
  ).toBe(true);
  expect(ok({ nullString: "" })).toBe(true);
});

test("CSV settings refuse bad characters, ranges and unknown keys", () => {
  expect(ok({ delimiter: "ab" })).toBe(false);
  expect(ok({ delimiter: "" })).toBe(false);
  expect(ok({ quote: "\n" })).toBe(false);
  expect(ok({ escape: "\r" })).toBe(false);
  expect(ok({ delimiter: ",", quote: "," })).toBe(false);
  expect(ok({ delimiter: ",", escape: "," })).toBe(false);
  expect(ok({ skipRows: -1 })).toBe(false);
  expect(ok({ skipRows: 1001 })).toBe(false);
  expect(ok({ skipRows: 1.5 })).toBe(false);
  expect(ok({ nullString: "x".repeat(33) })).toBe(false);
  expect(ok({ nullString: "a\nb" })).toBe(false);
  expect(ok({ dateFormat: "x".repeat(65) })).toBe(false);
  expect(ok({ dateFormat: "" })).toBe(false);
  expect(ok({ decimalSeparator: ";" })).toBe(false);
  expect(ok({ encoding: "utf-32" })).toBe(false);
  expect(ok({ sql: "x" })).toBe(false);
  expect(UpdateCsvSettingsRequestSchema.safeParse({ settings: {}, extra: 1 }).success).toBe(false);
});

const dialect = {
  delimiter: ",",
  quote: '"',
  escape: "",
  newLine: "\n",
  skipRows: 0,
  header: true,
  dateFormat: null,
  timestampFormat: null,
  decimalSeparator: ".",
  nullString: "",
  encoding: "utf-8",
  columns: [
    { name: "id", type: "BIGINT" },
    { name: "amount", type: "DECIMAL(18,3)" },
    { name: "at", type: "TIMESTAMP WITH TIME ZONE" },
  ],
};

test("a recorded dialect allows only sniffer types and bounded names", () => {
  expect(CsvDialectSchema.safeParse(dialect).success).toBe(true);
  const withCol = (name: string, type: string) =>
    CsvDialectSchema.safeParse({ ...dialect, columns: [{ name, type }] }).success;
  expect(withCol("x", "VARCHAR); DROP")).toBe(false);
  expect(withCol("x", "STRUCT(a INT)")).toBe(false);
  expect(withCol("", "VARCHAR")).toBe(false);
  expect(withCol("x".repeat(256), "VARCHAR")).toBe(false);
  expect(CsvDialectSchema.safeParse({ ...dialect, columns: [] }).success).toBe(false);
  expect(CsvDialectSchema.safeParse({ ...dialect, newLine: "\t" }).success).toBe(false);
});

test("source details carry the dialect without its columns", () => {
  const { columns: _, ...summary } = dialect;
  const parse = (csv: unknown) => SourceDetailResponseSchema.shape.csv.safeParse(csv).success;
  expect(parse({ settings: {}, dialect: summary })).toBe(true);
  expect(parse({ settings: {}, dialect })).toBe(false);
  expect(parse(null)).toBe(true);
});
