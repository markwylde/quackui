import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ALL_COLUMNS,
  type Filter,
  type ModelDefinition,
  type QuerySpecInput,
  QuerySpecSchema,
  UNRESTRICTED,
} from "@quackui/shared";
import { compile, normalise } from "../src/index.ts";
import { type Fixture, fixtureFrom, makeDb, query } from "./fixtures.ts";

const ref = { alias: "c", schema: "main", table: "t" };
const def: ModelDefinition = {
  tables: [{ id: "t:t", ref, role: "fact", label: "t" }],
  dimensions: [
    { id: "d:name", label: "Name", table: ref, column: "name", kind: "text" },
    { id: "d:code", label: "Code", table: ref, column: "code", kind: "text" },
    { id: "d:day", label: "Day", table: ref, column: "day", kind: "date" },
  ],
  measures: [
    {
      id: "m:n",
      label: "N",
      table: ref,
      column: "n",
      aggregation: "sum",
      additivity: { kind: "additive" },
    },
    {
      id: "m:first",
      label: "First name",
      table: ref,
      column: "name",
      aggregation: "min",
      additivity: { kind: "non_additive" },
    },
  ],
  joins: [],
  hierarchies: [],
};

let made: Promise<Fixture> | null = null;
const fixture = () => {
  made ??= (async () => {
    const dir = mkdtempSync(join(tmpdir(), "quackui-case-"));
    const file = join(dir, "case.duckdb");
    await makeDb(file, [
      "CREATE TABLE t (name VARCHAR, code INTEGER, day DATE, n INTEGER)",
      `INSERT INTO t VALUES
        ('ABC Toys', 101, DATE '2024-01-01', 1), ('Xabcy', 102, DATE '2024-01-02', 2),
        ('abc Toys', 203, DATE '2024-01-03', 4), ('Cab', 203, DATE '2024-01-04', 8),
        ('café', 304, DATE '2024-01-05', 16), ('cafe', 304, DATE '2024-01-06', 32),
        ('Hauptstraße', 405, DATE '2024-01-07', 64), ('50% off', 506, DATE '2024-01-08', 128),
        (NULL, NULL, DATE '2024-01-09', 256)`,
    ]);
    return { ...(await fixtureFrom(dir, { c: file })), def };
  })();
  return made;
};

const names = async (filter: Omit<Filter, "field">) =>
  (
    await query(await fixture(), {
      dimensions: ["d:name"],
      measures: ["m:n"],
      filters: [{ field: "d:name", ...filter }],
    })
  ).rows.map((r) => r[0]);

test("contains and starts_with ignore case only when asked", async () => {
  expect(await names({ op: "contains", values: ["abc"], ignoreCase: true })).toEqual([
    "ABC Toys",
    "Xabcy",
    "abc Toys",
  ]);
  expect(await names({ op: "contains", values: ["abc"] })).toEqual(["Xabcy", "abc Toys"]);
  expect(await names({ op: "contains", values: ["abc"], ignoreCase: false })).toEqual([
    "Xabcy",
    "abc Toys",
  ]);
  expect(await names({ op: "starts_with", values: ["AB"], ignoreCase: true })).toEqual([
    "ABC Toys",
    "abc Toys",
  ]);
  expect(await names({ op: "starts_with", values: ["AB"] })).toEqual(["ABC Toys"]);
  expect(await names({ op: "starts_with", values: ["cA"], ignoreCase: true })).toEqual([
    "Cab",
    "cafe",
    "café",
  ]);
});

test("accents aren't folded, characters aren't expanded and patterns are literal", async () => {
  expect(await names({ op: "contains", values: ["É"], ignoreCase: true })).toEqual(["café"]);
  expect(await names({ op: "contains", values: ["STRASSE"], ignoreCase: true })).toEqual([]);
  expect(await names({ op: "contains", values: ["STRAßE"], ignoreCase: true })).toEqual([
    "Hauptstraße",
  ]);
  expect(await names({ op: "contains", values: ["%"], ignoreCase: true })).toEqual(["50% off"]);
  expect(await names({ op: "contains", values: ["_"], ignoreCase: true })).toEqual([]);
  expect(await names({ op: "starts_with", values: ["%"], ignoreCase: true })).toEqual([]);
});

test("nulls are excluded and a text dimension over a number is compared as text", async () => {
  const f = await fixture();
  const r = await query(f, {
    dimensions: ["d:code"],
    measures: ["m:n"],
    filters: [{ field: "d:code", op: "starts_with", values: ["10"], ignoreCase: true }],
  });
  expect(r.rows).toEqual([
    ["101", 1],
    ["102", 2],
  ]);
  // The value is still a bound parameter.
  expect(r.sql).not.toContain("'10'");
  expect(r.compiled.params).toContain("10");
});

test("a text measure is filtered ignoring case too", async () => {
  const r = await query(await fixture(), {
    dimensions: ["d:code"],
    measures: ["m:first"],
    filters: [{ field: "m:first", op: "contains", values: ["ABC"], ignoreCase: true }],
  });
  expect(r.rows).toEqual([
    ["101", "ABC Toys"],
    ["102", "Xabcy"],
  ]);
});

const spec = (filters: Filter[]): QuerySpecInput => ({
  dimensions: ["d:name"],
  measures: ["m:n"],
  filters,
});
const canon = (filters: Filter[]) => normalise(QuerySpecSchema.parse(spec(filters)), 100);

test("false is the same as absent; true is a different query", () => {
  const plain = canon([{ field: "d:name", op: "contains", values: ["a"] }]);
  expect(canon([{ field: "d:name", op: "contains", values: ["a"], ignoreCase: false }])).toEqual(
    plain,
  );
  expect(canon([{ field: "d:name", op: "eq", values: ["a"], ignoreCase: false }])).toEqual(
    canon([{ field: "d:name", op: "eq", values: ["a"] }]),
  );
  const any = canon([{ field: "d:name", op: "contains", values: ["a"], ignoreCase: true }]);
  expect(any).not.toEqual(plain);
  expect(any.filters).toEqual([
    { field: "d:name", op: "contains", values: ["a"], ignoreCase: true },
  ]);
});

test("ignoring case is refused on other operators, and false is not", async () => {
  const f = await fixture();
  const problems = (filters: Filter[]) => {
    const out = compile(f.def, f.catalogs, QuerySpecSchema.parse(spec(filters)), {
      maxRows: 100,
      rowFilter: UNRESTRICTED,
      columns: ALL_COLUMNS,
    });
    return "problems" in out ? out.problems.map((p) => `${p.code}@${p.itemId ?? ""}`) : [];
  };
  for (const op of ["eq", "ne", "in", "not_in", "gt"] as const)
    expect(problems([{ field: "d:name", op, values: ["a"], ignoreCase: true }])).toEqual([
      "filter_op@d:name",
    ]);
  expect(problems([{ field: "d:name", op: "is_null", ignoreCase: true }])).toEqual([
    "filter_op@d:name",
  ]);
  expect(
    problems([{ field: "d:day", op: "in_period", values: ["last:30:day"], ignoreCase: true }]),
  ).toEqual(["filter_op@d:day"]);
  expect(problems([{ field: "d:name", op: "eq", values: ["a"], ignoreCase: false }])).toEqual([]);
});

test("a text filter keeps its setting next to a resolved period", async () => {
  const r = await query(await fixture(), {
    dimensions: ["d:name"],
    measures: ["m:n"],
    filters: [
      { field: "d:name", op: "contains", values: ["ABC"], ignoreCase: true },
      { field: "d:day", op: "between", values: ["2024-01-01", "2024-01-02"] },
    ],
  });
  expect(r.rows).toEqual([
    ["ABC Toys", 1],
    ["Xabcy", 2],
  ]);
});
