import { PassThrough } from "node:stream";
import { type CellStyle, CONDITIONAL_PALETTE } from "@quackui/report";
import {
  type ColumnFormat,
  type ExportNotice,
  type ResultValue,
  spreadsheetPattern,
} from "@quackui/shared";
import ExcelJS from "exceljs";
import type { ExportColumn, ExportDocument, ExportTable } from "./document.ts";
import { ExportError } from "./errors.ts";

/** Limits of the XLSX format. */
export const XLSX_MAX_ROWS = 1_048_576;
export const XLSX_MAX_COLUMNS = 16_384;
export const XLSX_MAX_CELL_TEXT = 32_767;
const SHEET_NAME_MAX = 31;
export const INFO_SHEET = "Information";

/** Valid, unique sheet names from titles (Excel: 31 chars, no []:*?/\, no edge apostrophes). */
export function sheetNames(titles: string[], reserved: string[] = [INFO_SHEET]): string[] {
  const taken = new Set(reserved.map((n) => n.toLowerCase()));
  taken.add("history");
  return titles.map((title) => {
    let base = title
      .replace(/[[\]:*?/\\]/g, " ")
      // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are invalid
      .replace(/[\u0000-\u001f\u007f]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^'+|'+$/g, "")
      .trim();
    if (!base) base = "Sheet";
    base = [...base].slice(0, SHEET_NAME_MAX).join("").trim();
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n++) {
      const suffix = ` (${n})`;
      name = `${[...base]
        .slice(0, SHEET_NAME_MAX - suffix.length)
        .join("")
        .trim()}${suffix}`;
    }
    taken.add(name.toLowerCase());
    return name;
  });
}

export function numberFormatOf(format: ColumnFormat | undefined): string | undefined {
  if (!format) return undefined;
  const places = (d: number) => (d ? `.${"0".repeat(d)}` : "");
  if (format.kind === "number")
    return `${format.thousands ? "#,##0" : "0"}${places(format.decimals)}`;
  if (format.kind === "percent") return `0${places(format.decimals)}%`;
  // Spreadsheets have no compact notation: a grouped number keeps what the cell holds clear.
  if (format.kind === "compact") return `#,##0${places(format.decimals)}`;
  if (format.kind === "custom") return spreadsheetPattern(format.pattern);
  if (format.kind === "currency") {
    const symbol = currencySymbol(format.currency);
    const body = `"${symbol}"#,##0${places(format.decimals)}`;
    return `${body};-${body}`;
  }
  return undefined;
}

/** A currency's symbol in English, spaced from the number when it is letters (CHF 1.00). */
function currencySymbol(currency: string): string {
  let symbol = currency;
  try {
    symbol =
      new Intl.NumberFormat("en", { style: "currency", currency })
        .formatToParts(0)
        .find((p) => p.type === "currency")?.value ?? currency;
  } catch {
    // Unknown to this runtime: the code itself.
  }
  return (/\p{L}$/u.test(symbol) ? `${symbol} ` : symbol).replaceAll('"', "");
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?(Z)?$/;

/** An ISO date or timestamp as a UTC Date, when Excel can hold it exactly (ms precision). */
export function excelDate(v: string): { date: Date; hasTime: boolean } | null {
  const m = DATE_RE.exec(v);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, frac] = m;
  if (frac && frac.replace(/0+$/, "").length > 3) return null;
  const ms = frac ? Number(`0.${frac}`) * 1000 : 0;
  const year = Number(y);
  if (year < 1900 || year > 9999) return null;
  const date = new Date(
    Date.UTC(year, Number(mo) - 1, Number(d), Number(h ?? 0), Number(mi ?? 0), Number(s ?? 0), ms),
  );
  if (Number.isNaN(date.getTime())) return null;
  return { date, hasTime: h !== undefined };
}

function dateFormatOf(format: ColumnFormat | undefined, hasTime: boolean): string {
  if (format?.kind === "date")
    return format.unit === "year" ? "yyyy" : format.unit === "month" ? "mmm yyyy" : "yyyy-mm-dd";
  return hasTime ? "yyyy-mm-dd hh:mm:ss" : "yyyy-mm-dd";
}

type CellOut = { value: ExcelJS.CellValue; numFmt?: string };

/** A typed cell. Text stays text; exact large numbers stay text; nothing becomes a formula. */
export function xlsxCell(v: ResultValue, column?: ExportColumn): CellOut {
  if (v === null) return { value: null };
  if (typeof v === "boolean") return { value: v };
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return { value: String(v) };
    // Excel keeps 15 significant digits; a longer integer (an id, say) would lose its last ones.
    if (Number.isInteger(v) && Math.abs(v) >= 1e15) return { value: String(v) };
    const numFmt = numberFormatOf(column?.format);
    return numFmt ? { value: v, numFmt } : { value: v };
  }
  if (column?.kind === "date") {
    const d = excelDate(v);
    if (d) return { value: d.date, numFmt: dateFormatOf(column.format, d.hasTime) };
  }
  return { value: v };
}

const argb = (hex: string) => ({ argb: `FF${hex.slice(1).toUpperCase()}` });

/** Shows a cell's conditional formatting: light theme colours, and a comment for a rule's cue. */
function applyStyle(cell: ExcelJS.Cell, style: CellStyle) {
  const { tones, scales, onScale } = CONDITIONAL_PALETTE.light;
  const tone = style.kind === "rule" ? tones[style.tone] : null;
  const fill =
    style.kind === "scale"
      ? scales[style.scheme][style.step]
      : style.apply === "fill"
        ? tone?.fill
        : undefined;
  const color =
    style.kind === "scale" ? onScale : style.apply === "fill" ? tone?.onFill : tone?.text;
  if (fill) cell.fill = { type: "pattern", pattern: "solid", fgColor: argb(fill) };
  cell.font = {
    ...(color ? { color: argb(color) } : {}),
    ...(style.kind === "rule" && style.bold ? { bold: true } : {}),
  };
  if (style.kind === "rule") cell.note = { texts: [{ text: style.cue }] };
}

export type Plan = { table: ExportTable; rows: number; cols: number; notices: ExportNotice[] };

/** Cuts a block's grid at the format's limits, saying so. */
export function planSheet(blockId: string, title: string, table: ExportTable): Plan {
  const notices: ExportNotice[] = [];
  const headerRows = table.header.length;
  const rows = Math.min(table.rows.length, XLSX_MAX_ROWS - headerRows);
  const cols = Math.min(table.columns.length, XLSX_MAX_COLUMNS);
  if (rows < table.rows.length)
    notices.push({
      code: "sheet_limit",
      blockId,
      message: `"${title}" has more rows than an Excel sheet holds; only the first ${rows.toLocaleString("en-US")} rows are included`,
    });
  if (cols < table.columns.length)
    notices.push({
      code: "sheet_limit",
      blockId,
      message: `"${title}" has more columns than an Excel sheet holds; only the first ${cols.toLocaleString("en-US")} columns are included`,
    });
  const long = (v: unknown) => typeof v === "string" && v.length > XLSX_MAX_CELL_TEXT;
  if (
    table.header.some((r) => r.some(long)) ||
    table.rows.slice(0, rows).some((r) => r.slice(0, cols).some(long))
  )
    notices.push({
      code: "sheet_limit",
      blockId,
      message: `"${title}" has text longer than an Excel cell holds; it is cut at ${XLSX_MAX_CELL_TEXT.toLocaleString("en-US")} characters`,
    });
  return { table, rows, cols, notices };
}

const clip = (v: ExcelJS.CellValue) =>
  typeof v === "string" && v.length > XLSX_MAX_CELL_TEXT ? v.slice(0, XLSX_MAX_CELL_TEXT) : v;

function periodText(p: ExportDocument["periods"][number]) {
  return `${p.field} ${p.period}: ${p.start} to ${p.end} (${p.timeZone})`;
}

export type XlsxOutput = { bytes: Uint8Array; notices: ExportNotice[] };

/**
 * The workbook: an information sheet, then one sheet per block with data, in order. Streams
 * into memory and stops with `export_too_large` past `maxBytes`.
 */
export async function writeXlsx(
  doc: ExportDocument,
  opts: { maxBytes?: number; signal?: AbortSignal } = {},
): Promise<XlsxOutput> {
  const withData = doc.blocks.filter((b) => b.status === "ok" && b.table);
  const names = sheetNames(withData.map((b) => b.title));
  const sheetOf = new Map(withData.map((b, i) => [b.id, names[i] as string]));
  const plans = new Map(
    withData.map((b) => [b.id, planSheet(b.id, b.title, b.table as ExportTable)]),
  );

  const out = new PassThrough();
  const chunks: Buffer[] = [];
  let size = 0;
  let tooLarge = false;
  out.on("data", (c: Buffer) => {
    size += c.length;
    if (opts.maxBytes !== undefined && size > opts.maxBytes) tooLarge = true;
    else chunks.push(c);
  });
  const ended = new Promise<void>((resolve, reject) => {
    out.on("end", resolve);
    out.on("error", reject);
  });
  // Awaited only on success; a failed export destroys the stream below.
  ended.catch(() => {});
  const check = () => {
    opts.signal?.throwIfAborted();
    if (tooLarge) throw ExportError.tooLarge(opts.maxBytes ?? 0);
  };
  const wb = new ExcelJS.stream.xlsx.WorkbookWriter({
    stream: out,
    useSharedStrings: false,
    useStyles: true,
  });
  wb.creator = "QuackUI";

  try {
    const info = wb.addWorksheet(INFO_SHEET);
    info.columns = [{ width: 24 }, { width: 40 }, { width: 80 }];
    const line = (cells: string[], bold = false) => {
      const row = info.addRow(cells.map((c) => clip(c)));
      if (bold) row.font = { bold: true };
      row.commit();
    };
    line(["Report", doc.title], false);
    line(["Source", doc.source === "live" ? "Live report" : "Run"]);
    line(["Data produced", doc.producedAt]);
    for (const f of doc.facts) line([f.label, f.value]);
    for (const p of doc.periods) line(["Period", periodText(p)]);
    if (doc.rowScope === "limited" || doc.rowScope === "none")
      line(["Rows", "Limited by your data access: the file holds only the rows you can see"]);
    line([]);
    const tabs = doc.blocks.some((b) => b.tab !== undefined);
    line(["Block", "Sheet", ...(tabs ? ["Tab"] : []), "Notes"], true);
    for (const b of doc.blocks) {
      const plan = plans.get(b.id);
      const notes = [
        ...(b.status === "ok" ? [] : [b.message ?? "No data"]),
        ...b.notices.map((n) => n.message),
        ...(plan?.notices.map((n) => n.message) ?? []),
      ];
      line([b.title, sheetOf.get(b.id) ?? "", ...(tabs ? [b.tab ?? ""] : []), notes.join(" ")]);
    }
    await info.commit();
    check();

    for (const b of withData) {
      const plan = plans.get(b.id) as Plan;
      const { table } = plan;
      const ws = wb.addWorksheet(sheetOf.get(b.id) as string);
      for (const h of table.header) {
        const row = ws.addRow(h.slice(0, plan.cols).map((t) => clip(t)));
        row.font = { bold: true };
        row.commit();
      }
      for (let r = 0; r < plan.rows; r++) {
        const src = table.rows[r] as ResultValue[];
        const cells = src.slice(0, plan.cols).map((v, i) => xlsxCell(v, table.columns[i]));
        const row = ws.addRow(cells.map((c) => clip(c.value)));
        cells.forEach((c, i) => {
          if (c.numFmt) row.getCell(i + 1).numFmt = c.numFmt;
          const style = table.styleAt?.(r, i);
          if (style) applyStyle(row.getCell(i + 1), style);
        });
        row.commit();
        if (r % 5000 === 4999) {
          check();
          await new Promise((resolve) => setImmediate(resolve));
        }
      }
      await ws.commit();
      check();
    }
    await wb.commit();
    await ended;
    check();
  } catch (err) {
    // Cancelled or too large: stop compressing what is buffered instead of draining it unread.
    (wb as unknown as { zip?: { abort?: () => void } }).zip?.abort?.();
    out.destroy();
    throw err;
  }
  const notices = [...plans.values()].flatMap((p) => p.notices);
  return { bytes: new Uint8Array(Buffer.concat(chunks)), notices };
}
