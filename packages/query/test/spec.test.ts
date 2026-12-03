import { expect, test } from "bun:test";
import { ALL_COLUMNS, type QuerySpecInput, QuerySpecSchema, UNRESTRICTED } from "@quackui/shared";
import { compile, normalise } from "../src/index.ts";
import { edgeModel } from "./edge.ts";

const problems = async (input: QuerySpecInput) => {
  const f = await edgeModel();
  const out = compile(f.def, f.catalogs, QuerySpecSchema.parse(input), {
    maxRows: 100,
    rowFilter: UNRESTRICTED,
    columns: ALL_COLUMNS,
  });
  return "problems" in out ? out.problems.map((p) => `${p.code}@${p.itemId ?? ""}`) : [];
};

test("each problem kind names its item", async () => {
  expect(await problems({})).toEqual(["empty_query@"]);
  expect(await problems({ measures: ["m:nope"] })).toEqual(["unknown_field@m:nope"]);
  expect(await problems({ dimensions: ["d:pname", "d:pname"] })).toEqual([
    "duplicate_field@d:pname",
  ]);
  expect(
    await problems({
      dimensions: ["d:pname"],
      filters: [{ field: "d:pname", op: "between", values: ["a"] }],
    }),
  ).toEqual(["filter_values@d:pname"]);
  expect(
    await problems({
      dimensions: ["d:pname"],
      filters: [{ field: "d:pname", op: "is_null", values: ["a"] }],
    }),
  ).toEqual(["filter_values@d:pname"]);
  expect(
    await problems({
      measures: ["m:qty"],
      filters: [{ field: "m:qty", op: "contains", values: ["1"] }],
    }),
  ).toEqual(["filter_op@m:qty"]);
  expect(
    await problems({
      measures: ["m:qty"],
      filters: [{ field: "d:snapd", op: "eq", values: ["2024-02-30"] }],
    }),
  ).toEqual(["filter_value@d:snapd"]);
  expect(
    await problems({ measures: ["m:qty"], filters: [{ field: "m:amt", op: "gt", values: [1] }] }),
  ).toEqual(["filter_field@m:amt"]);
  expect(await problems({ measures: ["m:qty"], sort: [{ field: "d:pname", dir: "asc" }] })).toEqual(
    ["sort_field@d:pname"],
  );
  expect(await problems({ dimensions: ["d:evkind"], measures: ["m:qty"] })).toEqual([
    "incompatible@d:evkind",
  ]);
  expect(
    await problems({ dimensions: ["d:evkind"], measures: ["d:pname~count_distinct"] }),
  ).toEqual(["incompatible@d:evkind"]);
  expect(await problems({ dimensions: ["d:evkind", "d:pname"] })).toEqual(["incompatible@d:pname"]);
  // The hidden `over` dimension must be reachable too: here it is (snap → itself).
  expect(await problems({ dimensions: ["d:pname"], measures: ["m:lvl"] })).toEqual([]);
});

test("normalisation makes equivalent specs identical", () => {
  const a = QuerySpecSchema.parse({
    measures: ["m:qty"],
    filters: [
      { field: "d:pname", op: "in", values: ["B", "A", "B"] },
      { field: "d:gname", op: "eq", values: ["G1"] },
    ],
  });
  const b = QuerySpecSchema.parse({
    measures: ["m:qty"],
    filters: [
      { field: "d:gname", op: "eq", values: ["G1"] },
      { field: "d:pname", op: "in", values: ["A", "B"] },
    ],
  });
  expect(normalise(a, 100)).toEqual(normalise(b, 100));
  expect(normalise(a, 100).limit).toBe(100);
  expect(normalise({ ...a, limit: 5000 }, 100).limit).toBe(100);
});

test("labels never reach SQL and values are parameters", async () => {
  const f = await edgeModel();
  const def = structuredClone(f.def);
  for (const d of def.dimensions) d.label = "LABEL'); DROP";
  const out = compile(
    def,
    f.catalogs,
    QuerySpecSchema.parse({
      dimensions: ["d:pname"],
      measures: ["m:qty"],
      filters: [{ field: "d:pname", op: "eq", values: ["secret-value"] }],
    }),
    { maxRows: 10, rowFilter: UNRESTRICTED, columns: ALL_COLUMNS },
  );
  if (!("compiled" in out)) throw new Error("unexpected problems");
  expect(out.compiled.sql).not.toContain("LABEL");
  expect(out.compiled.sql).not.toContain("secret-value");
  expect(out.compiled.params).toEqual(["secret-value"]);
  expect(out.compiled.columns.map((c) => [c.id, c.role, c.kind])).toEqual([
    ["d:pname", "dimension", "text"],
    ["m:qty", "measure", "number"],
  ]);
});

test("pass keys can't collide through delimiter characters", async () => {
  const f = await edgeModel();
  const def = structuredClone(f.def);
  // A plain measure on table "f1|x" and a latest-period measure on f1 over a dimension "x|".
  const catalogs = structuredClone(f.catalogs);
  const e = catalogs.e;
  if (!e) throw new Error("no catalog");
  const f1 = e.catalog.tables.find((t) => t.name === "f1");
  if (!f1) throw new Error("no f1");
  e.catalog.tables.push({ ...structuredClone(f1), name: "f1|x" });
  def.tables.push({
    id: "t:f1|x",
    ref: { alias: "e", schema: "main", table: "f1|x" },
    role: "fact",
    label: "f1|x",
  });
  def.measures.push({
    id: "m:qtyx",
    label: "qtyx",
    table: { alias: "e", schema: "main", table: "f1|x" },
    column: "qty",
    aggregation: "sum",
    additivity: { kind: "additive" },
  });
  def.dimensions.push({
    id: "x|",
    label: "x|",
    table: { alias: "e", schema: "main", table: "snap" },
    column: "d",
    kind: "date",
  });
  def.measures.push({
    id: "m:lvlx",
    label: "lvlx",
    table: { alias: "e", schema: "main", table: "snap" },
    column: "lvl",
    aggregation: "sum",
    additivity: { kind: "semi_additive", over: "x|" },
  });
  const out = compile(def, catalogs, QuerySpecSchema.parse({ measures: ["m:qtyx", "m:lvlx"] }), {
    maxRows: 10,
    rowFilter: UNRESTRICTED,
    columns: ALL_COLUMNS,
  });
  if (!("compiled" in out)) throw new Error(JSON.stringify(out));
  expect(out.compiled.sql).not.toContain("undefined");
  expect(out.compiled.sql.match(/\bp\d AS \(/g)).toHaveLength(2);
});

test("result columns carry the model default formats they inherit", async () => {
  const f = await edgeModel();
  const def = structuredClone(f.def);
  const currency = { kind: "currency", currency: "GBP", decimals: 2 } as const;
  const month = { kind: "date", unit: "month" } as const;
  for (const m of def.measures) if (m.id === "m:qty") m.format = currency;
  for (const d of def.dimensions) if (d.id === "d:snapd") d.format = month;
  const columns = (input: QuerySpecInput) => {
    const out = compile(def, f.catalogs, QuerySpecSchema.parse(input), {
      maxRows: 10,
      rowFilter: UNRESTRICTED,
      columns: ALL_COLUMNS,
    });
    if (!("compiled" in out)) throw new Error(JSON.stringify(out));
    return Object.fromEntries(out.compiled.columns.map((c) => [c.id, c.format]));
  };
  expect(
    columns({ measures: ["m:qty", "m:qty~avg", "m:qty~count", "m:qty~count_distinct"] }),
  ).toEqual({
    "m:qty": currency,
    "m:qty~avg": currency,
    "m:qty~count": undefined,
    "m:qty~count_distinct": undefined,
  });
  expect(columns({ dimensions: ["d:snapd"] })).toEqual({ "d:snapd": month });
  expect(columns({ measures: ["d:snapd~max", "d:snapd~count"] })).toEqual({
    "d:snapd~max": month,
    "d:snapd~count": undefined,
  });
  expect(
    columns({
      measures: ["rc:twice"],
      calculations: [{ id: "rc:twice", role: "measure", formula: "[m:qty] * 2", label: "Twice" }],
    }),
  ).toEqual({ "rc:twice": undefined });
});
