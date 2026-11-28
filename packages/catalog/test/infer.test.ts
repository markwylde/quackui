import { describe, expect, test } from "bun:test";
import type { ModelDefinition } from "@quackui/shared";
import { infer, type SourceCatalogs, validate } from "../src/index.ts";
import { smallSamples } from "./fixtures.ts";

const T = (t: string, alias = "retail") => `t:${alias}.main.${t}`;
const D = (t: string, c: string, alias = "retail") => `d:${alias}.main.${t}.${c}`;

async function retailDraft() {
  const { retail } = await smallSamples();
  const sources: SourceCatalogs = { retail };
  return { def: infer(sources), sources };
}

function byId<X extends { id: string }>(items: X[], id: string): X {
  const it = items.find((i) => i.id === id);
  if (!it) throw new Error(`missing ${id}; have ${items.map((i) => i.id).join(", ")}`);
  return it;
}

function reviewAll(def: ModelDefinition): ModelDefinition {
  const mark = <X extends { inference?: { reviewed: boolean } }>(xs: X[]) =>
    xs.map((x) => (x.inference ? { ...x, inference: { ...x.inference, reviewed: true } } : x));
  return {
    tables: mark(def.tables),
    dimensions: mark(def.dimensions),
    measures: mark(def.measures),
    joins: mark(def.joins),
    hierarchies: mark(def.hierarchies),
  };
}

describe("retail draft", () => {
  test("facts and dimensions are sure", async () => {
    const { def } = await retailDraft();
    for (const f of ["sales", "returns", "inventory_snapshots"]) {
      expect(byId(def.tables, T(f)).role).toBe("fact");
      expect(byId(def.tables, T(f)).inference?.confidence).toBe("sure");
    }
    for (const d of ["dim_customer", "dim_date", "dim_product", "dim_promotion", "dim_store"]) {
      expect(byId(def.tables, T(d)).role).toBe("dimension");
      expect(byId(def.tables, T(d)).inference?.confidence).toBe("sure");
    }
  });

  test("declared foreign keys to dimensions are sure joins; fact-to-fact links are not joins", async () => {
    const { def } = await retailDraft();
    const sales = def.joins.filter((j) => j.from.table.table === "sales");
    expect(sales.map((j) => j.to.table.table).sort()).toEqual([
      "dim_customer",
      "dim_date",
      "dim_product",
      "dim_promotion",
      "dim_store",
    ]);
    expect(def.joins.every((j) => j.inference?.confidence === "sure")).toBe(true);
    expect(def.joins.some((j) => j.to.table.table === "sales")).toBe(false);
    const link = byId(def.dimensions, D("returns", "sales_line_id"));
    expect(link.inference?.reason).toContain("links to fact");
  });

  test("edge cases: years and codes are dimensions, prices are averaged, snapshots are semi-additive", async () => {
    const { def } = await retailDraft();
    for (const [t, c] of [
      ["dim_date", "year"],
      ["dim_store", "opened_year"],
      ["dim_customer", "birth_year"],
      ["dim_customer", "postal_code"],
    ] as const) {
      byId(def.dimensions, D(t, c));
      expect(def.measures.some((m) => m.table.table === t && m.column === c)).toBe(false);
    }
    for (const id of [
      "m:retail.main.sales.unit_price.avg",
      "m:retail.main.dim_product.list_price.avg",
    ]) {
      const m = byId(def.measures, id);
      expect(m.additivity).toEqual({ kind: "non_additive" });
      expect(m.inference?.confidence).toBe("unsure");
    }
    const onHand = byId(def.measures, "m:retail.main.inventory_snapshots.on_hand_qty.sum");
    expect(onHand.additivity).toEqual({ kind: "semi_additive", over: D("dim_date", "full_date") });
    expect(onHand.inference?.confidence).toBe("unsure");
    const count = byId(def.measures, "m:retail.main.inventory_snapshots.*.count");
    expect(count.additivity).toEqual({ kind: "additive" });
    expect(count.inference?.confidence).toBe("sure");
    expect(byId(def.measures, "m:retail.main.sales.net_amount.sum").inference?.confidence).toBe(
      "sure",
    );
  });

  test("distinct-count measures are proposed for substantial non-calendar dimension joins", async () => {
    const { def } = await retailDraft();
    const salesCust = byId(def.measures, "m:retail.main.sales.customer_id.count_distinct");
    expect(salesCust).toMatchObject({
      label: "Distinct customer (Sales)",
      column: "customer_id",
      aggregation: "count_distinct",
      additivity: { kind: "non_additive" },
      folder: "Sales",
      inference: { confidence: "sure" },
    });
    expect(byId(def.measures, "m:retail.main.returns.customer_id.count_distinct").label).toBe(
      "Distinct customer (Returns)",
    );
    expect(byId(def.measures, "m:retail.main.sales.product_id.count_distinct").label).toBe(
      "Distinct product (Sales)",
    );
    expect(byId(def.measures, "m:retail.main.returns.product_id.count_distinct").label).toBe(
      "Distinct product (Returns)",
    );
    expect(
      byId(def.measures, "m:retail.main.inventory_snapshots.product_id.count_distinct").label,
    ).toBe("Distinct product (Inventory snapshots)");
    // Calendar and small lookup tables (store, promotion) are skipped.
    expect(
      def.measures.some(
        (m) =>
          m.aggregation === "count_distinct" &&
          ["date_key", "store_id", "promotion_id"].includes(m.column ?? ""),
      ),
    ).toBe(false);
  });

  test("hierarchies: qualified calendar, product and store", async () => {
    const { def } = await retailDraft();
    const cal = byId(def.hierarchies, "h:retail.main.dim_date.calendar");
    expect(cal.levels).toEqual(
      ["year", "quarter", "month", "full_date"].map((c) => D("dim_date", c)),
    );
    expect(cal.qualified).toBe(true);
    expect(byId(def.hierarchies, "h:retail.main.dim_product.product").levels).toEqual(
      ["category", "subcategory", "product_name"].map((c) => D("dim_product", c)),
    );
    expect(byId(def.hierarchies, "h:retail.main.dim_store.geography").levels).toEqual(
      ["country", "region", "city", "store_name"].map((c) => D("dim_store", c)),
    );
  });

  test("a reviewed draft validates clean; an unreviewed one lists what to review", async () => {
    const { def, sources } = await retailDraft();
    expect(validate(def, sources).every((p) => p.code === "unreviewed")).toBe(true);
    expect(validate(def, sources).length).toBeGreaterThan(0);
    expect(validate(reviewAll(def), sources)).toEqual([]);
  });

  test("drafts are deterministic", async () => {
    const { def, sources } = await retailDraft();
    expect(JSON.stringify(infer(sources))).toBe(JSON.stringify(def));
  });
});

describe("retail + web analytics", () => {
  test("cross-source joins are matched by name and unsure; facts are not joined", async () => {
    const { retail, web } = await smallSamples();
    const sources: SourceCatalogs = { retail, web_analytics: web };
    const def = infer(sources);
    const joinsOf = (t: string) =>
      def.joins
        .filter((j) => j.from.table.table === t)
        .map((j) => `${j.from.columns[0]}>${j.to.table.alias}.${j.to.table.table}`)
        .sort();
    expect(joinsOf("sessions")).toEqual([
      "customer_id>retail.dim_customer",
      "date_key>retail.dim_date",
    ]);
    expect(joinsOf("page_events")).toEqual(["product_id>retail.dim_product"]);
    for (const j of def.joins.filter((j) => j.from.table.alias === "web_analytics"))
      expect(j.inference?.confidence).toBe("unsure");
    expect(byId(def.tables, T("sessions", "web_analytics")).role).toBe("fact");
    expect(byId(def.tables, T("page_events", "web_analytics")).role).toBe("fact");
    byId(def.dimensions, D("page_events", "session_id", "web_analytics"));
    expect(validate(reviewAll(def), sources)).toEqual([]);
  });

  test("an ambiguous cross-source target picks the first alias and says so", async () => {
    const { retail, web } = await smallSamples();
    const def = infer({ a_retail: retail, b_retail: retail, web });
    const j = def.joins.find(
      (x) => x.from.table.alias === "web" && x.from.columns[0] === "customer_id",
    );
    expect(j?.to.table.alias).toBe("a_retail");
    expect(j?.inference?.reason).toContain("b_retail.main.dim_customer");
  });
});

test("dotted identifiers never collide", () => {
  const col = (name: string) => ({
    name,
    type: "INTEGER",
    nullable: true,
    comment: null,
    supported: true,
  });
  const table = (schema: string, name: string) => ({
    schema,
    name,
    comment: null,
    rowCount: 1,
    columns: [col("id"), col("x.y")],
    primaryKey: ["id"],
    uniqueKeys: [],
    foreignKeys: [],
  });
  const sources: SourceCatalogs = {
    s: { catalog: { tables: [table("a.b", "c"), table("a", "b.c")] }, stats: null },
  };
  const def = infer(sources);
  const ids = [...def.tables, ...def.dimensions, ...def.measures].map((i) => i.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(def.tables.map((t) => t.id).sort()).toEqual(["t:s.a%2Eb.c", "t:s.a.b%2Ec"]);
  expect(
    validate(def, sources).filter((p) => !["unreviewed", "no_measures"].includes(p.code)),
  ).toEqual([]);
});
