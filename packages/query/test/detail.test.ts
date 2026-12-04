import { describe, expect, test } from "bun:test";
import {
  ALL_COLUMNS,
  type QuerySpecInput,
  QuerySpecSchema,
  type RowCondition,
  type RowFilter,
  UNRESTRICTED,
} from "@quackui/shared";
import { compile } from "../src/index.ts";
import { type Fixture, query, runSql, sampleModel } from "./fixtures.ts";

const D = (t: string, c: string) => `d:retail.main.${t}.${c}`;
const M = (t: string, c: string, a: string) => `m:retail.main.${t}.${c}.${a}`;
const category = D("dim_product", "category");
const store = D("dim_store", "store_name");
const order = D("sales", "order_id");
const salesQty = M("sales", "quantity", "sum");
const returnQty = M("returns", "return_quantity", "sum");
const onHand = M("inventory_snapshots", "on_hand_qty", "sum");

const compileWith = async (
  input: QuerySpecInput,
  rowFilter: RowFilter = UNRESTRICTED,
  columns = ALL_COLUMNS,
) => {
  const f = await sampleModel();
  return compile(f.def, f.catalogs, QuerySpecSchema.parse(input), {
    maxRows: 10_000,
    rowFilter,
    columns,
  });
};
const problems = async (input: QuerySpecInput) => {
  const out = await compileWith(input);
  return "problems" in out ? out.problems.map((p) => [p.code, p.itemId]) : [];
};
const ruleOn = (f: Fixture, dimension: string, values: string[]): RowFilter => {
  const d = f.def.dimensions.find((x) => x.id === dimension);
  if (!d) throw new Error(dimension);
  const cond: RowCondition = {
    dimension,
    table: d.table,
    column: d.column,
    kind: d.kind,
    values,
  };
  return { kind: "anyOf", rules: [[cond]], openTables: [] };
};

describe("detail queries", () => {
  test("list one row per fact row, summing to the aggregate", async () => {
    const f = await sampleModel();
    const [first] = await runSql(f, "SELECT min(category) FROM retail.main.dim_product");
    const name = String(first?.[0]);
    const filters = [{ field: category, op: "eq" as const, values: [name] }];
    const [bikes] = (await query(f, { dimensions: [category], measures: [salesQty], filters }))
      .rows;
    const detail = await query(f, {
      dimensions: [order, category],
      measures: [salesQty],
      filters,
      detail: { measure: salesQty },
    });
    const [count] = await runSql(
      f,
      `SELECT count(*) FROM retail.main.sales s LEFT JOIN retail.main.dim_product p USING (product_id) WHERE p.category = $1`,
      [name],
    );
    expect(detail.rows.length).toBe(Number(count?.[0]));
    expect(detail.rows.every((r) => r[1] === name)).toBe(true);
    const sum = detail.rows.reduce((a, r) => a + Number(r[2] ?? 0), 0);
    expect(sum).toBe(Number(bikes?.[1]));
    expect(detail.sql).not.toContain("GROUP BY");
    expect(detail.compiled.columns.map((c) => [c.role, c.kind])).toEqual([
      ["dimension", "number"],
      ["dimension", "text"],
      ["measure", "number"],
    ]);
  });

  test("are cut by the limit, in a stable order of every column", async () => {
    const f = await sampleModel();
    const spec = {
      dimensions: [category],
      measures: [salesQty],
      limit: 5,
      detail: { measure: salesQty },
    };
    const a = await query(f, spec);
    const b = await query(f, spec);
    expect(a.rows.length).toBe(5);
    expect(a.truncated).toBe(true);
    expect(a.rows).toEqual(b.rows);
    expect(a.sql).toMatch(/ORDER BY c0 ASC NULLS LAST, c1 ASC NULLS LAST/);
  });

  test("rows of a returns anchor come from returns", async () => {
    const f = await sampleModel();
    const r = await query(f, {
      dimensions: [category],
      measures: [returnQty],
      detail: { measure: returnQty },
    });
    const [count] = await runSql(f, "SELECT count(*) FROM retail.main.returns");
    expect(r.rows.length).toBe(Number(count?.[0]));
  });

  test("a semi-additive anchor lists only the latest snapshot rows", async () => {
    const f = await sampleModel();
    const s = "Store 1";
    const [stores] = await runSql(f, "SELECT min(store_name) FROM retail.main.dim_store");
    const name = String(stores?.[0] ?? s);
    const filters = [{ field: store, op: "eq" as const, values: [name] }];
    const [agg] = (await query(f, { dimensions: [store], measures: [onHand], filters })).rows;
    const detail = await query(f, {
      dimensions: [store],
      measures: [onHand],
      filters,
      detail: { measure: onHand },
    });
    expect(detail.rows.length).toBeGreaterThan(0);
    const sum = detail.rows.reduce((a, r) => a + Number(r[1] ?? 0), 0);
    expect(sum).toBe(Number(agg?.[1]));
    expect(detail.sql).toContain("max(o) OVER ()");
  });

  test("a semi-additive anchor whose date it can't reach is refused, not widened", async () => {
    const f = await sampleModel();
    const promo = D("dim_promotion", "promotion_type");
    const def = {
      ...f.def,
      measures: f.def.measures.map((m) =>
        m.id === onHand ? { ...m, additivity: { kind: "semi_additive" as const, over: promo } } : m,
      ),
    };
    const out = compile(
      def,
      f.catalogs,
      QuerySpecSchema.parse({
        dimensions: [store],
        measures: [onHand],
        detail: { measure: onHand },
      }),
      { maxRows: 10_000, rowFilter: UNRESTRICTED, columns: ALL_COLUMNS },
    );
    expect("problems" in out && out.problems.map((p) => [p.code, p.itemId])).toEqual([
      ["incompatible", onHand],
    ]);
  });

  test("refuse fields without a row value or out of reach", async () => {
    const f = await sampleModel();
    const count = f.def.measures.find((m) => m.column === null && m.table.table === "sales")
      ?.id as string;
    expect(count).toBeDefined();
    const base = { dimensions: [category], detail: { measure: salesQty } };
    expect(await problems({ ...base, measures: [count] })).toEqual([["not_in_detail", count]]);
    expect(await problems({ ...base, measures: [`${salesQty}~max`] })).toEqual([
      ["not_in_detail", `${salesQty}~max`],
    ]);
    expect(
      await problems({
        ...base,
        measures: [salesQty],
        filters: [{ field: salesQty, op: "gt", values: [1] }],
      }),
    ).toEqual([["not_in_detail", salesQty]]);
    expect(await problems({ ...base, detail: { measure: `${salesQty}~max` } })).toEqual([
      ["invalid_detail", `${salesQty}~max`],
    ]);
    expect(await problems({ ...base, partition: store })).toEqual([["not_in_detail", store]]);
    // The sales order isn't reachable from returns rows.
    expect(
      await problems({ dimensions: [order], measures: [], detail: { measure: returnQty } }),
    ).toEqual([["incompatible", order]]);
  });

  test("refuse a calculation over totals", async () => {
    const out = await compileWith({
      dimensions: [category],
      measures: ["rc:avg"],
      calculations: [{ id: "rc:avg", label: "Avg", formula: `[${salesQty}] / 2`, role: "measure" }],
      detail: { measure: salesQty },
    } as QuerySpecInput);
    expect("problems" in out && out.problems.map((p) => p.code)).toContain("not_in_detail");
  });

  test("apply the caller's row filter", async () => {
    const f = await sampleModel();
    const [first] = await runSql(f, "SELECT min(category) FROM retail.main.dim_product");
    const allowed = String(first?.[0]);
    const r = await query(
      f,
      { dimensions: [category], measures: [salesQty], detail: { measure: salesQty } },
      10_000,
      ruleOn(f, category, [allowed]),
    );
    expect(r.rows.length).toBeGreaterThan(0);
    expect(r.rows.every((row) => row[0] === allowed)).toBe(true);
  });

  test("are refused when the rule is out of the anchor's reach", async () => {
    const f = await sampleModel();
    // Promotions are reached from sales; inventory snapshots can't reach them.
    const out = await compileWith(
      { dimensions: [store], measures: [onHand], detail: { measure: onHand } },
      ruleOn(f, D("dim_promotion", "promotion_type"), ["x"]),
    );
    expect("refusal" in out && out.refusal.code).toBe("row_security_unreachable");
  });

  test("mask masked columns without reading them", async () => {
    const f = await sampleModel();
    const d = f.def.dimensions.find((x) => x.id === category);
    if (!d) throw new Error("category");
    const out = await compileWith(
      { dimensions: [category], measures: [salesQty], detail: { measure: salesQty } },
      UNRESTRICTED,
      { hidden: [], masked: [{ ...d.table, column: d.column }] },
    );
    if (!("compiled" in out)) throw new Error(JSON.stringify(out));
    expect(out.compiled.columns[0]?.masked).toBe(true);
    expect(out.compiled.sql).not.toContain('"category"');
  });

  test("a spec without detail compiles as before", async () => {
    const a = await compileWith({ dimensions: [category], measures: [salesQty] });
    if (!("compiled" in a)) throw new Error("compile");
    expect(a.compiled.sql).toContain("GROUP BY");
  });
});
