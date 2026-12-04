/** KPI tiles (kpi-tiles D4): a KPI block's numbers from its results. Pure; screen, print and files. */
import {
  type KpiBlock,
  MASK,
  type QueryResult,
  type ResultColumn,
  type ResultValue,
} from "@quackui/shared";

export type KpiDirection = "up" | "down" | "flat";
export type KpiTone = "positive" | "negative" | "neutral";

/** One KPI's numbers. `null` is empty or unavailable ("—"); MASK is a value column security hides. */
export type KpiValues = {
  value: ResultValue;
  valueColumn?: ResultColumn;
  /** Present only when the KPI has a target. */
  target?: ResultValue;
  targetColumn?: ResultColumn;
  /** Value as a fraction of the target (0.8 = 80%). */
  ofTarget?: number | null;
  /** Present only when the KPI compares with an earlier period. */
  previous?: ResultValue;
  change?: number | null;
  /** Change as a fraction of the earlier value. */
  changePct?: number | null;
  /** Absent when the change is unknown. */
  direction?: KpiDirection;
  tone?: KpiTone;
};

/** A plain finite number for a result value; null for empty, masked or non-numeric values. */
export function kpiNumber(v: ResultValue | undefined): number | null {
  if (v === null || v === undefined || v === MASK) return null;
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? n : null;
}

/** A field's value in a one-row result, its column, and whether it is masked. */
function read(
  result: QueryResult | undefined,
  field: string,
): { value: ResultValue; column?: ResultColumn } {
  if (!result) return { value: null };
  const at = result.columns.findIndex((c) => c.id === field);
  const column = result.columns[at];
  if (at < 0 || !column) return { value: null };
  if (column.masked) return { value: MASK, column };
  return { value: result.rows[0]?.[at] ?? null, column };
}

const ratio = (a: number | null, b: number | null): number | null =>
  a === null || b === null || b === 0 ? null : a / b;

/**
 * A KPI's value, target and comparison from its `main` and `comparison` results (one section's
 * share when sectioned). A missing row and SQL NULL both read as empty.
 */
export function kpiValues(
  block: KpiBlock,
  results: { main?: QueryResult; comparison?: QueryResult },
): KpiValues {
  const measure = block.measure ?? "";
  const { value, column: valueColumn } = read(results.main, measure);
  const out: KpiValues = { value, ...(valueColumn ? { valueColumn } : {}) };
  const current = kpiNumber(value);
  if (block.target) {
    const t =
      block.target.kind === "value"
        ? { value: block.target.value as ResultValue, column: valueColumn }
        : read(results.main, block.target.field);
    out.target = t.value;
    if (t.column) out.targetColumn = t.column;
    out.ofTarget = ratio(current, kpiNumber(t.value));
  }
  if (block.comparison) {
    const { value: previous } = read(results.comparison, measure);
    out.previous = previous;
    const before = kpiNumber(previous);
    const change = current === null || before === null ? null : current - before;
    out.change = change;
    out.changePct = change === null ? null : ratio(change, Math.abs(before as number));
    if (change !== null) {
      out.direction = change === 0 ? "flat" : change > 0 ? "up" : "down";
      const good = block.better === "lower" ? "down" : "up";
      out.tone =
        out.direction === "flat" ? "neutral" : out.direction === good ? "positive" : "negative";
    }
  }
  return out;
}

/** "+10", "-3.5": a change with its sign, from an already formatted magnitude. */
export const signed = (n: number, text: string): string =>
  n > 0 ? `+${text}` : n < 0 && !text.startsWith("-") ? `-${text}` : text;
