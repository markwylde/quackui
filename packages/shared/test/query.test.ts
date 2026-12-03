import { expect, test } from "bun:test";
import {
  FilterSchema,
  PutColumnSecurityRequestSchema,
  QuerySpecSchema,
  ReportDefinitionSchema,
  RunQueryRequestSchema,
} from "../src/index.ts";

test("query specs default their lists and enforce shape limits", () => {
  expect(QuerySpecSchema.parse({ measures: ["m"] })).toEqual({
    dimensions: [],
    measures: ["m"],
    filters: [],
    sort: [],
  });
  const many = Array.from({ length: 30 }, (_, i) => `f${i}`);
  expect(QuerySpecSchema.safeParse({ dimensions: many, measures: many }).success).toBe(false);
  expect(QuerySpecSchema.safeParse({ measures: ["m"], limit: 0 }).success).toBe(false);
  expect(
    QuerySpecSchema.safeParse({
      measures: ["m"],
      filters: [{ field: "x", op: "like", values: [] }],
    }).success,
  ).toBe(false);
  expect(RunQueryRequestSchema.parse({ spec: { measures: ["m"] } }).cache).toBe("use");
});

test("a column's grants name each group once", () => {
  const g = "00000000-0000-4000-8000-00000000000a";
  const put = (grants: unknown) =>
    PutColumnSecurityRequestSchema.safeParse({ schema: "main", table: "t", column: "c", grants })
      .success;
  expect(put(null)).toBe(true);
  expect(put([])).toBe(true);
  expect(put([{ groupId: g, level: "masked" }])).toBe(true);
  expect(put([{ groupId: g, level: "hidden" }])).toBe(false);
  expect(
    put([
      { groupId: g, level: "masked" },
      { groupId: g.toUpperCase(), level: "full" },
    ]),
  ).toBe(false);
});

test("a filter takes an optional ignoreCase, as do report and block filters", () => {
  const filter = { field: "d:a", op: "contains" as const, values: ["x"] };
  expect(FilterSchema.parse(filter)).toEqual(filter);
  expect(FilterSchema.parse({ ...filter, ignoreCase: true }).ignoreCase).toBe(true);
  expect(FilterSchema.parse({ ...filter, ignoreCase: false }).ignoreCase).toBe(false);
  expect(FilterSchema.safeParse({ ...filter, ignoreCase: "yes" }).success).toBe(false);
  const def = ReportDefinitionSchema.parse({
    filters: [{ id: "f", ...filter, ignoreCase: true }],
    blocks: [
      {
        id: "t",
        type: "table",
        columns: ["d:a"],
        filters: [{ ...filter, ignoreCase: true }],
        layout: { x: 0, y: 0, w: 480, h: 240 },
      },
    ],
  });
  expect(def.filters[0]?.ignoreCase).toBe(true);
  const [block] = def.blocks;
  expect(block && "filters" in block && block.filters[0]?.ignoreCase).toBe(true);
});
