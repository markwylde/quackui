import { expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discover, hasDuckDBHeader } from "../src/index.ts";
import { smallSamples } from "./fixtures.ts";

test("discovers nested DuckDB files and skips impostors, hidden entries and escaping links", async () => {
  const { dir: samples } = await smallSamples();
  const root = mkdtempSync(join(tmpdir(), "quackui-discover-"));
  const outside = mkdtempSync(join(tmpdir(), "quackui-outside-"));
  mkdirSync(join(root, "finance/2024"), { recursive: true });
  mkdirSync(join(root, ".hidden"));
  copyFileSync(join(samples, "retail.duckdb"), join(root, "finance/2024/ledger.duckdb"));
  copyFileSync(join(samples, "retail.duckdb"), join(root, ".hidden/secret.duckdb"));
  copyFileSync(join(samples, "retail.duckdb"), join(root, "retail.duckdb.tmp-1234"));
  copyFileSync(join(samples, "retail.duckdb"), join(outside, "elsewhere.duckdb"));
  writeFileSync(join(root, "notes.duckdb"), "just some text, definitely not a database");
  writeFileSync(
    join(root, "app.db"),
    Buffer.concat([Buffer.from("SQLite format 3\0"), Buffer.alloc(100)]),
  );
  symlinkSync(join(outside, "elsewhere.duckdb"), join(root, "escape.duckdb"));
  symlinkSync(outside, join(root, "linked-dir"));
  symlinkSync(join(root, "finance/2024/ledger.duckdb"), join(root, "inside-link.ddb"));

  const found = discover(root).map((c) => c.relativePath);
  expect(found).toEqual(["finance/2024/ledger.duckdb", "inside-link.ddb"]);
  expect(hasDuckDBHeader(join(root, "app.db"))).toBe(false);
});

test("a missing root yields nothing", () => {
  expect(discover("/definitely/not/here")).toEqual([]);
});
