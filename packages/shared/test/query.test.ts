import { expect, test } from "bun:test";
import {
  PutColumnSecurityRequestSchema,
  QuerySpecSchema,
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
