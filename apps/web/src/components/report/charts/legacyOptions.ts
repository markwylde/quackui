import { type ChartData, chartModelSeriesId } from "@quackui/report";
import type { ChartType } from "@quackui/shared";
import type { BarSeriesOption, LineSeriesOption, PieSeriesOption } from "echarts/charts";
import type { GridComponentOption, LegendComponentOption } from "echarts/components";
import type { ComposeOption } from "echarts/core";
import { type ChartVisualStyle, chartPattern, chartSlot } from "./chartPalette";
import { formatCompactChartValue } from "./chartRuntime";

export const PALETTE = [
  "#e69f00",
  "#0072b2",
  "#009e73",
  "#d55e00",
  "#56b4e9",
  "#cc79a7",
  "#8a6100",
  "#004d7a",
  "#00664a",
  "#8f3e00",
  "#2b7fb0",
  "#8e4f7a",
];

export type Mark = { category: number; series: number };

type LegacyOption = ComposeOption<
  BarSeriesOption | LineSeriesOption | PieSeriesOption | GridComponentOption | LegendComponentOption
>;

export function pieSlices(data: ChartData) {
  return (data.series[0]?.points ?? []).flatMap((point, category) =>
    point.value !== null && point.value > 0 ? [{ category, value: point.value }] : [],
  );
}

export function chartMark(
  type: ChartType,
  data: ChartData,
  series: number | undefined,
  index: number | undefined,
): Mark | undefined {
  if (series === undefined || index === undefined) return;
  const category = type === "pie" ? pieSlices(data)[index]?.category : index;
  if (category === undefined || !data.categories[category]) return;
  const point = data.series[series]?.points[category];
  if (point?.value !== null && point?.value !== undefined) return { category, series };
}

/** Use the legacy 1, 2 or 5 × 10^k grid intervals and always include zero. */
function valueAxis(data: ChartData, style?: ChartVisualStyle) {
  const values = data.series.flatMap((series) => series.points.map((point) => point.value ?? 0));
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const span = max - min;
  const magnitude = 10 ** Math.floor(Math.log10(span / 5));
  const interval =
    ([1, 2, 5, 10].find((factor) => factor * magnitude >= span / 5) ?? 10) * magnitude;
  const low = Math.floor(min / interval) * interval;
  const high = Math.ceil(max / interval) * interval;
  return {
    id: "value-axis",
    type: "value" as const,
    ...(span === 0
      ? { min: 0, max: 1, interval: 1 }
      : Number.isFinite(interval) && interval > 0 && Number.isFinite(low) && Number.isFinite(high)
        ? { min: Number(low.toPrecision(12)), max: Number(high.toPrecision(12)), interval }
        : {}),
    axisLabel: {
      color: style?.palette.text ?? "#78716c",
      fontSize: 11,
      formatter: formatCompactChartValue,
    },
    splitLine: { lineStyle: { color: "#e7e5e4" } },
  };
}

export function legacyOption(
  type: ChartType,
  data: ChartData,
  interactive: boolean,
  style?: ChartVisualStyle,
): LegacyOption {
  const horizontal = type === "bar";
  const line = type === "line";
  const pie = type === "pie";
  const slices = pie ? pieSlices(data) : [];
  const shared: LegacyOption = {
    color: style?.palette.categorical ?? PALETTE,
    ...(style
      ? { backgroundColor: style.palette.background, textStyle: { color: style.palette.text } }
      : {}),
    animation: false,
    ...(style && (pie ? slices.length > 1 : data.series.length > 1)
      ? {
          legend: {
            id: "legend",
            type: "scroll",
            top: 0,
            textStyle: { color: style.palette.text },
          },
        }
      : {}),
  };
  const emphasis = { disabled: true };
  if (pie) {
    return {
      ...shared,
      series: [
        {
          id: chartModelSeriesId(data.series[0]?.key ?? "main"),
          type: "pie",
          radius: style && slices.length > 1 ? "72%" : "86%",
          center: style && slices.length > 1 ? ["50%", "55%"] : undefined,
          cursor: interactive ? "pointer" : "default",
          label: { show: false },
          emphasis,
          data: slices.map(({ category, value }) => {
            const identity = JSON.stringify(data.categories[category]?.value);
            const slot = style ? chartSlot(style.slots, identity) : category;
            return {
              id: identity,
              name: data.categories[category]?.label,
              value,
              itemStyle: {
                color: (style?.palette.categorical ?? PALETTE)[slot % PALETTE.length],
                borderColor: style?.palette.background ?? "#fff",
                borderWidth: 1.5,
                ...(style ? { decal: chartPattern(slot).decal } : {}),
              },
            };
          }),
        },
      ],
    };
  }
  const rotate = !horizontal && data.categories.length > 8;
  const categoryAxis = {
    id: "category-axis",
    type: "category" as const,
    data: data.categories.map(({ label }) => label),
    inverse: horizontal,
    boundaryGap: !line || data.categories.length < 2,
    axisLabel: {
      color: style?.palette.text ?? "#57534e",
      fontSize: 11,
      rotate: rotate ? 40 : 0,
      ...(!style && !horizontal
        ? { interval: Math.max(0, Math.ceil(data.categories.length / 30) - 1) }
        : {}),
      width: horizontal ? 115 : rotate ? 88 : 74,
      overflow: "truncate" as const,
    },
    axisTick: { show: false },
    axisLine: { lineStyle: { color: style?.palette.boundary ?? "#a8a29e" } },
  };
  const axis = valueAxis(data, style);
  return {
    ...shared,
    grid: {
      id: "plot",
      top: style && data.series.length > 1 ? 30 : 12,
      right: 16,
      bottom: rotate ? 66 : 30,
      left: horizontal ? 124 : 52,
    },
    xAxis: horizontal ? axis : categoryAxis,
    yAxis: horizontal ? categoryAxis : axis,
    series: data.series.map((series) => {
      const slot = style ? chartSlot(style.slots, series.key) : undefined;
      const pattern = slot === undefined ? undefined : chartPattern(slot);
      const color =
        slot === undefined ? undefined : style?.palette.categorical[slot % PALETTE.length];
      const item = {
        id: chartModelSeriesId(series.key),
        name: series.label,
        cursor: interactive ? "pointer" : "default",
        emphasis,
        ...(color ? { itemStyle: { color } } : {}),
        data: series.points.map((point) => point.value),
      };
      return line
        ? {
            ...item,
            type: "line",
            showSymbol: true,
            symbol: pattern?.symbol ?? "circle",
            symbolSize: 6,
            lineStyle: { width: 2, type: pattern?.dash, color },
          }
        : {
            ...item,
            type: "bar",
            barMinHeight: 0.5,
            ...(pattern ? { itemStyle: { color, decal: pattern.decal } } : {}),
          };
    }),
  };
}
