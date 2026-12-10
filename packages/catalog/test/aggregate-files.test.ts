import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { AggregateOpenError, openSources } from "../src/index.ts";

async function makeDb(path: string, statements: string[]) {
  const db = await DuckDBInstance.create(path);
  const con = await db.connect();
  for (const s of statements) await con.run(s);
  con.closeSync();
  db.closeSync();
}

async function withConnection<T>(
  fn: (con: Awaited<ReturnType<DuckDBInstance["connect"]>>) => Promise<T>,
) {
  const db = await DuckDBInstance.create(":memory:");
  const con = await db.connect();
  try {
    return await fn(con);
  } finally {
    con.closeSync();
    db.closeSync();
  }
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "quackui-aggfiles-"));
  const dir = join(root, "aggregates");
  mkdirSync(join(dir, "a1"), { recursive: true });
  return { root, dir, file: join(dir, "a1", "b1.duckdb") };
}

test("an aggregate file is attached read-only and stays unchanged", async () => {
  const { dir, file } = fixture();
  await makeDb(file, ["CREATE TABLE agg AS SELECT 1 AS g0, 10 AS s0"]);
  const before = readFileSync(file);
  const mtime = statSync(file).mtimeMs;
  await withConnection(async (con) => {
    await openSources(con, [], undefined, [{ alias: "_agg0", path: file, root: dir }]);
    const r = await con.runAndReadAll("SELECT s0 FROM _agg0.main.agg");
    expect(r.getRows()).toEqual([[10]]);
    await expect(con.run("INSERT INTO _agg0.main.agg VALUES (2, 20)")).rejects.toThrow();
    await expect(con.run(`COPY (SELECT 1) TO '${file}' (FORMAT parquet)`)).rejects.toThrow();
    await expect(con.run(`ATTACH '${file}' AS w`)).rejects.toThrow();
  });
  expect(readFileSync(file).equals(before)).toBe(true);
  expect(statSync(file).mtimeMs).toBe(mtime);
});

test("a file outside the aggregates folder, or a missing one, is refused as an aggregate error", async () => {
  const { root, dir } = fixture();
  const outside = join(root, "outside.duckdb");
  await makeDb(outside, ["CREATE TABLE agg AS SELECT 1 AS g0"]);
  const link = join(dir, "a1", "link.duckdb");
  symlinkSync(outside, link);
  for (const path of [outside, link, join(dir, "a1", "missing.duckdb")])
    await withConnection(async (con) => {
      await expect(
        openSources(con, [], undefined, [{ alias: "_agg0", path, root: dir }]),
      ).rejects.toBeInstanceOf(AggregateOpenError);
    });
});
