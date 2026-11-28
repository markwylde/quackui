import { type ChartOptionObject, chartOptionLimits, type QueryResult } from "@quackui/shared";
import { primaryChartDatasetId } from "./chart-option-ownership";

export function chartPrimaryDataset(result: Pick<QueryResult, "columns" | "rows">): {
  dataset: ChartOptionObject;
  provenanceDimension: string;
} {
  const fields = new Set(result.columns.map(({ id }) => id));
  let provenanceDimension = "__quackui_row";
  while (fields.has(provenanceDimension)) provenanceDimension += "_";
  const dimensions = [...result.columns.map(({ id }) => id), provenanceDimension];
  return {
    dataset: {
      id: primaryChartDatasetId,
      dimensions,
      sourceHeader: false,
      source: result.rows
        .slice(0, chartOptionLimits.marks)
        .map((row, index) => [...result.columns.map((_, column) => row[column] ?? null), index]),
    },
    provenanceDimension,
  };
}
