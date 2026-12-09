/**
 * Folded results (charts-cut-off-data): rows whose value of a folded field stands for "Other".
 * Every reader of `QueryResult.folds` goes through these helpers; the folded column is empty on
 * those rows, so an empty value alone never means "Other".
 */
import {
  CHART_TEMPLATES,
  type DataBlock,
  type Fold,
  type QueryResult,
  type ResultFold,
  type ResultValue,
} from "@quackui/shared";
import { chartRoleFields } from "./chart-roles.ts";

export const OTHER_LABEL = "Other";
/**
 * The key of an "Other" category or series. JSON text of a value never starts with `~`, so no
 * value's key can equal it; it is also safe as a chart option id.
 */
export const OTHER_KEY = "~other";
/** Categories a chart draws at most; its Max categories can't be more. */
export const MAX_CHART_CATEGORIES = 100;
/** Series a chart draws at most before the rest become "Other". */
export const MAX_CHART_SERIES = 12;

type Folded = Pick<QueryResult, "folds">;

/** "Other" rows for a field: row index → how many values it combines. */
export function otherRows(result: Folded, field: string | null | undefined): Map<number, number> {
  const out = new Map<number, number>();
  if (!field) return out;
  for (const fold of result.folds ?? [])
    if (fold.field === field) for (const { row, values } of fold.rows) out.set(row, values);
  return out;
}

/**
 * A result's "Other" rows, indexed once: per-row and per-cell checks are then lookups. Use it
 * wherever rows are walked; `isOther` and `isOtherRow` scan the folds on every call.
 */
export type FoldIndex = {
  /** Whether a row's value of a field stands for "Other". */
  is: (row: number, field: string | null | undefined) => boolean;
  /** Whether a row is "Other" for any folded field. */
  row: (row: number) => boolean;
  /** How many values a row's "Other" of a field combines; undefined when it isn't "Other". */
  count: (row: number, field: string | null | undefined) => number | undefined;
  /** A key for a row's value of a field, telling "Other" apart from every real value. */
  key: (row: number, field: string | null | undefined, value: unknown) => string;
  /** Whether anything was combined into "Other". */
  any: boolean;
};

export function foldIndex(result: Folded): FoldIndex {
  const byField = new Map<string, Map<number, number>>();
  const rows = new Set<number>();
  for (const fold of result.folds ?? []) {
    const at = byField.get(fold.field) ?? new Map<number, number>();
    for (const { row, values } of fold.rows) {
      at.set(row, values);
      rows.add(row);
    }
    byField.set(fold.field, at);
  }
  const count = (row: number, field: string | null | undefined) =>
    field ? byField.get(field)?.get(row) : undefined;
  const is = (row: number, field: string | null | undefined) => count(row, field) !== undefined;
  return {
    is,
    row: (row) => rows.has(row),
    count,
    key: (row, field, value) => (is(row, field) ? OTHER_KEY : JSON.stringify(value ?? null)),
    any: rows.size > 0,
  };
}

/**
 * A result's rows with "Other" written in each folded cell, for readers that show rows as text
 * (deliveries, exports). Rows without "Other" are returned as they are.
 */
export function labelOther(
  result: Pick<QueryResult, "folds" | "columns" | "rows">,
): ResultValue[][] {
  const other = foldIndex(result);
  if (!other.any) return result.rows;
  const ids = result.columns.map((c) => c.id);
  return result.rows.map((row, r) =>
    other.row(r) ? row.map((v, i) => (other.is(r, ids[i]) ? OTHER_LABEL : v)) : row,
  );
}

/** Whether a row's value of a field stands for "Other". */
export const isOther = (result: Folded, row: number, field: string | null | undefined): boolean =>
  !!field && !!result.folds?.some((f) => f.field === field && f.rows.some((r) => r.row === row));

/** Whether a row is "Other" for any folded field. */
export const isOtherRow = (result: Folded, row: number): boolean =>
  !!result.folds?.some((f) => f.rows.some((r) => r.row === row));

/** Whether the result combined anything into "Other". */
export const hasOther = (result: Folded): boolean => !!result.folds?.some((f) => f.rows.length > 0);

/**
 * The folds of a result whose rows were picked or reordered: `from[i]` is the old index of new
 * row i. Undefined stays undefined, so unfolded results keep their shape.
 */
export function remapFolds(
  folds: ResultFold[] | undefined,
  from: readonly number[],
): ResultFold[] | undefined {
  if (!folds) return undefined;
  const at = new Map(from.map((old, i) => [old, i]));
  return folds.map((f) => ({
    field: f.field,
    rows: f.rows.flatMap(({ row, values }) => {
      const i = at.get(row);
      return i === undefined ? [] : [{ row: i, values }];
    }),
  }));
}

/** A key for a row's value of a field, telling "Other" apart from every real value (one row). */
export const foldedKey = (
  result: Folded,
  rowIndex: number,
  field: string | null | undefined,
  value: unknown,
): string => (isOther(result, rowIndex, field) ? OTHER_KEY : JSON.stringify(value ?? null));

/** A category chart: Max rows means Max categories, and the rest is "Other". */
export const isCategoryChart = (block: DataBlock): block is Extract<DataBlock, { type: "chart" }> =>
  block.type === "chart" && CHART_TEMPLATES[block.chart].maxRows;

/** A chart's category and series (or split) fields, whatever its template. */
export function chartAxes(block: Extract<DataBlock, { type: "chart" }>): {
  category: string | null;
  series: string | null;
} {
  return {
    category: chartRoleFields(block, "category")[0] ?? null,
    series: chartRoleFields(block, "split")[0] ?? null,
  };
}

/**
 * The folds a chart's query asks for; none for charts without a single category. Max categories
 * applies only without a series: with one the category folds at 100 (design D4).
 */
export function chartFolds(block: DataBlock, sectionField?: string): Fold[] {
  if (!isCategoryChart(block)) return [];
  const { category, series } = chartAxes(block);
  const folds: Fold[] = [];
  if (category && category !== sectionField)
    folds.push({
      field: category,
      count: series
        ? MAX_CHART_CATEGORIES
        : Math.min(block.limit ?? MAX_CHART_CATEGORIES, MAX_CHART_CATEGORIES),
    });
  if (series && series !== sectionField && series !== category)
    folds.push({ field: series, count: MAX_CHART_SERIES });
  return folds;
}
