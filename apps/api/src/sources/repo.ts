import { formatOfName } from "@quackui/catalog";
import {
  type Catalog,
  type CatalogStats,
  type CsvDialect,
  type CsvDialectSummary,
  type CsvSettings,
  CsvSettingsSchema,
  type PostgresConnection,
  type PostgresConnectionDetail,
  PostgresConnectionSchema,
  type Source,
  type SourceFormat,
  type SourceLocation,
} from "@quackui/shared";

export type SourceRow = {
  id: string;
  location: SourceLocation;
  relative_path: string;
  name: string;
  size_bytes: string | number | null;
  mtime_ms: string | number | null;
  status: Source["status"];
  error: string | null;
  fingerprint: string | null;
  needs_refresh: boolean;
  csv_settings: unknown;
  csv_settings_version: number;
  table_count: number | null;
  last_scanned_at: Date | null;
  introspected_at: Date | null;
  created_at: Date;
};

export type SourceWithCatalogRow = SourceRow & {
  catalog: unknown;
  stats: unknown;
  /** Present when the query selected `c.csv_dialect`. */
  csv_dialect?: unknown;
};

/** A source's format: Postgres by its location, a file by its registered name. */
export function formatOf(r: Pick<SourceRow, "location" | "relative_path">): SourceFormat | null {
  return r.location === "postgres" ? "postgres" : formatOfName(r.relative_path);
}

export type PostgresConnectionRow = {
  source_id: string;
  host: string;
  port: number;
  database: string;
  username: string;
  ssl_mode: string;
  schemas: string[];
  password_sealed: string;
  version: number;
};

/** Field name the password is sealed under, bound to its source by the sealing (design D3). */
export const POSTGRES_PASSWORD_FIELD = "postgres.password";

export function connectionOf(r: PostgresConnectionRow): PostgresConnection {
  return PostgresConnectionSchema.parse({
    host: r.host,
    port: Number(r.port),
    database: r.database,
    username: r.username,
    sslMode: r.ssl_mode,
    schemas: r.schemas ?? [],
  });
}

export function connectionDetail(r: PostgresConnectionRow): PostgresConnectionDetail {
  return { ...connectionOf(r), passwordSet: Boolean(r.password_sealed) };
}

const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);

/**
 * A source as a non-admin sees it: a Postgres source's error can name server settings
 * (QUACKUI_SECRET_KEY), so they get a plain sentence instead.
 */
export function toSourceFor(r: SourceRow, admin: boolean): Source {
  const s = toSource(r);
  return !admin && s.location === "postgres" && s.error
    ? { ...s, error: "The database can't be read right now" }
    : s;
}

export function toSource(r: SourceRow): Source {
  return {
    id: r.id,
    name: r.name,
    location: r.location,
    format: formatOf(r) ?? "duckdb",
    relativePath: r.relative_path,
    sizeBytes: r.size_bytes === null ? null : Number(r.size_bytes),
    status: r.status,
    error: r.error,
    fingerprint: r.fingerprint,
    tableCount: r.table_count,
    lastScannedAt: iso(r.last_scanned_at),
    introspectedAt: iso(r.introspected_at),
    createdAt: new Date(r.created_at).toISOString(),
  };
}

/** jsonb columns may arrive parsed or as text depending on the driver path. */
export function parseJson<T>(v: unknown): T | null {
  if (v === null || v === undefined) return null;
  return (typeof v === "string" ? JSON.parse(v) : v) as T;
}

export const catalogOf = (r: SourceWithCatalogRow) => ({
  catalog: parseJson<Catalog>(r.catalog),
  stats: parseJson<CatalogStats>(r.stats),
});

/** The saved CSV read settings; anything stored that no longer validates counts as "detect". */
export function csvSettingsOf(r: Pick<SourceRow, "csv_settings">): CsvSettings {
  const parsed = CsvSettingsSchema.safeParse(parseJson(r.csv_settings) ?? {});
  return parsed.success ? parsed.data : {};
}

export const csvDialectOf = (r: SourceWithCatalogRow) => parseJson<CsvDialect>(r.csv_dialect);

/** The dialect as shown: without columns, which the (column-secured) catalog carries. */
export function dialectSummary(d: CsvDialect | null): CsvDialectSummary | null {
  if (!d) return null;
  const { columns: _, ...summary } = d;
  return summary;
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
