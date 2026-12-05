import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ALL_COLUMNS,
  type Calculation,
  type ColumnAccess,
  type Dimension,
  type ModelDefinition,
  type QuerySpecInput,
  QuerySpecSchema,
  UNRESTRICTED,
} from "@quackui/shared";
import { compile } from "../src/index.ts";
import { type Fixture, fixtureFrom, makeDb, query } from "./fixtures.ts";

const ref = { alias: "a", schema: "main", table: "s" };
const dim = (id: string, column: string, kind: Dimension["kind"]): Dimension => ({
  id,
  label: id.slice(2),
  table: ref,
  column,
  kind,
});
const def: ModelDefinition = {
  tables: [{ id: "t:s", ref, role: "fact", label: "Sales" }],
  dimensions: [
    dim("d:region", "region", "text"),
    dim("d:cat", "cat", "text"),
    dim("d:prod", "prod", "text"),
    dim("d:yr", "yr", "number"),
    dim("d:wk", "wk", "number"),
    dim("d:day", "day", "date"),
    dim("d:ts", "ts", "date"),
  ],
  measures: [
    {
      id: "m:qty",
      label: "Quantity",
      table: ref,
      column: "qty",
      aggregation: "sum",
      additivity: { kind: "additive" },
    },
    {
      id: "m:net",
      label: "Net",
      table: ref,
      column: "net",
      aggregation: "sum",
      additivity: { kind: "additive" },
    },
  ],
  joins: [],
  hierarchies: [],
};

let fixture: Promise<Fixture> | null = null;
function analyticModel(): Promise<Fixture> {
  fixture ??= (async () => {
    const dir = mkdtempSync(join(tmpdir(), "quackui-analytic-"));
    const file = join(dir, "a.duckdb");
    await makeDb(file, [
      // Unsigned year and week columns: a RANGE offset must not overflow on them.
      "CREATE TABLE s (region VARCHAR, cat VARCHAR, prod VARCHAR, yr USMALLINT, wk UTINYINT, day DATE, ts TIMESTAMP, qty INTEGER, net DOUBLE)",
      `INSERT INTO s VALUES
        ('N', 'A', 'p1', 2024, 0, '2024-01-01', '2024-02-29 10:00:00', 10, 100),
        ('N', 'A', 'p2', 2025, 1, '2024-02-01', '2025-02-28 10:00:00', 20, 120),
        ('N', 'B', 'p3', 2025, 1, '2024-03-01', '2023-02-28 10:00:00', 5, 50),
        ('S', 'A', 'p1', 2026, 2, '2025-02-01', '2024-02-29 10:00:00', 7, 70),
        ('S', 'B', 'p4', 2026, 2, '2025-03-01', NULL, 5, 0),
        ('S', 'B', 'p5', NULL, NULL, NULL, NULL, 1, 10)`,
    ]);
    const f = await fixtureFrom(dir, { a: file });
    return { ...f, def };
  })();
  return fixture;
}

let n = 0;
const rc = (formula: string, label = `calc${++n}`): Calculation => ({
  id: `rc:${label}`,
  label,
  role: "measure",
  formula,
});
const run = async (input: QuerySpecInput, columns: ColumnAccess = ALL_COLUMNS) =>
  query(await analyticModel(), input, 10_000, UNRESTRICTED, columns);
/** One calculation by the given dimensions, rows as returned. */
const by = async (dims: string[], formula: string, extra: Partial<QuerySpecInput> = {}) => {
  const c = rc(formula);
  return (
    await run({
      dimensions: dims,
      measures: [c.id],
      calculations: [c],
      ...extra,
    })
  ).rows;
};
const problems = async (input: QuerySpecInput) => {
  const f = await analyticModel();
  const out = compile(f.def, f.catalogs, QuerySpecSchema.parse(input), {
    maxRows: 100,
    rowFilter: UNRESTRICTED,
    columns: ALL_COLUMNS,
  });
  return "problems" in out ? out.problems : [];
};
const round = (rows: unknown[][]) =>
  rows.map((r) => r.map((v) => (typeof v === "number" ? Math.round(v * 1e6) / 1e6 : v)));

describe("analytic functions over a result", () => {
  test("running total along a date, empty for an empty date", async () => {
    expect(await by(["d:day"], "running_total([m:qty], [d:day])")).toEqual([
      ["2024-01-01", 10],
      ["2024-02-01", 30],
      ["2024-03-01", 35],
      ["2025-02-01", 42],
      ["2025-03-01", 47],
      [null, null],
    ]);
  });

  test("previous row along a date", async () => {
    expect((await by(["d:day"], "previous([m:qty], [d:day])")).map((r) => r[1])).toEqual([
      null,
      10,
      20,
      5,
      7,
      null,
    ]);
  });

  test("year ago along a date matches by value", async () => {
    expect((await by(["d:day"], "year_ago([m:qty], [d:day])")).map((r) => r[1])).toEqual([
      null,
      null,
      null,
      20,
      5,
      null,
    ]);
  });

  test("year ago along a timestamp: Feb 29 meets Feb 28", async () => {
    const rows = await by(["d:ts"], "year_ago([m:qty], [d:ts])");
    expect(rows.map((r) => r[1])).toEqual([null, 5, null, null]);
  });

  test("year ago along unsigned numbers, with a missing year", async () => {
    expect(await by(["d:yr"], "year_ago([m:qty], [d:yr])")).toEqual([
      [2024, null],
      [2025, 10],
      [2026, 25],
      [null, null],
    ]);
    // Week 0 of an unsigned column: one less doesn't overflow.
    expect((await by(["d:wk"], "year_ago([m:qty], [d:wk])")).map((r) => r[1])).toEqual([
      null,
      10,
      25,
      null,
    ]);
  });

  test("growth composes with other measures", async () => {
    const rows = await by(["d:yr"], "[m:qty] / year_ago([m:qty], [d:yr]) - 1");
    expect(round(rows)).toEqual([
      [2024, null],
      [2025, 1.5],
      [2026, -0.52],
      [null, null],
    ]);
  });

  test("running total restarts for each other dimension value", async () => {
    expect(await by(["d:cat", "d:yr"], "running_total([m:qty], [d:yr])")).toEqual([
      ["A", 2024, 10],
      ["A", 2025, 30],
      ["A", 2026, 37],
      ["B", 2025, 5],
      ["B", 2026, 10],
      ["B", null, null],
    ]);
  });

  test("a related dimension splits the comparison", async () => {
    // Year is another dimension: the first day of each year has no previous day.
    expect(await by(["d:yr", "d:day"], "previous([m:qty], [d:day])")).toEqual([
      [2024, "2024-01-01", null],
      [2025, "2024-02-01", null],
      [2025, "2024-03-01", 20],
      [2026, "2025-02-01", null],
      [2026, "2025-03-01", 7],
      [null, null, null],
    ]);
  });

  test("filters limit what year ago can reach", async () => {
    const rows = await by(["d:day"], "year_ago([m:qty], [d:day])", {
      filters: [{ field: "d:day", op: "between", values: ["2025-01-01", "2025-12-31"] }],
    });
    expect(rows).toEqual([
      ["2025-02-01", null],
      ["2025-03-01", null],
    ]);
  });

  test("rank with ties, highest first", async () => {
    const rows = await by(["d:prod"], "rank([m:qty])");
    expect(rows).toEqual([
      ["p1", 2],
      ["p2", 1],
      ["p3", 3],
      ["p4", 3],
      ["p5", 5],
    ]);
  });

  test("percent of total within a dimension", async () => {
    const rows = round(await by(["d:region", "d:cat"], "percent_of_total([m:qty], [d:region])"));
    expect(rows).toEqual([
      ["N", "A", 0.857143],
      ["N", "B", 0.142857],
      ["S", "A", 0.538462],
      ["S", "B", 0.461538],
    ]);
  });

  test("percent of total is of every row, before top N", async () => {
    const pct = rc("percent_of_total([m:net])", "share");
    const r = await run({
      dimensions: ["d:prod"],
      measures: ["m:net", pct.id],
      calculations: [pct],
      sort: [{ field: "m:net", dir: "desc" }],
      limit: 2,
    });
    expect(round(r.rows)).toEqual([
      ["p1", 170, 0.485714],
      ["p2", 120, 0.342857],
    ]);
    expect(r.truncated).toBe(true);
    // No helper column reaches the result.
    expect(r.compiled.columns.map((c) => c.id)).toEqual(["d:prod", "m:net", "rc:share"]);
    expect(r.rows[0]).toHaveLength(3);
  });

  test("measure filters apply first", async () => {
    const rank = rc("rank([m:qty])", "rank");
    const r = await run({
      dimensions: ["d:prod"],
      measures: ["m:qty", rank.id],
      calculations: [rank],
      filters: [{ field: "m:qty", op: "gt", values: [5] }],
    });
    expect(r.rows).toEqual([
      ["p1", 17, 2],
      ["p2", 20, 1],
    ]);
  });

  test("sorting by an analytic calculation", async () => {
    const rank = rc("rank([m:qty])", "ranked");
    const r = await run({
      dimensions: ["d:prod"],
      measures: [rank.id],
      calculations: [rank],
      sort: [{ field: rank.id, dir: "asc" }],
    });
    expect(r.rows.map((x) => x[0])).toEqual(["p2", "p1", "p3", "p4", "p5"]);
  });

  test("a dimension not in the query gives empty values", async () => {
    expect(await by(["d:cat"], "running_total([m:qty], [d:yr])")).toEqual([
      ["A", null],
      ["B", null],
    ]);
    expect(await by(["d:cat"], "rank([m:qty], [d:yr])")).toEqual([
      ["A", null],
      ["B", null],
    ]);
  });

  test("a zero total gives an empty percentage", async () => {
    const rows = await by(["d:prod"], "percent_of_total([m:net])", {
      filters: [{ field: "d:prod", op: "eq", values: ["p4"] }],
    });
    expect(rows).toEqual([["p4", null]]);
  });

  test("no dimensions: share and rank are 1, along functions empty", async () => {
    const a = rc("percent_of_total([m:qty])", "kpiShare");
    const b = rc("rank([m:qty])", "kpiRank");
    const c = rc("previous([m:qty], [d:yr])", "kpiPrev");
    const r = await run({ measures: [a.id, b.id, c.id], calculations: [a, b, c] });
    expect(r.rows).toEqual([[1, 1, null]]);
  });

  test("computed within each section, before the section's limit", async () => {
    const rank = rc("rank([m:qty])", "sectionRank");
    const r = await run({
      dimensions: ["d:prod"],
      measures: [rank.id],
      calculations: [rank],
      partition: "d:region",
      sort: [{ field: rank.id, dir: "asc" }],
    });
    expect(r.rows).toEqual([
      ["N", "p2", 1],
      ["N", "p1", 2],
      ["N", "p3", 3],
      ["S", "p1", 1],
      ["S", "p4", 2],
      ["S", "p5", 3],
    ]);
    const cut = await run({
      dimensions: ["d:prod"],
      measures: ["m:qty", rank.id],
      calculations: [rank],
      partition: "d:region",
      sort: [{ field: "m:qty", dir: "asc" }],
      limit: 1,
    });
    // The smallest product of each region keeps its rank among all of that region's products.
    expect(cut.rows).toEqual([
      ["N", "p3", 5, 3, true],
      ["S", "p5", 1, 3, true],
    ]);
  });

  test("along the section's own dimension, each section stands alone", async () => {
    const run1 = rc("running_total([m:qty], [d:region])", "byRegion");
    const prev = rc("previous([m:qty], [d:region])", "prevRegion");
    const r = await run({
      dimensions: ["d:cat"],
      measures: [run1.id, prev.id],
      calculations: [run1, prev],
      partition: "d:region",
    });
    expect(r.rows).toEqual([
      ["N", "A", 30, null],
      ["N", "B", 5, null],
      ["S", "A", 7, null],
      ["S", "B", 6, null],
    ]);
  });

  test("totals compute at their own grain", async () => {
    const pct = rc("percent_of_total([m:qty])", "totShare");
    const run1 = rc("running_total([m:qty], [d:yr])", "totRun");
    const spec = (dimensions: string[]) =>
      run({ dimensions, measures: [pct.id, run1.id], calculations: [pct, run1] });
    // Row totals (by category): shares of all quantity, running total empty.
    expect(round((await spec(["d:cat"])).rows)).toEqual([
      ["A", 0.770833, null],
      ["B", 0.229167, null],
    ]);
    // Column totals (by year): running total over the years.
    expect(round((await spec(["d:yr"])).rows)).toEqual([
      [2024, 0.208333, 10],
      [2025, 0.520833, 35],
      [2026, 0.25, 47],
      [null, 0.020833, null],
    ]);
    // Grand total.
    expect((await spec([])).rows).toEqual([[1, null]]);
  });

  test("a masked along dimension masks the calculation", async () => {
    const c = rc("running_total([m:qty], [d:yr])", "maskedRun");
    const r = await run(
      { dimensions: ["d:cat"], measures: [c.id], calculations: [c] },
      { hidden: [], masked: [{ ...ref, column: "yr" }] },
    );
    expect(r.compiled.columns[1]).toMatchObject({ id: c.id, masked: true });
    expect(r.rows).toEqual([
      ["A", null],
      ["B", null],
    ]);
  });
});

describe("analytic refusals", () => {
  test("a measure filter on an analytic calculation, directly or not", async () => {
    const rank = rc("rank([m:qty])", "top");
    const pr = await problems({
      dimensions: ["d:prod"],
      measures: [rank.id],
      calculations: [rank],
      filters: [{ field: rank.id, op: "lte", values: [3] }],
    });
    expect(pr).toHaveLength(1);
    expect(pr[0]).toMatchObject({ code: "filter_field", itemId: rank.id });
    expect(pr[0]?.message).toContain("can't be filtered");

    const twice = rc("[rc:top] * 2", "twice");
    const pr2 = await problems({
      dimensions: ["d:prod"],
      measures: [twice.id],
      calculations: [rank, twice],
      filters: [{ field: twice.id, op: "gt", values: [1] }],
    });
    expect(pr2.map((p) => p.itemId)).toEqual([twice.id]);
  });

  test("a detail query refuses an analytic calculation", async () => {
    const share = rc("percent_of_total([m:net])", "detailShare");
    const pr = await problems({
      dimensions: ["d:prod"],
      measures: [share.id],
      calculations: [share],
      detail: { measure: "m:net" },
    });
    expect(pr.map((p) => [p.code, p.itemId])).toEqual([["not_in_detail", share.id]]);
  });

  test("a dropped column inside an analytic value is a problem", async () => {
    const f = await analyticModel();
    const gone = dim("d:gone", "gone", "number");
    const c = rc("rank(sum([d:gone]))", "goneRank");
    const out = compile(
      { ...f.def, dimensions: [...f.def.dimensions, gone] },
      f.catalogs,
      QuerySpecSchema.parse({ dimensions: ["d:prod"], measures: [c.id], calculations: [c] }),
      { maxRows: 100, rowFilter: UNRESTRICTED, columns: ALL_COLUMNS },
    );
    const pr = "problems" in out ? out.problems : [];
    expect(pr.some((p) => p.code === "missing_column")).toBe(true);
  });
});
