import { expect, test } from "bun:test";
import {
  FilterSchema,
  PutColumnSecurityRequestSchema,
  QueryResultSchema,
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

test("folds: one or two dimensions with a count from 1 to 1,000", () => {
  const spec = (folds: unknown) =>
    QuerySpecSchema.safeParse({ dimensions: ["a", "b", "c"], measures: ["m"], folds }).success;
  expect(spec([{ field: "a", count: 5 }])).toBe(true);
  expect(
    spec([
      { field: "a", count: 1000 },
      { field: "b", count: 1 },
    ]),
  ).toBe(true);
  expect(spec([])).toBe(false);
  expect(spec([{ field: "a", count: 0 }])).toBe(false);
  expect(spec([{ field: "a", count: 1001 }])).toBe(false);
  expect(spec([{ field: "a", count: 1.5 }])).toBe(false);
  expect(
    spec([
      { field: "a", count: 1 },
      { field: "b", count: 1 },
      { field: "c", count: 1 },
    ]),
  ).toBe(false);
  expect(spec([{ field: "a", count: 2, extra: true }])).toBe(false);
});

test("results parse with and without fold metadata", () => {
  const base = {
    columns: [],
    rows: [],
    rowCount: 0,
    truncated: false,
    sql: "",
    params: [],
    durationMs: 0,
    cached: false,
    modelVersion: 1,
    ranAt: "2026-01-01T00:00:00.000Z",
  };
  expect(QueryResultSchema.safeParse(base).success).toBe(true);
  const folded = { ...base, folds: [{ field: "a", rows: [{ row: 3, values: 7 }] }] };
  expect(QueryResultSchema.parse(folded).folds).toEqual(folded.folds);
});
