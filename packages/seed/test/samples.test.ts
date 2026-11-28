import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureSamples } from "../src/runner.ts";
import { SALES_BOUNDS } from "../src/scale.ts";
import { query } from "./helpers.ts";

let dir: string;
let retail: string;
let web: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "samples-"));
  await ensureSamples({ dir, scale: "small" });
  retail = join(dir, "retail.duckdb");
  web = join(dir, "web_analytics.duckdb");
}, 120_000);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const n = (v: unknown) => Number(v);

describe("retail star schema", () => {
  test("has the expected tables", async () => {
    const rows = await query<{ table_name: string }>(
      retail,
      "SELECT table_name FROM duckdb_tables() ORDER BY 1",
    );
    expect(rows.map((r) => r.table_name)).toEqual([
      "dim_customer",
      "dim_date",
      "dim_product",
      "dim_promotion",
      "dim_store",
      "inventory_snapshots",
      "returns",
      "sales",
    ]);
  });

  test("every fact key referencing a dimension has a declared foreign key", async () => {
    const rows = await query<{ table_name: string; cols: string[]; ref: string }>(
      retail,
      `SELECT table_name, constraint_column_names AS cols, referenced_table AS ref
       FROM duckdb_constraints() WHERE constraint_type = 'FOREIGN KEY'`,
    );
    const fks = new Set(rows.map((r) => `${r.table_name}.${r.cols.join(",")}->${r.ref}`));
    for (const fact of ["sales", "returns", "inventory_snapshots"]) {
      expect(fks.has(`${fact}.date_key->dim_date`)).toBe(true);
      expect(fks.has(`${fact}.product_id->dim_product`)).toBe(true);
      expect(fks.has(`${fact}.store_id->dim_store`)).toBe(true);
    }
    for (const fk of [
      "sales.customer_id->dim_customer",
      "sales.promotion_id->dim_promotion",
      "returns.customer_id->dim_customer",
      "returns.sales_line_id->sales",
    ]) {
      expect(fks.has(fk)).toBe(true);
    }
  });

  test("sales row count is within the small-scale bounds", async () => {
    const [r] = await query(retail, "SELECT count(*) AS n FROM sales");
    const [lo, hi] = SALES_BOUNDS.small;
    expect(n(r?.n)).toBeGreaterThanOrEqual(lo);
    expect(n(r?.n)).toBeLessThanOrEqual(hi);
  });

  test("date range is pinned 2023-01-01..2025-12-31", async () => {
    const [r] = await query(
      retail,
      "SELECT min(full_date)::VARCHAR AS lo, max(full_date)::VARCHAR AS hi, count(*)::INTEGER AS n FROM dim_date",
    );
    expect(r).toEqual({ lo: "2023-01-01", hi: "2025-12-31", n: 1096 });
  });

  test("inventory is weekly (Sundays) with one row per product, store and date", async () => {
    const [r] = await query(
      retail,
      `SELECT bool_and(d.day_of_week = 7) AS sundays,
              count(*) AS rows,
              count(DISTINCT (i.date_key, i.product_id, i.store_id)) AS uniq,
              count(DISTINCT i.date_key) * (SELECT count(*) FROM dim_product) * (SELECT count(*) FROM dim_store) AS expected
       FROM inventory_snapshots i JOIN dim_date d USING (date_key)`,
    );
    expect(r?.sundays).toBe(true);
    expect(n(r?.rows)).toBe(n(r?.uniq));
    expect(n(r?.rows)).toBe(n(r?.expected));
  });

  test("each return matches exactly one sales line consistently", async () => {
    const [r] = await query(
      retail,
      `SELECT count(*) AS returns,
              count(*) FILTER (WHERE s.sales_line_id IS NULL) AS orphan,
              count(*) FILTER (WHERE s.product_id <> r.product_id) AS wrong_product,
              count(*) FILTER (WHERE r.date_key < s.date_key) AS before_sale,
              count(*) FILTER (WHERE r.return_quantity > s.quantity) AS too_many
       FROM returns r LEFT JOIN sales s USING (sales_line_id)`,
    );
    expect(n(r?.returns)).toBeGreaterThan(0);
    expect([n(r?.orphan), n(r?.wrong_product), n(r?.before_sale), n(r?.too_many)]).toEqual([
      0, 0, 0, 0,
    ]);
  });

  test("December exceeds the yearly monthly average by at least 25%", async () => {
    const rows = await query<{ year: number; ratio: number }>(
      retail,
      `WITH m AS (
         SELECT d.year, d.month, sum(s.net_amount) AS net
         FROM sales s JOIN dim_date d USING (date_key) GROUP BY 1, 2)
       SELECT year, (max(net) FILTER (WHERE month = 12)) / avg(net) AS ratio FROM m GROUP BY 1 ORDER BY 1`,
    );
    expect(rows.length).toBe(3);
    for (const r of rows) expect(n(r.ratio)).toBeGreaterThanOrEqual(1.25);
  });

  test("long tail: top 20% of products sell at least 60% of units", async () => {
    const [r] = await query(
      retail,
      `WITH u AS (SELECT product_id, sum(quantity) AS units FROM sales GROUP BY 1),
            ranked AS (SELECT units, row_number() OVER (ORDER BY units DESC) AS rk, count(*) OVER () AS cnt FROM u)
       SELECT sum(units) FILTER (WHERE rk <= cnt * 0.2) / sum(units) AS share FROM ranked`,
    );
    expect(n(r?.share)).toBeGreaterThanOrEqual(0.6);
  });

  test("promotions lift average daily units per product by at least 15%", async () => {
    const rows = await query<{ promoted: boolean; avg_units: number }>(
      retail,
      `WITH cats AS (SELECT category, count(*) AS n FROM dim_product GROUP BY 1),
            dc AS (
              SELECT d.date_key, c.category, c.n,
                     EXISTS (SELECT 1 FROM dim_promotion p
                             WHERE p.category = c.category AND d.full_date BETWEEN p.start_date AND p.end_date) AS promoted
              FROM dim_date d CROSS JOIN cats c),
            u AS (SELECT s.date_key, p.category, sum(s.quantity) AS units
                  FROM sales s JOIN dim_product p USING (product_id) GROUP BY 1, 2)
       SELECT promoted, avg(coalesce(units, 0) / n) AS avg_units
       FROM dc LEFT JOIN u USING (date_key, category) GROUP BY 1`,
    );
    const promoted = n(rows.find((r) => r.promoted)?.avg_units);
    const normal = n(rows.find((r) => !r.promoted)?.avg_units);
    expect(promoted / normal).toBeGreaterThanOrEqual(1.15);
  });

  test("return rate varies by category (max at least twice min)", async () => {
    const rows = await query<{ rate: number }>(
      retail,
      `SELECT p.category, count(r.return_line_id) / count(*) AS rate
       FROM sales s JOIN dim_product p USING (product_id) LEFT JOIN returns r USING (sales_line_id)
       GROUP BY 1`,
    );
    const rates = rows.map((r) => n(r.rate));
    expect(Math.max(...rates)).toBeGreaterThanOrEqual(2 * Math.min(...rates));
  });

  test("regional differences exist", async () => {
    const rows = await query<{ per_store: number }>(
      retail,
      `SELECT st.region, sum(s.net_amount) / count(DISTINCT st.store_id) AS per_store
       FROM sales s JOIN dim_store st USING (store_id) GROUP BY 1`,
    );
    const v = rows.map((r) => n(r.per_store));
    expect(Math.max(...v) / Math.min(...v)).toBeGreaterThan(1.2);
  });

  test("edge-case columns exist with the intended types", async () => {
    const rows = await query<{ k: string; data_type: string }>(
      retail,
      `SELECT table_name || '.' || column_name AS k, data_type FROM duckdb_columns()
       WHERE (table_name, column_name) IN (('dim_date','year'), ('dim_customer','postal_code'),
             ('sales','unit_price'), ('inventory_snapshots','on_hand_qty'), ('sales','net_amount'))`,
    );
    const m = Object.fromEntries(rows.map((r) => [r.k, r.data_type]));
    expect(m).toEqual({
      "dim_date.year": "SMALLINT",
      "dim_customer.postal_code": "INTEGER",
      "sales.unit_price": "DECIMAL(12,2)",
      "sales.net_amount": "DECIMAL(12,2)",
      "inventory_snapshots.on_hand_qty": "INTEGER",
    });
  });
});

describe("self-describing metadata", () => {
  for (const name of ["retail", "web_analytics"]) {
    test(`${name}: every table and column has a comment`, async () => {
      const file = name === "retail" ? retail : web;
      const t = await query(
        file,
        "SELECT count(*) FILTER (WHERE comment IS NULL OR comment = '') AS missing FROM duckdb_tables()",
      );
      const c = await query(
        file,
        "SELECT count(*) FILTER (WHERE comment IS NULL OR comment = '') AS missing, count(*) AS total FROM duckdb_columns() WHERE NOT internal",
      );
      expect(n(t[0]?.missing)).toBe(0);
      expect(n(c[0]?.missing)).toBe(0);
      expect(n(c[0]?.total)).toBeGreaterThan(5);
    });
  }

  test("hierarchies are present", async () => {
    const [r] = await query(
      retail,
      `SELECT (SELECT count(DISTINCT (subcategory, category)) FROM dim_product) AS subcats,
              (SELECT count(*) FROM (SELECT subcategory FROM dim_product GROUP BY 1 HAVING count(DISTINCT category) > 1)) AS bad_sub,
              (SELECT count(*) FROM (SELECT city FROM dim_store GROUP BY 1 HAVING count(DISTINCT region) > 1)) AS bad_city,
              (SELECT count(*) FROM (SELECT region FROM dim_store GROUP BY 1 HAVING count(DISTINCT country) > 1)) AS bad_region`,
    );
    expect(n(r?.subcats)).toBeGreaterThan(7);
    expect([n(r?.bad_sub), n(r?.bad_city), n(r?.bad_region)]).toEqual([0, 0, 0]);
  });
});

describe("web analytics", () => {
  test("declares no foreign keys", async () => {
    const [r] = await query(
      web,
      "SELECT count(*) AS n FROM duckdb_constraints() WHERE constraint_type = 'FOREIGN KEY'",
    );
    expect(n(r?.n)).toBe(0);
  });

  test("keys and dates line up with retail", async () => {
    const [r] = await query(
      web,
      `ATTACH '${retail}' AS retail (READ_ONLY);
       SELECT
         (SELECT count(*) FROM sessions s WHERE s.customer_id IS NOT NULL
            AND s.customer_id NOT IN (SELECT customer_id FROM retail.dim_customer)) AS bad_customers,
         (SELECT count(*) FROM page_events e WHERE e.product_id IS NOT NULL
            AND e.product_id NOT IN (SELECT product_id FROM retail.dim_product)) AS bad_products,
         (SELECT count(*) FROM sessions s WHERE s.date_key NOT IN (SELECT date_key FROM retail.dim_date)) AS bad_session_dates,
         (SELECT count(*) FROM page_events e WHERE CAST(strftime(e.event_time, '%Y%m%d') AS INTEGER)
            NOT IN (SELECT date_key FROM retail.dim_date)) AS bad_event_dates,
         (SELECT count(*) FROM sessions WHERE customer_id IS NOT NULL) AS known,
         (SELECT count(*) FROM page_events WHERE product_id IS NOT NULL) AS with_product`,
    );
    expect([
      n(r?.bad_customers),
      n(r?.bad_products),
      n(r?.bad_session_dates),
      n(r?.bad_event_dates),
    ]).toEqual([0, 0, 0, 0]);
    expect(n(r?.known)).toBeGreaterThan(0);
    expect(n(r?.with_product)).toBeGreaterThan(0);
  });
});
