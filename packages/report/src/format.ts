import {
  type ColumnFormat,
  type DataBlock,
  formatFits,
  type PatternSection,
  parsePattern,
  type ResultColumn,
  type ResultValue,
  type ValueFormat,
} from "@quackui/shared";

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
  if (format.kind === "custom") return withPattern(n, format.pattern);
  const d = format.decimals;
  if (format.kind === "percent")
    return numberFormat(`p${d}`, {
      style: "percent",
      minimumFractionDigits: d,
      maximumFractionDigits: d,
    }).format(n);
  if (format.kind === "currency") return currencyFormat(format.currency, d, false).format(n);
  if (format.kind === "compact")
    return numberFormat(`k${d}`, { notation: "compact", maximumFractionDigits: d }).format(n);
  return numberFormat(`n${d}${format.thousands}`, {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
    useGrouping: format.thousands,
  }).format(n);
}

function currencyFormat(currency: string, decimals: number, compact: boolean): Intl.NumberFormat {
  try {
    return numberFormat(`c${currency}${decimals}${compact}`, {
      style: "currency",
      currency,
      ...(compact
        ? { notation: "compact", maximumFractionDigits: 1 }
        : { minimumFractionDigits: decimals, maximumFractionDigits: decimals }),
    });
  } catch {
    // A well-formed code this runtime doesn't know: show a grouped number.
    return numberFormat(`n${decimals}true`, {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
  }
}

const patterns = new Map<string, PatternSection[] | null>();
function sectionsOf(pattern: string): PatternSection[] | null {
  let s = patterns.get(pattern);
  if (s === undefined) {
    const parsed = parsePattern(pattern);
    s = parsed.ok ? parsed.sections : null;
    patterns.set(pattern, s);
  }
  return s;
}

/** A number in a custom pattern; null for a pattern that isn't valid. */
function withPattern(n: number, pattern: string): string | null {
  const sections = sectionsOf(pattern);
  if (!sections) return null;
  const [positive, negative] = sections as [PatternSection, PatternSection | undefined];
  const section = n < 0 && negative ? negative : positive;
  const value = (Math.abs(n) * (section.percent ? 100 : 1)) / 1000 ** section.scale;
  const digits = numberFormat(
    `x${section.minInt}.${section.minFrac}.${section.maxFrac}.${section.grouping}`,
    {
      minimumIntegerDigits: Math.max(1, section.minInt),
      minimumFractionDigits: section.minFrac,
      maximumFractionDigits: section.maxFrac,
      useGrouping: section.grouping,
    },
  ).format(value);
  const text = (pieces: PatternSection["prefix"]) =>
    pieces.map((p) => ("percent" in p ? "%" : p.text)).join("");
  const body = `${text(section.prefix)}${digits}${text(section.suffix)}`;
  // Without a negative section the sign goes before everything, as in a spreadsheet, unless
  // the value rounds to zero in this pattern (judged on the number, not on locale digits).
  const shown = Math.round(value * 10 ** section.maxFrac);
  return n < 0 && !negative && shown !== 0 ? `-${body}` : body;
}

/** A value axis label: compact for Number and Currency, else the format itself. */
export function axisValueText(n: number, format: ValueFormat | undefined): string {
  if (!format || format.kind === "number" || format.kind === "date")
    return numberFormat("axis", { notation: "compact", maximumFractionDigits: 1 }).format(n);
  if (format.kind === "currency") return currencyFormat(format.currency, 0, true).format(n);
  return withFormat(n, format) ?? String(n);
}

/** A block's own format for a field: a table column's, or a crosstab's or chart's field format. */
export function blockFieldFormat(block: DataBlock, field: string): ValueFormat | undefined {
  if (block.type === "table") return block.columns.find((c) => c.field === field)?.format;
  if (block.type === "kpi") return field === block.measure ? block.format : undefined;
  const formats = block.fieldFormats;
  return formats && Object.hasOwn(formats, field) ? formats[field] : undefined;
}

/** How a field is shown: the block's format, else the model default its result column carries. */
export const effectiveFormat = (
  own: ValueFormat | undefined,
  column: Pick<ResultColumn, "format"> | undefined,
): ValueFormat | undefined => own ?? column?.format;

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
  // A format that doesn't fit the values (Currency on a text code, say) shows them as usual.
  if (format && (kind === undefined || formatFits(format, kind))) {
    const t = withFormat(v, format);
    if (t !== null) return t;
  }
  if (typeof v === "number" && kind !== "date" && role === "measure") return NUMBER.format(v);
  return String(v);
}

/** A field's effective format in a block, given the block's result. */
export function resultFieldFormat(
  block: DataBlock,
  result: { columns: Pick<ResultColumn, "id" | "format">[] } | undefined,
  field: string,
): ValueFormat | undefined {
  return effectiveFormat(
    blockFieldFormat(block, field),
    result?.columns.find((c) => c.id === field),
  );
}
