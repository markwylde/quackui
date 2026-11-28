import {
  CHART_TEMPLATES,
  type ChartBlock,
  type ChartOptionIssue,
  isLegacyChartType,
} from "@quackui/shared";
import { chartModelSeriesId, primaryChartDatasetId, resolveChartOptions } from "./chart-options";

export function validateChartOptionsForWrite(
  block: ChartBlock,
  labelForField: (field: string) => string | undefined,
): ChartOptionIssue[] {
  const overrides = block.chartConfig?.overrides;
  if (!overrides) return [];
  const configuredSeries = CHART_TEMPLATES[block.chart].series;
  const allowedSeriesTypes = configuredSeries === "barLine" ? ["bar", "line"] : [configuredSeries];
  const type = allowedSeriesTypes[0] ?? configuredSeries;
  const categorical = ["bar", "line", "barLine", "pictorialBar"].includes(configuredSeries);
  const values = isLegacyChartType(block.chart)
    ? block.series
      ? []
      : block.measures.map((field) => ({ id: field, field }))
    : categorical && !block.bindings?.split?.length
      ? (block.bindings?.values ?? [])
      : [];
  const identities = values.length ? values : [{ id: "main", field: "main" }];
  const series = identities.map(({ id, field }) => ({
    id: chartModelSeriesId(id),
    type,
    name: labelForField(field) ?? field,
  }));
  const resolved = resolveChartOptions({
    defaults: {
      series,
      dataset: [{ id: primaryChartDatasetId, source: [] }],
    },
    overrides,
    modelSeriesIds: series.map(({ id }) => id),
    allowedSeriesTypes,
    primaryDatasetId: primaryChartDatasetId,
    modelComponentIds: {
      xAxis: ["category-axis", "value-axis", "x-value-axis"],
      yAxis: [
        "value-axis",
        "category-axis",
        "category-y-axis",
        "y-value-axis",
        "secondary-value-axis",
      ],
      grid: ["plot"],
      geo: ["map"],
      radar: ["dimensions"],
    },
  });
  return resolved.ok ? [] : resolved.issues;
}
