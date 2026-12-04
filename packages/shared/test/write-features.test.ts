import { expect, test } from "bun:test";
import { modelWriteFeaturesUsed, writeFeaturesUsed } from "../src/index.ts";

test("only field references to model calculations need the calculations feature", () => {
  const blocks = (extra: object) => ({
    filters: [],
    blocks: [{ id: "t", type: "table", columns: ["d:a"], ...extra }],
  });
  expect(writeFeaturesUsed(blocks({ columns: ["mc:margin"] }))).toEqual(["calculations"]);
  expect(writeFeaturesUsed(blocks({ sort: [{ field: "mc:margin", dir: "asc" }] }))).toEqual([
    "calculations",
  ]);
  // Titles and filter values that happen to start with mc: are text, not references.
  expect(writeFeaturesUsed(blocks({ title: "mc: totals" }))).toEqual([]);
  expect(
    writeFeaturesUsed({
      blocks: [],
      filters: [{ id: "f", field: "d:a", op: "in", values: ["mc:1234"] }],
    }),
  ).toEqual([]);
});

test("conditional formatting in a column or crosstab needs its feature", () => {
  const used = (b: object) => writeFeaturesUsed({ blocks: [b] });
  const rules = [{ id: "r", op: "lt", values: [0], tone: "negative", bold: true, note: "mc: x" }];
  expect(used({ type: "table", columns: ["d:a", { field: "d:b" }] })).toEqual([]);
  expect(used({ type: "table", columns: [{ field: "d:b", conditional: { rules } }] })).toEqual([
    "conditionalFormatting",
  ]);
  expect(used({ type: "crosstab", measures: ["m:a"], measureFormats: {} })).toEqual([]);
  expect(
    used({ type: "crosstab", measures: ["m:a"], measureFormats: { "m:a": { rules } } }),
  ).toEqual(["conditionalFormatting"]);
});

test("a report or block filter that ignores case needs its feature", () => {
  const filter = { field: "d:a", op: "contains", values: ["x"] };
  expect(writeFeaturesUsed({ filters: [{ id: "f", ...filter }], blocks: [] })).toEqual([]);
  expect(
    writeFeaturesUsed({ filters: [{ id: "f", ...filter, ignoreCase: false }], blocks: [] }),
  ).toEqual([]);
  expect(
    writeFeaturesUsed({ filters: [{ id: "f", ...filter, ignoreCase: true }], blocks: [] }),
  ).toEqual(["caseInsensitiveFilters"]);
  expect(
    writeFeaturesUsed({
      filters: [],
      blocks: [{ id: "t", type: "table", filters: [{ ...filter, ignoreCase: true }] }],
    }),
  ).toEqual(["caseInsensitiveFilters"]);
});

test("new format kinds and field formats need the value formats feature", () => {
  const used = (b: object) => writeFeaturesUsed({ blocks: [b] });
  const col = (format: object) => ({ type: "table", columns: [{ field: "m:a", format }] });
  expect(used(col({ kind: "number", decimals: 2, thousands: true }))).toEqual([]);
  expect(used(col({ kind: "percent", decimals: 1 }))).toEqual([]);
  expect(used(col({ kind: "currency", currency: "GBP", decimals: 2 }))).toEqual(["valueFormats"]);
  expect(used(col({ kind: "compact", decimals: 1 }))).toEqual(["valueFormats"]);
  expect(used(col({ kind: "custom", pattern: "0" }))).toEqual(["valueFormats"]);
  expect(used({ type: "crosstab", measures: ["m:a"], fieldFormats: {} })).toEqual([]);
  expect(
    used({
      type: "chart",
      measures: ["m:a"],
      fieldFormats: { "m:a": { kind: "number", decimals: 0, thousands: true } },
    }),
  ).toEqual(["valueFormats"]);
});

test("model default formats need the value formats feature", () => {
  expect(modelWriteFeaturesUsed({ dimensions: [{ id: "d" }], measures: [] })).toEqual([]);
  expect(
    modelWriteFeaturesUsed({
      dimensions: [],
      measures: [{ id: "m", format: { kind: "compact", decimals: 1 } }],
    }),
  ).toEqual(["valueFormats"]);
});

test("either cross-filter setting needs its feature", () => {
  const used = (b: object) => writeFeaturesUsed({ blocks: [{ id: "t", type: "table", ...b }] });
  expect(used({})).toEqual([]);
  expect(used({ crossFilter: true })).toEqual(["crossFilters"]);
  expect(used({ ignoreCrossFilters: true })).toEqual(["crossFilters"]);
});
