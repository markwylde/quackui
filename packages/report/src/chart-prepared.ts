import type { ChartBlock, ChartRoleId, QueryResult, ResultValue } from "@quackui/shared";
import { valueLabel } from "./chart.ts";
import { chartRoleFields } from "./chart-roles.ts";
import { isCut } from "./truncation.ts";

const LIMIT = 2_000;
const candlestickRoles = ["open", "close", "low", "high"] as const;
const boxplotRoles = ["minimum", "q1", "median", "q3", "maximum"] as const;

export function asChartNumber(value: ResultValue | undefined): number | null {
  if (typeof value !== "number" && !(typeof value === "string" && value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function chartColumn(block: ChartBlock, result: QueryResult, role: ChartRoleId) {
  const field = chartRoleFields(block, role)[0];
  return result.columns.findIndex((column) => column.id === field);
}

/** The semantic model uses calendar dates; give time axes an unambiguous UTC timestamp. */
export function chartDateUtc(value: ResultValue | undefined): number | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time : null;
}

export function shapePreparedStatistics(block: ChartBlock, result: QueryResult) {
  const out = {
    marks: [] as { key: ResultValue; label: string; values: number[]; row: number }[],
    ambiguous: 0,
    invalid: 0,
    incomplete: isCut(result) || result.rows.length > LIMIT,
  };
  if (out.incomplete) return out;
  const category = chartColumn(block, result, "category");
  const observation = chartColumn(block, result, "observation");
  const isCandle = block.chart === "candlestick";
  const stats = (isCandle ? candlestickRoles : boxplotRoles).map((role) =>
    chartColumn(block, result, role),
  );
  const byKey = new Map<ResultValue, number[]>();
  for (const [rowIndex, row] of result.rows.entries()) {
    const value = row[category];
    if (value === undefined || value === null) {
      out.invalid++;
      continue;
    }
    const rows = byKey.get(value) ?? [];
    rows.push(rowIndex);
    byKey.set(value, rows);
  }
  for (const [key, indexes] of byKey) {
    if (indexes.length !== 1) {
      out.ambiguous++;
      continue;
    }
    const index = indexes[0];
    const row = index === undefined ? undefined : result.rows[index];
    const values = stats.map((column) => asChartNumber(row?.[column]));
    const [a, b, c, d, e] = values;
    const ordered =
      a != null &&
      b != null &&
      c != null &&
      d != null &&
      (isCandle
        ? c <= Math.min(a, b) && d >= Math.max(a, b)
        : e != null && a <= b && b <= c && c <= d && d <= e);
    if (index === undefined || row?.[observation] == null || !ordered) {
      out.invalid++;
      continue;
    }
    out.marks.push({ key, label: valueLabel(key), values: values as number[], row: index });
  }
  if (result.columns[category]?.kind === "date") {
    out.marks.sort((a, b) => String(a.key).localeCompare(String(b.key)));
  }
  return out;
}
