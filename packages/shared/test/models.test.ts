import { expect, test } from "bun:test";
import {
  defaultAlias,
  MeasureSchema,
  ModelDefinitionSchema,
  uniqueAlias,
  unreviewedItems,
} from "../src/index.ts";

const ref = { alias: "retail", schema: "main", table: "sales" };
const def = {
  tables: [{ id: "t:retail.main.sales", ref, role: "fact", label: "Sales" }],
  dimensions: [],
  measures: [
    {
      id: "m:retail.main.sales.quantity",
      label: "Quantity",
      table: ref,
      column: "quantity",
      aggregation: "sum",
      additivity: { kind: "additive" },
    },
    {
      id: "m:retail.main.sales.unit_price",
      label: "Unit price",
      table: ref,
      column: "unit_price",
      aggregation: "avg",
      additivity: { kind: "non_additive" },
      inference: { confidence: "unsure", reason: "looks non-additive", reviewed: false },
    },
  ],
  joins: [],
  hierarchies: [],
};

test("a definition parses and unreviewed unsure items are listed", () => {
  const parsed = ModelDefinitionSchema.parse(def);
  expect(unreviewedItems(parsed).map((i) => i.id)).toEqual(["m:retail.main.sales.unit_price"]);
});

test("unknown aggregations and row counts without count are rejected", () => {
  const m = def.measures[0];
  expect(MeasureSchema.safeParse({ ...m, aggregation: "median" }).success).toBe(false);
  expect(MeasureSchema.safeParse({ ...m, column: null, aggregation: "sum" }).success).toBe(false);
  expect(MeasureSchema.safeParse({ ...m, column: null, aggregation: "count" }).success).toBe(true);
});

test("aliases are normalised and de-duplicated", () => {
  expect(defaultAlias("Sales 2024.duckdb")).toBe("sales_2024");
  expect(defaultAlias("finance/sales-2024.duckdb")).toBe("sales_2024");
  expect(defaultAlias("2024.db")).toBe("s_2024");
  expect(defaultAlias("Sales 2024.Parquet")).toBe("sales_2024");
  expect(defaultAlias("Budget 2025.CSV")).toBe("budget_2025");
  expect(defaultAlias("visits.tsv")).toBe("visits");
  expect(defaultAlias("2024.parquet")).toBe("s_2024");
  expect(defaultAlias("売上.parquet")).toBe("source");
  expect(defaultAlias(".parquet")).toBe("source");
  expect(defaultAlias(`${"x".repeat(100)}.parquet`)).toBe("x".repeat(63));
  expect(uniqueAlias("sales_2024", new Set(["sales_2024"]))).toBe("sales_2024_2");
  expect(uniqueAlias("sales_2024", new Set(["sales_2024", "sales_2024_2"]))).toBe("sales_2024_3");
});
