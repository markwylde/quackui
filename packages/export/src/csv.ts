import type { ResultValue } from "@quackui/shared";
import type { ExportColumn, ExportTable } from "./document.ts";

/**
 * Text a spreadsheet could run as a formula: after leading whitespace other than tab, CR and
 * LF, it starts with = + - @, a full-width form of those, tab, CR or LF.
 */
const RISKY = /^(?:[^\S\t\r\n]|\u0085)*[=+\-@\t\r\n＝＋－＠]/u;
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

export const isRiskyText = (text: string): boolean => RISKY.test(text);

/** A finite number written without exponent or grouping, keeping every digit JS has. */
export function plainNumber(n: number): string {
  const s = String(n);
  const m = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(s);
  if (!m) return s;
  const [, sign, lead, frac = "", exp] = m;
  const digits = `${lead}${frac}`;
  const point = 1 + Number(exp);
  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length) return `${sign}${digits}${"0".repeat(point - digits.length)}`;
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

/** Whether a value is a plain number of a numeric column, which is never guarded. */
export function isPlainNumber(v: ResultValue, column?: ExportColumn): boolean {
  if (column?.kind !== "number") return false;
  if (typeof v === "number") return Number.isFinite(v);
  return typeof v === "string" && PLAIN_NUMBER.test(v);
}

function quote(text: string, force: boolean): string {
  if (force || /[",\r\n]/.test(text) || text !== text.trim())
    return `"${text.replaceAll('"', '""')}"`;
  return text;
}

/** A text field: guarded with a leading apostrophe and quoted when risky. */
export function csvText(text: string): string {
  if (isRiskyText(text)) return quote(`'${text}`, true);
  return quote(text, false);
}

/** One CSV field (RFC 4180) for a result value of a column. */
export function csvField(v: ResultValue, column?: ExportColumn): string {
  if (v === null) return "";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (isPlainNumber(v, column)) return typeof v === "number" ? plainNumber(v) : v;
  if (typeof v === "number") return Number.isFinite(v) ? plainNumber(v) : csvText(String(v));
  return csvText(v);
}

export const CSV_BOM = "﻿";

/** A block's grid as CSV: UTF-8 with BOM, CRLF line ends, header rows first. */
export function writeCsv(table: ExportTable): string {
  const lines: string[] = [];
  for (const row of table.header) lines.push(row.map((h) => csvText(h)).join(","));
  for (const row of table.rows)
    lines.push(row.map((v, i) => csvField(v, table.columns[i])).join(","));
  return `${CSV_BOM}${lines.join("\r\n")}\r\n`;
}
