import { z } from "zod";

/** How values are shown to people: format kinds and the custom number pattern language. */

export const MAX_COLUMN_DECIMALS = 6;
export const MAX_PATTERN_LENGTH = 64;
/** The most digits a pattern may pad to: Intl allows 21. */
export const MAX_PATTERN_INT_ZEROS = 21;
const Decimals = z.number().int().min(0).max(MAX_COLUMN_DECIMALS);

/** A piece of literal text around a pattern's number, or its percent sign. */
export type PatternPiece = { text: string } | { percent: true };

export type PatternSection = {
  prefix: PatternPiece[];
  suffix: PatternPiece[];
  /** The number placeholder as written, e.g. `#,##0.0,,`. */
  number: string;
  minInt: number;
  minFrac: number;
  maxFrac: number;
  grouping: boolean;
  /** Times the value is divided by 1,000 (trailing commas). */
  scale: number;
  percent: boolean;
};

export type ParsedPattern =
  | { ok: true; sections: [PatternSection] | [PatternSection, PatternSection] }
  | { ok: false; problem: string };

/** Literal characters allowed outside quotes. */
const BARE = new Set([" ", "$", "€", "£", "¥", "₹", "+", "-", "(", ")", "/", ":"]);
const DIGITS = new Set(["#", "0", ",", "."]);

function splitSections(pattern: string): string[] | string {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (const ch of pattern) {
    if (ch === '"') quoted = !quoted;
    if (ch === ";" && !quoted) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (quoted) return "Close the quoted text with a double quote";
  out.push(cur);
  return out;
}

function parseSection(text: string): PatternSection | string {
  const prefix: PatternPiece[] = [];
  const suffix: PatternPiece[] = [];
  let number: string | null = null;
  let percent = false;
  let i = 0;
  const chars = [...text];
  const pieces = () => (number === null ? prefix : suffix);
  const addText = (t: string) => {
    const list = pieces();
    const last = list[list.length - 1];
    if (last && "text" in last) last.text += t;
    else list.push({ text: t });
  };
  while (i < chars.length) {
    const ch = chars[i] as string;
    if (ch === '"') {
      const end = chars.indexOf('"', i + 1);
      addText(chars.slice(i + 1, end).join(""));
      i = end + 1;
      continue;
    }
    if (ch === "%") {
      if (percent) return "Use % at most once in a section";
      percent = true;
      pieces().push({ percent: true });
      i++;
      continue;
    }
    if (DIGITS.has(ch)) {
      if (number !== null) return "A pattern can have only one number placeholder";
      let run = "";
      while (i < chars.length && DIGITS.has(chars[i] as string)) run += chars[i++];
      number = run;
      continue;
    }
    if (BARE.has(ch)) {
      addText(ch);
      i++;
      continue;
    }
    return `Put text such as "${ch}" in double quotes`;
  }
  if (number === null) return "A pattern needs a number placeholder, such as 0";
  const scaled = /,*$/.exec(number)?.[0].length ?? 0;
  const body = number.slice(0, number.length - scaled);
  const [int = "", frac, extra] = body.split(".");
  if (extra !== undefined) return "A pattern can have only one decimal point";
  if (int.startsWith(",") || int.endsWith(",") || int.includes(",,"))
    return "Put grouping commas between digits, or at the end to divide by 1,000";
  const intDigits = int.replaceAll(",", "");
  if (!/^#*0+$/.test(intDigits)) return "A pattern needs a 0 before and after the decimal point";
  if ([...intDigits].filter((c) => c === "0").length > MAX_PATTERN_INT_ZEROS)
    return `Use at most ${MAX_PATTERN_INT_ZEROS} zeros before the decimal point`;
  if (frac !== undefined) {
    if (frac.includes(",")) return "Commas can't go among the decimals";
    if (!/^0+#*$/.test(frac)) return "A pattern needs a 0 before and after the decimal point";
    if (frac.length > MAX_COLUMN_DECIMALS)
      return `Use at most ${MAX_COLUMN_DECIMALS} decimal places`;
  }
  return {
    prefix,
    suffix,
    number,
    minInt: [...intDigits].filter((c) => c === "0").length,
    minFrac: [...(frac ?? "")].filter((c) => c === "0").length,
    maxFrac: frac?.length ?? 0,
    grouping: int.includes(","),
    scale: scaled,
    percent,
  };
}

/** Parses a custom number pattern, or says what is wrong with it. */
export function parsePattern(pattern: string): ParsedPattern {
  if (pattern.length < 1 || pattern.length > MAX_PATTERN_LENGTH)
    return { ok: false, problem: `A pattern is 1 to ${MAX_PATTERN_LENGTH} characters` };
  const parts = splitSections(pattern);
  if (typeof parts === "string") return { ok: false, problem: parts };
  if (parts.length > 2) return { ok: false, problem: "Use at most two sections, separated by ;" };
  const sections: PatternSection[] = [];
  for (const part of parts) {
    const s = parseSection(part);
    if (typeof s === "string") return { ok: false, problem: s };
    sections.push(s);
  }
  return { ok: true, sections: sections as [PatternSection] | [PatternSection, PatternSection] };
}

/** A valid pattern as a spreadsheet number format, every literal quoted. */
export function spreadsheetPattern(pattern: string): string | undefined {
  const parsed = parsePattern(pattern);
  if (!parsed.ok) return undefined;
  const pieces = (list: PatternPiece[]) =>
    list.map((p) => ("percent" in p ? "%" : p.text ? `"${p.text}"` : "")).join("");
  return parsed.sections.map((s) => `${pieces(s.prefix)}${s.number}${pieces(s.suffix)}`).join(";");
}

const Pattern = z
  .string()
  .min(1)
  .max(MAX_PATTERN_LENGTH)
  .superRefine((pattern, ctx) => {
    const parsed = parsePattern(pattern);
    if (!parsed.ok) ctx.addIssue({ code: "custom", message: parsed.problem });
  });

/** How a value is shown; absent means Automatic. */
export const ValueFormatSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("number"), decimals: Decimals, thousands: z.boolean() }),
  z.object({ kind: z.literal("percent"), decimals: Decimals }),
  z.object({
    kind: z.literal("currency"),
    currency: z.string().regex(/^[A-Z]{3}$/, "Use a three-letter ISO 4217 code, such as GBP"),
    decimals: Decimals,
  }),
  z.object({ kind: z.literal("compact"), decimals: Decimals }),
  z.object({ kind: z.literal("custom"), pattern: Pattern }),
  z.object({ kind: z.literal("date"), unit: z.enum(["day", "month", "year"]) }),
]);
export type ValueFormat = z.infer<typeof ValueFormatSchema>;
export type ValueFormatKind = ValueFormat["kind"];

/** Format kinds that saved definitions could not hold before value formats. */
export const NEW_FORMAT_KINDS: readonly ValueFormatKind[] = ["currency", "compact", "custom"];

/** Whether a format suits values of a kind: date formats for dates, the rest for numbers. */
export function formatFits(
  format: ValueFormat,
  kind: "text" | "number" | "date" | "boolean",
): boolean {
  return format.kind === "date" ? kind === "date" : kind === "number";
}

/**
 * Whether a field aggregated with `aggregation` keeps its model default format. A count of a
 * measure's or dimension's values has other units, unless counting is the measure's own aggregation.
 */
export function inheritsFormat(aggregation: string | undefined, own?: string): boolean {
  if (aggregation !== "count" && aggregation !== "count_distinct") return true;
  return aggregation === own;
}
