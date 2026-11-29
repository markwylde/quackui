import { realpathSync, statSync } from "node:fs";
import { basename } from "node:path";
import type { DuckDBConnection } from "@duckdb/node-api";
import { defaultAlias } from "@quackui/shared";
import { detectFormat, isContained, type SourceFormat } from "./discover.ts";

export class IntrospectError extends Error {}

export type SourceFile = {
  alias: string;
  path: string;
  /** The resolved file must stay inside one of these directories when it is opened. */
  roots: string[];
};

export const ident = (s: string) => `"${s.replaceAll('"', '""')}"`;
const lit = (s: string) => `'${s.replaceAll("'", "''")}'`;

/** `read_parquet` treats these as patterns and offers no escape that `allowed_paths` accepts. */
const GLOB = /[*?[]/;

type Resolved = SourceFile & { real: string; format: SourceFormat };

/**
 * Expose source files read-only under their aliases, then seal the instance: no external access
 * beyond the Parquet files opened here, and no configuration changes. DuckDB files are attached
 * READ_ONLY; a Parquet file is a view in an attached in-memory database, since DuckDB reopens it
 * on every scan.
 *
 * `allowed_paths` would also let a COPY write to those Parquet files, so callers that run SQL
 * they did not write themselves must only run SELECT statements.
 */
export async function openSources(
  con: DuckDBConnection,
  sources: SourceFile[],
  /** Test hook: runs after the containment check, just before DuckDB opens anything. */
  beforeOpen?: () => void | Promise<void>,
): Promise<SourceFormat[]> {
  // With several sources, errors say which one they are about.
  const each = async <T>(s: SourceFile, fn: () => T | Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (sources.length < 2 || !(e instanceof IntrospectError)) throw e;
      throw new IntrospectError(`${s.alias}: ${e.message}`);
    }
  };
  const resolved: Resolved[] = [];
  for (const s of sources) resolved.push(await each(s, () => resolve(s)));
  await beforeOpen?.();
  for (const s of resolved) {
    if (s.format === "duckdb") await each(s, () => attachContained(con, s.real, s.roots, s.alias));
    else await con.run(`ATTACH ':memory:' AS ${ident(s.alias)}`);
  }
  const parquet = resolved.filter((s) => s.format === "parquet");
  if (parquet.length) await allowOnly(con, [...new Set(parquet.map((s) => s.real))]);
  await con.run("SET enable_external_access = false");
  // Created once sealed, so reading the files' schemas is confined like reading their rows.
  for (const s of parquet) await each(s, () => createView(con, s));
  await con.run("SET lock_configuration = true");
  return resolved.map((s) => s.format);
}

function resolve(s: SourceFile): Resolved {
  const real = resolveContained(s.path, s.roots);
  const format = detectFormat(real);
  if (!format) throw new IntrospectError("Not a DuckDB database or Parquet file");
  if (format === "parquet" && GLOB.test(real))
    throw new IntrospectError(
      "QuackUI can't read a Parquet file whose path contains *, ? or [. Rename it and rescan.",
    );
  return { ...s, real, format };
}

/** Resolve every symlink once and require the real path to sit inside a root. */
function resolveContained(path: string, roots: string[]): string {
  let real: string;
  try {
    real = realpathSync(path);
  } catch {
    throw new IntrospectError("File not found");
  }
  if (!isContained(real, roots)) throw new IntrospectError("File is outside the allowed folders");
  return real;
}

/**
 * Attach the already-resolved real path (so swapping the original path for a symlink has no
 * effect), then confirm the path still resolves to itself inside a root and is the same file.
 */
async function attachContained(
  con: DuckDBConnection,
  real: string,
  roots: string[],
  alias: string,
) {
  const before = statSync(real, { throwIfNoEntry: false });
  try {
    await con.run(`ATTACH ${lit(real)} AS ${ident(alias)} (READ_ONLY)`);
  } catch (e) {
    throw new IntrospectError(`Could not open the database: ${(e as Error).message}`);
  }
  let after: ReturnType<typeof statSync> | undefined;
  let stillReal = false;
  try {
    stillReal = realpathSync(real) === real;
    after = statSync(real, { throwIfNoEntry: false });
  } catch {
    stillReal = false;
  }
  if (
    !stillReal ||
    !after ||
    !before ||
    after.ino !== before.ino ||
    after.dev !== before.dev ||
    !isContained(real, roots)
  )
    throw new IntrospectError("File is outside the allowed folders");
}

/**
 * Allow reading exactly these resolved paths. DuckDB resolves symlinks when the setting is made
 * and again on every access, so a path swapped later is refused; one swapped before the setting
 * was made shows up as a different path when read back.
 */
async function allowOnly(con: DuckDBConnection, paths: string[]) {
  await con.run(`SET allowed_paths = [${paths.map(lit).join(", ")}]`);
  const r = await con.runAndReadAll(
    "SELECT unnest(current_setting('allowed_paths'))::VARCHAR AS path",
  );
  const set = r.getRows().map((row) => String(row[0]));
  if (set.length !== paths.length || paths.some((p) => !set.includes(p)))
    throw new IntrospectError("File is outside the allowed folders");
}

/** The one table of a Parquet source. From the registered path, not a symlink's target. */
export const parquetTable = (path: string) => defaultAlias(basename(path));

async function createView(con: DuckDBConnection, s: Resolved) {
  try {
    await con.run(
      `CREATE VIEW ${ident(s.alias)}.main.${ident(parquetTable(s.path))} AS
       SELECT * FROM read_parquet(${lit(s.real)}, hive_partitioning = false)`,
    );
  } catch (e) {
    // Without the excerpt of our own SQL that DuckDB appends.
    const [reason] = (e as Error).message.split("\n");
    throw new IntrospectError(`Could not open the Parquet file: ${reason}`);
  }
}
