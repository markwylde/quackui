import { expect, test } from "bun:test";
import {
  checkFilter,
  fieldIndex,
  readiness,
  validateAnswer,
  validateReport,
} from "../src/index.ts";
import { block, model, report } from "./helpers.ts";

const codes = (r: Parameters<typeof validateReport>[0]) =>
  validateReport(r, model).map((p) => p.code);

test("a valid report has no problems; empty blocks are valid", () => {
  const r = report({
    filters: [
      { id: "f1", field: "d:category", op: "in", values: ["A"] },
      {
        id: "p1",
        field: "d:year",
        op: "eq",
        values: [],
        prompt: { label: "Year", required: true },
      },
    ],
    blocks: [
      {
        id: "b1",
        type: "table",
        columns: ["d:category", "m:qty"],
        sort: [{ field: "m:qty", dir: "desc" }],
        limit: 5,
      },
      { id: "b2", type: "chart", chart: "pie", category: "d:category", measures: ["m:qty"] },
      {
        id: "b3",
        type: "crosstab",
        rows: ["d:category"],
        columns: ["d:year"],
        measures: ["m:qty", "m:cust"],
      },
      { id: "b4", type: "table" },
    ],
  });
  expect(validateReport(r, model)).toEqual([]);
});

test("fields: unknown, wrong role, duplicate; ids unique", () => {
  const problems = validateReport(
    report({
      blocks: [
        {
          id: "b1",
          type: "crosstab",
          rows: ["m:qty", "d:nope"],
          measures: ["d:year", "m:cust", "m:cust"],
        },
        { id: "b1", type: "table", columns: ["d:year"] },
      ],
    }),
    model,
  );
  expect(problems.map((p) => [p.code, p.itemId, p.blockId])).toEqual([
    ["wrong_role", "m:qty", "b1"],
    ["unknown_field", "d:nope", "b1"],
    ["wrong_role", "d:year", "b1"],
    ["duplicate_field", "m:cust", "b1"],
    ["duplicate_id", undefined, "b1"],
  ]);
  expect(problems[0]?.message).toBe("Rows take dimensions; Qty is a measure");
});

test("sorts must be on shown fields and not repeated", () => {
  expect(
    codes(
      report({
        blocks: [
          {
            id: "b",
            type: "table",
            columns: ["d:year"],
            sort: [
              { field: "m:qty", dir: "asc" },
              { field: "d:year", dir: "asc" },
              { field: "d:year", dir: "desc" },
            ],
          },
        ],
      }),
    ),
  ).toEqual(["sort_field", "duplicate_sort"]);
});

test("chart rules", () => {
  const c = (b: object) =>
    codes(report({ blocks: [{ id: "c", type: "chart", category: "d:category", ...b }] }));
  expect(c({ chart: "pie", measures: ["m:qty", "m:cust"] })).toEqual(["pie_measures"]);
  expect(c({ chart: "pie", series: "d:year", measures: ["m:qty"] })).toEqual(["pie_series"]);
  expect(c({ series: "d:year", measures: ["m:qty", "m:cust"] })).toEqual(["series_measures"]);
  expect(c({ series: "d:year", measures: ["m:qty"], limit: 5 })).toEqual(["series_limit"]);
  expect(c({ series: "m:qty", measures: ["m:cust"] })).toEqual(["wrong_role"]);
});

test("filters: kind, operator, arity, value types; report filters on dimensions only", () => {
  const f = fieldIndex(model);
  const year = f.get("d:year")!;
  const day = f.get("d:day")!;
  const flag = f.get("d:flag")!;
  expect(checkFilter({ op: "contains", values: ["x"] }, year)?.code).toBe("filter_op");
  expect(checkFilter({ op: "gt", values: [true] }, flag)?.code).toBe("filter_op");
  const category = f.get("d:category")!;
  expect(checkFilter({ op: "contains", values: ["x"], ignoreCase: true }, category)).toBeNull();
  expect(checkFilter({ op: "starts_with", values: ["x"], ignoreCase: true }, category)).toBeNull();
  expect(checkFilter({ op: "eq", values: ["x"], ignoreCase: false }, category)).toBeNull();
  expect(checkFilter({ op: "eq", values: ["x"], ignoreCase: true }, category)).toEqual({
    code: "filter_op",
    message: 'Category: ignoring case only works with "contains" and "starts_with", not "eq"',
  });
  expect(checkFilter({ op: "between", values: [1] }, year)?.code).toBe("filter_values");
  expect(checkFilter({ op: "eq", values: ["2024"] }, year)?.message).toBe(
    'Year: "2024" isn\'t a valid number',
  );
  expect(checkFilter({ op: "eq", values: ["2024-13-45"] }, day)?.code).toBe("filter_values");
  expect(checkFilter({ op: "eq", values: ["2024-02-03"] }, day)).toBeNull();
  expect(checkFilter({ op: "is_null" }, year)).toBeNull();

  const problems = validateReport(
    report({
      filters: [
        { id: "a", field: "m:qty", op: "gt", values: [1] },
        { id: "b", field: "d:year", op: "eq", values: ["x"] },
        { id: "b", field: "d:year", op: "is_null", prompt: { label: "Y", required: false } },
      ],
      blocks: [{ id: "t", type: "table", columns: ["d:year"] }],
    }),
    model,
  );
  expect(problems.map((p) => [p.code, p.filterId])).toEqual([
    ["filter_field", "a"],
    ["filter_values", "b"],
    ["duplicate_id", "b"],
    ["prompt_op", "b"],
  ]);
});

test("block measure filters need the measure in the block, and never on a crosstab", () => {
  const mf = [{ field: "m:qty", op: "gt" as const, values: [1] }];
  expect(
    codes(
      report({ blocks: [{ id: "t", type: "table", columns: ["d:year", "m:qty"], filters: mf }] }),
    ),
  ).toEqual([]);
  expect(
    codes(report({ blocks: [{ id: "t", type: "table", columns: ["d:year"], filters: mf }] })),
  ).toEqual(["filter_field"]);
  expect(
    codes(
      report({
        blocks: [{ id: "x", type: "crosstab", rows: ["d:year"], measures: ["m:qty"], filters: mf }],
      }),
    ),
  ).toEqual(["filter_field"]);
});

test("prompt answers are checked against the field kind and arity", () => {
  const p = { id: "p", field: "d:year", op: "eq" as const, prompt: { label: "Y", required: true } };
  expect(validateAnswer(p, [2024], model)).toBeNull();
  expect(validateAnswer(p, ["2024"], model)).toContain("isn't a valid number");
  expect(validateAnswer(p, ["9007199254740993"], model)).toBeNull();
  expect(validateAnswer({ ...p, op: "between" }, [1, "12345678901234.5678"], model)).toBeNull();
  expect(validateAnswer(p, ["1e20"], model)).toContain("isn't a valid number");
  expect(validateAnswer(p, [2023, 2024], model)).toContain("needs 1 value");
  expect(validateAnswer({ ...p, field: "d:gone" }, [1], model)).toContain("no longer");
});

test("readiness says what each block still needs", () => {
  expect(readiness(block({ id: "a", type: "table" }))).toEqual(["a column"]);
  expect(readiness(block({ id: "a", type: "chart", category: "d:year" }))).toEqual(["a value"]);
  expect(readiness(block({ id: "a", type: "crosstab", measures: ["m:qty"] }))).toEqual(["a row"]);
  expect(
    readiness(block({ id: "a", type: "crosstab", rows: ["d:year"], measures: ["m:qty"] })),
  ).toEqual([]);
});

test("a block's zones together stay within one query's field limit", () => {
  const dims = Array.from({ length: 49 }, (_, i) => ({ ...model.dimensions[0], id: `d:x${i}` }));
  const wide = { ...model, dimensions: [...model.dimensions, ...dims] } as typeof model;
  const def = report({
    blocks: [{ id: "x", type: "crosstab", rows: dims.map((d) => d.id), measures: ["m:qty"] }],
  });
  expect(validateReport(def, wide).map((p) => p.code)).toEqual([]);
  const over = report({
    blocks: [
      { id: "x", type: "crosstab", rows: dims.map((d) => d.id), measures: ["m:qty", "m:cust"] },
    ],
  });
  expect(validateReport(over, wide).map((p) => p.code)).toEqual(["too_many_fields"]);
});

test("ignoring case on another operator is a problem of that report or block filter", () => {
  const eq = { field: "d:category", op: "eq" as const, values: ["a"], ignoreCase: true };
  const table = { id: "t", type: "table" as const, columns: ["d:category"] };
  expect(codes(report({ filters: [{ id: "f", ...eq }], blocks: [table] }))).toEqual(["filter_op"]);
  expect(codes(report({ blocks: [{ ...table, filters: [eq] }] }))).toEqual(["filter_op"]);
  expect(
    codes(
      report({
        filters: [{ id: "f", ...eq, op: "contains" }],
        blocks: [{ ...table, filters: [{ ...eq, op: "starts_with" }] }],
      }),
    ),
  ).toEqual([]);
});
