import { describe, expect, test } from "bun:test";
import { ALL_COLUMNS, QuerySpecSchema, UNRESTRICTED } from "@quackui/shared";
import { compile } from "../src/index.ts";
import { query, runSql, sampleModel } from "./fixtures.ts";

const D = (t: string, c: string) => `d:retail.main.${t}.${c}`;
const M = (t: string, c: string, a: string) => `m:retail.main.${t}.${c}.${a}`;
const category = D("dim_product", "category");
const salesQty = M("sales", "quantity", "sum");
const returnQty = M("returns", "return_quantity", "sum");
const onHand = M("inventory_snapshots", "on_hand_qty", "sum");
const sortRows = (rows: unknown[][]) =>
  [...rows].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));

describe("samples", () => {
  test("chasm trap: sales and returns by category match each fact alone", async () => {
    const f = await sampleModel();
    const r = await query(f, { dimensions: [category], measures: [salesQty, returnQty] });
    const ref = await runSql(
      f,
      `WITH s AS (SELECT p.category, sum(quantity) q FROM retail.main.sales x LEFT JOIN retail.main.dim_product p USING (product_id) GROUP BY 1),
            r AS (SELECT p.category, sum(return_quantity) q FROM retail.main.returns x LEFT JOIN retail.main.dim_product p USING (product_id) GROUP BY 1)
       SELECT coalesce(s.category, r.category), s.q, r.q FROM s FULL JOIN r USING (category) ORDER BY 1`,
    );
    expect(r.rows).toEqual(ref);
    expect(r.sql.match(/\bp\d AS \(/g)?.length).toBe(2);
    // The naive join double-counts, so the engine really is avoiding a trap.
    const [naive] = await runSql(
      f,
      `SELECT sum(s.quantity) FROM retail.main.sales s JOIN retail.main.returns r ON r.product_id = s.product_id`,
    );
    const total = r.rows.reduce((a, row) => a + Number(row[1] ?? 0), 0);
    expect(naive?.[0]).not.toBe(total);
  });

  test("average from base rows and a filter applied in every pass", async () => {
    const f = await sampleModel();
    const year = D("dim_date", "year");
    const avgPrice = M("sales", "unit_price", "avg");
    const r = await query(f, {
      dimensions: [category],
      measures: [avgPrice, salesQty, returnQty],
      filters: [{ field: year, op: "eq", values: [2024] }],
    });
    const ref = await runSql(
      f,
      `WITH s AS (SELECT p.category c, avg(unit_price) a, sum(quantity) q FROM retail.main.sales x
                  LEFT JOIN retail.main.dim_product p USING (product_id) LEFT JOIN retail.main.dim_date d USING (date_key)
                  WHERE d.year = 2024 GROUP BY 1),
            r AS (SELECT p.category c, sum(return_quantity) q FROM retail.main.returns x
                  LEFT JOIN retail.main.dim_product p USING (product_id) LEFT JOIN retail.main.dim_date d USING (date_key)
                  WHERE d.year = 2024 GROUP BY 1)
       SELECT coalesce(s.c, r.c), s.a, s.q, r.q FROM s FULL JOIN r USING (c) ORDER BY 1`,
    );
    expect(r.rows).toEqual(ref);
  });

  test("semi-additive: latest snapshot per store, per month, and before a date", async () => {
    const f = await sampleModel();
    const store = D("dim_store", "store_name");
    const byStore = await query(f, { dimensions: [store], measures: [onHand] });
    const ref = await runSql(
      f,
      `WITH x AS (SELECT s.store_name n, d.full_date fd, on_hand_qty q FROM retail.main.inventory_snapshots i
                  LEFT JOIN retail.main.dim_store s USING (store_id) LEFT JOIN retail.main.dim_date d USING (date_key))
       SELECT n, sum(q) FROM x WHERE fd = (SELECT max(fd) FROM x y WHERE y.n IS NOT DISTINCT FROM x.n) GROUP BY n ORDER BY n`,
    );
    expect(byStore.rows).toEqual(ref);
    // The date join is present although date is neither selected nor filtered.
    expect(byStore.sql).toContain('"dim_date"');

    const ym = [D("dim_date", "year"), D("dim_date", "month")];
    const byMonth = await query(f, { dimensions: ym, measures: [onHand] });
    const refMonth = await runSql(
      f,
      `WITH x AS (SELECT d.year y, d.month m, d.full_date fd, on_hand_qty q FROM retail.main.inventory_snapshots i
                  LEFT JOIN retail.main.dim_date d USING (date_key))
       SELECT y, m, sum(q) FROM x WHERE fd = (SELECT max(fd) FROM x z WHERE z.y = x.y AND z.m = x.m) GROUP BY y, m ORDER BY y, m`,
    );
    expect(byMonth.rows).toEqual(refMonth);

    const cut = await query(f, {
      dimensions: [store],
      measures: [onHand],
      filters: [{ field: D("dim_date", "full_date"), op: "lte", values: ["2024-06-30"] }],
    });
    const refCut = await runSql(
      f,
      `WITH x AS (SELECT s.store_name n, d.full_date fd, on_hand_qty q FROM retail.main.inventory_snapshots i
                  LEFT JOIN retail.main.dim_store s USING (store_id) LEFT JOIN retail.main.dim_date d USING (date_key)
                  WHERE d.full_date <= DATE '2024-06-30')
       SELECT n, sum(q) FROM x WHERE fd = (SELECT max(fd) FROM x y WHERE y.n IS NOT DISTINCT FROM x.n) GROUP BY n ORDER BY n`,
    );
    expect(cut.rows).toEqual(refCut);

    // With the date requested it aggregates normally.
    const byDate = await query(f, {
      dimensions: [D("dim_date", "full_date")],
      measures: [onHand],
      limit: 3,
    });
    const refDate = await runSql(
      f,
      `SELECT d.full_date, sum(on_hand_qty) FROM retail.main.inventory_snapshots i LEFT JOIN retail.main.dim_date d USING (date_key) GROUP BY 1 ORDER BY 1 LIMIT 3`,
    );
    expect(byDate.rows).toEqual(refDate);
  });

  test("top N is ordered, truncated and deterministic", async () => {
    const f = await sampleModel();
    const product = D("dim_product", "product_name");
    const spec = {
      dimensions: [product],
      measures: [salesQty],
      sort: [{ field: salesQty, dir: "desc" as const }],
      limit: 5,
    };
    const a = await query(f, spec);
    const b = await query(f, spec);
    expect(a.rows).toHaveLength(5);
    expect(a.truncated).toBe(true);
    expect(a.rows).toEqual(b.rows);
    const ref = await runSql(
      f,
      `SELECT p.product_name, sum(quantity) q FROM retail.main.sales s LEFT JOIN retail.main.dim_product p USING (product_id) GROUP BY 1 ORDER BY q DESC NULLS LAST, 1 LIMIT 5`,
    );
    expect(a.rows).toEqual(ref);
  });

  test("measure filter, no dimensions, interleaved measure order", async () => {
    const f = await sampleModel();
    const salesCount = M("sales", "*", "count");
    const r = await query(f, { dimensions: [], measures: [salesQty, returnQty, salesCount] });
    const [ref] = await runSql(
      f,
      `SELECT (SELECT sum(quantity) FROM retail.main.sales), (SELECT sum(return_quantity) FROM retail.main.returns), (SELECT count(*) FROM retail.main.sales)`,
    );
    expect(r.rows).toEqual([ref as unknown[]]);

    const all = await query(f, { dimensions: [category], measures: [salesQty] });
    const threshold = Number(all.rows[Math.floor(all.rows.length / 2)]?.[1]);
    const filtered = await query(f, {
      dimensions: [category],
      measures: [salesQty],
      filters: [{ field: salesQty, op: "gte", values: [threshold] }],
    });
    expect(filtered.rows).toEqual(all.rows.filter((row) => Number(row[1]) >= threshold));
  });

  test("dimensions only lists every member; incompatible fields are refused", async () => {
    const f = await sampleModel();
    const names = await query(f, { dimensions: [D("dim_product", "product_name")] });
    const [count] = await runSql(
      f,
      "SELECT count(DISTINCT product_name) FROM retail.main.dim_product",
    );
    expect(names.rows.length).toBe(Number(count?.[0]));

    const out = compile(
      f.def,
      f.catalogs,
      QuerySpecSchema.parse({ dimensions: ["d:web.main.sessions.device"], measures: [salesQty] }),
      { maxRows: 100, rowFilter: UNRESTRICTED, columns: ALL_COLUMNS },
    );
    expect("problems" in out && out.problems.map((p) => [p.code, p.itemId])).toEqual([
      ["incompatible", "d:web.main.sessions.device"],
    ]);
  });

  test("an injection string is just a value", async () => {
    const f = await sampleModel();
    const r = await query(f, {
      dimensions: [category],
      measures: [salesQty],
      filters: [{ field: category, op: "eq", values: ["'; DROP TABLE sales; --"] }],
    });
    expect(r.rows).toEqual([]);
    expect(r.sql).not.toContain("DROP");
    expect(sortRows(r.rows)).toEqual([]);
  });

  describe("aggregation override", () => {
    const net = M("sales", "net_amount", "sum");
    const rows = M("sales", "*", "count");
    test("average and max of a summed measure, side by side with the sum", async () => {
      const f = await sampleModel();
      const r = await query(f, {
        dimensions: [category],
        measures: [net, `${net}~avg`, `${net}~max`],
      });
      const ref = await runSql(
        f,
        `SELECT p.category, sum(net_amount), avg(net_amount), max(net_amount) FROM retail.main.sales x
         LEFT JOIN retail.main.dim_product p USING (product_id) GROUP BY 1 ORDER BY 1`,
      );
      expect(r.rows).toEqual(ref);
      expect(r.compiled.columns.map((c) => c.label)).toEqual([
        expect.any(String),
        "Net amount",
        "Net amount (Avg)",
        "Net amount (Max)",
      ]);
    });

    test("naming the model's own aggregation keeps the plain label", async () => {
      const f = await sampleModel();
      const r = await query(f, { measures: [`${net}~sum`] });
      expect(r.compiled.columns[0]?.label).toBe("Net amount");
    });

    test("unsuitable aggregations are refused", async () => {
      const f = await sampleModel();
      for (const bad of [`${rows}~avg`, `${D("dim_product", "category")}~sum`, `${net}~median`]) {
        const out = compile(f.def, f.catalogs, QuerySpecSchema.parse({ measures: [bad] }), {
          maxRows: 10,
          rowFilter: UNRESTRICTED,
          columns: ALL_COLUMNS,
        });
        expect("problems" in out && out.problems.map((p) => p.itemId)).toEqual([bad]);
      }
    });

    test("a number dimension totals by another dimension", async () => {
      const f = await sampleModel();
      const brand = D("dim_product", "brand");
      const price = `${D("dim_product", "list_price")}~sum`;
      const r = await query(f, { dimensions: [brand], measures: [price] });
      const ref = await runSql(
        f,
        "SELECT brand, sum(list_price) FROM retail.main.dim_product GROUP BY 1 ORDER BY 1",
      );
      expect(r.rows).toEqual(ref);
      expect(r.compiled.columns[1]?.label).toBe("List price (Sum)");
    });

    test("a text dimension can be counted, not summed", async () => {
      const f = await sampleModel();
      const brands = `${D("dim_product", "brand")}~count_distinct`;
      const r = await query(f, { dimensions: [category], measures: [brands] });
      const ref = await runSql(
        f,
        "SELECT category, count(DISTINCT brand) FROM retail.main.dim_product GROUP BY 1 ORDER BY 1",
      );
      expect(r.rows).toEqual(ref);
    });

    test("count distinct email by brand uses the same joined rows as the detail query", async () => {
      const f = await sampleModel();
      const brand = D("dim_product", "brand");
      const email = D("dim_customer", "email");
      const emailCount = `${email}~count_distinct`;
      const filters = [{ field: D("dim_date", "year"), op: "eq" as const, values: [2025] }];
      const details = await query(f, { dimensions: [brand, email], filters });
      expect(details.truncated).toBe(false);
      expect(details.rows.length).toBeGreaterThan(0);
      const grouped = new Map<unknown, Set<unknown>>();
      for (const [name, value] of details.rows) {
        const values = grouped.get(name) ?? new Set<unknown>();
        if (value !== null) values.add(value);
        grouped.set(name, values);
      }

      const counted = await query(f, { dimensions: [brand], measures: [emailCount], filters });
      expect(sortRows(counted.rows)).toEqual(
        sortRows([...grouped].map(([name, values]) => [name, values.size])),
      );
      expect(counted.compiled.columns[1]).toMatchObject({
        id: emailCount,
        label: "Email (Count distinct)",
      });

      // A named sales measure remains on sales, even though the shared detail path uses returns.
      const combined = await query(f, {
        dimensions: [brand],
        measures: [emailCount, salesQty],
        filters,
      });
      const sales = await query(f, { dimensions: [brand], measures: [salesQty], filters });
      expect(sortRows(combined.rows.map(([name, , quantity]) => [name, quantity]))).toEqual(
        sortRows(sales.rows),
      );

      // Filters alone can require the same relationship even with no displayed group.
      const filtered = await query(f, {
        measures: [emailCount],
        filters: [...filters, { field: brand, op: "eq", values: ["Arcwave"] }],
      });
      expect(filtered.rows).toEqual([[grouped.get("Arcwave")?.size]]);
    });

    test("count distinct and a measure filter on the ref", async () => {
      const f = await sampleModel();
      const orders = `${net}~count_distinct`;
      const r = await query(f, {
        dimensions: [category],
        measures: [orders],
        filters: [{ field: orders, op: "gt", values: [0] }],
      });
      const ref = await runSql(
        f,
        `SELECT p.category, count(DISTINCT net_amount) FROM retail.main.sales x
         LEFT JOIN retail.main.dim_product p USING (product_id) GROUP BY 1 ORDER BY 1`,
      );
      expect(r.rows).toEqual(ref);
    });

    test("a semi-additive average still uses the latest snapshot", async () => {
      const f = await sampleModel();
      const store = D("dim_store", "store_name");
      const r = await query(f, { dimensions: [store], measures: [`${onHand}~avg`] });
      const ref = await runSql(
        f,
        `WITH x AS (SELECT s.store_name n, d.full_date fd, on_hand_qty q FROM retail.main.inventory_snapshots i
                    LEFT JOIN retail.main.dim_store s USING (store_id) LEFT JOIN retail.main.dim_date d USING (date_key))
         SELECT n, avg(q) FROM x WHERE fd = (SELECT max(fd) FROM x y WHERE y.n IS NOT DISTINCT FROM x.n) GROUP BY n ORDER BY n`,
      );
      expect(r.rows).toEqual(ref);
    });

    test("distinct customer count by brand works on sales; counting dim_customer.email suggests it", async () => {
      const f = await sampleModel();
      const brand = D("dim_product", "brand");
      const salesCustomers = M("sales", "customer_id", "count_distinct");
      const r = await query(f, { dimensions: [brand], measures: [salesCustomers] });
      const ref = await runSql(
        f,
        `SELECT p.brand, count(DISTINCT s.customer_id) FROM retail.main.sales s
         LEFT JOIN retail.main.dim_product p USING (product_id) GROUP BY 1 ORDER BY 1`,
      );
      expect(r.rows).toEqual(ref);

      const bad = compile(
        f.def,
        f.catalogs,
        QuerySpecSchema.parse({
          dimensions: [brand],
          measures: [`${D("dim_customer", "email")}~count`],
        }),
        { maxRows: 100, rowFilter: UNRESTRICTED, columns: ALL_COLUMNS },
      );
      expect("problems" in bad).toBe(true);
      if ("problems" in bad) {
        expect(bad.problems[0]?.code).toBe("incompatible");
        expect(bad.problems[0]?.message).toContain('"Distinct customer (Sales)"');
        expect(bad.problems[0]?.message).toContain('"Distinct customer (Returns)"');
      }
    });
  });
});
