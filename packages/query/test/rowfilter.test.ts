import { describe, expect, test } from "bun:test";
import {
  ALL_COLUMNS,
  type FilterValue,
  type QuerySpecInput,
  QuerySpecSchema,
  type RowCondition,
  type RowFilter,
  UNRESTRICTED,
} from "@quackui/shared";
import { canonicalRowFilter, compile } from "../src/index.ts";
import { edgeDef, edgeModel } from "./edge.ts";
import { query, runSql } from "./fixtures.ts";

const ref = (table: string) => ({ alias: "e", schema: "main", table });
const key = (table: string) => `e.main.${table}`;
const cond = (dimension: string, values: FilterValue[]): RowCondition => {
  const d = edgeDef.dimensions.find((x) => x.id === dimension);
  if (!d) throw new Error(dimension);
  return { dimension, table: d.table, column: d.column, kind: d.kind, values };
};
const anyOf = (rules: RowCondition[][], openTables: string[] = []): RowFilter => ({
  kind: "anyOf",
  rules,
  openTables,
});
const NONE: RowFilter = { kind: "none" };

const compileWith = async (input: QuerySpecInput, rowFilter: RowFilter) => {
  const f = await edgeModel();
  return compile(f.def, f.catalogs, QuerySpecSchema.parse(input), {
    maxRows: 100,
    rowFilter,
    columns: ALL_COLUMNS,
  });
};
const refusal = async (input: QuerySpecInput, rowFilter: RowFilter) => {
  const out = await compileWith(input, rowFilter);
  return "refusal" in out ? out.refusal.code : "problems" in out ? "problems" : "ok";
};
const rows = async (input: QuerySpecInput, rowFilter: RowFilter) =>
  (await query(await edgeModel(), input, 10_000, rowFilter)).rows;

describe("canonical row filter", () => {
  test("orders and de-duplicates values, conditions and rules", () => {
    const a = canonicalRowFilter(
      anyOf(
        [
          [cond("d:pname", ["B", "A", "A"]), cond("d:gname", ["G1"])],
          [cond("d:cname", ["C11"])],
          [cond("d:gname", ["G1"]), cond("d:pname", ["A", "B"])],
        ],
        [key("p"), key("c"), key("p")],
      ),
    );
    const b = canonicalRowFilter(
      anyOf(
        [[cond("d:cname", ["C11"])], [cond("d:pname", ["A", "B"]), cond("d:gname", ["G1"])]],
        [key("c"), key("p")],
      ),
    );
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.kind === "anyOf" && a.rules.length).toBe(2);
    expect(a.kind === "anyOf" && a.openTables).toEqual([key("c"), key("p")]);
  });

  test("unrestricted and none each have one form", () => {
    expect(canonicalRowFilter(UNRESTRICTED)).toEqual({ kind: "unrestricted" });
    expect(canonicalRowFilter({ kind: "none" })).toEqual({ kind: "none" });
    expect(canonicalRowFilter(anyOf([]))).toEqual({ kind: "none" });
  });

  test("the binding is part of the form", () => {
    const a = canonicalRowFilter(anyOf([[cond("d:pname", ["A"])]]));
    const b = canonicalRowFilter(anyOf([[{ ...cond("d:pname", ["A"]), column: "code" }]]));
    expect(JSON.stringify(a)).not.toBe(JSON.stringify(b));
  });
});

describe("row filter in every pass", () => {
  test("a rule keeps only matching rows; unmatched and empty keys are excluded", async () => {
    expect(await rows({ measures: ["m:qty"] }, UNRESTRICTED)).toEqual([[36]]);
    expect(await rows({ measures: ["m:qty"] }, anyOf([[cond("d:pname", ["A"])]]))).toEqual([[5]]);
    expect(
      await rows(
        { dimensions: ["d:pname"], measures: ["m:qty"] },
        anyOf([[cond("d:pname", ["A", "B"])]]),
      ),
    ).toEqual([
      ["A", 5],
      ["B", 7],
    ]);
  });

  test("the union of rules counts each row once", async () => {
    // A (G1) and B (G1): A matches both rules but is counted once.
    const f = anyOf([[cond("d:pname", ["A"])], [cond("d:gname", ["G1"])]]);
    expect(await rows({ measures: ["m:qty"] }, f)).toEqual([[12]]);
  });

  test("conditions in one rule must all match", async () => {
    const f = anyOf([[cond("d:pname", ["A", "B"]), cond("d:cname", ["C12"])]]);
    expect(await rows({ measures: ["m:qty"] }, f)).toEqual([[7]]);
  });

  test("multi-fact queries filter each pass, through snowflake joins", async () => {
    const f = anyOf([[cond("d:gname", ["G1"])]]);
    expect(await rows({ dimensions: ["d:pname"], measures: ["m:qty", "m:amt"] }, f)).toEqual([
      ["A", 5, null],
      ["B", 7, 100],
    ]);
  });

  test("totals cover only permitted rows", async () => {
    const f = anyOf([[cond("d:gname", ["G2"])]]);
    expect(await rows({ measures: ["m:amt", "m:n"] }, f)).toEqual([[300, 5000]]);
  });

  test("the latest date is chosen among permitted rows", async () => {
    const f = anyOf([[cond("d:snapd", ["2024-01-07"])]]);
    expect(await rows({ measures: ["m:lvl"] }, f)).toEqual([[10]]);
    expect(await rows({ measures: ["m:lvl"] }, UNRESTRICTED)).toEqual([[32]]);
  });

  test("a filter in the spec can't widen the rule", async () => {
    const f = anyOf([[cond("d:pname", ["A"])]]);
    expect(
      await rows(
        {
          measures: ["m:qty"],
          dimensions: ["d:pname"],
          filters: [{ field: "d:pname", op: "eq", values: ["B"] }],
        },
        f,
      ),
    ).toEqual([]);
  });

  test("the SQL carries rule values only as parameters", async () => {
    const out = await compileWith({ measures: ["m:qty"] }, anyOf([[cond("d:pname", ["secret"])]]));
    if (!("compiled" in out)) throw new Error("expected SQL");
    expect(out.compiled.sql).not.toContain("secret");
    expect(out.compiled.params).toContain("secret");
  });
});

describe("no applicable rule", () => {
  test("measure-only and grand-total queries return zero rows", async () => {
    expect(await rows({ measures: ["m:qty"] }, NONE)).toEqual([]);
    expect(await rows({ measures: ["m:evcount", "m:qty"] }, NONE)).toEqual([]);
    expect(await rows({ dimensions: ["d:pname"], measures: ["m:qty"] }, NONE)).toEqual([]);
    expect(await rows({ dimensions: ["d:pname"] }, NONE)).toEqual([]);
    expect(await rows({ measures: ["m:lvl"] }, NONE)).toEqual([]);
  });

  test("an invalid spec is still invalid_query", async () => {
    expect(await refusal({ measures: ["m:nope"] }, NONE)).toBe("problems");
    // Fields no join connects are a spec problem even when the caller's rules no longer apply.
    const invalid = anyOf([[{ ...cond("d:pname", ["A"]), column: "code" }]]);
    expect(await refusal({ measures: ["m:evcount"], dimensions: ["d:pname"] }, invalid)).toBe(
      "problems",
    );
  });
});

describe("refusals", () => {
  test("a fact that can't reach a rule dimension refuses the whole query", async () => {
    const f = anyOf([[cond("d:pname", ["A"])]]);
    expect(await refusal({ measures: ["m:evcount"] }, f)).toBe("row_security_unreachable");
    expect(await refusal({ measures: ["m:qty", "m:evcount"] }, f)).toBe("row_security_unreachable");
    expect(await refusal({ measures: ["m:qty"] }, f)).toBe("ok");
  });

  test("one rule that can't be applied refuses rather than narrowing", async () => {
    const f = anyOf([[cond("d:pname", ["A"])], [cond("d:cname", ["C11"])]]);
    expect(await refusal({ measures: ["m:amt"] }, f)).toBe("row_security_unreachable");
    expect(await rows({ measures: ["m:qty"] }, f)).toEqual([[16]]);
  });

  test("rule dimensions resolve only from the model, with their recorded binding", async () => {
    const missing = anyOf([[{ ...cond("d:pname", ["A"]), dimension: "d:ghost" }]]);
    expect(await refusal({ measures: ["m:qty"] }, missing)).toBe("row_security_invalid");
    const rebound = anyOf([[{ ...cond("d:pname", ["A"]), column: "code" }]]);
    expect(await refusal({ measures: ["m:qty"] }, rebound)).toBe("row_security_invalid");
    const rekinded = anyOf([[{ ...cond("d:pname", ["A"]), kind: "number" as const }]]);
    expect(await refusal({ measures: ["m:qty"] }, rekinded)).toBe("row_security_invalid");
    // Values that don't fit the dimension's kind can't be applied either.
    const wrongValue = anyOf([[cond("d:pname", [1])]]);
    expect(await refusal({ measures: ["m:qty"] }, wrongValue)).toBe("row_security_invalid");
    // A spec field id can't stand in for a rule dimension.
    const derived = anyOf([[{ ...cond("d:pname", ["A"]), dimension: "m:qty" }]]);
    expect(await refusal({ measures: ["m:qty"] }, derived)).toBe("row_security_invalid");
  });

  test("the refusal message carries no rule values", async () => {
    const out = await compileWith({ measures: ["m:evcount"] }, anyOf([[cond("d:pname", ["Zed"])]]));
    expect("refusal" in out && out.refusal.message).not.toContain("Zed");
  });

  test("a derived distinct count uses a fact that reaches the rule table", async () => {
    // Customers (c) reach the product rule only through f1.
    const f = anyOf([[cond("d:pname", ["A"])]]);
    expect(await rows({ measures: ["d:cname~count_distinct"] }, f)).toEqual([[1]]);
    expect(await rows({ measures: ["d:cname~count_distinct"] }, UNRESTRICTED)).toEqual([[2]]);
  });
});

describe("dimension-only queries and open tables", () => {
  test("values come from rows connected to every rule dimension", async () => {
    expect(await rows({ dimensions: ["d:pname"] }, anyOf([[cond("d:gname", ["G1"])]]))).toEqual([
      ["A"],
      ["B"],
    ]);
    expect(await rows({ dimensions: ["d:cname"] }, anyOf([[cond("d:pname", ["B"])]]))).toEqual([
      ["C12"],
    ]);
  });

  test("an unconnected value list is refused unless every table it reads is open", async () => {
    const rule = [[cond("d:evkind", ["a"])]];
    expect(await refusal({ dimensions: ["d:pname"] }, anyOf(rule))).toBe(
      "row_security_unreachable",
    );
    const open = anyOf(rule, [key("p"), key("g")]);
    expect(await rows({ dimensions: ["d:pname"] }, open)).toEqual([["A"], ["B"], ["C"], ["D"]]);
    expect((await rows({ dimensions: ["d:pname", "d:gname"] }, open)).length).toBe(4);
    // Open marks don't apply to measures.
    expect(await refusal({ dimensions: ["d:pname"], measures: ["m:qty"] }, open)).toBe(
      "row_security_unreachable",
    );
    // Nor to users with no rule.
    expect(await rows({ dimensions: ["d:pname"] }, NONE)).toEqual([]);
  });

  test("open fields joined through a closed table return no unfiltered pairs", async () => {
    // Products and customers combine only through f1, which isn't open.
    const open = anyOf([[cond("d:evkind", ["a"])]], [key("p"), key("c"), key("f1")]);
    expect(await refusal({ dimensions: ["d:pname", "d:cname"] }, open)).toBe(
      "row_security_unreachable",
    );
    // Only dimension tables can be open; the closed intermediate counts even when listed.
    const viaGroup = anyOf([[cond("d:evkind", ["a"])]], [key("p")]);
    expect(await refusal({ dimensions: ["d:pname", "d:gname"] }, viaGroup)).toBe(
      "row_security_unreachable",
    );
  });

  test("the unfiltered answer matches the table's own values", async () => {
    const f = await edgeModel();
    const direct = await runSql(f, "SELECT DISTINCT pname FROM e.main.p ORDER BY 1");
    const open = anyOf([[cond("d:evkind", ["a"])]], [key("p")]);
    expect(await rows({ dimensions: ["d:pname"] }, open)).toEqual(direct);
    expect(ref("p").table).toBe("p");
  });
});
