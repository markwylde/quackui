import type {
  ChartBlock,
  QueryResult,
  ResultColumn,
  ResultValue,
  ValueFormat,
} from "@quackui/shared";
import {
  foldedKey,
  MAX_CHART_CATEGORIES,
  MAX_CHART_SERIES,
  OTHER_KEY,
  OTHER_LABEL,
  otherRows,
} from "./folds.ts";
import { blockFieldFormat, effectiveFormat, formatValue } from "./format.ts";
import { isCut } from "./truncation.ts";

export type ChartPoint = { value: number | null; text: string };
export type ChartSeries = {
  key: string;
  label: string;
  value: ResultValue;
  points: ChartPoint[];
  /** The effective format of the measure it plots. */
  format?: ValueFormat;
  /** The "Other" series: values of the split past the first ones, combined. */
  other?: true;
};

export type ChartCategory = {
  value: ResultValue;
  label: string;
  /** The "Other" category: the categories past the first ones, combined. */
  other?: true;
};

export type ChartData = {
  categories: ChartCategory[];
  series: ChartSeries[];
  /** How many categories and series values the "Other" category and series combine (0: none). */
  other: { categories: number; series: number };
  /** Categories or series beyond the display caps were left out (results without folds). */
  truncated: boolean;
  totalCategories: number;
  totalSeries: number;
  /** The server cut the result at its row cap. */
  incomplete: boolean;
  /** Pie slices left out because they were negative. */
  dropped: number;
  /** Labels of measures whose values aren't numbers. */
  nonNumeric: string[];
};

/** A stable key for a chart category: "Other" never shares one with a real value. */
export const categoryKey = (c: ChartCategory): string =>
  c.other ? OTHER_KEY : JSON.stringify(c.value);

/** "Other" with what it combines, for tooltips, notes and the data view. */
export const otherText = (count: number, noun: "categories" | "series"): string =>
  count > 0
    ? `${OTHER_LABEL} (${count.toLocaleString()} ${count === 1 ? (noun === "categories" ? "category" : "series") : noun})`
    : OTHER_LABEL;

/** A note saying what a chart's "Other" category and series combine. */
export function otherNotes(other: ChartData["other"]): string[] {
  const notes: string[] = [];
  if (other.categories)
    notes.push(
      `${OTHER_LABEL} combines ${other.categories.toLocaleString()} more ${other.categories === 1 ? "category" : "categories"}.`,
    );
  if (other.series)
    notes.push(`${OTHER_LABEL} combines ${other.series.toLocaleString()} more series.`);
  return notes;
}

export const valueLabel = (v: ResultValue): string =>
  v === null ? "(empty)" : typeof v === "boolean" ? (v ? "Yes" : "No") : String(v);

/** A dimension value as a chart names it, in its effective format when it has one. */
export function chartLabel(
  v: ResultValue,
  format?: ValueFormat,
  kind?: ResultColumn["kind"],
): string {
  return v === null || !format ? valueLabel(v) : formatValue(v, kind, "dimension", format);
}

function point(v: ResultValue, format?: ValueFormat): ChartPoint {
  const text = v === null ? "" : format ? formatValue(v, "number", "measure", format) : String(v);
  if (typeof v === "number") return { value: Number.isFinite(v) ? v : null, text };
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)))
    return { value: Number(v), text };
  return { value: null, text };
}

/** Shapes a chart block's result into categories and series, applying the display caps. */
export function chartData(block: ChartBlock, result: QueryResult): ChartData {
  const pos = new Map(result.columns.map((c, i) => [c.id, i]));
  const col = (id: string) => pos.get(id) ?? -1;
  const ci = col(block.category ?? "");
  const si = block.series ? col(block.series) : -1;
  const fmt = (id: string) => effectiveFormat(blockFieldFormat(block, id), result.columns[col(id)]);
  const catFormat = block.category ? fmt(block.category) : undefined;
  const serFormat = block.series ? fmt(block.series) : undefined;
  // Only number-kind measures are plotted; the others are named in a note and left out.
  const numeric = (id: string) => result.columns[col(id)]?.kind === "number";
  const plotted = block.measures.filter(numeric);
  const nonNumeric = block.measures
    .filter((id) => !numeric(id))
    .map((id) => result.columns[col(id)]?.label ?? id);

  const catKeys = new Map<string, ResultValue>();
  const serKeys = new Map<string, ResultValue>();
  const cells = new Map<string, ResultValue[]>();
  const otherCats = otherRows(result, block.category);
  const otherSers = otherRows(result, block.series);
  let combinedCats = 0;
  let combinedSers = 0;
  result.rows.forEach((row, r) => {
    const c = row[ci] ?? null;
    const ck = foldedKey(result, r, block.category, c);
    if (!catKeys.has(ck)) catKeys.set(ck, c);
    combinedCats = Math.max(combinedCats, otherCats.get(r) ?? 0);
    const s = si >= 0 ? (row[si] ?? null) : null;
    const sk = si >= 0 ? foldedKey(result, r, block.series, s) : "null";
    if (si >= 0 && !serKeys.has(sk)) serKeys.set(sk, s);
    combinedSers = Math.max(combinedSers, otherSers.get(r) ?? 0);
    cells.set(
      `${ck}|${sk}`,
      plotted.map((id) => row[col(id)] ?? null),
    );
  });
  /** Named values in order of appearance, at most `cap`, then "Other" when there is one. */
  const capped = (keys: Map<string, ResultValue>, cap: number) => {
    const named = [...keys].filter(([k]) => k !== OTHER_KEY);
    const other = keys.has(OTHER_KEY) ? [[OTHER_KEY, null] as [string, ResultValue]] : [];
    return { all: named.length + other.length, shown: [...named.slice(0, cap), ...other] };
  };
  const { all: catTotal, shown: cats } = capped(catKeys, MAX_CHART_CATEGORIES);

  let series: ChartSeries[];
  let totalSeries: number;
  let shownSeries: number;
  if (si >= 0 && plotted.length > 0) {
    const { all, shown } = capped(serKeys, MAX_CHART_SERIES);
    totalSeries = all;
    const format = fmt(plotted[0] as string);
    series = shown.map(([sk, sv]) => ({
      key: sk,
      label: sk === OTHER_KEY ? OTHER_LABEL : chartLabel(sv, serFormat, result.columns[si]?.kind),
      value: sv,
      points: cats.map(([ck]) => point(cells.get(`${ck}|${sk}`)?.[0] ?? null, format)),
      ...(format ? { format } : {}),
      ...(sk === OTHER_KEY ? { other: true as const } : {}),
    }));
    shownSeries = series.length;
  } else {
    totalSeries = plotted.length;
    series = plotted.slice(0, MAX_CHART_SERIES).map((id, m) => {
      const format = fmt(id);
      return {
        key: id,
        label: result.columns[col(id)]?.label ?? id,
        value: null,
        points: cats.map(([ck]) => point(cells.get(`${ck}|null`)?.[m] ?? null, format)),
        ...(format ? { format } : {}),
      };
    });
    shownSeries = series.length;
  }

  let dropped = 0;
  if (block.chart === "pie")
    for (const s of series)
      s.points = s.points.map((p) => {
        if (p.value !== null && p.value < 0) {
          dropped++;
          return { ...p, value: null };
        }
        return p;
      });

  return {
    categories: cats.map(([k, v]) =>
      k === OTHER_KEY
        ? { value: null, label: OTHER_LABEL, other: true as const }
        : { value: v, label: chartLabel(v, catFormat, result.columns[ci]?.kind) },
    ),
    series,
    other: {
      categories: catKeys.has(OTHER_KEY) ? combinedCats : 0,
      series: serKeys.has(OTHER_KEY) ? combinedSers : 0,
    },
    truncated: catTotal > cats.length || totalSeries > shownSeries,
    totalCategories: catTotal,
    totalSeries,
    incomplete: isCut(result),
    dropped,
    nonNumeric,
  };
}
