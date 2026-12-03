import { expect, test } from "bun:test";
import { ALL_COLUMNS, type QuerySpecInput, QuerySpecSchema, UNRESTRICTED } from "@quackui/shared";
import { compile } from "../src/index.ts";
import { edgeModel } from "./edge.ts";
import { runSql } from "./fixtures.ts";

const compileAt = async (input: QuerySpecInput, asOf: string) => {
  const f = await edgeModel();
  return compile(f.def, f.catalogs, QuerySpecSchema.parse(input), {
    maxRows: 100,
    asOf: new Date(asOf),
    rowFilter: UNRESTRICTED,
    columns: ALL_COLUMNS,
  });
};

test("in_period is refused on text, on measures and for unknown periods", async () => {
  const codes = async (input: QuerySpecInput) => {
    const out = await compileAt(input, "2024-03-01T12:00:00Z");
    return "problems" in out ? out.problems.map((p) => `${p.code}@${p.itemId ?? ""}`) : [];
  };
  expect(
    await codes({
      dimensions: ["d:pname"],
      filters: [{ field: "d:pname", op: "in_period", values: ["today"] }],
    }),
  ).toEqual(["filter_op@d:pname"]);
  expect(
    await codes({
      measures: ["m:qty"],
      filters: [{ field: "m:qty", op: "in_period", values: ["today"] }],
    }),
  ).toEqual(["filter_op@m:qty"]);
  expect(
    await codes({
      dimensions: ["d:snapd"],
      filters: [{ field: "d:snapd", op: "in_period", values: ["last:0:day"] }],
    }),
  ).toEqual(["filter_value@d:snapd"]);
  expect(
    await codes({
      dimensions: ["d:snapd"],
      filters: [{ field: "d:snapd", op: "in_period", values: ["today", "yesterday"] }],
    }),
  ).toEqual(["filter_values@d:snapd"]);
});

test("an unknown time zone is refused", () => {
  expect(
    QuerySpecSchema.safeParse({ dimensions: ["d:snapd"], timeZone: "Mars/Olympus" }).success,
  ).toBe(false);
});

test("periods become between on resolved dates in the canonical spec", async () => {
  const out = await compileAt(
    {
      dimensions: ["d:snapd"],
      filters: [{ field: "d:snapd", op: "in_period", values: ["this:week"] }],
      timeZone: "Australia/Sydney",
    },
    "2024-01-14T20:00:00Z", // Monday 2024-01-15 in Sydney
  );
  if (!("compiled" in out)) throw new Error(JSON.stringify(out));
  expect(out.spec.filters).toEqual([
    { field: "d:snapd", op: "between", values: ["2024-01-15", "2024-01-21"] },
  ]);
  expect(out.resolvedPeriods).toEqual([
    {
      field: "d:snapd",
      period: "this:week",
      timeZone: "Australia/Sydney",
      start: "2024-01-15",
      end: "2024-01-21",
    },
  ]);
  expect(out.compiled.params).toEqual(["2024-01-15", "2024-01-21"]);
});

test("the same period on another day has another canonical spec", async () => {
  const input: QuerySpecInput = {
    dimensions: ["d:snapd"],
    filters: [{ field: "d:snapd", op: "in_period", values: ["today"] }],
  };
  const a = await compileAt(input, "2024-01-14T23:59:59Z");
  const b = await compileAt(input, "2024-01-15T00:00:00Z");
  if (!("compiled" in a) || !("compiled" in b)) throw new Error("problems");
  expect(a.spec).not.toEqual(b.spec);
  // A between on the same dates shares the canonical spec, so rows can be cached once.
  const plain = await compileAt(
    {
      dimensions: ["d:snapd"],
      filters: [{ field: "d:snapd", op: "between", values: ["2024-01-14", "2024-01-14"] }],
    },
    "2020-01-01T00:00:00Z",
  );
  if (!("compiled" in plain)) throw new Error("problems");
  expect(plain.spec).toEqual(a.spec);
  expect(plain.resolvedPeriods).toEqual([]);
});

test("timestamps match by their UTC day", async () => {
  const f = await edgeModel();
  const out = await compileAt(
    {
      dimensions: ["d:evkind"],
      filters: [{ field: "d:evts", op: "in_period", values: ["yesterday"] }],
      sort: [{ field: "d:evkind", dir: "asc" }],
    },
    "2024-03-02T10:00:00Z",
  );
  if (!("compiled" in out)) throw new Error(JSON.stringify(out));
  const rows = await runSql(f, out.compiled.sql, out.compiled.params);
  expect(rows.map((r) => r[0])).toEqual(["a", "b"]);
});

test("a KPI's earlier period resolves on the same clock and is recorded (kpi-tiles D3)", async () => {
  const out = await compileAt(
    {
      dimensions: ["d:snapd"],
      filters: [{ field: "d:snapd", op: "in_period", values: ["prior:this:week"] }],
      timeZone: "Australia/Sydney",
    },
    "2024-01-14T20:00:00Z", // Monday 2024-01-15 in Sydney
  );
  if (!("compiled" in out)) throw new Error(JSON.stringify(out));
  expect(out.spec.filters).toEqual([
    { field: "d:snapd", op: "between", values: ["2024-01-08", "2024-01-14"] },
  ]);
  expect(out.resolvedPeriods).toEqual([
    {
      field: "d:snapd",
      period: "prior:this:week",
      timeZone: "Australia/Sydney",
      start: "2024-01-08",
      end: "2024-01-14",
    },
  ]);
  const bad = await compileAt(
    {
      dimensions: ["d:snapd"],
      filters: [{ field: "d:snapd", op: "in_period", values: ["prior:prior:today"] }],
    },
    "2024-01-14T20:00:00Z",
  );
  expect("problems" in bad && bad.problems.map((p) => p.code)).toEqual(["filter_value"]);
});
