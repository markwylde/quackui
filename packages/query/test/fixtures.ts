import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { infer, introspect, openSources, type SourceCatalogs } from "@quackui/catalog";
import { ensureSamples } from "@quackui/seed";
import type { ModelDefinition, QuerySpecInput } from "@quackui/shared";
import {
  ALL_COLUMNS,
  type ColumnAccess,
  QuerySpecSchema,
  type RowFilter,
  UNRESTRICTED,
} from "@quackui/shared";
import { compile } from "../src/index.ts";

export type Fixture = {
  files: Record<string, string>;
  root: string;
  catalogs: SourceCatalogs;
  def: ModelDefinition;
};

let samples: Promise<Fixture> | null = null;

/** Small retail + web samples and the inferred (all reviewed) model over both. */
export function sampleModel(): Promise<Fixture> {
  samples ??= (async () => {
    const dir = mkdtempSync(join(tmpdir(), "quackui-query-"));
    await ensureSamples({ dir, scale: "small" });
    const files = { retail: join(dir, "retail.duckdb"), web: join(dir, "web_analytics.duckdb") };
    return fixtureFrom(dir, files);
  })();
  return samples;
}

export async function fixtureFrom(root: string, files: Record<string, string>): Promise<Fixture> {
  const catalogs: SourceCatalogs = {};
  for (const [alias, file] of Object.entries(files)) {
    const r = await introspect(file, { roots: [root] });
    catalogs[alias] = { catalog: r.catalog, stats: r.stats };
  }
  return { files, root, catalogs, def: infer(catalogs) };
}

export async function makeDb(path: string, statements: string[]) {
  const db = await DuckDBInstance.create(path);
  const con = await db.connect();
  for (const s of statements) await con.run(s);
  con.closeSync();
  db.closeSync();
}

const plain = (v: unknown): unknown => {
  if (typeof v === "bigint") return Number(v);
  if (v && typeof v === "object" && "toDouble" in v)
    return (v as { toDouble(): number }).toDouble();
  if (v && typeof v === "object") return String(v);
  return v;
};

/** Run SQL with the fixture's files attached under their aliases. */
export async function runSql(
  f: Fixture,
  sql: string,
  params: unknown[] = [],
): Promise<unknown[][]> {
  const db = await DuckDBInstance.create(":memory:", { threads: "1" });
  const con = await db.connect();
  try {
    await con.run("SET TimeZone = 'UTC'");
    await openSources(
      con,
      Object.entries(f.files).map(([alias, path]) => ({ alias, path, roots: [f.root] })),
    );
    const stmt = await con.prepare(sql);
    params.forEach((p, i) => {
      if (typeof p === "number")
        Number.isSafeInteger(p) ? stmt.bindBigInt(i + 1, BigInt(p)) : stmt.bindDouble(i + 1, p);
      else if (typeof p === "boolean") stmt.bindBoolean(i + 1, p);
      else stmt.bindVarchar(i + 1, String(p));
    });
    const reader = await stmt.runAndReadAll();
    return reader.getRows().map((r) => r.map(plain));
  } finally {
    con.closeSync();
    db.closeSync();
  }
}

/** Compile a spec against the fixture and run it, returning rows (limit + 1 row dropped). */
export async function query(
  f: Fixture,
  input: QuerySpecInput,
  maxRows = 10_000,
  rowFilter: RowFilter = UNRESTRICTED,
  columns: ColumnAccess = ALL_COLUMNS,
) {
  const out = compile(f.def, f.catalogs, QuerySpecSchema.parse(input), {
    maxRows,
    rowFilter,
    columns,
  });
  if ("problems" in out) throw new Error(JSON.stringify(out.problems));
  if ("refusal" in out) throw new Error(out.refusal.code);
  const rows = await runSql(f, out.compiled.sql, out.compiled.params);
  return {
    rows: rows.slice(0, out.compiled.limit),
    truncated: rows.length > out.compiled.limit,
    sql: out.compiled.sql,
    compiled: out.compiled,
  };
}
