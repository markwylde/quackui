/** Exact comparison of integer and decimal fields with number strings. */
import { type FilterOp, type FilterValue, isNumberText } from "@quackui/shared";

/** A type that holds every multiple of 10^-scale from `lo` to `hi`, both scaled by 10^scale. */
type ExactType = { sql: string; scale: number; lo: bigint; hi: bigint };

const BITS: Record<string, number> = {
  TINYINT: 8,
  SMALLINT: 16,
  INTEGER: 32,
  INT: 32,
  BIGINT: 64,
  HUGEINT: 128,
};

function exactType(type: string | null): ExactType | null {
  const t = type?.trim().toUpperCase() ?? "";
  const signed = BITS[t];
  if (signed !== undefined) {
    const half = 1n << BigInt(signed - 1);
    return { sql: t, scale: 0, lo: -half, hi: half - 1n };
  }
  const unsigned = t.startsWith("U") ? BITS[t.slice(1)] : undefined;
  if (unsigned !== undefined)
    return { sql: t, scale: 0, lo: 0n, hi: (1n << BigInt(unsigned)) - 1n };
  const d = /^(?:DECIMAL|NUMERIC)\((\d+),\s*(\d+)\)$/.exec(t);
  if (!d) return null;
  const scale = Number(d[2]);
  const hi = 10n ** BigInt(d[1] as string) - 1n;
  return { sql: `DECIMAL(${d[1]},${scale})`, scale, lo: -hi, hi };
}

/**
 * Where a value sits among a type's values: one of them, between `floor` and the next, or beyond
 * either end.
 */
type Place =
  | { at: "value"; floor: string }
  | { at: "between"; floor: string }
  | { at: "above" }
  | { at: "below" };

function place(text: string, type: ExactType): Place {
  const [int = "", frac = ""] = text.split(".");
  const n = BigInt(int.replace("-", "") + frac) * (text.startsWith("-") ? -1n : 1n);
  const shift = frac.length - type.scale;
  const unit = 10n ** BigInt(Math.abs(shift));
  let floor = shift > 0 ? n / unit : n * unit;
  const exact = shift <= 0 || n % unit === 0n;
  // BigInt division rounds towards zero.
  if (!exact && n < 0n) floor -= 1n;
  if (floor < type.lo) return { at: "below" };
  if (floor > type.hi) return { at: "above" };
  const digits = (floor < 0n ? -floor : floor).toString().padStart(type.scale + 1, "0");
  const point = digits.length - type.scale;
  const plain = type.scale ? `${digits.slice(0, point)}.${digits.slice(point)}` : digits;
  return { at: exact ? "value" : "between", floor: floor < 0n ? `-${plain}` : plain };
}

/** Among number strings, the ones that aren't `NaN` or an infinity. */
const FINITE = /\d/;

const ORDER = { lt: "<", lte: "<=", gt: ">", gte: ">=" } as const;

/**
 * SQL for a number filter some of whose values are number strings, on an expression of the given
 * DuckDB type (null when unknown: floating point). Each value is compared on its own: in one
 * `IN` or `BETWEEN`, DuckDB would convert them all to a common type, which may be DOUBLE.
 */
export function exactFilterSql(
  x: string,
  type: string | null,
  op: FilterOp,
  values: FilterValue[],
  add: (v: FilterValue) => string,
): string {
  const exact = exactType(type);
  const placed = (v: FilterValue): { sql: string } | Place => {
    // A whole number beside a string is compared like one, so that they share an IN.
    if (exact && Number.isSafeInteger(v)) return place(String(v), exact);
    if (!isNumberText(v)) return { sql: add(v) };
    if (!exact || !FINITE.test(v)) return { sql: `CAST(${add(v)} AS DOUBLE)` };
    return place(v, exact);
  };
  const cast = (text: string) => `CAST(${add(text)} AS ${exact?.sql})`;
  /** The value as SQL, or null when the type can't hold it. */
  const equal = (v: FilterValue): string | null => {
    const p = placed(v);
    if ("sql" in p) return p.sql;
    return p.at === "value" ? cast(p.floor) : null;
  };
  const compare = (o: keyof typeof ORDER, v: FilterValue): string => {
    const p = placed(v);
    if ("sql" in p) return `${x} ${ORDER[o]} ${p.sql}`;
    const less = o === "lt" || o === "lte";
    if (p.at === "above" || p.at === "below")
      return less === (p.at === "above") ? `${x} IS NOT NULL` : "FALSE";
    if (p.at === "value") return `${x} ${ORDER[o]} ${cast(p.floor)}`;
    return `${x} ${less ? "<=" : ">"} ${cast(p.floor)}`;
  };
  const [a, b] = values as [FilterValue, FilterValue];
  switch (op) {
    case "eq": {
      const v = equal(a);
      return v === null ? "FALSE" : `${x} = ${v}`;
    }
    case "ne": {
      const v = equal(a);
      return v === null ? "TRUE" : `${x} IS DISTINCT FROM ${v}`;
    }
    case "in":
    case "not_in": {
      // Fractions, unsafe integers and non-finite values are DOUBLE, which an IN would convert the
      // rest to.
      const double = (v: FilterValue) =>
        typeof v === "number" ? !Number.isSafeInteger(v) : !FINITE.test(String(v));
      const groups = [values.filter((v) => !double(v)), values.filter(double)]
        .map((vs) => vs.map(equal).filter((v) => v !== null))
        .filter((vs) => vs.length > 0)
        .map((vs) => vs.join(", "));
      if (op === "in")
        return groups.length ? `(${groups.map((g) => `${x} IN (${g})`).join(" OR ")})` : "FALSE";
      return groups.length
        ? `(${x} IS NULL OR (${groups.map((g) => `${x} NOT IN (${g})`).join(" AND ")}))`
        : "TRUE";
    }
    case "between":
      return `(${compare("gte", a)} AND ${compare("lte", b)})`;
    case "lt":
    case "lte":
    case "gt":
    case "gte":
      return compare(op, a);
    default:
      throw new Error(`"${op}" doesn't compare numbers`);
  }
}
