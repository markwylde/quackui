import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import {
  csvErrorMessage,
  discover,
  fileFormat,
  fingerprint,
  infer,
  introspect,
  openSources,
  probe,
  readCsvSql,
  structure,
} from "../src/index.ts";
import { smallSamples } from "./fixtures.ts";

const work = () => mkdtempSync(join(tmpdir(), "quackui-csv-"));

async function connect<T>(fn: (con: DuckDBConnection) => Promise<T>): Promise<T> {
  const db = await DuckDBInstance.create(":memory:", {
    autoload_known_extensions: "false",
    autoinstall_known_extensions: "false",
  });
  const con = await db.connect();
  try {
    return await fn(con);
  } finally {
    con.closeSync();
    db.closeSync();
  }
}

const rows = async (con: DuckDBConnection, sql: string) =>
  (await con.runAndReadAll(sql)).getRowsJson();

const ORDERS = [
  "order_id,customer_id,amount,ordered,note",
  ...Array.from(
    { length: 100 },
    (_, i) =>
      `${i},${i % 5},${(i * 1.5).toFixed(1)},2024-01-${String((i % 28) + 1).padStart(2, "0")},"n, ${i}"`,
  ),
].join("\n");
const CUSTOMERS = [
  "customer_id,customer_name",
  ...Array.from({ length: 5 }, (_, i) => `${i},Customer ${i}`),
].join("\n");

const csv = (path: string, text: string) => writeFileSync(path, `${text}\n`);
const opts = (dir: string, settings = {}) => ({ roots: [dir], format: "csv" as const, settings });
const cols = (t: { columns: { name: string; type: string }[] } | undefined) =>
  t?.columns.map((c) => `${c.name}:${c.type}`);

async function parquet(path: string) {
  const tmp = join(work(), "t.parquet");
  await connect((con) => con.run(`COPY (SELECT 1 AS a) TO '${tmp}' (FORMAT parquet)`));
  copyFileSync(tmp, path);
}

test("discovery takes .csv and .tsv files that are not DuckDB or Parquet", async () => {
  const root = work();
  const outside = work();
  const { dir: samples } = await smallSamples();
  mkdirSync(join(root, "finance"));
  csv(join(root, "finance/budget.csv"), CUSTOMERS);
  csv(join(root, "Visits.TSV"), "a\tb\n1\t2");
  // Text with DUCK where a DuckDB file keeps its magic is still text.
  csv(join(root, "birds.csv"), "species,DUCK,count\nmallard,1,2");
  csv(join(root, "readme.txt"), CUSTOMERS);
  csv(join(root, "rows.json"), "[]");
  csv(join(outside, "elsewhere.csv"), CUSTOMERS);
  await parquet(join(root, "export.csv"));
  copyFileSync(join(samples, "retail.duckdb"), join(root, "db.csv"));
  symlinkSync(join(outside, "elsewhere.csv"), join(root, "escape.csv"));

  expect(discover(root).map((c) => c.relativePath)).toEqual([
    "Visits.TSV",
    "birds.csv",
    "finance/budget.csv",
  ]);
  expect(fileFormat(join(root, "export.csv"), "export.csv")).toBe("parquet");
  expect(fileFormat(join(root, "readme.txt"), "readme.txt")).toBeNull();
  expect(fileFormat(join(root, "readme.txt"), "x.csv")).toBe("csv");
});

test("the catalog is one table with detected columns, types and statistics", async () => {
  const dir = work();
  const file = join(dir, "Budget 2025.csv");
  csv(file, ORDERS);
  const before = createHash("sha256").update(readFileSync(file)).digest("hex");
  const mtime = statSync(file).mtimeMs;
  const { catalog, stats, csvDialect } = await introspect(file, opts(dir));
  expect(catalog.tables).toHaveLength(1);
  const [t] = catalog.tables;
  expect(t?.schema).toBe("main");
  expect(t?.name).toBe("budget_2025");
  expect(t?.rowCount).toBe(100);
  expect(cols(t)).toEqual([
    "order_id:BIGINT",
    "customer_id:BIGINT",
    "amount:DOUBLE",
    "ordered:DATE",
    "note:VARCHAR",
  ]);
  expect(t?.columns.every((c) => c.nullable && c.comment === null)).toBe(true);
  expect(t?.primaryKey).toBeNull();
  expect(stats.columns["main.budget_2025"]?.order_id?.unique).toBe(true);
  expect(csvDialect).toMatchObject({ delimiter: ",", quote: '"', header: true, skipRows: 0 });
  expect(csvDialect?.columns.map((c) => c.name)).toEqual(t?.columns.map((c) => c.name));
  expect(createHash("sha256").update(readFileSync(file)).digest("hex")).toBe(before);
  expect(statSync(file).mtimeMs).toBe(mtime);
  expect(await probe(file, opts(dir))).toBe(1);
});

test("dialects are detected: semicolons with quotes, no header, header only, tabs", async () => {
  const dir = work();
  csv(join(dir, "semi.csv"), 'id;name\n1;"a;b"\n2;c');
  const semi = await introspect(join(dir, "semi.csv"), opts(dir));
  expect(semi.csvDialect?.delimiter).toBe(";");
  expect(semi.catalog.tables[0]?.columns.map((c) => c.name)).toEqual(["id", "name"]);
  csv(join(dir, "nohead.csv"), "1,2024-01-01\n2,2024-01-02\n3,2024-01-03");
  const nohead = await introspect(join(dir, "nohead.csv"), opts(dir));
  expect(nohead.csvDialect?.header).toBe(false);
  expect(nohead.catalog.tables[0]?.columns.map((c) => c.name)).toEqual(["column0", "column1"]);
  expect(nohead.catalog.tables[0]?.rowCount).toBe(3);
  csv(join(dir, "head.csv"), "a,b");
  const head = await introspect(join(dir, "head.csv"), opts(dir));
  expect(head.catalog.tables[0]?.rowCount).toBe(0);
  csv(join(dir, "v.tsv"), "a\tb\n1\t2");
  expect((await introspect(join(dir, "v.tsv"), opts(dir))).csvDialect?.delimiter).toBe("\t");
  writeFileSync(join(dir, "empty.csv"), "");
  await expect(introspect(join(dir, "empty.csv"), opts(dir))).rejects.toThrow(/empty/);
});

test("settings override detection", async () => {
  const dir = work();
  const file = join(dir, "dec.csv");
  csv(file, "id;amount\n1;1,5\n2;2,25");
  expect(cols((await introspect(file, opts(dir))).catalog.tables[0])).toContain("amount:VARCHAR");
  const dec = await introspect(file, opts(dir, { decimalSeparator: "," }));
  expect(cols(dec.catalog.tables[0])).toContain("amount:DOUBLE");
  expect(dec.csvDialect?.decimalSeparator).toBe(",");

  const nohead = join(dir, "names.csv");
  csv(nohead, "x,y\n1,2");
  const off = await introspect(nohead, opts(dir, { header: false, allText: true }));
  expect(off.catalog.tables[0]?.rowCount).toBe(2);
  expect(cols(off.catalog.tables[0])).toEqual(["column0:VARCHAR", "column1:VARCHAR"]);

  // Every row numeric: detection finds no header; the admin says the first row is one.
  const numeric = join(dir, "numeric.csv");
  csv(numeric, "2020,2021\n1,2\n3,4");
  expect((await introspect(numeric, opts(dir))).catalog.tables[0]?.rowCount).toBe(3);
  const on = await introspect(numeric, opts(dir, { header: true }));
  expect(on.catalog.tables[0]?.rowCount).toBe(2);
  expect(cols(on.catalog.tables[0])).toEqual(["2020:BIGINT", "2021:BIGINT"]);

  const skip = join(dir, "skip.csv");
  csv(skip, "exported by tool\nid,v\n1,NA\n2,3");
  const s = await introspect(skip, opts(dir, { skipRows: 1, nullString: "NA" }));
  expect(cols(s.catalog.tables[0])).toEqual(["id:BIGINT", "v:BIGINT"]);
  expect(s.stats.columns["main.skip"]?.v?.nullFraction).toBe(0.5);

  const lat = join(dir, "latin.csv");
  writeFileSync(lat, Buffer.from("n\xe9,v\r\n\xe9t\xe9,1\r\n", "latin1"));
  const l = await introspect(lat, opts(dir, { encoding: "latin-1" }));
  expect(l.catalog.tables[0]?.columns[0]?.name).toBe("né");
  expect(l.csvDialect?.newLine).toBe("\r\n");
});

test("a row that doesn't fit the detected type is an error naming the line, not its values", async () => {
  const dir = work();
  const file = join(dir, "bad.csv");
  const lines = ["id,v", ...Array.from({ length: 30_000 }, (_, i) => `${i},${i}`), "secret,x"];
  csv(file, lines.join("\n"));
  const err = await introspect(file, opts(dir)).catch((e: Error) => e);
  expect(err).toBeInstanceOf(Error);
  expect((err as Error).message).toMatch(
    /Line 30002 has a value that doesn't fit its column's detected type/,
  );
  expect((err as Error).message).not.toContain("secret");
  expect((err as Error).message).not.toContain('"id"');
  const text = await introspect(file, opts(dir, { allText: true }));
  expect(text.catalog.tables[0]?.rowCount).toBe(30_001);
  expect(csvErrorMessage(new Error("Conversion Error: Could not convert string 'Alice'"))).toBe(
    "The file doesn't match its detected format. Change the read settings or read every column as text.",
  );
});

test("folders add no columns", async () => {
  const dir = work();
  mkdirSync(join(dir, "region=eu"));
  const file = join(dir, "region=eu/sales.csv");
  csv(file, CUSTOMERS);
  const { catalog } = await introspect(file, opts(dir));
  expect(catalog.tables[0]?.columns.map((c) => c.name)).toEqual(["customer_id", "customer_name"]);
});

test("the fingerprint follows structure, not data", async () => {
  const dir = work();
  const file = join(dir, "o.csv");
  csv(file, ORDERS);
  const a = fingerprint((await introspect(file, opts(dir))).catalog);
  csv(file, `${ORDERS}\n100,1,2.5,2024-02-01,x`);
  expect(fingerprint((await introspect(file, opts(dir))).catalog)).toBe(a);
  expect(fingerprint(await structure(file, opts(dir)))).toBe(a);
  csv(file, ORDERS.replace(",note", "").replace(/,"n, \d+"/g, ""));
  expect(fingerprint(await structure(file, opts(dir)))).not.toBe(a);
});

test("joins between CSV files are inferred from measured uniqueness", async () => {
  const dir = work();
  csv(join(dir, "orders.csv"), ORDERS);
  csv(join(dir, "customers.csv"), CUSTOMERS);
  const o = await introspect(join(dir, "orders.csv"), opts(dir));
  const c = await introspect(join(dir, "customers.csv"), opts(dir));
  const def = infer({ orders: o, customers: c });
  expect(def.joins.map((j) => [j.from.table.table, j.to.table.table])).toContainEqual([
    "orders",
    "customers",
  ]);
});

test("queries read with the recorded dialect; only opened files are readable", async () => {
  const dir = work();
  csv(join(dir, "orders.csv"), ORDERS);
  csv(join(dir, "sibling.csv"), CUSTOMERS);
  csv(join(dir, "customers.csv"), CUSTOMERS);
  const { csvDialect } = await introspect(join(dir, "orders.csv"), opts(dir));
  const { dir: samples } = await smallSamples();
  if (!csvDialect) throw new Error("no dialect");
  await connect(async (con) => {
    const opened = await openSources(con, [
      {
        alias: "o",
        path: join(dir, "orders.csv"),
        roots: [dir],
        format: "csv",
        dialect: csvDialect,
      },
      { alias: "c", path: join(dir, "customers.csv"), roots: [dir], format: "csv" },
      { alias: "retail", path: join(samples, "retail.duckdb"), roots: [samples] },
    ]);
    expect(opened.map((s) => s.format)).toEqual(["csv", "csv", "duckdb"]);
    expect(opened[0]?.dialect).toEqual(csvDialect);
    expect(
      await rows(
        con,
        `SELECT customer_name, sum(amount)::DOUBLE FROM o.main.orders
         JOIN c.main.customers USING (customer_id) GROUP BY 1 ORDER BY 1 LIMIT 1`,
      ),
    ).toEqual([["Customer 0", 1425]]);
    expect(await rows(con, "SELECT count(*) > 0 FROM retail.main.sales")).toEqual([[true]]);
    const refused = (sql: string) =>
      expect(con.run(sql)).rejects.toThrow(/Permission|disabled|lock/);
    await refused(`SELECT * FROM read_csv('${join(dir, "sibling.csv")}')`);
    await refused(`SELECT * FROM read_csv('${dir}/*.csv')`);
    await refused("SELECT * FROM read_csv('/etc/passwd')");
  });
  // Rows that no longer fit the recorded types fail the query, not silently change columns.
  csv(join(dir, "orders.csv"), `${ORDERS}\nx,1,1,2024-01-01,y`);
  await connect(async (con) => {
    await openSources(con, [
      {
        alias: "o",
        path: join(dir, "orders.csv"),
        roots: [dir],
        format: "csv",
        dialect: csvDialect,
      },
    ]);
    await expect(con.run("SELECT sum(order_id) FROM o.main.orders")).rejects.toThrow(
      /CSV Error on Line|Could not convert/,
    );
  });
});

test("a recorded dialect is validated before it reaches SQL", async () => {
  const dir = work();
  csv(join(dir, "o.csv"), CUSTOMERS);
  const { csvDialect } = await introspect(join(dir, "o.csv"), opts(dir));
  if (!csvDialect) throw new Error("no dialect");
  const bad = [
    { ...csvDialect, columns: [{ name: "x", type: "VARCHAR'); COPY x TO '/tmp/x" }] },
    { ...csvDialect, delimiter: "ab" },
    { ...csvDialect, columns: [] },
  ];
  for (const dialect of bad)
    await connect(async (con) => {
      await expect(
        openSources(con, [
          { alias: "o", path: join(dir, "o.csv"), roots: [dir], format: "csv", dialect },
        ]),
      ).rejects.toThrow(/recorded format/);
    });
  expect(
    readCsvSql("/x/it's.csv", { ...csvDialect, columns: [{ name: "a'b", type: "VARCHAR" }] }),
  ).toContain("'a''b': 'VARCHAR'");
});

test("a CSV source whose file is now DuckDB or Parquet, or has pattern characters, is refused", async () => {
  const dir = work();
  await parquet(join(dir, "p.csv"));
  await expect(introspect(join(dir, "p.csv"), opts(dir))).rejects.toThrow(/Not a CSV file/);
  for (const name of ["a*.csv", "a?.csv", "a[1].csv"]) {
    csv(join(dir, name), CUSTOMERS);
    await expect(introspect(join(dir, name), opts(dir))).rejects.toThrow(/CSV file whose path/);
  }
});

test("swaps for links out of the allowed folders are refused", async () => {
  const outside = work();
  csv(join(outside, "o.csv"), CUSTOMERS);
  const dir = work();
  const file = join(dir, "o.csv");
  csv(file, ORDERS);
  const swap = () => {
    rmSync(file);
    symlinkSync(join(outside, "o.csv"), file);
  };
  await expect(introspect(file, { ...opts(dir), beforeOpen: swap })).rejects.toThrow(/outside/);
  await expect(probe(file, opts(dir))).rejects.toThrow(/outside/);
  const again = work();
  const f2 = join(again, "o.csv");
  csv(f2, ORDERS);
  await connect(async (con) => {
    await openSources(con, [{ alias: "o", path: f2, roots: [again], format: "csv" }]);
    rmSync(f2);
    symlinkSync(join(outside, "o.csv"), f2);
    await expect(con.run("SELECT * FROM o.main.o")).rejects.toThrow(/Permission/);
  });
});

test("limits on columns are named when detection hits them", async () => {
  const dir = work();
  csv(join(dir, "long.csv"), `${"x".repeat(300)},b\n1,2`);
  await expect(introspect(join(dir, "long.csv"), opts(dir))).rejects.toThrow(
    /column name is longer than 255 characters/,
  );
});
