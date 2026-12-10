import {
  type ChartOptionObject,
  chartDrillFields,
  chartModelSeriesId,
  chartRoleFields,
  type ResolvedChartMap,
  shapeGeographicLines,
  shapeMapRegions,
  shapePreparedStatistics,
} from "@quackui/report";
import type { ChartBlock, QueryResult } from "@quackui/shared";
import { categoricalTemplate, heatmapTemplate, pointTemplate } from "./cartesianTemplates";
import type { ChartSurface } from "./chartPalette";
import {
  gaugeTemplate,
  hierarchyTemplate,
  multivariateTemplate,
  rangeTemplate,
  relationshipTemplate,
  riverTemplate,
} from "./specialTemplates";

export type TemplatePlot = {
  defaults?: ChartOptionObject;
  seriesTypes: string[];
  rows: number[];
  markRows?: Record<string, (number | undefined)[]>;
  dataViewRows?: QueryResult["rows"];
  error?: string;
  nativeNavigation?: boolean;
  warnings: string[];
  drillField?: string;
  drillFields?: string[];
};

export function templatePlot(
  block: ChartBlock,
  result: QueryResult,
  map?: ResolvedChartMap,
  /** The surface drawn on, for the "Other" neutral. */
  surface: ChartSurface = "light",
): TemplatePlot {
  const plot = buildTemplatePlot(block, result, map, surface);
  return { ...plot, drillFields: chartDrillFields(block) };
}

function buildTemplatePlot(
  block: ChartBlock,
  result: QueryResult,
  map?: ResolvedChartMap,
  surface: ChartSurface = "light",
): TemplatePlot {
  const id = chartModelSeriesId("main");
  const chart = block.chart;
  if (chart === "candlestick" || chart === "boxplot") {
    const shape = shapePreparedStatistics(block, result);
    const warnings = [
      ...(shape.incomplete
        ? ["This chart needs the complete result. Available rows are shown below."]
        : []),
      ...(shape.ambiguous
        ? [`${shape.ambiguous} categories have multiple observations and were omitted.`]
        : []),
      ...(shape.invalid
        ? [`${shape.invalid} observations have missing or inconsistent statistics.`]
        : []),
    ];
    return {
      seriesTypes: [chart],
      defaults:
        shape.incomplete || !shape.marks.length
          ? undefined
          : {
              grid: { id: "plot", left: 52, top: 16, right: 16, bottom: 40 },
              xAxis: {
                id: "category-axis",
                type: "category",
                data: shape.marks.map((mark) => mark.label),
              },
              yAxis: { id: "value-axis", type: "value", scale: true },
              series: [{ id, type: chart, data: shape.marks.map((mark) => mark.values) }],
            },
      drillField: chartRoleFields(block, "category")[0],
      rows: shape.marks.map((mark) => mark.row),
      warnings,
    };
  }
  if (chart === "map" && map) {
    const shape = shapeMapRegions(block, result, map);
    const data = shape.marks.map((mark) => ({ name: mark.name, value: mark.value.value }));
    const values = data.map((mark) => mark.value);
    return {
      defaults: {
        visualMap: {
          id: "intensity",
          min: Math.min(...values, 0),
          max: Math.max(...values, 1),
          calculable: false,
          orient: "horizontal",
          left: "center",
          bottom: 4,
        },
        series: [{ id, type: "map", map: map.id, data, selectedMode: false }],
      },
      seriesTypes: ["map"],
      drillField: chartRoleFields(block, "region")[0],
      rows: shape.marks.map((mark) => mark.row),
      warnings: geoWarnings(shape),
    };
  }
  if (chart === "geoLines" && map) {
    const shape = shapeGeographicLines(block, result);
    return {
      defaults: {
        geo: { id: "map", map: map.id, silent: true },
        series: [
          {
            id,
            type: "lines",
            coordinateSystem: "geo",
            data: shape.marks.map((mark) => ({
              coords: mark.coords,
              value: mark.weight?.value ?? null,
            })),
          },
        ],
      },
      seriesTypes: ["lines"],
      rows: shape.marks.map((mark) => mark.row),
      warnings: geoWarnings(shape),
    };
  }
  switch (chart) {
    case "area":
    case "stackedBar":
    case "stackedColumn":
    case "stackedArea":
    case "pictorialBar":
    case "mixed":
    case "doughnut":
    case "funnel":
      return categoricalTemplate(block, result, surface);
    case "scatter":
    case "effectScatter":
    case "bubble":
      return pointTemplate(block, result);
    case "heatmap":
    case "calendarHeatmap":
      return heatmapTemplate(block, result);
    case "gauge":
      return gaugeTemplate(block, result);
    case "radar":
    case "parallel":
      return multivariateTemplate(block, result);
    case "themeRiver":
      return riverTemplate(block, result);
    case "rangeBar":
      return rangeTemplate(block, result, surface);
    case "tree":
    case "treemap":
    case "sunburst":
      return hierarchyTemplate(block, result);
    case "graph":
    case "sankey":
    case "chord":
      return relationshipTemplate(block, result);
    default:
      return { seriesTypes: [], rows: [], warnings: ["No chart marks are available."] };
  }
}

function geoWarnings(shape: {
  invalid: number;
  unmatched: number;
  duplicates: number;
  inputOmitted: number;
  itemsOmitted: number;
}): string[] {
  return [
    ...(shape.invalid ? [`${shape.invalid} map rows have invalid values or coordinates.`] : []),
    ...(shape.unmatched ? [`${shape.unmatched} region keys did not match the selected map.`] : []),
    ...(shape.duplicates
      ? [`${shape.duplicates} regions have duplicate result keys and were omitted.`]
      : []),
    ...(shape.inputOmitted || shape.itemsOmitted ? ["The map reached its display limit."] : []),
  ];
}
