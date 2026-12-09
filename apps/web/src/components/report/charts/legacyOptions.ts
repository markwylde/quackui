import {
  axisValueText,
  type ChartData,
  categoryKey,
  chartModelSeriesId,
  OTHER_KEY,
} from "@quackui/report";
import type { ChartType } from "@quackui/shared";
import type { BarSeriesOption, LineSeriesOption, PieSeriesOption } from "echarts/charts";
import type { GridComponentOption, LegendComponentOption } from "echarts/components";
import type { ComposeOption } from "echarts/core";
import {
  CHART_DARK,
  type ChartSurface,
  type ChartVisualStyle,
  chartPattern,
  chartSlot,
  otherColor,
} from "./chartPalette";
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

/** The same hues in the same order, at 4.5:1 or more on the dark surface. */
const DARK_PALETTE = [
  "#e69f00",
  "#3794ee",
  "#009e73",
  "#d8732b",
  "#56b4e9",
  "#cc79a7",
  "#dfc688",
  "#5e8bb3",
  "#6ee3c8",
  "#cf9b85",
  "#a8cefb",
  "#b97ab0",
];

export const legacyPalette = (surface: ChartSurface) =>
  surface === "dark" ? DARK_PALETTE : PALETTE;

/** What Legacy charts draw with besides series colours. */
const legacyChrome = (surface: ChartSurface) =>
  surface === "dark"
    ? {
        value: CHART_DARK.text,
        category: CHART_DARK.text,
        axis: CHART_DARK.boundary,
        grid: CHART_DARK.grid,
        gap: CHART_DARK.surface,
      }
    : { value: "#78716c", category: "#57534e", axis: "#a8a29e", grid: "#e7e5e4", gap: "#fff" };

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

/**
 * Value-axis label text: from the measures' format when they all share one (Currency stays
 * compact, as `£1.2M`), else compact numbers.
 */
export function axisFormatter(data: ChartData): (value: number) => string {
  const keys = new Set(data.series.map((s) => JSON.stringify(s.format ?? null)));
  const format = keys.size === 1 ? data.series[0]?.format : undefined;
  return format ? (value) => axisValueText(value, format) : formatCompactChartValue;
}

/** Use the legacy 1, 2 or 5 × 10^k grid intervals and always include zero. */
function valueAxis(data: ChartData, surface: ChartSurface, style?: ChartVisualStyle) {
  const chrome = legacyChrome(surface);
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
      color: style?.palette.text ?? chrome.value,
      fontSize: 11,
      formatter: axisFormatter(data),
    },
    splitLine: { lineStyle: { color: chrome.grid } },
  };
}

export function legacyOption(
  type: ChartType,
  data: ChartData,
  interactive: boolean,
  style?: ChartVisualStyle,
  surface: ChartSurface = "light",
): LegacyOption {
  const chrome = legacyChrome(surface);
  const palette = style?.palette.categorical ?? legacyPalette(surface);
  const horizontal = type === "bar";
  const line = type === "line";
  const pie = type === "pie";
  const slices = pie ? pieSlices(data) : [];
  const shared: LegacyOption = {
    color: palette,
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
          // Not `undefined`: ECharts takes that as no centre and draws no slices.
          ...(style && slices.length > 1 ? { center: ["50%", "55%"] } : {}),
          cursor: interactive ? "pointer" : "default",
          label: { show: false },
          emphasis,
          data: slices.map(({ category, value }) => {
            const c = data.categories[category];
            const identity = c ? categoryKey(c) : "null";
            const slot = style ? chartSlot(style.slots, identity) : category;
            return {
              id: identity,
              name: c?.label,
              value,
              itemStyle: {
                color:
                  identity === OTHER_KEY ? otherColor(surface) : palette[slot % PALETTE.length],
                borderColor: style?.palette.background ?? chrome.gap,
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
      color: style?.palette.text ?? chrome.category,
      fontSize: 11,
      rotate: rotate ? 40 : 0,
      ...(!style && !horizontal
        ? { interval: Math.max(0, Math.ceil(data.categories.length / 30) - 1) }
        : {}),
      width: horizontal ? 115 : rotate ? 88 : 74,
      overflow: "truncate" as const,
    },
    axisTick: { show: false },
    axisLine: { lineStyle: { color: style?.palette.boundary ?? chrome.axis } },
  };
  const axis = valueAxis(data, surface, style);
  const otherAt = data.categories.findIndex((c) => c.other);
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
      // "Other" is neutral, never a palette colour that another series could take.
      const color = series.other
        ? otherColor(surface)
        : slot === undefined
          ? undefined
          : style?.palette.categorical[slot % PALETTE.length];
      const item = {
        id: chartModelSeriesId(series.key),
        name: series.label,
        cursor: interactive ? "pointer" : "default",
        emphasis,
        ...(color ? { itemStyle: { color } } : {}),
        // A lone series' "Other" bar is neutral too; on a line it stays the series' point.
        data: series.points.map((point, i) =>
          i === otherAt && !line && data.series.length === 1
            ? { value: point.value, itemStyle: { color: otherColor(surface) } }
            : point.value,
        ),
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
            ...(pattern
              ? { itemStyle: { color, decal: pattern.decal } }
              : color
                ? { itemStyle: { color } }
                : {}),
          };
    }),
  };
}
