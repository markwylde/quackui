import type { ChartOptionIssue, ChartOptionObject } from "@quackui/shared";

const modelSeriesPrefix = "model:";
export const primaryChartDatasetId = "model:dataset";

export function chartModelSeriesId(identity: string): string {
  return modelSeriesPrefix + identity;
}

export function isModelChartSeriesId(value: unknown): boolean {
  return typeof value === "string" && value.startsWith(modelSeriesPrefix);
}

export const modelChartSeriesDataKeys = new Set([
  "data",
  "links",
  "edges",
  "nodes",
  "categories",
  "datasetId",
  "datasetIndex",
  "dimensions",
  "encode",
  "name",
  "map",
  "seriesLayoutBy",
  "renderItem",
]);

export function validateComponentOwnership(
  kind: string,
  id: string,
  component: ChartOptionObject,
  path: string,
  managedSeries: boolean,
): ChartOptionIssue | undefined {
  if (kind === "dataset" && (id === primaryChartDatasetId || id === "$primary")) {
    return { path, message: "Change the primary dataset through the Data controls" };
  }
  if (!managedSeries && !(kind.endsWith("Axis") && id === "category-axis")) return undefined;
  if (component.$remove === true) {
    return { path, message: "A model-backed component cannot be removed" };
  }
  for (const key of Object.keys(component)) {
    if ((managedSeries && modelChartSeriesDataKeys.has(key)) || key === "data") {
      return {
        path: `${path}.${key}`,
        message: "Change model-backed data through the Data controls",
      };
    }
  }
  return undefined;
}

export const chartOptionComponentKeys = new Set([
  "angleAxis",
  "aria",
  "axisPointer",
  "brush",
  "calendar",
  "dataset",
  "dataZoom",
  "geo",
  "graphic",
  "grid",
  "legend",
  "matrix",
  "parallel",
  "parallelAxis",
  "polar",
  "radar",
  "radiusAxis",
  "series",
  "singleAxis",
  "thumbnail",
  "timeline",
  "title",
  "toolbox",
  "tooltip",
  "visualMap",
  "xAxis",
  "yAxis",
]);
