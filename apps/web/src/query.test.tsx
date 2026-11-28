import { expect, test } from "bun:test";
import { ApiError, api } from "./lib/api";
import { mockApi } from "./test/utils";

const MODEL = "44444444-4444-4444-8444-444444444444";
const result = {
  columns: [{ id: "d:y", label: "Year", role: "dimension", kind: "number", type: "SMALLINT" }],
  rows: [[2024]],
  rowCount: 1,
  truncated: false,
  sql: "SELECT 1",
  params: [],
  durationMs: 3,
  cached: false,
  modelVersion: 1,
  ranAt: "2026-01-01T00:00:00.000Z",
};

test("runQuery posts the spec and parses the result; problems surface on errors", async () => {
  const calls = mockApi({
    [`POST /api/models/${MODEL}/query`]: ({ body }) =>
      (body as { spec: { dimensions: string[] } }).spec.dimensions[0] === "d:y"
        ? { body: result }
        : {
            status: 400,
            body: {
              error: {
                code: "invalid_query",
                message: "No field",
                details: {
                  problems: [{ code: "unknown_field", message: "No field", itemId: "d:x" }],
                },
              },
            },
          },
    [`POST /api/models/${MODEL}/query/sql`]: {
      body: { sql: "SELECT 2", params: [1], modelVersion: 1 },
    },
  });
  const r = await api.runQuery(MODEL, { dimensions: ["d:y"] }, { cache: "refresh" });
  expect(r.rows).toEqual([[2024]]);
  expect(calls[0]?.body).toEqual({ spec: { dimensions: ["d:y"] }, cache: "refresh" });
  const err = await api.runQuery(MODEL, { dimensions: ["d:x"] }).catch((e) => e);
  expect(err).toBeInstanceOf(ApiError);
  expect((err as ApiError).problems.map((p) => p.itemId)).toEqual(["d:x"]);
  expect((await api.previewQuery(MODEL, { measures: ["m"] })).sql).toBe("SELECT 2");
});
