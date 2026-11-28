import type { ChartBlock, QueryResult, ResultValue } from "@quackui/shared";
import { isCut } from "./truncation.ts";

export const MAX_CHART_CATEGORIES = 100;
export const MAX_CHART_SERIES = 12;

export type ChartPoint = { value: number | null; text: string };
export type ChartSeries = { key: string; label: string; value: ResultValue; points: ChartPoint[] };

export type ChartData = {
  categories: { value: ResultValue; label: string }[];
  series: ChartSeries[];
  /** Categories or series beyond the display caps were left out. */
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

export const valueLabel = (v: ResultValue): string =>
  v === null ? "(empty)" : typeof v === "boolean" ? (v ? "Yes" : "No") : String(v);

function point(v: ResultValue): ChartPoint {
  const text = v === null ? "" : String(v);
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
  // Only number-kind measures are plotted; the others are named in a note and left out.
  const numeric = (id: string) => result.columns[col(id)]?.kind === "number";
  const plotted = block.measures.filter(numeric);
  const nonNumeric = block.measures
    .filter((id) => !numeric(id))
    .map((id) => result.columns[col(id)]?.label ?? id);

  const catKeys = new Map<string, ResultValue>();
  const serKeys = new Map<string, ResultValue>();
  const cells = new Map<string, ResultValue[]>();
  for (const row of result.rows) {
    const c = row[ci] ?? null;
    const ck = JSON.stringify(c);
    if (!catKeys.has(ck)) catKeys.set(ck, c);
    const s = si >= 0 ? (row[si] ?? null) : null;
    const sk = JSON.stringify(s);
    if (si >= 0 && !serKeys.has(sk)) serKeys.set(sk, s);
    cells.set(
      `${ck}|${sk}`,
      plotted.map((id) => row[col(id)] ?? null),
    );
  }
  const allCats = [...catKeys];
  const cats = allCats.slice(0, MAX_CHART_CATEGORIES);

  let series: ChartSeries[];
  let totalSeries: number;
  if (si >= 0 && plotted.length > 0) {
    const all = [...serKeys];
    totalSeries = all.length;
    series = all.slice(0, MAX_CHART_SERIES).map(([sk, sv]) => ({
      key: sk,
      label: valueLabel(sv),
      value: sv,
      points: cats.map(([ck]) => point(cells.get(`${ck}|${sk}`)?.[0] ?? null)),
    }));
  } else {
    totalSeries = plotted.length;
    series = plotted.slice(0, MAX_CHART_SERIES).map((id, m) => ({
      key: id,
      label: result.columns[col(id)]?.label ?? id,
      value: null,
      points: cats.map(([ck]) => point(cells.get(`${ck}|null`)?.[m] ?? null)),
    }));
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
    categories: cats.map(([, v]) => ({ value: v, label: valueLabel(v) })),
    series,
    truncated: allCats.length > cats.length || totalSeries > series.length,
    totalCategories: allCats.length,
    totalSeries,
    incomplete: isCut(result),
    dropped,
    nonNumeric,
  };
}
