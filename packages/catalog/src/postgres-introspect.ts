import { DuckDBInstance } from "@duckdb/node-api";
import {
  CATALOG_EVIDENCE_VERSION,
  type Catalog,
  type CatalogStats,
  type CatalogTable,
  type ForeignKey,
  type PostgresConnection,
  tableKey,
} from "@quackui/shared";
import {
  columnStats,
  dependencies,
  emptyToNull,
  type IntrospectResult,
  SAMPLE_ROWS,
  sameList,
  uniqueness,
} from "./introspect.ts";
import { ident, openSources } from "./open.ts";
import { PostgresError, postgresError } from "./postgres.ts";
import { isSupportedType } from "./types.ts";

/** Above this many rows, a relation's row count is the database's own estimate. */
export const EXACT_COUNT_MAX_ROWS = 1_000_000;

export type PostgresTarget = {
  connection: PostgresConnection;
  password: string;
  /** Bounds the whole operation, and every statement on the server. */
  timeoutMs: number;
};

export type PostgresIntrospectOptions = {
  /** Test hook: rows read per relation for statistics. */
  sampleRows?: number;
  /** Test hook: relations with more rows than this use the database's estimate. */
  exactCountMaxRows?: number;
};

type Row = Record<string, unknown>;
type All = (sql: string) => Promise<Row[]>;

const SYSTEM_SCHEMA = /^(pg_catalog|information_schema|pg_toast)$|^pg_temp_|^pg_toast_temp_/;

const lit = (s: string) => `'${s.replaceAll("'", "''")}'`;
/** Fixed SQL run on the Postgres server through the attachment: no value is ever interpolated. */
const onServer = (sql: string) => `SELECT * FROM postgres_query('src', ${lit(sql)})`;

const RELATIONS_SQL = `
  SELECT n.nspname AS schema_name, c.relname AS table_name, c.relkind::text AS kind,
         obj_description(c.oid, 'pg_class') AS comment,
         has_table_privilege(c.oid, 'SELECT') AND has_schema_privilege(n.oid, 'USAGE') AS readable,
         c.reltuples::float8 AS estimate
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'p', 'v', 'm') AND NOT c.relispartition`;

const COLUMN_COMMENTS_SQL = `
  SELECT n.nspname AS schema_name, c.relname AS table_name, a.attname AS column_name,
         col_description(c.oid, a.attnum) AS comment
  FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE a.attnum > 0 AND NOT a.attisdropped AND c.relkind IN ('r', 'p', 'v', 'm')
    AND col_description(c.oid, a.attnum) IS NOT NULL`;

const CONSTRAINTS_SQL = `
  SELECT n.nspname AS schema_name, c.relname AS table_name, con.contype::text AS kind,
         array_to_json(ARRAY(SELECT a.attname FROM unnest(con.conkey) WITH ORDINALITY k(num, ord)
           JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.num
           ORDER BY k.ord))::text AS columns,
         rn.nspname AS ref_schema, rc.relname AS ref_table,
         array_to_json(ARRAY(SELECT a.attname FROM unnest(con.confkey) WITH ORDINALITY k(num, ord)
           JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.num
           ORDER BY k.ord))::text AS ref_columns
  FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_class rc ON rc.oid = con.confrelid
  LEFT JOIN pg_namespace rn ON rn.oid = rc.relnamespace
  WHERE con.contype IN ('p', 'u', 'f')
  ORDER BY n.nspname, c.relname, con.conname`;

const SCHEMAS_SQL = "SELECT nspname AS schema_name FROM pg_namespace";

/** Open one throwaway instance with the database attached as `src`, run `fn`, close. */
async function withPostgres<T>(
  target: PostgresTarget,
  fn: (all: All) => Promise<T>,
  threads?: string,
): Promise<T> {
  const db = await DuckDBInstance.create(":memory:", {
    autoload_known_extensions: "false",
    autoinstall_known_extensions: "false",
    ...(threads ? { threads } : {}),
  });
  const con = await db.connect();
  try {
    await con.run("SET TimeZone = 'UTC'");
    await openSources(con, [
      {
        kind: "postgres",
        alias: "src",
        connection: target.connection,
        password: target.password,
        timeoutMs: target.timeoutMs,
      },
    ]);
    const all: All = async (sql) => (await con.runAndReadAll(sql)).getRowObjectsJson() as Row[];
    try {
      return await fn(all);
    } catch (e) {
      // Raw text can quote the connection string or data: categories only.
      throw e instanceof PostgresError || e instanceof UnknownSchemas ? e : postgresError(e);
    }
  } finally {
    con.closeSync();
    db.closeSync();
  }
}

type Relation = { schema: string; name: string; comment: string | null; estimate: number };

/** The schemas listed in `wanted` that the database doesn't have. */
export class UnknownSchemas extends Error {
  constructor(readonly schemas: string[]) {
    super(`The database has no schema named ${schemas.map((s) => `"${s}"`).join(", ")}`);
  }
}

async function relations(all: All, wanted: string[]): Promise<Relation[]> {
  if (wanted.length) {
    const have = new Set((await all(onServer(SCHEMAS_SQL))).map((r) => String(r.schema_name)));
    const missing = wanted.filter((s) => !have.has(s));
    if (missing.length) throw new UnknownSchemas(missing);
  }
  const chosen = new Set(wanted);
  return (await all(onServer(RELATIONS_SQL)))
    .filter((r) => {
      const schema = String(r.schema_name);
      if (SYSTEM_SCHEMA.test(schema)) return false;
      if (chosen.size && !chosen.has(schema)) return false;
      return r.readable === true;
    })
    .map((r) => ({
      schema: String(r.schema_name),
      name: String(r.table_name),
      comment: emptyToNull(r.comment),
      estimate: Number(r.estimate ?? -1),
    }))
    .sort((a, b) => a.schema.localeCompare(b.schema) || a.name.localeCompare(b.name));
}

async function readStructure(all: All, wanted: string[]) {
  const rels = await relations(all, wanted);
  const byKey = new Map<string, CatalogTable>();
  const estimates = new Map<string, number>();
  const tables: CatalogTable[] = rels.map((r) => {
    const t: CatalogTable = {
      schema: r.schema,
      name: r.name,
      comment: r.comment,
      rowCount: 0,
      columns: [],
      primaryKey: null,
      uniqueKeys: [],
      foreignKeys: [],
    };
    byKey.set(tableKey(t.schema, t.name), t);
    estimates.set(tableKey(t.schema, t.name), r.estimate);
    return t;
  });
  if (!tables.length) return { tables, estimates };

  const colRows = await all(
    `SELECT schema_name, table_name, column_name, data_type, is_nullable
     FROM duckdb_columns() WHERE database_name = 'src'
     ORDER BY schema_name, table_name, column_index`,
  );
  for (const r of colRows) {
    const t = byKey.get(tableKey(String(r.schema_name), String(r.table_name)));
    if (!t) continue;
    const type = String(r.data_type);
    t.columns.push({
      name: String(r.column_name),
      type,
      nullable: Boolean(r.is_nullable),
      comment: null,
      supported: isSupportedType(type),
    });
  }
  // Relations the attachment doesn't list columns for (e.g. materialized views): read their shape.
  for (const t of tables) {
    if (t.columns.length) continue;
    const rows = await all(`DESCRIBE SELECT * FROM src.${ident(t.schema)}.${ident(t.name)}`);
    for (const r of rows) {
      const type = String(r.column_type);
      t.columns.push({
        name: String(r.column_name),
        type,
        nullable: r.null !== "NO",
        comment: null,
        supported: isSupportedType(type),
      });
    }
  }
  for (const r of await all(onServer(COLUMN_COMMENTS_SQL))) {
    const t = byKey.get(tableKey(String(r.schema_name), String(r.table_name)));
    const c = t?.columns.find((col) => col.name === String(r.column_name));
    if (c) c.comment = emptyToNull(r.comment);
  }
  const seenFk = new Set<string>();
  for (const r of await all(onServer(CONSTRAINTS_SQL))) {
    const t = byKey.get(tableKey(String(r.schema_name), String(r.table_name)));
    if (!t) continue;
    const cols = JSON.parse(String(r.columns ?? "[]")) as string[];
    if (!cols.length) continue;
    if (r.kind === "p") t.primaryKey = cols;
    else if (r.kind === "u") {
      if (!t.uniqueKeys.some((u) => sameList(u, cols))) t.uniqueKeys.push(cols);
    } else {
      const refSchema = String(r.ref_schema ?? "");
      const refTable = String(r.ref_table ?? "");
      // Keys to relations outside the catalog are left out.
      if (!byKey.has(tableKey(refSchema, refTable))) continue;
      const fk: ForeignKey = {
        columns: cols,
        refSchema,
        refTable,
        refColumns: JSON.parse(String(r.ref_columns ?? "[]")) as string[],
      };
      const k = `${tableKey(t.schema, t.name)}:${JSON.stringify(fk)}`;
      if (seenFk.has(k) || fk.refColumns.length !== cols.length) continue;
      seenFk.add(k);
      t.foreignKeys.push(fk);
    }
  }
  return { tables, estimates };
}

/** Catalog and statistics of a Postgres database: bounded reads only. */
export async function introspectPostgres(
  target: PostgresTarget,
  opts: PostgresIntrospectOptions = {},
): Promise<IntrospectResult> {
  const sampleRows = opts.sampleRows ?? SAMPLE_ROWS;
  const exactMax = opts.exactCountMaxRows ?? EXACT_COUNT_MAX_ROWS;
  return withPostgres(
    target,
    async (all) => {
      const { tables, estimates } = await readStructure(all, target.connection.schemas);
      const stats: CatalogStats = {
        evidenceVersion: CATALOG_EVIDENCE_VERSION,
        columns: {},
        dependencies: [],
        sampled: false,
      };
      let n = 0;
      for (const t of tables) {
        const key = tableKey(t.schema, t.name);
        const from = `src.${ident(t.schema)}.${ident(t.name)}`;
        const estimate = estimates.get(key) ?? -1;
        // Always the bounded count: the estimate can be stale (a table emptied since ANALYZE).
        {
          const [r] = await all(
            `SELECT count(*)::BIGINT AS n FROM (SELECT 1 FROM ${from} LIMIT ${exactMax + 1})`,
          );
          const counted = Number(r?.n ?? 0);
          t.rowCount = counted > exactMax ? Math.max(counted, Math.round(estimate)) : counted;
        }
        // Statistics read a bounded prefix into memory, so a large relation never crosses whole.
        const sample = `sample_${n++}`;
        await all(`CREATE TEMP TABLE ${sample} AS SELECT * FROM ${from} LIMIT ${sampleRows}`);
        const [read] = await all(`SELECT count(*)::BIGINT AS n FROM ${sample}`);
        const complete = Number(read?.n ?? 0) >= t.rowCount && t.rowCount <= sampleRows;
        if (!complete) stats.sampled = true;
        const colStats = await columnStats(all, t, sample);
        if (complete) await uniqueness(all, t, sample, colStats);
        else {
          // Uniqueness from declared keys only: a sample can't prove it.
          const declared = new Set<string>();
          if (t.primaryKey?.length === 1) declared.add(t.primaryKey[0] as string);
          for (const u of t.uniqueKeys) if (u.length === 1) declared.add(u[0] as string);
          for (const c of declared) {
            const s = colStats[c];
            if (s) s.unique = true;
          }
        }
        stats.columns[key] = colStats;
        stats.dependencies.push(...(await dependencies(all, t, sample, complete)));
        await all(`DROP TABLE ${sample}`);
      }
      return { catalog: { tables }, stats };
    },
    // Single-threaded so samples and statistics are reproducible.
    "1",
  );
}

/** Only the structure: no relation is scanned, so row counts are 0. */
export function postgresStructure(target: PostgresTarget): Promise<Catalog> {
  return withPostgres(target, async (all) => ({
    tables: (await readStructure(all, target.connection.schemas)).tables,
  }));
}

/** Connect and count the relations QuackUI would read. */
export function probePostgres(target: PostgresTarget): Promise<number> {
  return withPostgres(
    target,
    async (all) => (await relations(all, target.connection.schemas)).length,
  );
}
