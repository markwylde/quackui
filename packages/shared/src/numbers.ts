/** Number strings: how results write numbers JavaScript can't hold exactly. */

/** Numbers of up to this many significant digits are JSON numbers in results. */
export const MAX_NUMBER_DIGITS = 15;

const DECIMAL_TEXT = /^-?(0|[1-9]\d*)(\.\d+)?$/;
const NON_FINITE = new Set(["NaN", "Infinity", "-Infinity"]);

/** Significant digits of a plain decimal, trailing zeros included. */
export function significantDigits(text: string): number {
  return text.replace(/^-/, "").replace(".", "").replace(/^0+/, "").length;
}

/** Whether a filter value is a number written as a string, as results write it. */
export function isNumberText(v: unknown): v is string {
  if (typeof v !== "string") return false;
  return NON_FINITE.has(v) || (DECIMAL_TEXT.test(v) && significantDigits(v) > MAX_NUMBER_DIGITS);
}

/** Whether a value can filter a number field: a finite number, or a number string. */
export const isNumberFilterValue = (v: unknown): v is number | string =>
  typeof v === "number" ? Number.isFinite(v) : isNumberText(v);
