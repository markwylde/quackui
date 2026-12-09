import { DuckDBInstance } from "@duckdb/node-api";
import {
  CATALOG_EVIDENCE_VERSION,
  type Catalog,
  type CatalogColumn,
  type CatalogStats,
  type CatalogTable,
  type ColumnStats,
  type CsvDialect,
  type CsvSettings,
  type Dependency,
  type ForeignKey,
  tableKey,
} from "@quackui/shared";
import { hierarchyChains } from "./chains.ts";
import type { FileFormat, SourceFormat } from "./discover.ts";
import {
  csvErrorMessage,
  type FileSourceFile,
  fileTable,
  IntrospectError,
  ident,
  isCsvReadError,
  openSources,
} from "./open.ts";
import { isSupportedType, kindOfType } from "./types.ts";

export const SAMPLE_ROWS = 100_000;
export const EXACT_FD_MAX_ROWS = 5_000_000;
const SAMPLE_SEED = 42;
const MAX_STAT_TEXT = 200;

export type IntrospectOptions = {
  /** The resolved file must stay inside one of these directories when it is opened. */
  roots: string[];
  /** Test hook: runs after the containment check, just before DuckDB opens the file. */
  beforeOpen?: () => void | Promise<void>;
  /** The format the registered name says; required for CSV. */
  format?: FileFormat;
  /** CSV read settings to detect the dialect with. */
  settings?: CsvSettings;
};

export type IntrospectResult = {
  catalog: Catalog;
  stats: CatalogStats;
  /** CSV only: the dialect the catalog was read with. */
  csvDialect?: CsvDialect;
};

const sourceOf = (path: string, opts: IntrospectOptions): FileSourceFile => ({
  alias: "src",
  path,
  roots: opts.roots,
  ...(opts.format ? { format: opts.format } : {}),
  ...(opts.settings ? { settings: opts.settings } : {}),
});

export { IntrospectError };

type Row = Record<string, unknown>;

/**
 * Read the catalog and statistics of a source file without modifying it, in a private in-memory
 * instance with extension autoloading off and no external access beyond that file.
 */
export async function introspect(path: string, opts: IntrospectOptions): Promise<IntrospectResult> {
  const db = await DuckDBInstance.create(":memory:", {
    autoload_known_extensions: "false",
    autoinstall_known_extensions: "false",
    // Single-threaded so reservoir samples are reproducible.
    threads: "1",
  });
  const con = await db.connect();
  const all = async (sql: string): Promise<Row[]> =>
    (await con.runAndReadAll(sql)).getRowObjectsJson() as Row[];
  try {
    const [opened] = await openSources(con, [sourceOf(path, opts)], opts.beforeOpen);
    const format = opened?.format;

    const tables = await readStructure(all, format);
    const stats: CatalogStats = {
      evidenceVersion: CATALOG_EVIDENCE_VERSION,
      columns: {},
      dependencies: [],
      sampled: false,
    };
    try {
      await collect(all, tables, stats);
    } catch (e) {
      // A CSV row that doesn't fit the detected dialect shows up only when the whole file is read.
      if (format === "csv" && isCsvReadError(e))
        throw new IntrospectError(`Could not read the CSV file: ${csvErrorMessage(e)}`);
      throw e;
    }
    return opened?.dialect
      ? { catalog: { tables }, stats, csvDialect: opened.dialect }
      : { catalog: { tables }, stats };
  } finally {
    con.closeSync();
    db.closeSync();
  }
}

async function collect(
  all: (sql: string) => Promise<Row[]>,
  tables: CatalogTable[],
  stats: CatalogStats,
) {
  for (const t of tables) {
    const from = `src.${ident(t.schema)}.${ident(t.name)}`;
    const [countRow] = await all(`SELECT count(*)::BIGINT AS n FROM ${from}`);
    t.rowCount = Number(countRow?.n ?? 0);
    const sampled = t.rowCount > SAMPLE_ROWS;
    if (sampled) stats.sampled = true;
    const sampleFrom = sampled
      ? `(SELECT * FROM ${from} USING SAMPLE reservoir(${SAMPLE_ROWS} ROWS) REPEATABLE (${SAMPLE_SEED}))`
      : from;
    const colStats = await columnStats(all, t, sampleFrom);
    await uniqueness(all, t, from, colStats);
    stats.columns[tableKey(t.schema, t.name)] = colStats;
    const fdSampled = t.rowCount > EXACT_FD_MAX_ROWS;
    stats.dependencies.push(
      ...(await dependencies(all, t, fdSampled ? sampleFrom : from, !fdSampled)),
    );
  }
}

/** Only the structure of a source file: no table is scanned, so row counts are 0. */
export async function structure(path: string, opts: IntrospectOptions): Promise<Catalog> {
  const db = await DuckDBInstance.create(":memory:", {
    autoload_known_extensions: "false",
    autoinstall_known_extensions: "false",
  });
  const con = await db.connect();
  try {
    const [opened] = await openSources(con, [sourceOf(path, opts)], opts.beforeOpen);
    const format = opened?.format;
    const tables = await readStructure(
      async (sql) => (await con.runAndReadAll(sql)).getRowObjectsJson() as Row[],
      format,
    );
    return { tables };
  } finally {
    con.closeSync();
    db.closeSync();
  }
}

/** Cheap check that a file opens read-only as a source. Returns the table count. */
export async function probe(path: string, opts: IntrospectOptions): Promise<number> {
  const db = await DuckDBInstance.create(":memory:", {
    autoload_known_extensions: "false",
    autoinstall_known_extensions: "false",
  });
  const con = await db.connect();
  try {
    const [opened] = await openSources(con, [sourceOf(path, opts)], opts.beforeOpen);
    if (opened?.format === "parquet" || opened?.format === "csv") {
      // Opening reads only the footer or a sample; rows show whether the data itself can be read.
      try {
        await con.run(`SELECT * FROM src.main.${ident(fileTable(path))} LIMIT 100`);
      } catch (e) {
        throw new IntrospectError(
          opened.format === "csv"
            ? `Could not read the CSV file: ${csvErrorMessage(e)}`
            : ((e as Error).message.split("\n")[0] ?? "").trim(),
        );
      }
      return 1;
    }
    const r = await con.runAndReadAll(
      "SELECT count(*)::INTEGER AS n FROM duckdb_tables() WHERE database_name = 'src'",
    );
    return Number((r.getRowObjectsJson()[0] as Row | undefined)?.n ?? 0);
  } finally {
    con.closeSync();
    db.closeSync();
  }
}

async function readStructure(
  all: (sql: string) => Promise<Row[]>,
  format: SourceFormat | undefined,
): Promise<CatalogTable[]> {
  // A DuckDB file's own views are not listed; a Parquet or CSV source is exactly one view.
  const tableRows = await all(
    format === "parquet" || format === "csv"
      ? `SELECT schema_name, view_name AS table_name, comment FROM duckdb_views()
         WHERE database_name = 'src' AND NOT internal`
      : `SELECT schema_name, table_name, comment FROM duckdb_tables()
         WHERE database_name = 'src' AND NOT internal AND NOT temporary
         ORDER BY schema_name, table_name`,
  );
  const colRows = await all(
    `SELECT schema_name, table_name, column_name, data_type, is_nullable, comment
     FROM duckdb_columns() WHERE database_name = 'src' AND NOT internal
     ORDER BY schema_name, table_name, column_index`,
  );
  const conRows = await all(
    `SELECT schema_name, table_name, constraint_type, constraint_column_names,
            referenced_table, referenced_column_names
     FROM duckdb_constraints() WHERE database_name = 'src'
       AND constraint_type IN ('PRIMARY KEY', 'UNIQUE', 'FOREIGN KEY')
     ORDER BY schema_name, table_name, constraint_index`,
  );
  const byKey = new Map<string, CatalogTable>();
  const tables: CatalogTable[] = tableRows.map((r) => {
    const t: CatalogTable = {
      schema: String(r.schema_name),
      name: String(r.table_name),
      comment: emptyToNull(r.comment),
      rowCount: 0,
      columns: [],
      primaryKey: null,
      uniqueKeys: [],
      foreignKeys: [],
    };
    byKey.set(tableKey(t.schema, t.name), t);
    return t;
  });
  for (const r of colRows) {
    const t = byKey.get(tableKey(String(r.schema_name), String(r.table_name)));
    if (!t) continue;
    const type = String(r.data_type);
    const col: CatalogColumn = {
      name: String(r.column_name),
      type,
      nullable: Boolean(r.is_nullable),
      comment: emptyToNull(r.comment),
      supported: isSupportedType(type),
    };
    t.columns.push(col);
  }
  const seenFk = new Set<string>();
  for (const r of conRows) {
    const t = byKey.get(tableKey(String(r.schema_name), String(r.table_name)));
    if (!t) continue;
    const cols = (r.constraint_column_names as string[]) ?? [];
    if (r.constraint_type === "PRIMARY KEY") t.primaryKey = cols;
    else if (r.constraint_type === "UNIQUE") {
      if (!t.uniqueKeys.some((u) => sameList(u, cols))) t.uniqueKeys.push(cols);
    } else {
      const fk: ForeignKey = {
        columns: cols,
        refSchema: t.schema,
        refTable: String(r.referenced_table),
        refColumns: (r.referenced_column_names as string[]) ?? [],
      };
      const k = `${tableKey(t.schema, t.name)}:${JSON.stringify(fk)}`;
      if (seenFk.has(k) || !fk.refColumns.length) continue;
      seenFk.add(k);
      t.foreignKeys.push(fk);
    }
  }
  return tables;
}

export function emptyToNull(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v : null;
}

export function sameList(a: string[], b: string[]) {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

const JS_NUMBER = /^(TINYINT|SMALLINT|INTEGER|INT|UTINYINT|USMALLINT|UINTEGER|FLOAT|REAL|DOUBLE)$/i;

function wireValue(type: string, v: unknown): number | string | boolean | null {
  if (v === null || v === undefined) return null;
  const s = String(v);
  if (/^BOOL/i.test(type)) return s === "true";
  if (JS_NUMBER.test(type.trim())) {
    const n = Number(s);
    return Number.isFinite(n) ? n : s;
  }
  return s.length > MAX_STAT_TEXT ? s.slice(0, MAX_STAT_TEXT) : s;
}

export async function columnStats(
  all: (sql: string) => Promise<Row[]>,
  t: CatalogTable,
  from: string,
): Promise<Record<string, ColumnStats>> {
  const out: Record<string, ColumnStats> = {};
  const cols = t.columns.filter((c) => c.supported);
  if (!cols.length) return out;
  const exprs = [`count(*)::BIGINT AS n`];
  cols.forEach((c, i) => {
    const q = ident(c.name);
    exprs.push(
      `count(${q})::BIGINT AS c${i}`,
      `approx_count_distinct(${q})::BIGINT AS d${i}`,
      `min(${q})::VARCHAR AS lo${i}`,
      `max(${q})::VARCHAR AS hi${i}`,
    );
  });
  const [r] = await all(`SELECT ${exprs.join(", ")} FROM ${from}`);
  const n = Number(r?.n ?? 0);
  cols.forEach((c, i) => {
    const nonNull = Number(r?.[`c${i}`] ?? 0);
    if (n === 0 || nonNull === 0) {
      out[c.name] = {
        approxDistinct: n === 0 ? null : 0,
        nullFraction: n === 0 ? null : 1,
        min: null,
        max: null,
      };
      return;
    }
    out[c.name] = {
      approxDistinct: Number(r?.[`d${i}`] ?? 0),
      nullFraction: (n - nonNull) / n,
      min: wireValue(c.type, r?.[`lo${i}`]),
      max: wireValue(c.type, r?.[`hi${i}`]),
    };
  });
  return out;
}

const KEY_NAME = /(_id|_key)$/i;

/** Exact uniqueness for single columns that could be the target of a join. */
export async function uniqueness(
  all: (sql: string) => Promise<Row[]>,
  t: CatalogTable,
  from: string,
  stats: Record<string, ColumnStats>,
) {
  const declared = new Set<string>();
  if (t.primaryKey?.length === 1) declared.add(t.primaryKey[0] as string);
  for (const u of t.uniqueKeys) if (u.length === 1) declared.add(u[0] as string);
  const candidates = t.columns.filter((c) => {
    const s = stats[c.name];
    if (!c.supported || !s || kindOfType(c.type) === "boolean") return false;
    if (declared.has(c.name)) return true;
    if (!KEY_NAME.test(c.name) || s.approxDistinct === null || s.nullFraction === null)
      return false;
    const nonNullShare = 1 - s.nullFraction;
    const sampleRows = Math.min(t.rowCount, SAMPLE_ROWS) * nonNullShare;
    return sampleRows > 0 && s.approxDistinct >= 0.95 * sampleRows;
  });
  if (!candidates.length) return;
  const exprs = candidates.map(
    (c, i) =>
      `(count(DISTINCT ${ident(c.name)}) = count(${ident(c.name)}) AND count(${ident(c.name)}) > 0) AS u${i}`,
  );
  const [r] = await all(`SELECT ${exprs.join(", ")} FROM ${from}`);
  candidates.forEach((c, i) => {
    const s = stats[c.name];
    if (s) s.unique = Boolean(r?.[`u${i}`]);
  });
}

/** Ancestor-qualified functional dependency checks for the known hierarchy chains. */
export async function dependencies(
  all: (sql: string) => Promise<Row[]>,
  t: CatalogTable,
  from: string,
  exact: boolean,
): Promise<Dependency[]> {
  const out: Dependency[] = [];
  const seen = new Set<string>();
  for (const { levels } of hierarchyChains(t.columns)) {
    for (let i = 0; i + 1 < levels.length; i++) {
      const parent = levels[i] as string;
      const child = levels[i + 1] as string;
      const qualifiers = levels.slice(0, i);
      const key = JSON.stringify([parent, child, qualifiers]);
      if (seen.has(key)) continue;
      seen.add(key);
      const group = [child, ...qualifiers].map(ident).join(", ");
      const [r] = await all(
        `SELECT count(*)::BIGINT AS bad FROM (SELECT 1 FROM ${from} GROUP BY ${group}
         HAVING count(DISTINCT ${ident(parent)}) > 1)`,
      );
      out.push({
        table: tableKey(t.schema, t.name),
        child,
        parent,
        qualifiers,
        holds: Number(r?.bad ?? 1) === 0,
        exact,
      });
    }
  }
  return out;
}
