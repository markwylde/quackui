import type { CsvDialectSummary, CsvSettings, SourceFormat } from "@quackui/shared";

export const FORMAT_LABEL: Record<SourceFormat, string> = {
  duckdb: "DuckDB",
  parquet: "Parquet",
  csv: "CSV",
  postgres: "Postgres",
};

/** How a separator or quote character reads in the UI. */
export function charLabel(c: string | undefined | null): string {
  if (c === undefined || c === null) return "—";
  if (c === "") return "none";
  if (c === "\t") return "tab";
  if (c === " ") return "space";
  return c;
}

export const yesNo = (v: boolean) => (v ? "yes" : "no");

/** One line for the Sources preview: `CSV · delimiter ; · header`. */
export function dialectLine(d: CsvDialectSummary | null | undefined): string {
  if (!d) return FORMAT_LABEL.csv;
  return [
    FORMAT_LABEL.csv,
    `delimiter ${charLabel(d.delimiter)}`,
    d.header ? "header" : "no header",
    d.skipRows ? `${d.skipRows} rows skipped` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Form state: every field a string, "" meaning "detect" (or DuckDB's default). */
export type CsvForm = {
  delimiter: string;
  quote: string;
  escape: string;
  header: "" | "yes" | "no";
  skipRows: string;
  nullString: string;
  decimalSeparator: "" | "." | ",";
  dateFormat: string;
  timestampFormat: string;
  encoding: "" | NonNullable<CsvSettings["encoding"]>;
  allText: boolean;
};

export function toForm(s: CsvSettings): CsvForm {
  return {
    delimiter: s.delimiter ?? "",
    quote: s.quote ?? "",
    escape: s.escape ?? "",
    header: s.header === undefined ? "" : s.header ? "yes" : "no",
    skipRows: s.skipRows === undefined ? "" : String(s.skipRows),
    nullString: s.nullString ?? "",
    decimalSeparator: s.decimalSeparator ?? "",
    dateFormat: s.dateFormat ?? "",
    timestampFormat: s.timestampFormat ?? "",
    encoding: s.encoding ?? "",
    allText: s.allText ?? false,
  };
}

/** Only what was set; the API validates the rest. */
export function fromForm(f: CsvForm): CsvSettings {
  const out: CsvSettings = {};
  if (f.delimiter) out.delimiter = f.delimiter;
  if (f.quote) out.quote = f.quote;
  if (f.escape) out.escape = f.escape;
  if (f.header) out.header = f.header === "yes";
  if (f.skipRows.trim() !== "") out.skipRows = Number(f.skipRows);
  if (f.nullString) out.nullString = f.nullString;
  if (f.decimalSeparator) out.decimalSeparator = f.decimalSeparator;
  if (f.dateFormat.trim()) out.dateFormat = f.dateFormat.trim();
  if (f.timestampFormat.trim()) out.timestampFormat = f.timestampFormat.trim();
  if (f.encoding) out.encoding = f.encoding;
  if (f.allText) out.allText = true;
  return out;
}

/** Choices for the character fields; anything else is typed in as "Other". */
export const DELIMITERS = [",", ";", "\t", "|"] as const;
export const QUOTES = ['"', "'"] as const;
