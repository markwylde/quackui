import { expect, test } from "bun:test";
import { QuerySpecSchema, RunQueryRequestSchema } from "../src/index.ts";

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
