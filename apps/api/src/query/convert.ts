/** DuckDB value → JSON value, per the query-engine result format. */
import { DuckDBTypeId } from "@duckdb/node-api";

export type JsonValue = string | number | boolean | null;

const SAFE = BigInt(Number.MAX_SAFE_INTEGER);

function integer(v: bigint | number): JsonValue {
  if (typeof v === "number") return v;
  return v <= SAFE && v >= -SAFE ? Number(v) : v.toString();
}

/** Significant digits of a canonical decimal string. */
function significantDigits(s: string): number {
  const digits = s.replace(/^-/, "").replace(".", "").replace(/^0+/, "");
  return digits.length;
}

export function decimal(text: string): JsonValue {
  return significantDigits(text) <= 15 ? Number(text) : text;
}

function float(v: number): JsonValue {
  return Number.isFinite(v) ? v : String(v);
}

function timestamp(text: string, zoned: boolean): string {
  let t = text.replace(" ", "T");
  if (zoned) t = `${t.replace(/([+-]\d{2})(:?\d{2})?$/, "")}Z`;
  return t;
}

export function convert(typeId: DuckDBTypeId, v: unknown): JsonValue {
  if (v === null || v === undefined) return null;
  switch (typeId) {
    case DuckDBTypeId.BOOLEAN:
      return Boolean(v);
    case DuckDBTypeId.TINYINT:
    case DuckDBTypeId.SMALLINT:
    case DuckDBTypeId.INTEGER:
    case DuckDBTypeId.UTINYINT:
    case DuckDBTypeId.USMALLINT:
    case DuckDBTypeId.UINTEGER:
    case DuckDBTypeId.BIGINT:
    case DuckDBTypeId.UBIGINT:
    case DuckDBTypeId.HUGEINT:
    case DuckDBTypeId.UHUGEINT:
      return integer(v as bigint | number);
    case DuckDBTypeId.FLOAT:
    case DuckDBTypeId.DOUBLE:
      return float(v as number);
    case DuckDBTypeId.DECIMAL:
      return decimal(String(v));
    case DuckDBTypeId.DATE:
      return String(v);
    case DuckDBTypeId.TIMESTAMP:
    case DuckDBTypeId.TIMESTAMP_S:
    case DuckDBTypeId.TIMESTAMP_MS:
    case DuckDBTypeId.TIMESTAMP_NS:
      return timestamp(String(v), false);
    case DuckDBTypeId.TIMESTAMP_TZ:
      return timestamp(String(v), true);
    case DuckDBTypeId.VARCHAR:
      return String(v);
    default:
      return String(v);
  }
}

/** Rough serialised size of a value, for the result byte budget. */
export function sizeOf(v: JsonValue): number {
  return Buffer.byteLength(JSON.stringify(v));
}
