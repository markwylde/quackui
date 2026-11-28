import { type ChartJson, type ChartOptionObject, isChartOptionObject } from "@quackui/shared";
import type { ChartViewport } from "./chart-option-media";

function pixels(value: ChartJson | undefined, basis: number): number | undefined {
  if (typeof value === "number") return value;
  if (typeof value !== "string") return undefined;
  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(px|%)?$/.exec(value.trim());
  if (!match) return undefined;
  return Number(match[1]) * (match[2] === "%" ? basis / 100 : 1);
}

function components(value: ChartJson | undefined): ChartOptionObject[] {
  if (Array.isArray(value)) return value.filter(isChartOptionObject);
  return isChartOptionObject(value) ? [value] : [];
}

function linkedComponent(
  options: ChartOptionObject,
  subject: ChartOptionObject,
  name: string,
): ChartOptionObject | undefined {
  const candidates = components(options[name]);
  const id = subject[`${name}Id`];
  const index = subject[`${name}Index`];
  if (typeof id === "string") return candidates.find((value) => value.id === id);
  return candidates[typeof index === "number" ? index : 0];
}

function includesZero(axis: ChartOptionObject | undefined): boolean {
  return (
    !!axis &&
    (axis.type === "value" || axis.type === undefined) &&
    (typeof axis.min === "number"
      ? axis.min <= 0
      : axis.min === undefined && axis.scale !== true) &&
    (typeof axis.max === "number" ? axis.max >= 0 : axis.max === undefined && axis.scale !== true)
  );
}

function boundedGridLength(
  grid: ChartOptionObject | undefined,
  vertical: boolean,
  viewport: ChartViewport,
): number {
  const length = vertical ? viewport.height : viewport.width;
  const before = pixels(grid?.[vertical ? "top" : "left"], length) ?? 0;
  const after = pixels(grid?.[vertical ? "bottom" : "right"], length) ?? 0;
  const explicitLength = pixels(grid?.[vertical ? "height" : "width"], length) ?? 0;
  return Math.max(explicitLength, length - Math.min(0, before) - Math.min(0, after));
}

function usesMappedSize(options: ChartOptionObject): boolean {
  return components(options.visualMap).some((map) =>
    [map.inRange, map.outOfRange, map.target, ...components(map.pieces)].some(
      (visual) =>
        isChartOptionObject(visual) &&
        (visual.symbolSize !== undefined ||
          [visual.inRange, visual.outOfRange].some(
            (range) => isChartOptionObject(range) && range.symbolSize !== undefined,
          )),
    ),
  );
}

export function automaticPictorialRepeatBound(
  options: ChartOptionObject,
  series: ChartOptionObject,
  point: ChartJson,
  viewport: ChartViewport,
): number | undefined {
  const item = isChartOptionObject(point) ? point : undefined;
  const xAxis = linkedComponent(options, series, "xAxis");
  const yAxis = linkedComponent(options, series, "yAxis");
  const vertical = xAxis?.type === "category" && includesZero(yAxis);
  if (!vertical && !(yAxis?.type === "category" && includesZero(xAxis))) return undefined;
  const valueAxis = vertical ? yAxis : xAxis;
  if (!valueAxis || usesMappedSize(options)) return undefined;

  const { min, max } = valueAxis;
  const repeat = item?.symbolRepeat ?? series.symbolRepeat;
  const candidate = item?.value ?? point;
  const coordinate = Array.isArray(candidate) ? candidate[vertical ? 1 : 0] : candidate;
  const number =
    typeof coordinate === "number"
      ? coordinate
      : typeof coordinate === "string" && coordinate.trim()
        ? Number(coordinate)
        : Number.NaN;
  if (
    repeat !== "fixed" &&
    (!Number.isFinite(number) ||
      (typeof min === "number" && number < min) ||
      (typeof max === "number" && number > max))
  ) {
    return undefined;
  }

  const bounds = item?.symbolBoundingData ?? series.symbolBoundingData;
  if (bounds !== undefined) {
    const points = Array.isArray(bounds) ? bounds : [bounds];
    if (
      typeof min !== "number" ||
      typeof max !== "number" ||
      !points.every((point) => typeof point === "number" && point >= min && point <= max)
    ) {
      return undefined;
    }
    if (repeat !== "fixed") {
      const numeric = points.filter((point): point is number => typeof point === "number");
      const bound =
        numeric.length === 1
          ? numeric[0]
          : number < 0
            ? Math.min(...numeric)
            : Math.max(...numeric);
      if (bound === undefined || Math.abs(bound) < Math.abs(number)) return undefined;
    }
  }
  const style = isChartOptionObject(item?.itemStyle) ? item.itemStyle : undefined;
  const seriesStyle = isChartOptionObject(series.itemStyle) ? series.itemStyle : undefined;
  if (Number(style?.borderWidth ?? seriesStyle?.borderWidth ?? 0) !== 0) return undefined;

  // The pinned bar layout applies barMinWidth after both the auto and fixed-width
  // calculations, including when the remaining length is exhausted.
  const categoryWidths = series.stack
    ? components(options.series)
        .filter((other) => other.stack === series.stack)
        .map((other) => other.barMinWidth)
    : [series.barMinWidth];
  const minimumBarWidth = Math.min(
    ...categoryWidths.map((width) =>
      typeof width === "number" && width > 0 ? width : width === undefined ? 0.5 : 0,
    ),
  );
  const sizeOption = item?.symbolSize ?? series.symbolSize ?? "100%";
  const size = pixels(
    Array.isArray(sizeOption) ? sizeOption[vertical ? 1 : 0] : sizeOption,
    minimumBarWidth,
  );
  if (size === undefined || size <= 0) return undefined;
  const marginOption = item?.symbolMargin ?? series.symbolMargin ?? "15%";
  const margin = pixels(
    typeof marginOption === "string" ? marginOption.replace(/!$/, "") : marginOption,
    size,
  );
  if (margin === undefined || size + margin * 2 <= 0) return Number.POSITIVE_INFINITY;

  const extent = boundedGridLength(linkedComponent(options, valueAxis, "grid"), vertical, viewport);
  // At each end the margin can add at most one pitch. The pinned renderer's
  // re-spacing uses the same bounded interval, with a special one-mark case.
  return Math.ceil(extent / (size + margin * 2)) + 2;
}
