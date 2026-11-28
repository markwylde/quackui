import type { Calculation, ModelDefinition, TableRef } from "@quackui/shared";
import { Analyzer, modelEnv } from "../src/index.ts";

const t = (table: string): TableRef => ({ alias: "s", schema: "main", table });
const sales = t("sales");
const product = t("product");
const returns = t("returns");
const customer = t("customer");

export const model: ModelDefinition = {
  tables: [
    { id: "t:sales", ref: sales, role: "fact", label: "Sales" },
    { id: "t:product", ref: product, role: "dimension", label: "Product" },
    { id: "t:returns", ref: returns, role: "fact", label: "Returns" },
    { id: "t:customer", ref: customer, role: "dimension", label: "Customer" },
  ],
  dimensions: [
    { id: "d:brand", label: "Brand", table: product, column: "brand", kind: "text" },
    { id: "d:price", label: "List price", table: product, column: "price", kind: "number" },
    { id: "d:launched", label: "Launched", table: product, column: "launched", kind: "date" },
    { id: "d:country", label: "Country", table: customer, column: "country", kind: "text" },
    { id: "d:day", label: "Order date", table: sales, column: "day", kind: "date" },
    { id: "d:rname", label: "Name", table: returns, column: "name", kind: "text" },
    { id: "d:pname", label: "Name", table: product, column: "name", kind: "text" },
  ],
  measures: [
    {
      id: "m:net",
      label: "Net amount",
      table: sales,
      column: "net",
      aggregation: "sum",
      additivity: { kind: "additive" },
    },
    {
      id: "m:margin",
      label: "Margin",
      table: sales,
      column: "margin",
      aggregation: "sum",
      additivity: { kind: "additive" },
    },
    {
      id: "m:qty",
      label: "Quantity",
      table: sales,
      column: "qty",
      aggregation: "sum",
      additivity: { kind: "additive" },
    },
    {
      id: "m:rows",
      label: "Orders",
      table: sales,
      column: null,
      aggregation: "count",
      additivity: { kind: "additive" },
    },
    {
      id: "m:rqty",
      label: "Returned quantity",
      table: returns,
      column: "qty",
      aggregation: "sum",
      additivity: { kind: "additive" },
    },
  ],
  joins: [
    {
      id: "j1",
      from: { table: sales, columns: ["product_id"] },
      to: { table: product, columns: ["id"] },
    },
    {
      id: "j2",
      from: { table: returns, columns: ["product_id"] },
      to: { table: product, columns: ["id"] },
    },
    {
      id: "j3",
      from: { table: sales, columns: ["customer_id"] },
      to: { table: customer, columns: ["id"] },
    },
  ],
  hierarchies: [],
};

export const calc = (
  id: string,
  role: Calculation["role"],
  formula: string,
  label = id.slice(3),
): Calculation => ({ id, label, role, formula });

export function analyse(formula: string, role: Calculation["role"], extra: Calculation[] = []) {
  const env = modelEnv(model, { extra });
  return new Analyzer(env).check(formula, role);
}
