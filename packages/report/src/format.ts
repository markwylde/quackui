import type { ColumnFormat, ResultColumn, ResultValue } from "@quackui/shared";

const NUMBER = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

const numberFormats = new Map<string, Intl.NumberFormat>();
function numberFormat(key: string, opts: Intl.NumberFormatOptions): Intl.NumberFormat {
  let f = numberFormats.get(key);
  if (!f) {
    f = new Intl.NumberFormat(undefined, opts);
    numberFormats.set(key, f);
  }
  return f;
}
const MONTH = new Intl.DateTimeFormat(undefined, {
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

/** A value with a column's chosen format, or null when the format doesn't apply to it. */
function withFormat(v: ResultValue, format: ColumnFormat): string | null {
  if (format.kind === "date") {
    if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(v)) return null;
    if (format.unit === "year") return v.slice(0, 4);
    if (format.unit === "day") return v.slice(0, 10);
    return MONTH.format(new Date(`${v.slice(0, 10)}T00:00:00Z`));
  }
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  if (!Number.isFinite(n)) return null;
  const d = format.decimals;
  if (format.kind === "percent")
    return numberFormat(`p${d}`, {
      style: "percent",
      minimumFractionDigits: d,
      maximumFractionDigits: d,
    }).format(n);
  return numberFormat(`n${d}${format.thousands}`, {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
    useGrouping: format.thousands,
  }).format(n);
}

/** A value as shown in a table or crosstab cell. */
/** Measures get digit grouping; dimension numbers (years, codes) are shown as they are. */
export function formatValue(
  v: ResultValue | undefined,
  kind?: ResultColumn["kind"],
  role: ResultColumn["role"] = "measure",
  /** A table column's chosen format; values it doesn't fit show as usual. */
  format?: ColumnFormat,
): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (format) {
    const t = withFormat(v, format);
    if (t !== null) return t;
  }
  if (typeof v === "number" && kind !== "date" && role === "measure") return NUMBER.format(v);
  return String(v);
}
