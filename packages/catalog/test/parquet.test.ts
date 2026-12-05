import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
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
import { type DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import {
  detectFormat,
  discover,
  fingerprint,
  infer,
  introspect,
  openSources,
  probe,
  structure,
} from "../src/index.ts";
import { smallSamples } from "./fixtures.ts";

const ORDERS = `SELECT i AS order_id, i % 5 AS customer_id, i * 1.5::DOUBLE AS amount,
                DATE '2024-01-01' + i::INTEGER AS ordered FROM range(100) r(i)`;
const CUSTOMERS = "SELECT i AS customer_id, 'Customer ' || i AS customer_name FROM range(5) r(i)";

const work = () => mkdtempSync(join(tmpdir(), "quackui-parquet-"));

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

/** Written under a plain name first: COPY would otherwise treat odd names specially. */
async function parquet(path: string, select: string, options = "") {
  const tmp = join(work(), "t.parquet");
  await connect((con) => con.run(`COPY (${select}) TO '${tmp}' (FORMAT parquet${options})`));
  copyFileSync(tmp, path);
}

const rows = async (con: DuckDBConnection, sql: string) =>
  (await con.runAndReadAll(sql)).getRowsJson();

test("discovery needs the extension and both markers", async () => {
  const root = work();
  const outside = work();
  const { dir: samples } = await smallSamples();
  mkdirSync(join(root, "finance"));
  await parquet(join(root, "finance/orders.parquet"), ORDERS);
  await parquet(join(root, "UPPER.PARQUET"), ORDERS);
  await parquet(join(root, "no-extension"), ORDERS);
  await parquet(join(root, "claims.duckdb"), ORDERS);
  await parquet(join(outside, "elsewhere.parquet"), ORDERS);
  copyFileSync(join(samples, "retail.duckdb"), join(root, "claims.parquet"));
  writeFileSync(join(root, "notes.parquet"), "just some text, definitely not columnar");
  writeFileSync(join(root, "tiny.parquet"), "PAR1");
  writeFileSync(join(root, "encrypted.parquet"), `PARE${"x".repeat(50)}PARE`);
  const whole = readFileSync(join(root, "UPPER.PARQUET"));
  writeFileSync(join(root, "copying.parquet"), whole.subarray(0, whole.length - 10));
  symlinkSync(join(outside, "elsewhere.parquet"), join(root, "escape.parquet"));
  symlinkSync(join(root, "UPPER.PARQUET"), join(root, "inside.parquet"));

  expect(discover(root).map((c) => c.relativePath)).toEqual([
    "UPPER.PARQUET",
    "finance/orders.parquet",
    "inside.parquet",
  ]);
  expect(detectFormat(join(root, "claims.duckdb"))).toBe("parquet");
  expect(detectFormat(join(root, "claims.parquet"))).toBe("duckdb");
});

test("the catalog is one table with the file's columns and statistics", async () => {
  const dir = work();
  const file = join(dir, "Sales 2024.parquet");
  await parquet(
    file,
    `SELECT *, [1] AS tags, {'a': 1} AS extra, NULL::VARCHAR AS note FROM (${ORDERS})`,
  );
  const before = [
    createHash("sha256").update(readFileSync(file)).digest("hex"),
    statSync(file).mtimeMs,
  ];
  const { catalog, stats } = await introspect(file, { roots: [dir] });
  expect(catalog.tables).toHaveLength(1);
  const t = catalog.tables[0]!;
  expect(t).toMatchObject({
    schema: "main",
    name: "sales_2024",
    rowCount: 100,
    comment: null,
    primaryKey: null,
    uniqueKeys: [],
    foreignKeys: [],
  });
  expect(t.columns.map((c) => [c.name, c.type, c.nullable, c.supported])).toEqual([
    ["order_id", "BIGINT", true, true],
    ["customer_id", "BIGINT", true, true],
    ["amount", "DOUBLE", true, true],
    ["ordered", "DATE", true, true],
    ["tags", "INTEGER[]", true, false],
    ["extra", "STRUCT(a INTEGER)", true, false],
    ["note", "VARCHAR", true, true],
  ]);
  const s = stats.columns["main.sales_2024"]!;
  expect(s.order_id?.unique).toBe(true);
  expect(s.customer_id?.unique).not.toBe(true);
  expect(s.ordered).toMatchObject({ min: "2024-01-01", max: "2024-04-09" });
  expect(s.note?.nullFraction).toBe(1);
  expect(await probe(file, { roots: [dir] })).toBe(1);
  expect([
    createHash("sha256").update(readFileSync(file)).digest("hex"),
    statSync(file).mtimeMs,
  ]).toEqual(before);
});

test("an empty file, quotes and a symbolic link are fine; folders add no columns", async () => {
  const dir = work();
  mkdirSync(join(dir, "year=2024"));
  const part = join(dir, 'year=2024/it\'s "part".parquet');
  await parquet(part, `SELECT * FROM (${ORDERS}) WHERE false`);
  const { catalog } = await introspect(part, { roots: [dir] });
  expect(catalog.tables[0]).toMatchObject({ name: "it_s_part", rowCount: 0 });
  expect(catalog.tables[0]!.columns.map((c) => c.name)).not.toContain("year");
  expect(await probe(part, { roots: [dir] })).toBe(1);

  symlinkSync(part, join(dir, "latest.parquet"));
  const linked = await introspect(join(dir, "latest.parquet"), { roots: [dir] });
  expect(linked.catalog.tables[0]!.name).toBe("latest");
});

test("the fingerprint follows structure, not data", async () => {
  const dir = work();
  const file = join(dir, "orders.parquet");
  const print = async (select: string) => {
    await parquet(file, select);
    return fingerprint((await introspect(file, { roots: [dir] })).catalog);
  };
  const first = await print(ORDERS);
  expect(await print(`SELECT * FROM (${ORDERS}) LIMIT 7`)).toBe(first);
  expect(fingerprint(await structure(file, { roots: [dir] }))).toBe(first);
  expect(await print(`SELECT * EXCLUDE (amount) FROM (${ORDERS})`)).not.toBe(first);
});

test("joins between files are inferred from measured uniqueness", async () => {
  const dir = work();
  await parquet(join(dir, "orders.parquet"), ORDERS);
  await parquet(join(dir, "customers.parquet"), CUSTOMERS);
  const orders = await introspect(join(dir, "orders.parquet"), { roots: [dir] });
  const customers = await introspect(join(dir, "customers.parquet"), { roots: [dir] });
  const def = infer({ orders, customers });
  expect(def.joins.map((j) => [j.from.table.table, j.to.table.table])).toContainEqual([
    "orders",
    "customers",
  ]);
});

test("corrupt files are refused", async () => {
  const dir = work();
  const file = join(dir, "orders.parquet");
  await parquet(file, ORDERS);
  const whole = readFileSync(file);
  const footer = Buffer.from(whole);
  footer.fill(0xff, whole.length - 200, whole.length - 8);
  writeFileSync(file, footer);
  await expect(introspect(file, { roots: [dir] })).rejects.toThrow(/Parquet/);
  await expect(probe(file, { roots: [dir] })).rejects.toThrow(/Parquet/);
  const data = Buffer.from(whole);
  data.fill(0xff, 4, 300);
  writeFileSync(file, data);
  await expect(introspect(file, { roots: [dir] })).rejects.toThrow();
  await expect(probe(file, { roots: [dir] })).rejects.toThrow();
});

test("pattern characters are refused, and no other file is read instead", async () => {
  const dir = work();
  await parquet(join(dir, "a1.parquet"), ORDERS);
  for (const name of ["a*.parquet", "a?.parquet", "a[1].parquet"]) {
    await parquet(join(dir, name), CUSTOMERS);
    await expect(introspect(join(dir, name), { roots: [dir] })).rejects.toThrow(/Rename it/);
  }
});

test("only the opened files can be read", async () => {
  const dir = work();
  for (const n of ["orders", "more", "sibling"])
    await parquet(join(dir, `${n}.parquet`), n === "more" ? CUSTOMERS : ORDERS);
  const { dir: samples } = await smallSamples();
  await connect(async (con) => {
    const formats = await openSources(con, [
      { alias: "o", path: join(dir, "orders.parquet"), roots: [dir] },
      { alias: "again", path: join(dir, "orders.parquet"), roots: [dir] },
      { alias: 'we"ird', path: join(dir, "more.parquet"), roots: [dir] },
      { alias: "retail", path: join(samples, "retail.duckdb"), roots: [samples] },
    ]);
    expect(formats.map((f) => f.format)).toEqual(["parquet", "parquet", "parquet", "duckdb"]);
    expect(
      await rows(
        con,
        `SELECT customer_name, count(*)::INTEGER FROM o.main.orders
         JOIN "we""ird".main.more USING (customer_id) GROUP BY 1 ORDER BY 1 LIMIT 1`,
      ),
    ).toEqual([["Customer 0", 20]]);
    expect(await rows(con, "SELECT count(*)::INTEGER FROM again.main.orders")).toEqual([[100]]);
    expect(await rows(con, "SELECT count(*) > 0 FROM retail.main.sales")).toEqual([[true]]);
    const refused = (sql: string) =>
      expect(con.run(sql)).rejects.toThrow(/Permission|disabled|lock/);
    await refused(`SELECT * FROM read_parquet('${join(dir, "sibling.parquet")}')`);
    await refused(`SELECT * FROM read_parquet('${dir}/*.parquet')`);
    await refused("SELECT * FROM read_text('/etc/passwd')");
    await refused(`ATTACH '${join(samples, "web_analytics.duckdb")}' AS w`);
    await refused("SET enable_external_access = true");
    await refused("SET allowed_paths = ['/etc/passwd']");
  });
});

test("errors name the source when there are several", async () => {
  const dir = work();
  await parquet(join(dir, "orders.parquet"), ORDERS);
  await connect(async (con) => {
    await expect(
      openSources(con, [
        { alias: "o", path: join(dir, "orders.parquet"), roots: [dir] },
        { alias: "gone", path: join(dir, "gone.parquet"), roots: [dir] },
      ]),
    ).rejects.toThrow("gone: File not found");
  });
});

test("swaps for links out of the allowed folders are refused", async () => {
  const outside = work();
  await parquet(join(outside, "orders.parquet"), CUSTOMERS);
  const setup = async () => {
    const dir = work();
    mkdirSync(join(dir, "sub"));
    const file = join(dir, "sub/orders.parquet");
    await parquet(file, ORDERS);
    return {
      dir,
      file,
      swapFile: () => {
        rmSync(file);
        symlinkSync(join(outside, "orders.parquet"), file);
      },
      swapParent: () => {
        renameSync(join(dir, "sub"), join(dir, "old"));
        symlinkSync(outside, join(dir, "sub"));
      },
    };
  };
  for (const swap of ["swapFile", "swapParent"] as const) {
    // Between the check and the open.
    const a = await setup();
    await expect(introspect(a.file, { roots: [a.dir], beforeOpen: a[swap] })).rejects.toThrow(
      /outside/,
    );
    await expect(probe(a.file, { roots: [a.dir] })).rejects.toThrow(/outside/);
    // After the open, before a query reads it.
    const b = await setup();
    await connect(async (con) => {
      await openSources(con, [{ alias: "o", path: b.file, roots: [b.dir] }]);
      b[swap]();
      await expect(con.run("SELECT * FROM o.main.orders")).rejects.toThrow(/Permission/);
    });
  }
});
