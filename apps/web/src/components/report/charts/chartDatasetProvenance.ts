import { chartModelDatasetIds } from "@quackui/report";
import { isChartOptionObject, type QueryResult } from "@quackui/shared";
import type { ECElementEvent, EChartsCoreOption } from "echarts/core";

const components = (value: unknown) =>
  (Array.isArray(value) ? value : [value]).filter(isChartOptionObject);

export function modelDatasetSeries(option: EChartsCoreOption, seriesId: string): boolean {
  const series = components(option.series).find((entry) => entry.id === seriesId);
  if (!series || series.data !== undefined) return false;
  return (
    typeof series.datasetId === "string" &&
    chartModelDatasetIds(option.dataset).has(series.datasetId)
  );
}

export function modelDatasetRow(
  option: EChartsCoreOption,
  event: Pick<ECElementEvent, "seriesId" | "data">,
  result: QueryResult,
) {
  if (!event.seriesId || !modelDatasetSeries(option, event.seriesId) || !Array.isArray(event.data))
    return;
  const index = event.data[result.columns.length];
  return typeof index === "number" && Number.isSafeInteger(index) && index >= 0
    ? result.rows[index]
    : undefined;
}
