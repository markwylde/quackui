import { formatOfName } from "@quackui/catalog";
import {
  type Catalog,
  type CatalogStats,
  type CsvDialect,
  type CsvDialectSummary,
  type CsvSettings,
  CsvSettingsSchema,
  type Source,
} from "@quackui/shared";

export type SourceRow = {
  id: string;
  location: "data" | "uploads";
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

const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);

export function toSource(r: SourceRow): Source {
  return {
    id: r.id,
    name: r.name,
    location: r.location,
    format: formatOfName(r.relative_path) ?? "duckdb",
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
