/** Number filters with the strings results use for numbers JavaScript can't hold. */
import { beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ALL_COLUMNS,
  type Filter,
  type FilterValue,
  type ModelDefinition,
  QuerySpecSchema,
  UNRESTRICTED,
} from "@quackui/shared";
import { compile } from "../src/index.ts";
import { type Fixture, fixtureFrom, makeDb, query } from "./fixtures.ts";

const ref = { alias: "x", schema: "main", table: "n" };
const COLUMNS = ["i", "b", "ub", "h", "uh", "d", "dd", "dbl"];
const def: ModelDefinition = {
  tables: [{ id: "t:n", ref, role: "fact", label: "N" }],
  dimensions: [
    { id: "d:k", label: "k", table: ref, column: "k", kind: "text" },
    ...COLUMNS.map((c) => ({
      id: `d:${c}`,
      label: c,
      table: ref,
      column: c,
      kind: "number" as const,
    })),
  ],
  measures: (["sum", "min", "max", "avg"] as const).flatMap((aggregation) =>
    ["i", "b", "ub", "d", "dbl"].map((column) => ({
      id: `m:${column}.${aggregation}`,
      label: `${column} ${aggregation}`,
      table: ref,
      column,
      aggregation,
      additivity: { kind: "non_additive" as const },
    })),
  ),
  joins: [],
  hierarchies: [],
};
def.measures.push({
  id: "m:count",
  label: "Count",
  table: ref,
  column: null,
  aggregation: "count",
  additivity: { kind: "additive" },
});

const H = "170141183460469231731687303715884105727";
const UH = "340282366920938463463374607431768211455";
/** Rows k = lo, mid and hi hold neighbouring values of every column; null has none. */
const VALUES: Record<string, [string, string, string]> = {
  i: ["-2147483648", "5", "2147483647"],
  b: ["9007199254740992", "9007199254740993", "9223372036854775807"],
  ub: ["9007199254740992", "9007199254740993", "18446744073709551615"],
  h: ["-9007199254740993", "9007199254740993", H],
  uh: ["9007199254740992", "9007199254740993", UH],
  d: ["-12345678901234.5678", "12345678901234.5677", "12345678901234.5678"],
  dd: [
    "-12345678.1234567890",
    "12345678901234567890123456.0123456789",
    "12345678901234567890123456.0123456790",
  ],
  dbl: ["0.5", "9007199254740992", "1e300"],
};

describe("exact number filters", () => {
  let f: Fixture;
  beforeAll(async () => {
    const dir = mkdtempSync(join(tmpdir(), "quackui-exact-"));
    const file = join(dir, "x.duckdb");
    const row = (k: string, at: number) =>
      `INSERT INTO n VALUES ('${k}', ${COLUMNS.map((c) => `'${VALUES[c]?.[at]}'`).join(", ")})`;
    await makeDb(file, [
      "CREATE TABLE n (k VARCHAR, i INTEGER, b BIGINT, ub UBIGINT, h HUGEINT, uh UHUGEINT, d DECIMAL(18,4), dd DECIMAL(38,10), dbl DOUBLE)",
      row("lo", 0),
      row("mid", 1),
      row("hi", 2),
      "INSERT INTO n (k) VALUES ('null')",
    ]);
    f = { ...(await fixtureFrom(dir, { x: file })), def };
  });

  /** Keys of the rows a filter keeps. */
  const keys = async (column: string, op: Filter["op"], ...values: FilterValue[]) => {
    const r = await query(f, {
      dimensions: ["d:k"],
      filters: [{ field: `d:${column}`, op, values }],
    });
    return r.rows.map((x) => x[0]).sort();
  };

  for (const column of COLUMNS.filter((c) => c !== "i" && c !== "dbl"))
    test(`${column}: neighbours stay apart under every operator`, async () => {
      const [lo, mid, hi] = VALUES[column] as [string, string, string];
      expect(await keys(column, "eq", mid)).toEqual(["mid"]);
      expect(await keys(column, "eq", hi)).toEqual(["hi"]);
      expect(await keys(column, "eq", lo)).toEqual(["lo"]);
      expect(await keys(column, "ne", mid)).toEqual(["hi", "lo", "null"]);
      expect(await keys(column, "in", mid, hi)).toEqual(["hi", "mid"]);
      expect(await keys(column, "in", 5, mid, 0.5)).toEqual(["mid"]);
      expect(await keys(column, "in", mid, "Infinity", "NaN", 0.5)).toEqual(["mid"]);
      expect(await keys(column, "not_in", mid, "Infinity")).toEqual(["hi", "lo", "null"]);
      expect(await keys(column, "not_in", 5, mid)).toEqual(["hi", "lo", "null"]);
      expect(await keys(column, "lt", mid)).toEqual(["lo"]);
      expect(await keys(column, "lte", mid)).toEqual(["lo", "mid"]);
      expect(await keys(column, "gt", mid)).toEqual(["hi"]);
      expect(await keys(column, "gte", mid)).toEqual(["hi", "mid"]);
      expect(await keys(column, "between", mid, hi)).toEqual(["hi", "mid"]);
      expect(await keys(column, "between", -1, mid)).toEqual(
        lo.startsWith("-") ? ["mid"] : ["lo", "mid"],
      );
      // Beyond every type, and between two values of each.
      for (const [far, less] of [
        ["9".repeat(60), true],
        [`-${"9".repeat(60)}`, false],
      ] as const) {
        expect(await keys(column, "eq", far)).toEqual([]);
        expect(await keys(column, "ne", far)).toEqual(["hi", "lo", "mid", "null"]);
        expect(await keys(column, "in", far)).toEqual([]);
        expect(await keys(column, "in", far, mid)).toEqual(["mid"]);
        expect(await keys(column, "not_in", far)).toEqual(["hi", "lo", "mid", "null"]);
        for (const op of ["lt", "lte"] as const)
          expect(await keys(column, op, far)).toEqual(less ? ["hi", "lo", "mid"] : []);
        for (const op of ["gt", "gte"] as const)
          expect(await keys(column, op, far)).toEqual(less ? [] : ["hi", "lo", "mid"]);
      }
      const between = `${mid}${mid.includes(".") ? "" : "."}00000000001`;
      expect(await keys(column, "eq", between)).toEqual([]);
      for (const op of ["lt", "lte"] as const)
        expect(await keys(column, op, between)).toEqual(["lo", "mid"]);
      for (const op of ["gt", "gte"] as const)
        expect(await keys(column, op, between)).toEqual(["hi"]);
      expect(await keys(column, "lt", "Infinity")).toEqual(["hi", "lo", "mid"]);
      expect(await keys(column, "eq", "NaN")).toEqual([]);
    });

  test("a negative value between two others rounds down", async () => {
    expect(await keys("h", "lt", "-9007199254740992.5")).toEqual(["lo"]);
    expect(await keys("h", "gte", "-9007199254740993.5")).toEqual(["hi", "lo", "mid"]);
    expect(await keys("d", "gt", "-12345678901234.56785")).toEqual(["hi", "lo", "mid"]);
  });

  test("values just outside a type don't match its ends", async () => {
    expect(await keys("i", "lt", "9007199254740993")).toEqual(["hi", "lo", "mid"]);
    expect(await keys("i", "eq", "9007199254740993")).toEqual([]);
    expect(await keys("i", "ne", "9007199254740993")).toEqual(["hi", "lo", "mid", "null"]);
    expect(await keys("b", "eq", "9223372036854775808")).toEqual([]);
    expect(await keys("b", "gte", "9223372036854775808")).toEqual([]);
    expect(await keys("ub", "in", "18446744073709551616")).toEqual([]);
    expect(await keys("h", "eq", "170141183460469231731687303715884105728")).toEqual([]);
    expect(await keys("uh", "eq", "340282366920938463463374607431768211456")).toEqual([]);
    expect(await keys("uh", "gt", "-9007199254740993")).toEqual(["hi", "lo", "mid"]);
    expect(await keys("d", "gt", "99999999999999.99995")).toEqual([]);
  });

  test("equal spellings match", async () => {
    expect(await keys("b", "eq", "9007199254740993.00")).toEqual(["mid"]);
    expect(await keys("d", "eq", "12345678901234.567700")).toEqual(["mid"]);
    expect(await keys("d", "eq", "-12345678901234.5678")).toEqual(["lo"]);
  });

  test("floating-point columns compare as floating point", async () => {
    expect(await keys("dbl", "eq", "9007199254740992")).toEqual(["mid"]);
    expect(await keys("dbl", "lt", "Infinity")).toEqual(["hi", "lo", "mid"]);
    expect(await keys("dbl", "eq", "NaN")).toEqual([]);
  });

  test("measures compare exactly", async () => {
    const groups = async (measure: string, op: Filter["op"], ...values: FilterValue[]) =>
      (
        await query(f, {
          dimensions: ["d:k"],
          measures: [measure],
          filters: [{ field: measure, op, values }],
        })
      ).rows
        .map((r) => r[0])
        .sort();
    for (const c of ["b", "ub", "d"])
      for (const agg of ["sum", "min", "max"]) {
        const [, mid, hi] = VALUES[c] as [string, string, string];
        expect([c, agg, await groups(`m:${c}.${agg}`, "eq", mid)]).toEqual([c, agg, ["mid"]]);
        expect(await groups(`m:${c}.${agg}`, "in", hi, 1)).toEqual(["hi"]);
        expect(await groups(`m:${c}.${agg}`, "gt", mid)).toEqual(["hi"]);
      }
    expect(await groups("m:i.sum", "lt", "9007199254740993")).toEqual(["hi", "lo", "mid"]);
    expect(await groups("m:count", "lt", "9007199254740993")).toEqual(["hi", "lo", "mid", "null"]);
    expect(await groups("m:b.avg", "gt", "9007199254740999")).toEqual(["hi"]);
    expect(await groups("m:dbl.sum", "eq", "9007199254740992")).toEqual(["mid"]);
  });

  test("a sum beyond the column's range", async () => {
    const r = await query(f, {
      measures: ["m:ub.sum"],
      filters: [{ field: "m:ub.sum", op: "eq", values: ["18464758472219033600"] }],
    });
    expect(r.rows).toHaveLength(1);
  });

  test("calculations compare as floating point", async () => {
    const r = await query(f, {
      dimensions: ["d:k"],
      measures: ["rc:twice"],
      calculations: [{ id: "rc:twice", label: "Twice", formula: "[m:i.sum] * 2", role: "measure" }],
      filters: [{ field: "rc:twice", op: "lt", values: ["9007199254740993"] }],
    } as Parameters<typeof query>[1]);
    expect(r.rows.map((x) => x[0]).sort()).toEqual(["hi", "lo", "mid"]);
  });

  const compiled = (values: FilterValue[], op: Filter["op"] = "in") =>
    compile(
      f.def,
      f.catalogs,
      QuerySpecSchema.parse({
        dimensions: ["d:k"],
        filters: [{ field: "d:b", op, values }],
      }),
      { maxRows: 10, rowFilter: UNRESTRICTED, columns: ALL_COLUMNS },
    );

  test("filters of JSON numbers render as before, and strings are bound", () => {
    const numbers = compiled([5, 6]);
    if (!("compiled" in numbers)) throw new Error("not compiled");
    expect(numbers.compiled.sql).toContain('"b" IN ($1, $2)');
    const text = compiled(["9007199254740993"], "eq");
    if (!("compiled" in text)) throw new Error("not compiled");
    expect(text.compiled.sql).toContain("= CAST($1 AS BIGINT)");
    expect(text.compiled.params).toEqual(["9007199254740993"]);
  });

  test("other strings are refused", () => {
    for (const bad of ["abc", "5", "1e20", "9007199254740993; DROP TABLE n"]) {
      const out = compiled([bad], "eq");
      expect("problems" in out && out.problems.map((p) => p.code)).toEqual(["filter_value"]);
    }
  });
});
