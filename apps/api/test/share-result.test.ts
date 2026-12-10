import { expect, test } from "bun:test";
import type { QueryResult } from "@quackui/shared";
import { shareResult } from "../src/share/view.ts";

const result = (extra: Partial<QueryResult> = {}): QueryResult => ({
  columns: [
    { id: "d:city", label: "City", role: "dimension", kind: "text", type: "VARCHAR" },
    { id: "m:n", label: "N", role: "measure", kind: "number", type: "BIGINT" },
  ],
  rows: [
    ["a", 5],
    [null, 7],
  ],
  rowCount: 2,
  truncated: false,
  sql: "SELECT secret",
  params: [],
  durationMs: 1,
  cached: false,
  modelVersion: 1,
  ranAt: "2026-01-01T00:00:00.000Z",
  ...extra,
});

test("a link's result keeps which rows are Other, and nothing it shouldn't", () => {
  const folds = [{ field: "d:city", rows: [{ row: 1, values: 4 }] }];
  const shared = shareResult(result({ folds }));
  expect(shared.folds).toEqual(folds);
  expect(shared).not.toHaveProperty("sql");
  expect(shareResult(result())).not.toHaveProperty("folds");
});
