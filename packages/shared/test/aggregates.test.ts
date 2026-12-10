import { expect, test } from "bun:test";
import {
  AGGREGATE_LIMITS,
  CreateAggregateRequestSchema,
  QueryResultSchema,
  UpdateAggregateRequestSchema,
} from "../src/index.ts";

const table = { alias: "r", schema: "main", table: "sales" };
const base = { label: "Sales by month", table, grain: ["d:month"], measures: ["m:net"] };

test("defaults enabled and auto refresh on", () => {
  const parsed = CreateAggregateRequestSchema.parse(base);
  expect(parsed.enabled).toBe(true);
  expect(parsed.autoRefresh).toBe(true);
});

test("refuses duplicate grain dimensions and measures", () => {
  expect(CreateAggregateRequestSchema.safeParse({ ...base, grain: ["d:a", "d:a"] }).success).toBe(
    false,
  );
  expect(
    CreateAggregateRequestSchema.safeParse({ ...base, measures: ["m:a", "m:a"] }).success,
  ).toBe(false);
});

test("enforces limits", () => {
  const many = (n: number, p: string) => Array.from({ length: n }, (_, i) => `${p}${i}`);
  expect(CreateAggregateRequestSchema.safeParse({ ...base, grain: [] }).success).toBe(false);
  expect(
    CreateAggregateRequestSchema.safeParse({ ...base, grain: many(AGGREGATE_LIMITS.grain, "d") })
      .success,
  ).toBe(true);
  expect(
    CreateAggregateRequestSchema.safeParse({
      ...base,
      grain: many(AGGREGATE_LIMITS.grain + 1, "d"),
    }).success,
  ).toBe(false);
  expect(
    CreateAggregateRequestSchema.safeParse({
      ...base,
      measures: many(AGGREGATE_LIMITS.measures + 1, "m"),
    }).success,
  ).toBe(false);
  expect(CreateAggregateRequestSchema.safeParse({ ...base, label: " " }).success).toBe(false);
  expect(CreateAggregateRequestSchema.safeParse({ ...base, label: "x".repeat(121) }).success).toBe(
    false,
  );
});

test("update accepts partial changes and rejects unknown keys", () => {
  expect(UpdateAggregateRequestSchema.parse({ enabled: false })).toEqual({ enabled: false });
  expect(UpdateAggregateRequestSchema.safeParse({ hits: 3 }).success).toBe(false);
});

test("results stored before aggregates still parse", () => {
  const result = {
    columns: [],
    rows: [],
    rowCount: 0,
    truncated: false,
    sql: "SELECT 1",
    params: [],
    durationMs: 1,
    cached: false,
    modelVersion: 1,
    ranAt: "2026-01-01T00:00:00.000Z",
  };
  expect(QueryResultSchema.parse(result).aggregates).toBeUndefined();
  expect(QueryResultSchema.parse({ ...result, aggregates: ["a"] }).aggregates).toEqual(["a"]);
});
