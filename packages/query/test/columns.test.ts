import { describe, expect, test } from "bun:test";
import {
  ALL_COLUMNS,
  type Calculation,
  type ColumnAccess,
  MASK,
  type ModelDefinition,
  type QuerySpecInput,
  QuerySpecSchema,
  type RowFilter,
  UNRESTRICTED,
} from "@quackui/shared";
import { canonicalColumnAccess, compile, visibleModel } from "../src/index.ts";
import { edgeDef, edgeModel } from "./edge.ts";
import { query } from "./fixtures.ts";

const col = (table: string, column: string) => ({ alias: "e", schema: "main", table, column });
const hide = (...columns: [string, string][]): ColumnAccess => ({
  hidden: columns.map(([t, c]) => col(t, c)),
  masked: [],
});
const mask = (...columns: [string, string][]): ColumnAccess => ({
  hidden: [],
  masked: columns.map(([t, c]) => col(t, c)),
});
const calc = (id: string, role: Calculation["role"], formula: string): Calculation => ({
  id,
  label: id,
  role,
  formula,
});
const def: ModelDefinition = {
  ...edgeDef,
  hierarchies: [
    { id: "h:pg", label: "Products", levels: ["d:gname", "d:pname"] },
    { id: "h:3", label: "Three", levels: ["d:gname", "d:code", "d:pname"] },
  ],
  calculations: [
    calc("mc:up", "dimension", "upper([d:pname])"),
    calc("mc:up2", "dimension", "concat([mc:up], [d:gname])"),
    calc("mc:net", "measure", "[m:qty] - coalesce([m:amt], 0)"),
    calc("mc:row", "dimension", "row([m:amt]) * 2"),
    calc("mc:cnt", "measure", "count_distinct([mc:up])"),
    calc("mc:avg", "measure", "[m:amt~avg] + 1"),
    calc("mc:ok", "measure", "[m:qty] * 2"),
  ],
};
const model = async () => ({ ...(await edgeModel()), def });
const compiled = async (
  input: QuerySpecInput,
  columns: ColumnAccess,
  rowFilter: RowFilter = UNRESTRICTED,
) => {
  const f = await model();
  return compile(f.def, f.catalogs, QuerySpecSchema.parse(input), {
    maxRows: 100,
    rowFilter,
    columns,
  });
};
const outcome = async (input: QuerySpecInput, columns: ColumnAccess) => {
  const out = await compiled(input, columns);
  if ("refusal" in out) return out.refusal.code;
  if ("problems" in out) return out.problems[0]?.code;
  return "ok";
};
const run = async (
  input: QuerySpecInput,
  columns: ColumnAccess,
  rowFilter: RowFilter = UNRESTRICTED,
) => query(await model(), input, 100, rowFilter, columns);

describe("visible model", () => {
  test("no restriction returns the definition itself", () => {
    expect(visibleModel(def, ALL_COLUMNS).definition).toBe(def);
  });

  test("hides every field on the column and what depends on it", () => {
    const v = visibleModel(def, hide(["p", "pname"]));
    expect([...v.hidden].sort()).toEqual(["d:pname", "mc:cnt", "mc:up", "mc:up2"]);
    expect(v.definition.dimensions.some((d) => d.id === "d:pname")).toBe(false);
    expect(v.definition.calculations?.map((c) => c.id)).toEqual([
      "mc:net",
      "mc:row",
      "mc:avg",
      "mc:ok",
    ]);
    expect(v.definition.hierarchies).toEqual([
      { id: "h:3", label: "Three", levels: ["d:gname", "d:code"] },
    ]);
    expect(v.definition.joins).toEqual(def.joins);
  });

  test("measures, their aggregations, row() and semi-additive dates", () => {
    expect([...visibleModel(def, hide(["f2", "amt"])).hidden].sort()).toEqual([
      "m:amt",
      "mc:avg",
      "mc:net",
      "mc:row",
    ]);
    expect([...visibleModel(def, hide(["snap", "d"])).hidden].sort()).toEqual([
      "d:snapd",
      "m:lvl",
      "m:lvl2",
      "m:maxd",
    ]);
  });

  test("an invalid formula is covered, and one that can't be read counts as dependent", () => {
    const broken: ModelDefinition = {
      ...def,
      calculations: [
        calc("mc:bad", "dimension", "upper([d:pname]"),
        calc("mc:junk", "dimension", "[d:gname] § 'x"),
        calc("mc:via", "dimension", "upper([mc:junk])"),
        calc("mc:fine", "dimension", "upper([d:gname])"),
      ],
    };
    expect([...visibleModel(broken, hide(["p", "pname"])).hidden].sort()).toEqual([
      "d:pname",
      "mc:bad",
      "mc:junk",
      "mc:via",
    ]);
  });

  test("hidden wins over masked", () => {
    const v = visibleModel(def, { ...hide(["p", "pname"]), masked: [col("f2", "amt")] });
    expect(v.masked.has("m:amt")).toBe(true);
    expect(canonicalColumnAccess({ hidden: [col("p", "x")], masked: [col("p", "x")] })).toEqual({
      hidden: [col("p", "x")],
      masked: [],
    });
  });
});

describe("hidden fields look unknown", () => {
  const access = hide(["p", "pname"], ["f2", "amt"]);
  const gone: QuerySpecInput[] = [
    { dimensions: ["d:pname"] },
    { measures: ["m:amt"] },
    { measures: ["m:amt~max"] },
    { measures: ["d:pname~max"] },
    { measures: ["d:pname~count_distinct"] },
    { dimensions: ["mc:up2"] },
    { measures: ["mc:net"] },
    { measures: ["mc:up~max"] },
    { dimensions: ["d:gname"], filters: [{ field: "d:pname", op: "eq", values: ["A"] }] },
    { dimensions: ["d:gname"], filters: [{ field: "mc:up", op: "eq", values: ["A"] }] },
    { dimensions: ["d:gname"], partition: "d:pname" },
  ];
  for (const spec of gone)
    test(JSON.stringify(spec), async () => {
      expect(await outcome(spec, access)).toBe("unknown_field");
      expect(await outcome(spec, ALL_COLUMNS)).toBe("ok");
    });

  test("a hidden sort is like any field not in the query", async () => {
    const sort = (field: string): QuerySpecInput => ({
      dimensions: ["d:gname"],
      sort: [{ field, dir: "asc" }],
    });
    expect(await outcome(sort("d:pname"), access)).toBe("sort_field");
    expect(await outcome(sort("d:nope"), access)).toBe("sort_field");
  });

  test("a report calculation over one is invalid, as over an unknown field", async () => {
    const spec = (ref: string): QuerySpecInput => ({
      dimensions: ["rc:x"],
      calculations: [calc("rc:x", "dimension", `upper([${ref}])`)],
    });
    expect(await outcome(spec("d:pname"), access)).toBe("invalid_calculation");
    expect(await outcome(spec("d:nope"), access)).toBe("invalid_calculation");
  });

  test("joins on a hidden key and row rules on a hidden column still work", async () => {
    const keys = hide(["p", "p_id"], ["f1", "p_id"], ["p", "pname"]);
    const rule: RowFilter = {
      kind: "anyOf",
      rules: [
        [
          {
            dimension: "d:pname",
            table: { alias: "e", schema: "main", table: "p" },
            column: "pname",
            kind: "text",
            values: ["A"],
          },
        ],
      ],
      openTables: [],
    };
    const spec: QuerySpecInput = { dimensions: ["d:gname"], measures: ["m:qty"] };
    expect((await run(spec, keys)).rows).toEqual([
      ["G1", 12],
      [null, 24],
    ]);
    const limited = await run(spec, keys, rule);
    expect(limited.rows).toEqual([["G1", 5]]);
    expect(limited.compiled.params).toEqual(["A"]);
    expect(limited.compiled.shownParams).toEqual([MASK]);
    expect(limited.compiled.sql).toContain("pname");
    expect(limited.compiled.shownSql).not.toContain("pname");
    expect(limited.compiled.shownSql).not.toContain("$1");
    expect((await run(spec, ALL_COLUMNS, rule)).compiled.shownParams).toEqual(["A"]);
    // A value the caller sends isn't merged with the rule's, so it can't be used to guess it.
    const guess = await run(
      { ...spec, filters: [{ field: "d:gname", op: "ne", values: ["A"] }] },
      keys,
      rule,
    );
    expect(guess.compiled.shownParams).toEqual(["A", MASK]);
  });

  test("a folded query hides row rules on a hidden column in every pass it shows", async () => {
    const keys = hide(["p", "p_id"], ["f1", "p_id"], ["p", "pname"]);
    const rule: RowFilter = {
      kind: "anyOf",
      rules: [
        [
          {
            dimension: "d:pname",
            table: { alias: "e", schema: "main", table: "p" },
            column: "pname",
            kind: "text",
            values: ["A"],
          },
        ],
      ],
      openTables: [],
    };
    const spec: QuerySpecInput = {
      dimensions: ["d:gname"],
      measures: ["m:qty"],
      folds: [{ field: "d:gname", count: 1 }],
    };
    const limited = await run(spec, keys, rule);
    expect(limited.rows).toEqual([["G1", 5, null]]);
    const { sql, shownSql, shownParams } = limited.compiled;
    // The rule is in the unfolded and the folded passes, and shown in neither.
    expect(sql).toContain("p0 AS (");
    expect(sql).toContain("f0 AS (");
    expect(sql.split("pname").length - 1).toBeGreaterThanOrEqual(2);
    expect(shownSql).not.toContain("pname");
    expect(shownSql).not.toContain("$1");
    expect(shownSql.split("TRUE /* row security */").length - 1).toBe(
      sql.split("pname").length - 1,
    );
    expect(shownParams).toEqual([MASK]);
  });
});

describe("masked fields", () => {
  test("a masked dimension groups as one empty value and isn't read", async () => {
    const r = await run({ dimensions: ["d:pname"], measures: ["m:qty"] }, mask(["p", "pname"]));
    expect(r.rows).toEqual([[null, 36]]);
    expect(r.sql).not.toContain("pname");
    expect(r.compiled.columns.map((c) => c.masked)).toEqual([true, undefined]);
  });

  test("dimension-only queries", async () => {
    expect((await run({ dimensions: ["d:pname"] }, mask(["p", "pname"]))).rows).toEqual([[null]]);
    expect((await run({ dimensions: ["mc:up2"] }, mask(["p", "pname"]))).rows).toEqual([[null]]);
  });

  test("every aggregate of a masked column is empty, counts included", async () => {
    const r = await run(
      { measures: ["m:amt", "m:amt~count", "m:amt~min", "mc:row~sum", "mc:avg"] },
      mask(["f2", "amt"]),
    );
    expect(r.rows).toEqual([[null, null, null, null, null]]);
    expect(r.sql).not.toContain("amt");
    const d = await run(
      { measures: ["d:pname~count_distinct", "mc:cnt", "mc:up~max"] },
      mask(["p", "pname"]),
    );
    expect(d.rows).toEqual([[null, null, null]]);
    expect(d.sql).not.toContain("pname");
  });

  test("a calculation over a masked field is masked, not computed without it", async () => {
    const r = await run(
      { dimensions: ["d:gname"], measures: ["mc:net", "m:qty", "mc:ok"] },
      mask(["f2", "amt"]),
    );
    expect(r.rows.find((x) => x[0] === "G1")).toEqual(["G1", null, 12, 24]);
    expect(r.compiled.columns.map((c) => !!c.masked)).toEqual([false, true, false, false]);
    expect(r.sql).not.toContain("amt");
  });

  test("report calculations are masked too", async () => {
    const r = await run(
      {
        measures: ["rc:x", "rc:y"],
        calculations: [
          calc("rc:x", "measure", "if(is_null([m:amt]), 0, 1)"),
          calc("rc:y", "measure", "[rc:x] + 1"),
        ],
      },
      mask(["f2", "amt"]),
    );
    expect(r.rows).toEqual([[null, null]]);
    expect(r.compiled.columns.every((c) => c.masked)).toBe(true);
  });

  test("a latest-period measure over a masked date doesn't read it", async () => {
    const r = await run({ measures: ["m:lvl"] }, mask(["snap", "d"]));
    expect(r.rows).toEqual([[null]]);
    expect(r.sql).not.toContain('"d"');
  });

  test("several passes, partitions and sorting", async () => {
    const r = await run(
      {
        dimensions: ["d:pname"],
        measures: ["m:qty", "m:n"],
        sort: [{ field: "d:pname", dir: "desc" }],
      },
      mask(["p", "pname"]),
    );
    expect(r.rows).toEqual([[null, 36, 5005]]);
    const p = await run(
      { dimensions: ["d:gname"], measures: ["m:qty"], partition: "d:pname", limit: 5 },
      mask(["p", "pname"]),
    );
    expect(p.rows.every((x) => x[0] === null)).toBe(true);
  });

  const filters: [string, QuerySpecInput][] = [
    ["dimension", { dimensions: ["d:gname"], filters: [{ field: "d:pname", op: "is_null" }] }],
    ["calculation", { dimensions: ["d:gname"], filters: [{ field: "mc:up2", op: "not_null" }] }],
    ["measure", { measures: ["m:amt"], filters: [{ field: "m:amt", op: "gt", values: [1] }] }],
    [
      "aggregation",
      { measures: ["m:amt~max"], filters: [{ field: "m:amt~max", op: "gt", values: [1] }] },
    ],
    [
      "measure calculation",
      { measures: ["mc:net"], filters: [{ field: "mc:net", op: "gt", values: [1] }] },
    ],
    [
      "report calculation",
      {
        dimensions: ["d:gname"],
        filters: [{ field: "rc:x", op: "eq", values: [true] }],
        calculations: [calc("rc:x", "dimension", '[d:pname] = "A"')],
      },
    ],
  ];
  for (const [name, spec] of filters)
    test(`a filter on a masked ${name} is refused`, async () => {
      expect(await outcome(spec, mask(["p", "pname"], ["f2", "amt"]))).toBe("column_masked");
    });

  test("an invalid query is invalid first", async () => {
    expect(
      await outcome(
        { dimensions: ["d:nope"], filters: [{ field: "d:pname", op: "is_null" }] },
        mask(["p", "pname"]),
      ),
    ).toBe("unknown_field");
  });
});
