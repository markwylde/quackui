import { expect, test } from "bun:test";
import {
  DEFAULT_QUERY_WINDOW,
  QueryBatchRequestSchema,
  QueryRecordSchema,
  QueryWindowQuerySchema,
  RunQueryRequestSchema,
} from "../src/index.ts";

const ID = "0190a6f4-1a2b-7c3d-8e4f-5a6b7c8d9e0f";

test("windows are 24h, 7d or 30d, 7d by default, with no other parameters", () => {
  expect(DEFAULT_QUERY_WINDOW).toBe("7d");
  for (const window of ["24h", "7d", "30d"] as const)
    expect(QueryWindowQuerySchema.parse({ window })).toEqual({ window });
  expect(QueryWindowQuerySchema.safeParse({ window: "1y" }).success).toBe(false);
  expect(QueryWindowQuerySchema.safeParse({ window: "7d", limit: "5" }).success).toBe(false);
});

test("queries may name their report by UUID", () => {
  const spec = { measures: ["m"] };
  expect(RunQueryRequestSchema.parse({ spec }).reportId).toBeUndefined();
  expect(RunQueryRequestSchema.parse({ spec, reportId: ID }).reportId).toBe(ID);
  expect(RunQueryRequestSchema.safeParse({ spec, reportId: "nope" }).success).toBe(false);
  const batch = QueryBatchRequestSchema.safeParse({ queries: [], reportId: "nope" });
  expect(batch.success).toBe(false);
});

test("a record's status and origin are one of the known ones", () => {
  const record = {
    id: ID,
    modelId: ID,
    modelName: "Sales",
    reportId: null,
    reportName: null,
    origin: "app" as const,
    status: "running" as const,
    queuedAt: "2026-01-01T00:00:00.000Z",
    startedAt: null,
    endedAt: null,
    waitMs: null,
    durationMs: 10,
    rowCount: null,
    errorCode: null,
    error: null,
    sql: "SELECT 1",
    cancelRequested: false,
  };
  expect(QueryRecordSchema.parse(record)).toEqual(record);
  expect(QueryRecordSchema.safeParse({ ...record, status: "done" }).success).toBe(false);
  expect(QueryRecordSchema.safeParse({ ...record, origin: "cron" }).success).toBe(false);
});
