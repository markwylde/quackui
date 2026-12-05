import { realpathSync, statSync } from "node:fs";
import { basename } from "node:path";
import type { DuckDBConnection } from "@duckdb/node-api";
import {
  type CsvDialect,
  CsvDialectSchema,
  type CsvSettings,
  CsvSettingsSchema,
  defaultAlias,
} from "@quackui/shared";
import { detectFormat, formatOfName, isContained, type SourceFormat } from "./discover.ts";

export class IntrospectError extends Error {}

export type SourceFile = {
  alias: string;
  path: string;
  /** The resolved file must stay inside one of these directories when it is opened. */
  roots: string[];
  /**
   * The format the registered name says. CSV has no marker in its contents, so a CSV source must
   * say so; left out, the format is read from the contents (or, failing that, the path's name).
   */
  format?: SourceFormat;
  /** CSV: detect the dialect, honouring these settings (introspection, structure checks, probes). */
  settings?: CsvSettings;
  /** CSV: read with exactly this recorded dialect (queries). Wins over `settings`. */
  dialect?: CsvDialect;
};

export type OpenedSource = { format: SourceFormat; dialect?: CsvDialect };

export const ident = (s: string) => `"${s.replaceAll('"', '""')}"`;
const lit = (s: string) => `'${s.replaceAll("'", "''")}'`;

/** `read_parquet` and `read_csv` treat these as patterns and offers no escape that `allowed_paths` accepts. */
const GLOB = /[*?[]/;

type Resolved = Omit<SourceFile, "format"> & { real: string; format: SourceFormat };

/**
 * Expose source files read-only under their aliases, then seal the instance: no external access
 * beyond the Parquet and CSV files opened here, and no configuration changes. DuckDB files are
 * attached READ_ONLY; a Parquet or CSV file is a view in an attached in-memory database, since
 * DuckDB reopens it on every scan. A CSV view reads with a fixed dialect: the recorded one, or one
 * detected here.
 *
 * `allowed_paths` would also let a COPY write to those files, so callers that run SQL
 * they did not write themselves must only run SELECT statements.
 */
export async function openSources(
  con: DuckDBConnection,
  sources: SourceFile[],
  /** Test hook: runs after the containment check, just before DuckDB opens anything. */
  beforeOpen?: () => void | Promise<void>,
): Promise<OpenedSource[]> {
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
  const files = resolved.filter((s) => s.format !== "duckdb");
  if (files.length) await allowOnly(con, [...new Set(files.map((s) => s.real))]);
  await con.run("SET enable_external_access = false");
  // Created once sealed, so reading the files' schemas is confined like reading their rows.
  const dialects = new Map<Resolved, CsvDialect>();
  for (const s of files)
    await each(s, async () => {
      if (s.format === "parquet") return createParquetView(con, s);
      const dialect = s.dialect ? recorded(s.dialect) : await sniffCsv(con, s.real, s.settings);
      dialects.set(s, dialect);
      await createCsvView(con, s, dialect);
    });
  await con.run("SET lock_configuration = true");
  return resolved.map((s) => {
    const dialect = dialects.get(s);
    return dialect ? { format: s.format, dialect } : { format: s.format };
  });
}

function resolve(s: SourceFile): Resolved {
  const real = resolveContained(s.path, s.roots);
  const contents = detectFormat(real);
  let format: SourceFormat | null = contents;
  if (s.format === "csv" || (!s.format && !contents && formatOfName(s.path) === "csv")) {
    // A CSV source whose file now holds DuckDB or Parquet is not read as text.
    if (contents) throw new IntrospectError("Not a CSV file");
    format = "csv";
  }
  if (!format) throw new IntrospectError("Not a DuckDB database, Parquet file or CSV file");
  if (format !== "duckdb" && GLOB.test(real))
    throw new IntrospectError(
      `QuackUI can't read a ${format === "csv" ? "CSV" : "Parquet"} file whose path contains *, ? or [. Rename it and rescan.`,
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

/** The one table of a Parquet or CSV source. From the registered path, not a symlink's target. */
export const fileTable = (path: string) => defaultAlias(basename(path));

/** DuckDB's message without the excerpt of our own SQL it appends. */
const reason = (e: unknown) => ((e as Error).message.split("\n")[0] ?? "").trim();

async function createParquetView(con: DuckDBConnection, s: Resolved) {
  try {
    await con.run(
      `CREATE VIEW ${ident(s.alias)}.main.${ident(fileTable(s.path))} AS
       SELECT * FROM read_parquet(${lit(s.real)}, hive_partitioning = false)`,
    );
  } catch (e) {
    throw new IntrospectError(`Could not open the Parquet file: ${reason(e)}`);
  }
}

/**
 * A CSV read error without the row values DuckDB quotes: the line number and, for a value that does
 * not fit a column's type, the column and type.
 */
export function csvErrorMessage(e: unknown): string {
  const lines = ((e as Error).message ?? String(e)).split("\n");
  const first = (lines[0] ?? "").replace(/^(Conversion|Invalid Input) Error: /, "").trim();
  const line = /CSV Error on Line: (\d+)/.exec(first)?.[1];
  const conv = lines
    .map((l) =>
      /^Error when converting column "(.{1,255}?)"\..* to '([A-Z ()0-9,]{1,64})'$/.exec(l),
    )
    .find(Boolean);
  if (line && conv)
    return `Line ${line}: a value in column "${conv[1]}" is not a ${conv[2]}. Change the read settings or read every column as text.`;
  if (line)
    return `Line ${line} could not be read. Change the read settings or read every column as text.`;
  return first.replace(/Original Line:.*$/s, "").slice(0, 300);
}

/** True when DuckDB failed reading a CSV row with the dialect it was given. */
export const isCsvReadError = (e: unknown) =>
  /CSV Error on Line|Could not convert string/.test((e as Error).message ?? "");

/** Escaped text for `new_line`, which DuckDB takes as `\n`, `\r` or `\r\n` spelled out. */
const NEW_LINE_SQL: Record<CsvDialect["newLine"], string> = {
  "\n": "\\n",
  "\r": "\\r",
  "\r\n": "\\r\\n",
};

/** A dialect loaded back from storage is checked again, so nothing unvalidated reaches SQL. */
function recorded(dialect: CsvDialect): CsvDialect {
  const parsed = CsvDialectSchema.safeParse(dialect);
  if (!parsed.success)
    throw new IntrospectError("The CSV file's recorded format is invalid; rescan it");
  return parsed.data;
}

/** read_csv options from validated settings; each value a literal, never raw SQL. */
function settingOptions(settings: CsvSettings | undefined): string[] {
  const s = CsvSettingsSchema.parse(settings ?? {});
  const out: string[] = [];
  if (s.delimiter !== undefined) out.push(`delim = ${lit(s.delimiter)}`);
  if (s.quote !== undefined) out.push(`quote = ${lit(s.quote)}`);
  if (s.escape !== undefined) out.push(`escape = ${lit(s.escape)}`);
  if (s.header !== undefined) out.push(`header = ${s.header}`);
  if (s.skipRows !== undefined) out.push(`skip = ${s.skipRows}`);
  if (s.nullString !== undefined) out.push(`nullstr = ${lit(s.nullString)}`);
  if (s.decimalSeparator !== undefined) out.push(`decimal_separator = ${lit(s.decimalSeparator)}`);
  if (s.dateFormat !== undefined) out.push(`dateformat = ${lit(s.dateFormat)}`);
  if (s.timestampFormat !== undefined) out.push(`timestampformat = ${lit(s.timestampFormat)}`);
  if (s.encoding !== undefined) out.push(`encoding = ${lit(s.encoding)}`);
  if (s.allText) out.push("all_varchar = true");
  return out;
}

const sniffed = (v: unknown) => (v === null || v === undefined || v === "(empty)" ? "" : String(v));
const NEW_LINES: Record<string, CsvDialect["newLine"]> = {
  "\\n": "\n",
  "\\r": "\r",
  "\\r\\n": "\r\n",
};

/** Detect a CSV file's dialect and columns, honouring the settings given. */
export async function sniffCsv(
  con: DuckDBConnection,
  real: string,
  settings: CsvSettings | undefined,
): Promise<CsvDialect> {
  const s = CsvSettingsSchema.parse(settings ?? {});
  if (statSync(real, { throwIfNoEntry: false })?.size === 0)
    throw new IntrospectError("The CSV file is empty");
  const options = [...settingOptions(s), "hive_partitioning = false"];
  let row: Record<string, unknown> | undefined;
  try {
    const r = await con.runAndReadAll(
      `SELECT Delimiter, Quote, Escape, NewLineDelimiter, SkipRows, HasHeader, DateFormat,
              TimestampFormat, Columns
       FROM sniff_csv(${[lit(real), ...options].join(", ")})`,
    );
    row = r.getRowObjectsJson()[0] as Record<string, unknown> | undefined;
  } catch (e) {
    throw new IntrospectError(`Could not read the CSV file: ${csvErrorMessage(e)}`);
  }
  const columns = ((row?.Columns as { name: unknown; type: unknown }[] | undefined) ?? []).map(
    (c) => ({ name: String(c.name), type: String(c.type) }),
  );
  if (!row || !columns.length)
    throw new IntrospectError("Could not read the CSV file: no columns found");
  const dialect = {
    delimiter: sniffed(row.Delimiter),
    quote: sniffed(row.Quote),
    escape: sniffed(row.Escape),
    newLine: NEW_LINES[sniffed(row.NewLineDelimiter)] ?? "\n",
    skipRows: Number(row.SkipRows ?? 0),
    header: row.HasHeader === true,
    dateFormat: row.DateFormat ? String(row.DateFormat) : null,
    timestampFormat: row.TimestampFormat ? String(row.TimestampFormat) : null,
    decimalSeparator: s.decimalSeparator ?? ".",
    nullString: s.nullString ?? "",
    encoding: s.encoding ?? "utf-8",
    columns,
  };
  const parsed = CsvDialectSchema.safeParse(dialect);
  if (!parsed.success) {
    const bad = columns.find(
      (c) => !CsvDialectSchema.shape.columns.element.shape.type.safeParse(c.type).success,
    );
    throw new IntrospectError(
      bad
        ? `Could not read the CSV file: column "${bad.name.slice(0, 64)}" has unsupported type ${bad.type.slice(0, 64)}`
        : "Could not read the CSV file: its format could not be detected",
    );
  }
  return parsed.data;
}

/** The read_csv call for a recorded dialect: nothing is detected again. */
export function readCsvSql(real: string, d: CsvDialect): string {
  const columns = d.columns.map((c) => `${lit(c.name)}: ${lit(c.type)}`).join(", ");
  const options = [
    lit(real),
    "auto_detect = false",
    `delim = ${lit(d.delimiter)}`,
    `quote = ${lit(d.quote)}`,
    `escape = ${lit(d.escape)}`,
    `new_line = ${lit(NEW_LINE_SQL[d.newLine])}`,
    `skip = ${d.skipRows}`,
    `header = ${d.header}`,
    `columns = {${columns}}`,
    `decimal_separator = ${lit(d.decimalSeparator)}`,
    `nullstr = ${lit(d.nullString)}`,
    `encoding = ${lit(d.encoding)}`,
    "hive_partitioning = false",
    "filename = false",
  ];
  if (d.dateFormat) options.push(`dateformat = ${lit(d.dateFormat)}`);
  if (d.timestampFormat) options.push(`timestampformat = ${lit(d.timestampFormat)}`);
  return `read_csv(${options.join(", ")})`;
}

async function createCsvView(con: DuckDBConnection, s: Resolved, dialect: CsvDialect) {
  try {
    await con.run(
      `CREATE VIEW ${ident(s.alias)}.main.${ident(fileTable(s.path))} AS
       SELECT * FROM ${readCsvSql(s.real, dialect)}`,
    );
  } catch (e) {
    throw new IntrospectError(`Could not read the CSV file: ${csvErrorMessage(e)}`);
  }
}
