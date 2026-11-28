import { expect, test } from "bun:test";
import {
  aggregationsFor,
  type Dimension,
  dimensionAggregations,
  dimensionMeasure,
  type Measure,
  measureRef,
  measureWithAggregation,
  parseMeasureRef,
  QuerySpecSchema,
} from "../src/index.ts";

const table = { alias: "r", schema: "main", table: "sales" };
const net: Measure = {
  id: "m:net",
  label: "Net amount",
  table,
  column: "net",
  aggregation: "sum",
  additivity: { kind: "additive" },
};
const rows: Measure = {
  ...net,
  id: "m:rows",
  label: "Sales count",
  column: null,
  aggregation: "count",
};
const clash: Measure = { ...net, id: "m:net~avg", label: "Odd" };
const byId = (...ms: Measure[]) => new Map(ms.map((m) => [m.id, m]));

test("parses refs; an exact model id wins", () => {
  const ms = byId(net, rows);
  expect(parseMeasureRef("m:net", ms)).toMatchObject({ aggregation: "sum", ref: "m:net" });
  expect(parseMeasureRef("m:net~avg", ms)).toMatchObject({ measure: net, aggregation: "avg" });
  expect(parseMeasureRef("m:net~median", ms)).toBeNull();
  expect(parseMeasureRef("m:nope~avg", ms)).toBeNull();
  expect(parseMeasureRef("m:net~avg", byId(net, clash))?.measure).toBe(clash);
});

test("refs are canonical and refuse collisions", () => {
  expect(measureRef(net, "sum", byId(net))).toBe("m:net");
  expect(measureRef(net, "max", byId(net))).toBe("m:net~max");
  expect(measureRef(net, "avg", byId(net, clash))).toBeNull();
});

test("only suitable aggregations are offered", () => {
  expect(aggregationsFor(rows, null)).toEqual(["count"]);
  expect(aggregationsFor(net, "number")).toContain("avg");
  expect(aggregationsFor({ column: "d", aggregation: "max" }, "date")).toEqual([
    "min",
    "max",
    "count",
    "count_distinct",
  ]);
  expect(aggregationsFor({ column: "d", aggregation: "max" }, null)).not.toContain("sum");
  expect(aggregationsFor(net, null)).toContain("sum");
});

test("labels name the aggregation unless it is the model's own", () => {
  expect(measureWithAggregation(net, "avg", "m:net~avg").label).toBe("Net amount (Avg)");
  expect(measureWithAggregation(net, "sum", "m:net~sum").label).toBe("Net amount");
});

test("field ids allow a 300-character id plus an aggregation", () => {
  const id = `${"x".repeat(300)}~count_distinct`;
  expect(QuerySpecSchema.safeParse({ measures: [id] }).success).toBe(true);
});

test("a ref may not shadow a dimension id", () => {
  expect(measureRef(net, "avg", new Set(["m:net~avg"]))).toBeNull();
});

const price: Dimension = {
  id: "d:price",
  label: "List price",
  table,
  column: "list_price",
  kind: "number",
};
const brand: Dimension = { ...price, id: "d:brand", label: "Brand", column: "brand", kind: "text" };

test("a dimension ref aggregates its column, only given the dimensions", () => {
  const dims = new Map([price, brand].map((d) => [d.id, d]));
  expect(parseMeasureRef("d:price~sum", byId(net))).toBeNull();
  const p = parseMeasureRef("d:price~sum", byId(net), dims);
  expect(p?.dimension).toBe(price);
  expect(p?.measure).toMatchObject({
    column: "list_price",
    aggregation: "sum",
    label: "List price (Sum)",
    additivity: { kind: "additive" },
  });
  expect(parseMeasureRef("d:price~avg", byId(net), dims)?.measure.additivity.kind).toBe(
    "non_additive",
  );
  expect(parseMeasureRef("d:price", byId(net), dims)).toBeNull();
  expect(parseMeasureRef("d:price~median", byId(net), dims)).toBeNull();
});

test("numbers allow every aggregation; other dimensions only min, max and counts", () => {
  expect(dimensionAggregations(price)).toEqual([
    "sum",
    "avg",
    "min",
    "max",
    "count",
    "count_distinct",
  ]);
  expect(dimensionAggregations(brand)).toEqual(["min", "max", "count", "count_distinct"]);
  expect(dimensionMeasure(price, "max").id).toBe("d:price");
});
