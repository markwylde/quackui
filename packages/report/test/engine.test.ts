import { expect, test } from "bun:test";
import {
  type DataBlock,
  type ModelDefinition,
  type QueryResult,
  type QuerySpec,
  type ReportDefinition,
  ReportDefinitionSchema,
} from "@quackui/shared";
import { type Fixture, query, sampleModel } from "../../query/test/fixtures.ts";
import { applyDrill, blockQueries, drillInto, pivot } from "../src/index.ts";

// End-to-end through the real compiler on the small retail sample: totals must come from the
// engine at the coarser grain, so they are right for every kind of measure.

const D = (t: string, c: string) => `d:retail.main.${t}.${c}`;
const category = D("dim_product", "category");
const year = D("dim_date", "year");
const quarter = D("dim_date", "quarter");
const month = D("dim_date", "month");
const customers = "m:test.customers";
const avgPrice = "m:retail.main.sales.unit_price.avg";
const onHand = "m:retail.main.inventory_snapshots.on_hand_qty.sum";

async function fixture(): Promise<Fixture & { model: ModelDefinition }> {
  const f = await sampleModel();
  const sales = f.catalogs.retail?.catalog.tables.find((t) => t.name === "sales");
  const custCol = sales?.columns.find((c) => c.name.startsWith("customer"))?.name;
  if (!custCol) throw new Error("no customer column on sales");
  const model: ModelDefinition = {
    ...f.def,
    measures: [
      ...f.def.measures,
      {
        id: customers,
        label: "Customers",
        table: { alias: "retail", schema: "main", table: "sales" },
        column: custCol,
        aggregation: "count_distinct",
        additivity: { kind: "non_additive" },
      },
    ],
  };
  return { ...f, def: model, model };
}

async function run(f: Fixture, spec: QuerySpec, maxRows = 10_000): Promise<QueryResult> {
  const out = await query(f, spec, maxRows);
  return {
    columns: out.compiled.columns.map((c) => ({ ...c, type: "X" })) as QueryResult["columns"],
    rows: out.rows as QueryResult["rows"],
    rowCount: out.rows.length,
    truncated: out.truncated,
    sql: out.sql,
    params: [],
    durationMs: 0,
    cached: false,
    modelVersion: 1,
    ranAt: "",
  };
}

const report = (blocks: unknown[]) =>
  ReportDefinitionSchema.parse({ blocks }) as ReportDefinition & { blocks: DataBlock[] };

test("crosstab totals equal the engine at the coarser grain for distinct, average and stock", async () => {
  const f = await fixture();
  const r = report([
    {
      id: "x",
      type: "crosstab",
      rows: [category],
      columns: [year],
      measures: [customers, avgPrice, onHand],
      totals: { rows: true, columns: true, grand: true },
    },
  ]);
  const b = r.blocks[0]!;
  const q = blockQueries(b, r, f.model);
  if (q.kind !== "ready" || q.block.type !== "crosstab") throw new Error(q.kind);
  const results = {
    main: await run(f, q.specs.main),
    rowTotals: await run(f, q.specs.rowTotals!),
    colTotals: await run(f, q.specs.colTotals!),
    grand: await run(f, q.specs.grand!),
  };
  const g = pivot(q.block, results);
  expect(g.rowKeys.length).toBeGreaterThan(1);
  expect(g.colKeys.length).toBeGreaterThan(1);

  const ref = await run(f, {
    dimensions: [category],
    measures: [customers, avgPrice, onHand],
    filters: [],
    sort: [],
  });
  let distinctDiffers = false;
  g.rowKeys.forEach((rk, ri) => {
    const row = ref.rows.find((x) => x[0] === rk[0])!;
    for (let m = 0; m < 3; m++) expect(g.rowTotal!(ri, m)).toBe(row[m + 1]!);
    const sumOfCells = g.colKeys.reduce((s, _, ci) => s + Number(g.cell(ri, ci, 0) ?? 0), 0);
    if (sumOfCells !== g.rowTotal!(ri, 0)) distinctDiffers = true;
  });
  expect(distinctDiffers).toBe(true);

  const byYear = await run(f, {
    dimensions: [year],
    measures: [customers, avgPrice, onHand],
    filters: [],
    sort: [],
  });
  g.colKeys.forEach((ck, ci) => {
    const row = byYear.rows.find((x) => x[0] === ck[0])!;
    for (let m = 0; m < 3; m++) expect(g.colTotal!(ci, m)).toBe(row[m + 1]!);
  });
  const all = await run(f, {
    dimensions: [],
    measures: [customers, avgPrice, onHand],
    filters: [],
    sort: [],
  });
  for (let m = 0; m < 3; m++) expect(g.grand!(m)).toBe(all.rows[0]![m]!);
});

test("drilling Quarter with Year in the row keeps to that year", async () => {
  const f = await fixture();
  const r = report([
    { id: "t", type: "table", columns: [year, quarter, "m:retail.main.sales.quantity.sum"] },
  ]);
  const b = r.blocks[0]!;
  const before = await run(
    f,
    (blockQueries(b, r, f.model) as { specs: { main: QuerySpec } }).specs.main,
  );
  const row = before.rows[0]!;
  const drill = drillInto(
    null,
    b,
    quarter,
    row[1]!,
    { [year]: row[0]!, [quarter]: row[1]! },
    f.model,
  );
  expect(
    applyDrill(b, drill, f.model).type === "table" &&
      (applyDrill(b, drill, f.model) as { columns: { field: string }[] }).columns.map(
        (c) => c.field,
      ),
  ).toEqual([year, month, "m:retail.main.sales.quantity.sum"]);
  const q = blockQueries(b, r, f.model, { drill });
  if (q.kind !== "ready") throw new Error(q.kind);
  const after = await run(f, q.specs.main);
  expect(after.rows.length).toBe(3);
  expect(new Set(after.rows.map((x) => x[0]))).toEqual(new Set([row[0]]));
  const total = after.rows.reduce((s, x) => s + Number(x[2]), 0);
  expect(total).toBe(Number(row[2]));
});

test("a result cut by the row cap marks the crosstab incomplete", async () => {
  const f = await fixture();
  const r = report([
    { id: "x", type: "crosstab", rows: [category], columns: [month], measures: [customers] },
  ]);
  const q = blockQueries(r.blocks[0]!, r, f.model);
  if (q.kind !== "ready" || q.block.type !== "crosstab") throw new Error(q.kind);
  const g = pivot(q.block, { main: await run(f, q.specs.main, 5) });
  expect(g.incomplete).toBe(true);
});

test("crosstab totals of overridden aggregations come from the engine at the coarser grain", async () => {
  const f = await fixture();
  const net = "m:retail.main.sales.net_amount.sum";
  const measures = [`${net}~avg`, `${net}~count_distinct`];
  const r = report([
    {
      id: "x",
      type: "crosstab",
      rows: [category],
      columns: [year],
      measures,
      totals: { rows: true, columns: false, grand: true },
    },
  ]);
  const q = blockQueries(r.blocks[0]!, r, f.model);
  if (q.kind !== "ready" || q.block.type !== "crosstab") throw new Error(q.kind);
  const g = pivot(q.block, {
    main: await run(f, q.specs.main),
    rowTotals: await run(f, q.specs.rowTotals!),
    grand: await run(f, q.specs.grand!),
  });
  const ref = await run(f, { dimensions: [category], measures, filters: [], sort: [] });
  g.rowKeys.forEach((rk, ri) => {
    const row = ref.rows.find((x) => x[0] === rk[0])!;
    expect(g.rowTotal!(ri, 0)).toBe(row[1]!);
    expect(g.rowTotal!(ri, 1)).toBe(row[2]!);
  });
  const all = await run(f, { dimensions: [], measures, filters: [], sort: [] });
  expect(g.grand!(0)).toBe(all.rows[0]![0]!);
});
