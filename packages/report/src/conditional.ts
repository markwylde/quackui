/**
 * Conditional formatting: which style a cell's value takes. Pure, and shared by every renderer;
 * styles are tones and scale steps, never colours (see conditional-palette.ts).
 */
import {
  type ColorScale,
  type ColumnFormat,
  type Conditional,
  type ConditionOp,
  type ConditionValue,
  type CrosstabBlock,
  conditionArity,
  type DataBlock,
  DECIMAL_RE,
  type HighlightRule,
  isDiverging,
  MAX_CONDITION_TEXT,
  type QueryResult,
  type ReportProblem,
  type ResultValue,
  type RuleIcon,
  SCALE_STEPS,
  type ScaleScheme,
  type Tone,
  type ValueKind,
} from "@quackui/shared";
import type { FieldInfo } from "./fields.ts";
import { blockFieldFormat, effectiveFormat } from "./format.ts";
import type { Grid } from "./pivot.ts";

/** The conditions each kind of value takes, in menu order. */
export const CONDITIONS_FOR: Record<ValueKind, readonly ConditionOp[]> = {
  number: ["eq", "ne", "lt", "lte", "gt", "gte", "between", "is_empty", "not_empty"],
  date: ["eq", "ne", "lt", "lte", "gt", "gte", "between", "is_empty", "not_empty"],
  text: ["eq", "ne", "contains", "starts_with", "is_empty", "not_empty"],
  boolean: ["eq", "is_empty", "not_empty"],
};

/** Condition names, as the editor and assistive text say them. */
export const CONDITION_LABEL: Record<ConditionOp, string> = {
  eq: "Equals",
  ne: "Not equals",
  lt: "Less than",
  lte: "At most",
  gt: "Greater than",
  gte: "At least",
  between: "Between",
  contains: "Contains",
  starts_with: "Starts with",
  is_empty: "Is empty",
  not_empty: "Is not empty",
};

// ---------------------------------------------------------------------------------------------
// Exact decimals

type Decimal = {
  sign: -1 | 0 | 1;
  digits: string /** Power of ten of the first digit. */;
  exp: number;
};

const INFINITE = new Map<string, 1 | -1>([
  ["Infinity", 1],
  ["-Infinity", -1],
]);

/** A finite number or decimal string, normalised; null when it isn't one. */
function parseDecimal(v: unknown): Decimal | null {
  const text = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
  if (!DECIMAL_RE.test(text)) return null;
  const [, minus, int = "", frac = "", e] =
    /^([+-])?(\d*)\.?(\d*)(?:e([+-]?\d+))?$/i.exec(text) ?? [];
  const all = int + frac;
  const digits = all.replace(/^0+/, "");
  if (!digits) return { sign: 0, digits: "", exp: 0 };
  return {
    sign: minus === "-" ? -1 : 1,
    digits: digits.replace(/0+$/, ""),
    exp: int.length - (all.length - digits.length) + Number(e ?? 0),
  };
}

function compareParsed(a: Decimal, b: Decimal): number {
  if (a.sign !== b.sign) return a.sign - b.sign;
  if (a.sign === 0) return 0;
  const magnitude = a.exp - b.exp || (a.digits < b.digits ? -1 : a.digits > b.digits ? 1 : 0);
  return a.sign * magnitude;
}

/** Orders a result number against a threshold exactly; null when they can't be compared. */
export function compareNumbers(value: ResultValue, threshold: ConditionValue): number | null {
  const t = parseDecimal(threshold);
  if (!t) return null;
  const infinite = INFINITE.get(String(value));
  if (infinite) return infinite;
  const v = parseDecimal(value);
  return v && compareParsed(v, t);
}

/** A decimal with its point moved `places` right, exactly. Returns the text when it isn't one. */
export function shiftDecimal(text: string, places: number): string {
  const d = parseDecimal(text);
  if (!d) return text;
  if (d.sign === 0) return "0";
  const point = d.exp + places;
  const body =
    point <= 0
      ? `0.${"0".repeat(-point)}${d.digits}`
      : point >= d.digits.length
        ? d.digits.padEnd(point, "0")
        : `${d.digits.slice(0, point)}.${d.digits.slice(point)}`;
  return d.sign < 0 ? `-${body}` : body;
}

/** A typed threshold as stored: a number when that's exact, otherwise the decimal text. */
export function numberThreshold(text: string): number | string | null {
  const d = parseDecimal(text);
  if (!d) return null;
  const n = Number(text);
  const back = Number.isFinite(n) ? parseDecimal(n) : null;
  return back && compareParsed(back, d) === 0 ? n : text.trim();
}

// ---------------------------------------------------------------------------------------------
// Rules

/** A date or timestamp as results give it: years past 9999 and BC included. */
const DAY = /^(\d{4,})-(\d{2})-(\d{2})(?:$|[T ](\(BC\))?)/;

/** A date's calendar day as an orderable number; null when it has none. */
function dayNumber(v: unknown): number | null {
  if (typeof v !== "string") return null;
  const infinite = /^(-?)infinity/i.exec(v);
  if (infinite) return infinite[1] ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY;
  const [, year, month, day, bc] = DAY.exec(v) ?? [];
  if (!year) return null;
  return (bc ? 1 - Number(year) : Number(year)) * 372 + Number(month) * 31 + Number(day);
}

function isCalendarDay(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
}

const fold = (s: string) => s.toLowerCase();

/** Whether a threshold suits a kind of value. */
function valueSuits(kind: ValueKind, v: ConditionValue): boolean {
  switch (kind) {
    case "number":
      return typeof v !== "boolean" && parseDecimal(v) !== null;
    case "date":
      return isCalendarDay(v);
    case "boolean":
      return typeof v === "boolean";
    case "text":
      return typeof v === "string" && v !== "";
  }
}

/** Whether a "between" has its ends the wrong way round, so nothing could match it. */
export function reversedRange(kind: ValueKind, rule: Pick<HighlightRule, "op" | "values">) {
  const [a, b] = rule.values;
  if (rule.op !== "between" || a === undefined || b === undefined) return false;
  return (order(kind, typeof a === "boolean" ? null : a, b) ?? 0) > 0;
}

/** Whether a rule's condition suits a kind of value. */
export const ruleSuits = (kind: ValueKind, rule: Pick<HighlightRule, "op" | "values">): boolean =>
  CONDITIONS_FOR[kind].includes(rule.op) &&
  rule.values.length === conditionArity(rule.op) &&
  rule.values.every(
    (v) => valueSuits(kind, v) && (typeof v !== "string" || v.length <= MAX_CONDITION_TEXT),
  ) &&
  !reversedRange(kind, rule);

/** How a value compares with a threshold, for the kinds that have an order; null when it can't. */
function order(kind: ValueKind, value: ResultValue, t: ConditionValue): number | null {
  if (kind === "number") return compareNumbers(value, t);
  const day = dayNumber(value);
  const threshold = dayNumber(t);
  if (day === null || threshold === null) return null;
  return day < threshold ? -1 : day > threshold ? 1 : 0;
}

/** Whether a rule matches a value. Rules that don't suit the kind never match. */
export function ruleMatches(kind: ValueKind, rule: HighlightRule, value: ResultValue): boolean {
  if (!ruleSuits(kind, rule)) return false;
  const { op } = rule;
  if (op === "is_empty") return value === null;
  if (value === null) return false;
  if (op === "not_empty") return true;
  const [a, b] = rule.values as [ConditionValue, ConditionValue?];
  if (kind === "boolean") return value === a;
  if (kind === "text") {
    const v = fold(String(value));
    const t = fold(String(a));
    if (op === "eq") return v === t;
    if (op === "ne") return v !== t;
    return op === "contains" ? v.includes(t) : v.startsWith(t);
  }
  const c = order(kind, value, a);
  if (c === null) return false;
  switch (op) {
    case "eq":
      return c === 0;
    case "ne":
      return c !== 0;
    case "lt":
      return c < 0;
    case "lte":
      return c <= 0;
    case "gt":
      return c > 0;
    case "gte":
      return c >= 0;
    case "between": {
      const high = b === undefined ? null : order(kind, value, b);
      return c >= 0 && high !== null && high <= 0;
    }
    default:
      return false;
  }
}

/** A threshold as the editor shows it: a percent column's in percent. */
export function thresholdText(v: ConditionValue, format?: ColumnFormat): string {
  if (typeof v === "boolean") return v ? "Yes" : "No";
  const numeric = typeof v === "number" || DECIMAL_RE.test(v);
  return format?.kind === "percent" && numeric ? shiftDecimal(String(v), 2) : String(v);
}

/** A rule's condition in words. */
export function describeCondition(
  rule: Pick<HighlightRule, "op" | "values">,
  format?: ColumnFormat,
): string {
  const unit = format?.kind === "percent" ? "%" : "";
  const values = rule.values.map(
    (v) => `${thresholdText(v, format)}${typeof v === "boolean" ? "" : unit}`,
  );
  return [CONDITION_LABEL[rule.op], values.join(" and ")].filter(Boolean).join(" ");
}

// ---------------------------------------------------------------------------------------------
// Scales

export type Extent = { min: number; max: number };

/** A value's position as a double; NaN when it has none. Only ever picks a scale step. */
const position = (v: ResultValue): number =>
  typeof v === "number"
    ? v
    : typeof v === "string" && (INFINITE.has(v) || parseDecimal(v) !== null)
      ? Number(v)
      : Number.NaN;

/** The lowest and highest finite values; null when there are none. */
export function extentOf(values: Iterable<ResultValue>): Extent | null {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const v of values) {
    const n = position(v);
    if (!Number.isFinite(n)) continue;
    if (n < min) min = n;
    if (n > max) max = n;
  }
  return min <= max ? { min, max } : null;
}

/** Where v sits between lo and hi, 0 to 1. Halves only ends too far apart to subtract. */
const within = (v: number, lo: number, hi: number) =>
  Number.isFinite(hi - lo) ? (v - lo) / (hi - lo) : (v / 2 - lo / 2) / (hi / 2 - lo / 2);
const MIDDLE = (SCALE_STEPS - 1) / 2;

/** The scale step (0 to 8) of a value, or null when it has none. */
export function scaleStep(
  scale: ColorScale,
  value: ResultValue,
  extent: Extent | null,
): number | null {
  const v = position(value);
  if (Number.isNaN(v)) return null;
  const min = scale.min ?? extent?.min;
  const max = scale.max ?? extent?.max;
  // No finite value to find automatic ends from: an infinity takes the end it lies beyond.
  if (min === undefined || max === undefined) return v < 0 ? 0 : SCALE_STEPS - 1;
  if (v < min) return 0;
  if (v > max) return SCALE_STEPS - 1;
  let t: number;
  if (isDiverging(scale.scheme)) {
    const mid = scale.mid ?? 0;
    if (v === mid) return MIDDLE;
    t = v < mid ? within(v, min, mid) / 2 : 0.5 + within(v, mid, max) / 2;
  } else {
    if (min === max) return MIDDLE;
    t = within(v, min, max);
  }
  return Math.max(0, Math.min(SCALE_STEPS - 1, Math.floor(t * SCALE_STEPS)));
}

// ---------------------------------------------------------------------------------------------
// Cells

export type CellStyle =
  | {
      kind: "rule";
      ruleId: string;
      tone: Tone;
      apply: "fill" | "text";
      bold: boolean;
      icon?: RuleIcon;
      /** What assistive technology is told: the rule's note, or its condition. */
      cue: string;
    }
  | { kind: "scale"; scheme: ScaleScheme; step: number };

export type CellFormatter = (value: ResultValue | undefined, total?: boolean) => CellStyle | null;

/** Formats one column's or measure's cells; null when it has no formatting that applies. */
export function cellFormatter(
  conditional: Conditional | undefined,
  kind: ValueKind,
  /** Every value the block returned for it, for automatic scale ends. */
  values: () => Iterable<ResultValue>,
  format?: ColumnFormat,
): CellFormatter | null {
  if (!conditional) return null;
  const styles = conditional.rules
    .filter((rule) => ruleSuits(kind, rule))
    .map((rule) => ({
      rule,
      style: {
        kind: "rule" as const,
        ruleId: rule.id,
        tone: rule.tone,
        apply: rule.apply,
        bold: rule.bold,
        ...(rule.icon ? { icon: rule.icon } : {}),
        cue: rule.note || describeCondition(rule, format),
      },
    }));
  const scale = kind === "number" ? conditional.scale : undefined;
  if (!styles.length && !scale) return null;
  const extent =
    scale && (scale.min === undefined || scale.max === undefined) ? extentOf(values()) : null;
  return (value, total = false) => {
    // A crosstab combination with no row isn't a cell value at all.
    if (value === undefined) return null;
    if (!total || conditional.includeTotals) {
      const hit = styles.find(({ rule }) => ruleMatches(kind, rule, value));
      if (hit) return hit.style;
    }
    if (!scale || total) return null;
    const step = scaleStep(scale, value, extent);
    return step === null ? null : { kind: "scale", scheme: scale.scheme, step };
  };
}

function* column(result: QueryResult, i: number): Generator<ResultValue> {
  for (const row of result.rows) yield row[i] ?? null;
}

/** A table result's cell formatter for one field, given its current column settings. */
export function tableFormatter(
  result: QueryResult,
  settings: { field: string; conditional?: Conditional; format?: ColumnFormat },
): CellFormatter | null {
  const i = result.columns.findIndex((c) => c.id === settings.field);
  const kind = result.columns[i]?.kind;
  // A masked value meets no rule: it isn't known.
  if (!kind || result.columns[i]?.masked) return null;
  // Thresholds are in the units the column shows: its own format, else its model default.
  const format = settings.format ?? result.columns[i]?.format;
  return cellFormatter(settings.conditional, kind, () => column(result, i), format);
}

/**
 * A crosstab's cell formatters, in measure order. Without a grid, every row of `main` sets a
 * scale's ends (a sectioned block's rows across all sections, already within Max rows).
 */
export function crosstabFormatters(
  block: CrosstabBlock,
  main: QueryResult,
  grid: Grid | null,
  formats: CrosstabBlock["measureFormats"] = block.measureFormats,
): (CellFormatter | null)[] {
  if (!formats) return block.measures.map(() => null);
  const at = new Map(main.columns.map((c, i) => [c.id, i]));
  const key = (ids: string[], row: ResultValue[]) =>
    JSON.stringify(ids.map((id) => row[at.get(id) ?? -1] ?? null));
  // Rows and columns left out of the block don't set its scale's ends.
  const rows = grid?.rowsCut ? new Set(grid.rowKeys.map((k) => JSON.stringify(k))) : null;
  const cols = grid?.columnsTruncated ? new Set(grid.colKeys.map((k) => JSON.stringify(k))) : null;
  function* shown(i: number): Generator<ResultValue> {
    for (const row of main.rows) {
      if (rows && !rows.has(key(block.rows, row))) continue;
      if (cols && !cols.has(key(block.columns, row))) continue;
      yield row[i] ?? null;
    }
  }
  return block.measures.map((m) => {
    const i = at.get(m);
    const kind = i === undefined ? undefined : main.columns[i]?.kind;
    if (i === undefined || !kind || main.columns[i]?.masked || !Object.hasOwn(formats, m))
      return null;
    const format = effectiveFormat(blockFieldFormat(block, m), main.columns[i]);
    return cellFormatter(formats[m], kind, () => shown(i), format);
  });
}

// ---------------------------------------------------------------------------------------------
// Editing and validation

/** A table column's or crosstab measure's formatting. */
export function conditionalOf(block: DataBlock, field: string): Conditional | undefined {
  if (block.type === "table") return block.columns.find((c) => c.field === field)?.conditional;
  if (block.type === "kpi") return field === block.measure ? block.conditional : undefined;
  if (
    block.type === "crosstab" &&
    block.measureFormats &&
    Object.hasOwn(block.measureFormats, field)
  )
    return block.measureFormats[field];
}

/** The fields of a block that have formatting, with it. */
export function formattedFields(block: DataBlock): { field: string; conditional: Conditional }[] {
  if (block.type === "table")
    return block.columns.flatMap((c) =>
      c.conditional ? [{ field: c.field, conditional: c.conditional }] : [],
    );
  if (block.type === "crosstab")
    return Object.entries(block.measureFormats ?? {}).map(([field, conditional]) => ({
      field,
      conditional,
    }));
  if (block.type === "kpi" && block.measure && block.conditional)
    return [{ field: block.measure, conditional: block.conditional }];
  return [];
}

const isBlank = (c: Conditional | undefined) => !c || (c.rules.length === 0 && !c.scale);

/** The block with a field's formatting replaced; blank formatting is removed. */
export function setConditional(
  block: DataBlock,
  field: string,
  next: Conditional | undefined,
): DataBlock {
  if (JSON.stringify(conditionalOf(block, field)) === JSON.stringify(next)) return block;
  if (block.type === "table") {
    if (!block.columns.some((c) => c.field === field)) return block;
    return {
      ...block,
      columns: block.columns.map((c) => {
        if (c.field !== field) return c;
        const { conditional: _old, ...rest } = c;
        if (!next || isBlank(next)) return rest;
        const { includeTotals: _totals, ...conditional } = next;
        return { ...rest, conditional };
      }),
    };
  }
  if (block.type === "crosstab") {
    if (!block.measures.includes(field)) return block;
    const { [field]: _old, ...others } = block.measureFormats ?? {};
    return withMeasureFormats(
      block,
      next && !isBlank(next) ? { ...others, [field]: next } : others,
    );
  }
  if (block.type === "kpi") {
    if (field !== block.measure) return block;
    const { conditional: _old, ...rest } = block;
    // One value has no range: a KPI keeps rules only (kpi-tiles D5).
    return next?.rules.length ? { ...rest, conditional: { rules: next.rules } } : rest;
  }
  return block;
}

/** A crosstab with these measure formats, for the measures it has. */
export function withMeasureFormats(
  block: CrosstabBlock,
  formats: CrosstabBlock["measureFormats"],
): CrosstabBlock {
  const { measureFormats: _old, ...rest } = block;
  const kept = Object.fromEntries(
    Object.entries(formats ?? {}).filter(([id]) => block.measures.includes(id)),
  );
  return Object.keys(kept).length ? { ...rest, measureFormats: kept } : rest;
}

/** A field's value kind when it's certain. */
export const knownKind = (f: FieldInfo | undefined): ValueKind | null =>
  !f || (f.role === "measure" && !f.kindKnown) ? null : f.kind;

/** Why a rule's values don't suit its kind, for a message. */
const WANTS: Record<ValueKind, string> = {
  number: "a number",
  date: "a date (YYYY-MM-DD)",
  text: "some text",
  boolean: "yes or no",
};

/** Problems with a block's formatting. With an unknown kind, only its shape is checked (schema). */
export function conditionalProblems(
  block: DataBlock,
  fields: Map<string, FieldInfo>,
): Omit<ReportProblem, "blockId">[] {
  const out: Omit<ReportProblem, "blockId">[] = [];
  const name = block.title ? ` in "${block.title}"` : "";
  for (const { field, conditional } of formattedFields(block)) {
    const label = fields.get(field)?.label ?? field;
    const add = (code: string, message: string) => out.push({ code, message, itemId: field });
    if (block.type === "crosstab" && !block.measures.includes(field)) {
      add("conditional_field", `Formatting for ${label}${name}, which the crosstab doesn't show`);
      continue;
    }
    const kind = knownKind(fields.get(field));
    if (!kind) continue;
    for (const rule of conditional.rules) {
      if (!CONDITIONS_FOR[kind].includes(rule.op))
        add(
          "conditional_op",
          `${label}${name}: "${CONDITION_LABEL[rule.op]}" doesn't work on ${kind} values`,
        );
      else if (!ruleSuits(kind, rule))
        add(
          "conditional_values",
          reversedRange(kind, rule)
            ? `${label}${name}: "${CONDITION_LABEL[rule.op]}" needs its lower end first`
            : `${label}${name}: "${CONDITION_LABEL[rule.op]}" needs ${WANTS[kind]}`,
        );
    }
    if (conditional.scale && kind !== "number")
      add("conditional_scale", `${label}${name}: colour scales need numbers, not ${kind} values`);
  }
  return out;
}

/** The block without formatting its fields' kinds can't take, and the fields that lost some. */
export function dropUnsuitedFormatting(
  block: DataBlock,
  fields: Map<string, FieldInfo>,
): { block: DataBlock; lost: string[] } {
  let out = block;
  const lost: string[] = [];
  for (const { field, conditional } of formattedFields(block)) {
    const kind = knownKind(fields.get(field));
    if (!kind) continue;
    const rules = conditional.rules.filter((r) => ruleSuits(kind, r));
    const { scale, ...rest } = conditional;
    const keepScale = scale && kind === "number";
    if (rules.length === conditional.rules.length && (!scale || keepScale)) continue;
    lost.push(field);
    out = setConditional(out, field, { ...rest, rules, ...(keepScale ? { scale } : {}) });
  }
  return { block: out, lost };
}
