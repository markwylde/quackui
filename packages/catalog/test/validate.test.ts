import { expect, test } from "bun:test";
import type { Catalog, Dimension, ModelDefinition } from "@quackui/shared";
import { type SourceCatalogs, validate } from "../src/validate.ts";

const col = (name: string, type = "INTEGER") => ({
  name,
  type,
  nullable: true,
  comment: null,
  supported: true,
});
const catalog: Catalog = {
  tables: [
    {
      schema: "main",
      name: "f",
      comment: null,
      rowCount: 10,
      columns: [
        col("id"),
        col("d_id"),
        col("e_a"),
        col("e_b"),
        col("amount", "DOUBLE"),
        col("note", "VARCHAR"),
        col("day", "DATE"),
      ],
      primaryKey: ["id"],
      uniqueKeys: [],
      foreignKeys: [],
    },
    {
      schema: "main",
      name: "d",
      comment: null,
      rowCount: 3,
      columns: [col("d_id"), col("name", "VARCHAR"), col("g_id"), col("day", "DATE")],
      primaryKey: ["d_id"],
      uniqueKeys: [],
      foreignKeys: [],
    },
    {
      schema: "main",
      name: "e",
      comment: null,
      rowCount: 3,
      columns: [col("a"), col("b"), col("label", "VARCHAR")],
      primaryKey: ["a", "b"],
      uniqueKeys: [],
      foreignKeys: [],
    },
    {
      schema: "main",
      name: "g",
      comment: null,
      rowCount: 3,
      columns: [col("g_id"), col("d_id"), col("name", "VARCHAR")],
      primaryKey: ["g_id"],
      uniqueKeys: [],
      foreignKeys: [],
    },
  ],
};
const sources: SourceCatalogs = { s: { catalog, stats: null } };
const ref = (table: string) => ({ alias: "s", schema: "main", table });

function base(): ModelDefinition {
  return {
    tables: [
      { id: "t:f", ref: ref("f"), role: "fact", label: "F" },
      { id: "t:d", ref: ref("d"), role: "dimension", label: "D" },
      { id: "t:e", ref: ref("e"), role: "dimension", label: "E" },
      { id: "t:g", ref: ref("g"), role: "dimension", label: "G" },
    ],
    dimensions: [
      { id: "d:name", label: "Name", table: ref("d"), column: "name", kind: "text" },
      { id: "d:day", label: "Day", table: ref("d"), column: "day", kind: "date" },
      { id: "d:gname", label: "Group", table: ref("g"), column: "name", kind: "text" },
    ],
    measures: [
      {
        id: "m:amount",
        label: "Amount",
        table: ref("f"),
        column: "amount",
        aggregation: "sum",
        additivity: { kind: "additive" },
      },
    ],
    joins: [
      {
        id: "j:fd",
        from: { table: ref("f"), columns: ["d_id"] },
        to: { table: ref("d"), columns: ["d_id"] },
      },
      // Composite key join.
      {
        id: "j:fe",
        from: { table: ref("f"), columns: ["e_a", "e_b"] },
        to: { table: ref("e"), columns: ["a", "b"] },
      },
      {
        id: "j:dg",
        from: { table: ref("d"), columns: ["g_id"] },
        to: { table: ref("g"), columns: ["g_id"] },
      },
    ],
    hierarchies: [{ id: "h:1", label: "Groups", levels: ["d:gname", "d:name"] }],
  };
}

const at = <X>(xs: X[], i: number): X => {
  const x = xs[i];
  if (x === undefined) throw new Error(`no item ${i}`);
  return x;
};
const dim = (d: ModelDefinition, i: number) => at(d.dimensions, i);
const table = (d: ModelDefinition, i: number) => at(d.tables, i);
const join = (d: ModelDefinition, i: number) => at(d.joins, i);
const measure = (d: ModelDefinition) => at(d.measures, 0);
const hier = (d: ModelDefinition) => at(d.hierarchies, 0);

const codes = (def: ModelDefinition) =>
  validate(def, sources).map((p) => `${p.code}@${p.itemId ?? ""}`);

test("a valid model, including a composite-key join and a snowflake hierarchy, has no problems", () => {
  expect(codes(base())).toEqual([]);
});

test("each problem kind is reported against its item", () => {
  type Mutate = (d: ModelDefinition) => void;
  const push =
    (id: string, from: string, fromCols: string[], to: string, toCols: string[]): Mutate =>
    (d) => {
      d.joins.push({
        id,
        from: { table: ref(from), columns: fromCols },
        to: { table: ref(to), columns: toCols },
      });
    };
  const cases: [string, Mutate][] = [
    [
      "duplicate_id@d:name",
      (d) => {
        d.dimensions.push({ ...(d.dimensions[0] as Dimension) });
      },
    ],
    [
      "duplicate_table@t:dup",
      (d) => {
        d.tables.push({ id: "t:dup", ref: ref("f"), role: "fact", label: "F2" });
      },
    ],
    [
      "missing_source@t:x",
      (d) => {
        d.tables.push({
          id: "t:x",
          ref: { alias: "nope", schema: "main", table: "f" },
          role: "fact",
          label: "X",
        });
      },
    ],
    [
      "missing_table@t:x",
      (d) => {
        d.tables.push({ id: "t:x", ref: ref("gone"), role: "fact", label: "X" });
      },
    ],
    [
      "missing_column@d:name",
      (d) => {
        dim(d, 0).column = "nope";
      },
    ],
    [
      "kind_mismatch@d:day",
      (d) => {
        dim(d, 1).kind = "number";
      },
    ],
    [
      "non_numeric_aggregation@m:amount",
      (d) => {
        measure(d).column = "note";
      },
    ],
    [
      "ignored_table@d:gname",
      (d) => {
        table(d, 3).role = "ignored";
      },
    ],
    [
      "join_target_not_dimension@j:fd",
      (d) => {
        table(d, 1).role = "fact";
      },
    ],
    [
      "join_target_not_unique@j:fd",
      (d) => {
        join(d, 0).to.columns = ["g_id"];
      },
    ],
    [
      "join_type@j:fd",
      (d) => {
        join(d, 0).from.columns = ["note"];
      },
    ],
    [
      "join_columns@j:fe",
      (d) => {
        join(d, 1).to.columns = ["a"];
      },
    ],
    ["join_cycle@j:gd", push("j:gd", "g", ["d_id"], "d", ["d_id"])],
    ["ambiguous_path@j:fg", push("j:fg", "f", ["d_id"], "g", ["g_id"])],
    [
      "invalid_semi_additive@m:amount",
      (d) => {
        measure(d).additivity = { kind: "semi_additive", over: "d:name" };
      },
    ],
    [
      "missing_level@h:1",
      (d) => {
        hier(d).levels = ["d:gname", "d:nope"];
      },
    ],
    [
      "hierarchy_order@h:1",
      (d) => {
        hier(d).levels = ["d:name", "d:gname"];
      },
    ],
    [
      "no_measures@",
      (d) => {
        d.measures = [];
      },
    ],
    [
      "unreviewed@m:amount",
      (d) => {
        measure(d).inference = { confidence: "unsure", reason: "x", reviewed: false };
      },
    ],
  ];
  for (const [expected, mutate] of cases) {
    const def = structuredClone(base());
    mutate(def);
    expect({ expected, got: codes(def) }).toEqual({
      expected,
      got: expect.arrayContaining([expected]),
    });
  }
});

test("semi-additive over a reachable date dimension is accepted", () => {
  const def = base();
  measure(def).additivity = { kind: "semi_additive", over: "d:day" };
  expect(codes(def)).toEqual([]);
});

test("the validate entry point has no DuckDB or Node imports", async () => {
  const out = await Bun.build({
    entrypoints: [`${import.meta.dir}/../src/validate.ts`, `${import.meta.dir}/../src/infer.ts`],
    target: "browser",
  });
  expect(out.success).toBe(true);
  const text = (await Promise.all(out.outputs.map((o) => o.text()))).join("\n");
  expect(text).not.toContain("@duckdb");
  expect(text).not.toMatch(/from\s*["']node:/);
});

test("a dimension's default format must fit its kind; a measure's may be any", () => {
  const def = base();
  dim(def, 1).format = { kind: "date", unit: "month" };
  measure(def).format = { kind: "currency", currency: "GBP", decimals: 2 };
  expect(codes(def)).toEqual([]);
  dim(def, 0).format = { kind: "currency", currency: "USD", decimals: 2 };
  dim(def, 1).format = { kind: "compact", decimals: 1 };
  const problems = validate(def, sources).filter((p) => p.code === "format_mismatch");
  expect(problems.map((p) => p.itemId)).toEqual(["d:name", "d:day"]);
  expect(problems[0]?.message).toContain("Name");
});
