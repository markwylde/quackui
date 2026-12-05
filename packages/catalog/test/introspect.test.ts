import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { CATALOG_EVIDENCE_VERSION } from "@quackui/shared";
import {
  EXACT_FD_MAX_ROWS,
  fingerprint,
  infer,
  introspect,
  openSources,
  probe,
  structure,
} from "../src/index.ts";
import { smallSamples } from "./fixtures.ts";

const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");

async function makeDb(path: string, statements: string[]) {
  const db = await DuckDBInstance.create(path);
  const con = await db.connect();
  for (const s of statements) await con.run(s);
  con.closeSync();
  db.closeSync();
}

test("retail catalog has tables, keys, comments, stats and dependencies", async () => {
  const { retail } = await smallSamples();
  const names = retail.catalog.tables.map((t) => t.name);
  expect(names).toEqual([
    "dim_customer",
    "dim_date",
    "dim_product",
    "dim_promotion",
    "dim_store",
    "inventory_snapshots",
    "returns",
    "sales",
  ]);
  const sales = retail.catalog.tables.find((t) => t.name === "sales")!;
  expect(sales.comment).toBeTruthy();
  expect(sales.rowCount).toBeGreaterThan(0);
  expect(sales.primaryKey).toEqual(["sales_line_id"]);
  expect(sales.foreignKeys.map((f) => f.refTable).sort()).toEqual([
    "dim_customer",
    "dim_date",
    "dim_product",
    "dim_promotion",
    "dim_store",
  ]);
  expect(sales.columns.find((c) => c.name === "unit_price")?.comment).toContain("average");
  const returns = retail.catalog.tables.find((t) => t.name === "returns")!;
  expect(returns.foreignKeys.some((f) => f.refTable === "sales")).toBe(true);

  const productStats = retail.stats.columns["main.dim_product"]!;
  expect(productStats.product_id?.unique).toBe(true);
  expect(productStats.category?.approxDistinct).toBeGreaterThan(1);
  expect(typeof productStats.list_price?.min).toBe("string"); // DECIMAL travels as a string
  const store = retail.stats.dependencies.filter((d) => d.table === "main.dim_store");
  expect(store.map((d) => `${d.child}->${d.parent}`)).toEqual([
    "region->country",
    "city->region",
    "store_name->city",
  ]);
  expect(store.every((d) => d.holds && d.exact)).toBe(true);
  expect(retail.stats.dependencies.some((d) => d.table === "main.dim_product" && d.holds)).toBe(
    true,
  );
});

test("flat reporting tables infer measures, folders and independently scoped hierarchies", async () => {
  const work = mkdtempSync(join(tmpdir(), "quackui-flat-"));
  const file = join(work, "reporting.duckdb");
  try {
    await makeDb(file, [
      `CREATE TABLE sales_flat (
         sale_year INTEGER, sale_quarter INTEGER, sale_month INTEGER, sale_date DATE,
         customer_id INTEGER, customer_segment VARCHAR, customer_country VARCHAR,
         customer_region VARCHAR, customer_city VARCHAR, customer_name VARCHAR,
         store_country VARCHAR, store_region VARCHAR, store_city VARCHAR, store_name VARCHAR,
         city VARCHAR, product_category VARCHAR, product_subcategory VARCHAR, product_name VARCHAR,
         net_amount DOUBLE, unit_price DOUBLE
       )`,
      `INSERT INTO sales_flat VALUES
        (2026, 1, 1, '2026-01-01', 17, 'Retail', 'US', 'North', 'Springfield', 'Customer 1',
         'US', 'West', 'Springfield', 'Store 1', 'Unrelated 1', 'Home', 'Kitchen', 'Kettle', 45, 15),
        (2026, 1, 2, '2026-02-02', 32, 'Partner', 'CA', 'South', 'Springfield', 'Customer 2',
         'CA', 'East', 'Springfield', 'Store 2', 'Unrelated 2', 'Home', 'Kitchen', 'Pan', 20, 10)`,
      `CREATE TABLE lookup (lookup_code INTEGER, tax_rate DOUBLE, description VARCHAR)`,
    ]);
    const result = await introspect(file, { roots: [work] });
    expect(result.stats.evidenceVersion).toBe(CATALOG_EVIDENCE_VERSION);
    const definition = infer({ shop: result });
    expect(definition.tables).toMatchObject([
      {
        ref: { table: "lookup" },
        role: "dimension",
        inference: { confidence: "unsure", reason: "no transaction or event evidence" },
      },
      {
        ref: { table: "sales_flat" },
        role: "fact",
        inference: {
          confidence: "unsure",
          reason: expect.stringContaining("numeric measure candidate"),
        },
      },
    ]);
    expect(definition.measures.map(({ column, aggregation }) => [column, aggregation])).toEqual([
      ["net_amount", "sum"],
      ["unit_price", "avg"],
      [null, "count"],
    ]);
    expect(definition.dimensions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ column: "customer_id", folder: "Customer" }),
        expect.objectContaining({ column: "customer_segment", folder: "Customer" }),
        expect.objectContaining({ column: "store_country", folder: "Store" }),
        expect.objectContaining({ column: "sale_quarter", folder: "Calendar" }),
        expect.objectContaining({ column: "city", folder: "Sales flat" }),
        expect.objectContaining({ column: "lookup_code" }),
        expect.objectContaining({ column: "tax_rate" }),
      ]),
    );
    expect(definition.joins).toEqual([]);
    const levels = (name: string) =>
      definition.hierarchies
        .find((hierarchy) => hierarchy.id.endsWith(`.${name}`))
        ?.levels.map((id) => id.split(".").at(-1));
    expect(levels("sale_calendar")).toEqual([
      "sale_year",
      "sale_quarter",
      "sale_month",
      "sale_date",
    ]);
    expect(levels("product-scoped")).toEqual([
      "product_category",
      "product_subcategory",
      "product_name",
    ]);
    expect(levels("customer-geography")).toEqual([
      "customer_country",
      "customer_region",
      "customer_city",
      "customer_name",
    ]);
    expect(levels("store-geography")).toEqual([
      "store_country",
      "store_region",
      "store_city",
      "store_name",
    ]);
    expect(result.stats.dependencies).toContainEqual({
      table: "main.sales_flat",
      child: "customer_city",
      parent: "customer_region",
      qualifiers: ["customer_country"],
      exact: true,
      holds: true,
    });
    expect(result.stats.dependencies.some(({ child }) => child === "city")).toBe(false);
    expect(definition.hierarchies.every(({ qualified }) => qualified)).toBe(true);

    await makeDb(file, ["UPDATE sales_flat SET store_country = 'US' WHERE store_country = 'CA'"]);
    const conflicted = await introspect(file, { roots: [work] });
    expect(conflicted.stats.dependencies).toContainEqual({
      table: "main.sales_flat",
      child: "store_city",
      parent: "store_region",
      qualifiers: ["store_country"],
      exact: true,
      holds: false,
    });
    const chains = infer({ shop: conflicted }).hierarchies.map(({ id }) => id);
    expect(chains).toContain("h:shop.main.sales_flat.customer-geography");
    expect(chains).not.toContain("h:shop.main.sales_flat.store-geography");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("large flat tables sample scoped dependencies and mark their hierarchies unsure", async () => {
  const work = mkdtempSync(join(tmpdir(), "quackui-flat-sampled-"));
  const file = join(work, "events.duckdb");
  try {
    await makeDb(file, [
      `CREATE TABLE events AS SELECT
        ('Region ' || i % 2) AS store_region,
        ('Country ' || i % 2) AS store_country,
        ('City ' || i % 4) AS store_city,
        (i % 10)::DOUBLE AS net_amount
      FROM range(${EXACT_FD_MAX_ROWS + 1}) AS rows(i)`,
    ]);
    const result = await introspect(file, { roots: [work] });
    expect(result.stats.sampled).toBe(true);
    expect(result.stats.dependencies).toHaveLength(2);
    expect(result.stats.dependencies.every(({ holds, exact }) => holds && !exact)).toBe(true);
    expect(infer({ shop: result }).hierarchies).toMatchObject([
      {
        id: "h:shop.main.events.store-geography",
        inference: { confidence: "unsure", reason: "dependency checked on a sample only" },
      },
    ]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("introspection is reproducible and never modifies the file", async () => {
  const { dir } = await smallSamples();
  const work = mkdtempSync(join(tmpdir(), "quackui-introspect-"));
  const file = join(work, "retail.duckdb");
  copyFileSync(join(dir, "retail.duckdb"), file);
  const before = { hash: sha(file), mtime: statSync(file).mtimeMs };
  const a = await introspect(file, { roots: [work] });
  const b = await introspect(file, { roots: [work] });
  expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  expect(sha(file)).toBe(before.hash);
  expect(statSync(file).mtimeMs).toBe(before.mtime);
});

test("unsupported and all-null columns, corrupt files and escaping paths", async () => {
  const work = mkdtempSync(join(tmpdir(), "quackui-introspect-"));
  const file = join(work, "odd.duckdb");
  await makeDb(file, [
    "CREATE TABLE odd (id INTEGER PRIMARY KEY, tags VARCHAR[], info STRUCT(a INTEGER), nothing DOUBLE, big BIGINT)",
    "INSERT INTO odd VALUES (1, ['a'], {'a': 1}, NULL, 9007199254740993)",
    "CREATE TABLE empty (x INTEGER)",
  ]);
  const { catalog, stats } = await introspect(file, { roots: [work] });
  const odd = catalog.tables.find((t) => t.name === "odd")!;
  expect(odd.columns.map((c) => [c.name, c.supported])).toEqual([
    ["id", true],
    ["tags", false],
    ["info", false],
    ["nothing", true],
    ["big", true],
  ]);
  expect(stats.columns["main.odd"]?.tags).toBeUndefined();
  expect(stats.columns["main.odd"]?.nothing).toEqual({
    approxDistinct: 0,
    nullFraction: 1,
    min: null,
    max: null,
  });
  expect(stats.columns["main.odd"]?.big?.min).toBe("9007199254740993");
  expect(stats.columns["main.empty"]?.x?.approxDistinct).toBeNull();

  const corrupt = join(work, "corrupt.duckdb");
  const bytes = readFileSync(file);
  writeFileSync(corrupt, Buffer.concat([bytes.subarray(0, 4096), Buffer.alloc(8192, 0xff)]));
  await expect(introspect(corrupt, { roots: [work] })).rejects.toThrow(
    /Could not open|Not a DuckDB/,
  );

  const outside = mkdtempSync(join(tmpdir(), "quackui-outside-"));
  copyFileSync(file, join(outside, "x.duckdb"));
  symlinkSync(join(outside, "x.duckdb"), join(work, "link.duckdb"));
  await expect(introspect(join(work, "link.duckdb"), { roots: [work] })).rejects.toThrow(/outside/);
});

test("fingerprint tracks structure only", async () => {
  const work = mkdtempSync(join(tmpdir(), "quackui-fp-"));
  const file = join(work, "fp.duckdb");
  await makeDb(file, [
    "CREATE TABLE t (id INTEGER PRIMARY KEY, a VARCHAR, b INTEGER)",
    "INSERT INTO t VALUES (1, 'x', 2)",
  ]);
  const fp = async () => fingerprint((await introspect(file, { roots: [work] })).catalog);
  const first = await fp();
  await makeDb(file, ["INSERT INTO t VALUES (2, 'y', 3)"]);
  expect(await fp()).toBe(first);
  await makeDb(file, ["COMMENT ON COLUMN t.a IS 'changed'"]);
  expect(await fp()).toBe(first);
  await makeDb(file, ["ALTER TABLE t DROP COLUMN b"]);
  expect(await fp()).not.toBe(first);
});

test("structure alone has the same fingerprint, reads no data and stays inside the roots", async () => {
  const work = mkdtempSync(join(tmpdir(), "quackui-structure-"));
  const file = join(work, "s.duckdb");
  await makeDb(file, [
    "CREATE TABLE p (id INTEGER PRIMARY KEY, code VARCHAR UNIQUE)",
    "CREATE TABLE c (id INTEGER NOT NULL, p_id INTEGER REFERENCES p (id))",
    "INSERT INTO p VALUES (1, 'x')",
  ]);
  const before = readFileSync(file);
  const { catalog } = await introspect(file, { roots: [work] });
  const only = await structure(file, { roots: [work] });
  expect(fingerprint(only)).toBe(fingerprint(catalog));
  expect(only.tables.map((t) => t.rowCount)).toEqual([0, 0]);
  expect(readFileSync(file).equals(before)).toBe(true);

  const outside = mkdtempSync(join(tmpdir(), "quackui-outside-"));
  copyFileSync(file, join(outside, "x.duckdb"));
  symlinkSync(join(outside, "x.duckdb"), join(work, "link.duckdb"));
  await expect(structure(join(work, "link.duckdb"), { roots: [work] })).rejects.toThrow(/outside/);
});

test("a file swapped for an escaping symlink after the containment check is not read", async () => {
  const work = mkdtempSync(join(tmpdir(), "quackui-toctou-"));
  const outside = mkdtempSync(join(tmpdir(), "quackui-outside-"));
  const file = join(work, "inside.duckdb");
  await makeDb(file, ["CREATE TABLE inside_table (id INTEGER)"]);
  await makeDb(join(outside, "secret.duckdb"), ["CREATE TABLE secret_table (id INTEGER)"]);
  const swap = () => {
    rmSync(file);
    symlinkSync(join(outside, "secret.duckdb"), file);
  };
  await expect(introspect(file, { roots: [work], beforeOpen: swap })).rejects.toThrow();
  // Re-create and try the rename-aside variant: the original file still exists elsewhere.
  rmSync(file);
  await makeDb(file, ["CREATE TABLE inside_table (id INTEGER)"]);
  const aside = join(work, "aside.duckdb");
  const swapRename = () => {
    renameSync(file, aside);
    symlinkSync(join(outside, "secret.duckdb"), file);
  };
  const result = await introspect(file, { roots: [work], beforeOpen: swapRename }).catch((e) => e);
  if (!(result instanceof Error)) {
    expect(result.catalog.tables.map((t: { name: string }) => t.name)).not.toContain(
      "secret_table",
    );
  }
  await expect(probe(file, { roots: [work] })).rejects.toThrow(/outside/);
});

test("openSources exposes a database under an alias and refuses escaping paths", async () => {
  const work = mkdtempSync(join(tmpdir(), "quackui-attach-"));
  const file = join(work, "a.duckdb");
  await makeDb(file, ["CREATE TABLE t (x INTEGER)", "INSERT INTO t VALUES (7)"]);
  const db = await DuckDBInstance.create(":memory:");
  const con = await db.connect();
  try {
    const outside = mkdtempSync(join(tmpdir(), "quackui-outside-"));
    const source = { alias: 'we"ird', path: file, roots: [work] };
    await expect(openSources(con, [{ ...source, roots: [outside] }])).rejects.toThrow(/outside/);
    expect(await openSources(con, [source])).toEqual([{ format: "duckdb" }]);
    const rows = (await con.runAndReadAll('SELECT x FROM "we""ird".main.t')).getRows();
    expect(rows).toEqual([[7]]);
    await expect(con.run('INSERT INTO "we""ird".main.t VALUES (1)')).rejects.toThrow();
  } finally {
    con.closeSync();
    db.closeSync();
  }
});
