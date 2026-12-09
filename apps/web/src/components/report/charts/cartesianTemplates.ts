import {
  asChartNumber,
  type ChartOptionObject,
  categoryKey,
  chartColumn,
  chartData,
  chartDateUtc,
  chartModelSeriesId,
  chartRoleFields,
  chartRoleSlots,
  foldedKey,
  OTHER_KEY,
  otherNotes,
  valueLabel,
} from "@quackui/report";
import type { ChartBlock, ChartJson, QueryResult, ResultValue } from "@quackui/shared";
import { type ChartSurface, otherColor } from "./chartPalette";
import type { TemplatePlot } from "./templateOptions";

const LIMIT = 2_000;

function resultKey(value: ResultValue | undefined) {
  return JSON.stringify(value ?? null);
}

function axes(id: string, data?: string[]): ChartOptionObject {
  return { id, type: data ? "category" : "value", ...(data ? { data } : {}) };
}

function pointIds(block: ChartBlock, result: QueryResult) {
  const x = chartColumn(block, result, "x");
  const y = chartColumn(block, result, "y");
  const size = chartColumn(block, result, "size");
  const split = chartColumn(block, result, "split");
  return { x, y, size, split };
}

export function categoricalTemplate(
  block: ChartBlock,
  result: QueryResult,
  surface: ChartSurface = "light",
): TemplatePlot {
  const neutral = otherColor(surface);
  const radial = block.chart === "doughnut" || block.chart === "funnel";
  const horizontal = block.chart === "stackedBar";
  const stack =
    block.chart === "stackedBar" ||
    block.chart === "stackedColumn" ||
    block.chart === "stackedArea";
  const area = block.chart === "area" || block.chart === "stackedArea";
  const mixed = block.chart === "mixed";
  const type =
    block.chart === "pictorialBar"
      ? "pictorialBar"
      : area
        ? "line"
        : block.chart === "funnel"
          ? "funnel"
          : radial
            ? "pie"
            : "bar";
  const categoryField = chartRoleFields(block, "category")[0];
  const splitField = chartRoleFields(block, "split")[0];
  const measures = chartRoleFields(block, "values");
  const shaped = chartData(
    {
      ...block,
      chart: radial ? "pie" : "column",
      category: categoryField ?? null,
      series: splitField ?? null,
      measures,
    },
    result,
  );
  const warnings = [
    ...(shaped.totalCategories > shaped.categories.length
      ? [`Showing ${shaped.categories.length} of ${shaped.totalCategories} categories.`]
      : []),
    ...(shaped.totalSeries > shaped.series.length
      ? [`Showing ${shaped.series.length} of ${shaped.totalSeries} series.`]
      : []),
    ...otherNotes(shaped.other),
    ...(shaped.dropped ? [`${shaped.dropped} negative values omitted.`] : []),
    ...(shaped.nonNumeric.length ? [`${shaped.nonNumeric.join(", ")} could not be plotted.`] : []),
  ];
  const categoryColumn = chartColumn(block, result, "category");
  const splitColumn = chartColumn(block, result, "split");
  const rowFor = new Map(
    result.rows.map((row, index) => [
      `${foldedKey(result, index, categoryField, row[categoryColumn])}|${foldedKey(result, index, splitField, splitColumn < 0 ? null : row[splitColumn])}`,
      index,
    ]),
  );
  const rows = new Set<number>();
  const slots = new Map(chartRoleSlots(block, "values").map(({ id, field }) => [field, id]));
  const seriesId = (key: string) => chartModelSeriesId(splitField ? key : (slots.get(key) ?? key));
  const indexes = shaped.categories.map((_, index) => index);
  if (result.columns[categoryColumn]?.kind === "date") {
    // Dates in order, then the empty date, then "Other": a total order, so the sort is stable.
    const rank = (index: number) => {
      const category = shaped.categories[index];
      if (category?.other) return [2, 0];
      const time = chartDateUtc(category?.value);
      return time === null || time === undefined ? [1, 0] : [0, time];
    };
    indexes.sort((a, b) => {
      const [ga = 0, ta = 0] = rank(a);
      const [gb = 0, tb = 0] = rank(b);
      return ga - gb || ta - tb;
    });
  }
  const categories = indexes.flatMap((index) => {
    const category = shaped.categories[index];
    return category ? [category] : [];
  });
  const markRows: Record<string, (number | undefined)[]> = {};
  if (radial) {
    const id = seriesId(shaped.series[0]?.key ?? "main");
    const retainedRows: (number | undefined)[] = [];
    const data = categories.flatMap((category, point) => {
      const index = indexes[point];
      const value = index === undefined ? null : shaped.series[0]?.points[index]?.value;
      if (value == null || (type === "pie" && value === 0)) return [];
      const row = rowFor.get(`${categoryKey(category)}|null`);
      if (row !== undefined) rows.add(row);
      retainedRows.push(row);
      return [
        {
          id: category.other ? OTHER_KEY : resultKey(category.value),
          name: category.label,
          value,
          ...(category.other ? { itemStyle: { color: neutral } } : {}),
        },
      ];
    });
    markRows[id] = retainedRows;
    return {
      defaults: data.length
        ? {
            legend: { id: "legend", bottom: 4, type: "scroll" },
            series: [{ id, type, ...(type === "pie" ? { radius: ["36%", "76%"] } : {}), data }],
          }
        : undefined,
      seriesTypes: [type],
      drillField: categoryField,
      rows: [...rows],
      markRows,
      warnings,
    };
  }

  const data = categories.map(({ label }) => label);
  const category = axes("category-axis", data);
  const value = axes("value-axis");
  const lone = shaped.series.length === 1 && !shaped.series[0]?.other;
  const series = shaped.series.map((series, index) => {
    const id = seriesId(series.key);
    markRows[id] = categories.map((category) => {
      const row = rowFor.get(`${categoryKey(category)}|${splitField ? series.key : "null"}`);
      if (row !== undefined) rows.add(row);
      return row;
    });
    const seriesType = mixed && index > 0 ? "line" : type;
    return {
      id,
      type: seriesType,
      name: series.label,
      ...(stack ? { stack: "model" } : {}),
      ...(area ? { areaStyle: {} } : {}),
      ...(mixed && index > 0 ? { yAxisIndex: 1 } : {}),
      ...(type === "pictorialBar" ? { symbol: "roundRect" } : {}),
      ...(series.other ? { itemStyle: { color: neutral } } : {}),
      // A lone series' "Other" category is neutral, never the series colour.
      data: indexes.map((index): ChartJson => {
        const value = series.points[index]?.value ?? null;
        return lone && shaped.categories[index]?.other && value !== null
          ? { value, itemStyle: { color: neutral } }
          : value;
      }),
    };
  });
  return {
    defaults: data.length
      ? {
          grid: {
            id: "plot",
            top: 40,
            bottom: 36,
            left: horizontal ? 110 : 50,
            right: mixed ? 50 : 20,
          },
          xAxis: horizontal ? value : category,
          yAxis: horizontal
            ? { ...category, inverse: true }
            : mixed
              ? [value, { ...value, id: "value-axis-secondary", position: "right" }]
              : value,
          ...(series.length > 1 ? { legend: { id: "legend", top: 3, type: "scroll" } } : {}),
          series,
        }
      : undefined,
    seriesTypes: mixed ? ["bar", "line"] : [type],
    rows: [...rows],
    markRows,
    warnings,
    drillField: categoryField,
  };
}

export function pointTemplate(block: ChartBlock, result: QueryResult): TemplatePlot {
  const indices = pointIds(block, result);
  const type = block.chart === "effectScatter" ? "effectScatter" : "scatter";
  const groups = new Map<string, { label: string; points: ChartJson[]; rows: number[] }>();
  const rows: number[] = [];
  let invalid = 0;
  const markRows: Record<string, number[]> = {};
  for (const [index, row] of result.rows.slice(0, LIMIT).entries()) {
    const x = asChartNumber(row[indices.x]);
    const y = asChartNumber(row[indices.y]);
    const size = indices.size >= 0 ? asChartNumber(row[indices.size]) : undefined;
    if (x === null || y === null || size === null || (size !== undefined && size < 0)) {
      invalid++;
      continue;
    }
    const split = row[indices.split] ?? null;
    const key = chartModelSeriesId(indices.split < 0 ? "main" : resultKey(split));
    const group = groups.get(key) ?? {
      label: indices.split < 0 ? "Points" : valueLabel(split),
      points: [],
      rows: [],
    };
    group.points.push(
      size === undefined
        ? [x, y]
        : { value: [x, y, size], symbolSize: Math.min(36, 4 + Math.sqrt(size)) },
    );
    group.rows.push(index);
    rows.push(index);
    groups.set(key, group);
  }
  const series = Array.from(groups, ([id, group]) => {
    markRows[id] = group.rows;
    return { id, type, name: group.label, data: group.points };
  });
  return {
    defaults: series.length
      ? {
          xAxis: axes("x-value-axis"),
          yAxis: axes("y-value-axis"),
          grid: { id: "plot", left: 50, right: 25, bottom: 35, top: 36 },
          ...(groups.size > 1 ? { legend: { id: "legend", top: 3, type: "scroll" } } : {}),
          series,
        }
      : undefined,
    seriesTypes: [type],
    rows,
    markRows,
    warnings: [
      ...(invalid ? [`${invalid} points had missing or invalid coordinates or size.`] : []),
      ...(result.rows.length > LIMIT ? [`Showing points from the first ${LIMIT} rows.`] : []),
    ],
    drillField: chartRoleFields(block, "pointId")[0],
  };
}

export function heatmapTemplate(block: ChartBlock, result: QueryResult): TemplatePlot {
  const calendar = block.chart === "calendarHeatmap";
  const x = chartColumn(block, result, calendar ? "date" : "x");
  const y = chartColumn(block, result, "y");
  const value = chartColumn(block, result, "values");
  const axesX = new Map<ResultValue, number>();
  const axesY = new Map<ResultValue, number>();
  const rows: number[] = [];
  const data: ChartJson[] = [];
  const marks: number[] = [];
  const readings: number[] = [];
  const dates: string[] = [];
  let invalid = 0;
  for (const [index, row] of result.rows.slice(0, LIMIT).entries()) {
    const reading = asChartNumber(row[value]);
    const a = row[x];
    const b = row[y];
    if (
      a == null ||
      (!calendar && b == null) ||
      (calendar && (typeof a !== "string" || chartDateUtc(a) === null))
    ) {
      invalid++;
      continue;
    }
    rows.push(index);
    if (calendar) {
      dates.push(String(a));
      if (reading !== null) data.push([a, reading]);
    } else if (b != null) {
      if (!axesX.has(a)) axesX.set(a, axesX.size);
      if (!axesY.has(b)) axesY.set(b, axesY.size);
      if (reading !== null) data.push([axesX.get(a) ?? 0, axesY.get(b) ?? 0, reading]);
    }
    if (reading !== null) {
      readings.push(reading);
      marks.push(index);
    }
  }
  if (calendar) dates.sort();
  const low = dates[0];
  const high = dates.at(-1);
  const span = low && high ? (Date.parse(high) - Date.parse(low)) / 86_400_000 : 0;
  const id = chartModelSeriesId("main");
  return {
    defaults:
      data.length && span < 3_660
        ? ({
            ...(calendar
              ? {
                  calendar: {
                    id: "dates",
                    range: low && high ? [low, high] : undefined,
                    left: 50,
                    right: 20,
                    top: 32,
                    cellSize: ["auto", 14],
                  },
                }
              : {
                  grid: { id: "plot", left: 68, top: 12, bottom: 60, right: 15 },
                  xAxis: axes("category-axis", [...axesX.keys()].map(valueLabel)),
                  yAxis: axes("category-y-axis", [...axesY.keys()].map(valueLabel)),
                }),
            visualMap: {
              id: "intensity",
              min: Math.min(...readings),
              max: Math.max(...readings),
              orient: "horizontal",
              left: "center",
              bottom: 2,
            },
            series: [
              {
                id,
                type: "heatmap",
                coordinateSystem: calendar ? "calendar" : "cartesian2d",
                data,
              },
            ],
          } as ChartOptionObject)
        : undefined,
    seriesTypes: ["heatmap"],
    rows,
    markRows: { [id]: marks },
    warnings: [
      ...(invalid ? [`${invalid} cells have missing or invalid coordinates.`] : []),
      ...(span >= 3_660 ? ["The calendar date range exceeds 3,660 days."] : []),
      ...(result.rows.length > LIMIT ? [`Showing cells from the first ${LIMIT} rows.`] : []),
    ],
    drillField: chartRoleFields(block, calendar ? "date" : "x")[0],
  };
}
