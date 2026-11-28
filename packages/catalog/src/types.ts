/** Classification of DuckDB column types for modelling. Browser-safe. */
export type ColumnKind = "text" | "number" | "date" | "boolean";

const UNSUPPORTED =
  /^(BLOB|BYTEA|BIT|BITSTRING|INTERVAL|UNION|MAP|STRUCT|VARIANT|GEOMETRY)|\[\]$|\[\d+\]$/i;

export function isSupportedType(type: string): boolean {
  return !UNSUPPORTED.test(type.trim());
}

export function kindOfType(type: string): ColumnKind | null {
  const t = type.trim().toUpperCase();
  if (!isSupportedType(t)) return null;
  if (t === "BOOLEAN" || t === "BOOL") return "boolean";
  if (/^(DATE|TIMESTAMP|DATETIME)/.test(t)) return "date";
  if (
    /^(TINYINT|SMALLINT|INTEGER|INT|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|UHUGEINT|FLOAT|REAL|DOUBLE|DECIMAL|NUMERIC)/.test(
      t,
    )
  )
    return "number";
  return "text";
}

export function isIntegerType(type: string): boolean {
  return /^(TINYINT|SMALLINT|INTEGER|INT|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|UHUGEINT)$/i.test(
    type.trim(),
  );
}

/** Two column types can be joined when they are the same kind (and both supported). */
export function joinCompatible(a: string, b: string): boolean {
  const ka = kindOfType(a);
  const kb = kindOfType(b);
  return ka !== null && ka === kb && ka !== "boolean";
}
