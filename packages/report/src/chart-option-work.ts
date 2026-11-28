import {
  type ChartJson,
  type ChartOptionIssue,
  type ChartOptionObject,
  chartOptionLimits,
  isChartOptionObject,
} from "@quackui/shared";

import {
  type ChartMediaClause,
  type ChartViewport,
  chartMediaSelection,
} from "./chart-option-media";
import { automaticPictorialRepeatBound } from "./chart-option-pictorial";

export type ChartAxisDomains = Record<string, readonly [number, number]>;

const axisKeys = ["xAxis", "yAxis", "angleAxis", "radiusAxis", "parallelAxis", "singleAxis"];
const dayMs = 86_400_000;

export function chartOptionComponents(value: ChartJson | undefined): ChartOptionObject[] {
  if (isChartOptionObject(value)) return [value];
  return Array.isArray(value) ? value.filter(isChartOptionObject) : [];
}

function axisTickCount(axis: ChartOptionObject, domain?: readonly [number, number]): number {
  if (axis.show === false) return 0;
  if (axis.type === "category" || Array.isArray(axis.data)) {
    return Array.isArray(axis.data) ? axis.data.length : 0;
  }
  const min = typeof axis.min === "number" ? axis.min : domain?.[0];
  const max = typeof axis.max === "number" ? axis.max : domain?.[1];
  const step = axis.interval ?? axis.minInterval;
  if (typeof step === "number" && step <= 0) return Number.POSITIVE_INFINITY;
  if (min !== undefined && max !== undefined && typeof step === "number") {
    return Math.ceil(Math.abs(max - min) / step) + 1;
  }
  return typeof axis.splitNumber === "number" ? Math.max(0, axis.splitNumber) + 2 : 10;
}

function periodStart(value: string): number {
  if (!/^\d{4}(?:-\d\d(?:-\d\d)?)?$/.test(value)) return Number.NaN;
  return Date.parse(
    value.length === 4 ? `${value}-01-01` : value.length === 7 ? `${value}-01` : value,
  );
}

function observedAxisDomain(
  options: ChartOptionObject,
  axis: ChartOptionObject,
  key: string,
  index: number,
): readonly [number, number] | undefined {
  if (
    axis.type === "category" ||
    !["xAxis", "yAxis"].includes(key) ||
    (typeof axis.interval !== "number" && typeof axis.minInterval !== "number")
  ) {
    return undefined;
  }
  const position = key === "xAxis" ? 0 : 1;
  let minimum = Number.POSITIVE_INFINITY;
  let maximum = Number.NEGATIVE_INFINITY;
  const stackRanges = new Map<string, [number, number]>();
  for (const series of chartOptionComponents(options.series)) {
    const reference = series[`${key}Id`];
    if (reference !== undefined ? reference !== axis.id : (series[`${key}Index`] ?? 0) !== index)
      continue;
    if (!Array.isArray(series.data)) continue;
    let low = Number.POSITIVE_INFINITY;
    let high = Number.NEGATIVE_INFINITY;
    for (const item of series.data) {
      const value = isChartOptionObject(item) ? item.value : item;
      const tuple = series.type === "candlestick" || series.type === "boxplot";
      const axisValues = Array.isArray(value) ? (tuple ? value : [value[position]]) : [value];
      for (const axisValue of axisValues) {
        const numeric =
          typeof axisValue === "string" && axis.type === "time"
            ? periodStart(axisValue)
            : typeof axisValue === "number"
              ? axisValue
              : Number.NaN;
        if (Number.isFinite(numeric)) {
          low = Math.min(low, numeric);
          high = Math.max(high, numeric);
        }
      }
    }
    if (!Number.isFinite(low)) continue;
    if (typeof series.stack === "string" && series.stack.length > 0) {
      const prior = stackRanges.get(series.stack) ?? [0, 0];
      stackRanges.set(series.stack, [prior[0] + Math.min(0, low), prior[1] + Math.max(0, high)]);
    } else {
      minimum = Math.min(minimum, low);
      maximum = Math.max(maximum, high);
    }
  }
  for (const [low, high] of stackRanges.values()) {
    minimum = Math.min(minimum, low);
    maximum = Math.max(maximum, high);
  }
  return Number.isFinite(minimum) ? [minimum, maximum] : undefined;
}

function calendarCellCount(range: ChartJson | undefined) {
  if (range === undefined) return 0;
  if (typeof range === "string" || typeof range === "number") {
    const period = String(range);
    const start = periodStart(period);
    if (!Number.isFinite(start)) return Number.POSITIVE_INFINITY;
    if (period.length === 10) return 1;
    const end = new Date(start);
    if (period.length === 4) end.setUTCFullYear(end.getUTCFullYear() + 1);
    else end.setUTCMonth(end.getUTCMonth() + 1);
    return (end.getTime() - start) / dayMs;
  }
  if (
    Array.isArray(range) &&
    range.length === 2 &&
    typeof range[0] === "string" &&
    typeof range[1] === "string"
  ) {
    const start = periodStart(range[0]);
    const end = periodStart(range[1]);
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
      return Math.round((end - start) / dayMs) + 1;
    }
  }
  return Number.POSITIVE_INFINITY;
}

function hierarchyItemCount(value: ChartJson | undefined): number {
  if (!Array.isArray(value)) return 0;
  return value.reduce<number>(
    (count, item) =>
      count + 1 + (isChartOptionObject(item) ? hierarchyItemCount(item.children) : 0),
    0,
  );
}

function axisMatrixNodes(value: ChartJson | undefined): number {
  if (!isChartOptionObject(value)) return 0;
  return Math.max(
    hierarchyItemCount(value.data),
    typeof value.length === "number" ? Math.max(0, Math.ceil(value.length)) : 0,
  );
}

function graphicElementCount(value: ChartJson | undefined): number {
  return chartOptionComponents(value).reduce(
    (count, component) =>
      count +
      1 +
      graphicElementCount(component.elements) +
      graphicElementCount(component.children) +
      graphicElementCount(component.textContent) +
      graphicElementCount(component.clipPath) +
      (isChartOptionObject(component.shape) ? graphicElementCount(component.shape.paths) : 0) +
      chartOptionComponents(component.keyframeAnimation).reduce(
        (total, animation) =>
          total + (Array.isArray(animation.keyframes) ? animation.keyframes.length : 0),
        0,
      ),
    0,
  );
}

export function validateChartRenderWork(
  options: ChartOptionObject,
  path = "$",
  domains: ChartAxisDomains = {},
  viewport?: ChartViewport,
): ChartOptionIssue[] {
  const issues: ChartOptionIssue[] = [];
  let ticks = 0;
  for (const key of axisKeys) {
    for (const [index, axis] of chartOptionComponents(options[key]).entries()) {
      const domain =
        domains[typeof axis.id === "string" ? axis.id : `${key}:${index}`] ??
        observedAxisDomain(options, axis, key, index);
      const count = axisTickCount(axis, domain);
      const hasTick = !isChartOptionObject(axis.axisTick) || axis.axisTick.show !== false;
      const hasSplit =
        isChartOptionObject(axis.splitLine) && axis.splitLine.show !== undefined
          ? axis.splitLine.show === true
          : axis.type !== "category";
      ticks += count * (Number(hasTick) + Number(hasSplit));
      const minorTick = isChartOptionObject(axis.minorTick) ? axis.minorTick : undefined;
      const minorSplit = isChartOptionObject(axis.minorSplitLine) ? axis.minorSplitLine : undefined;
      const minorCount =
        typeof minorTick?.splitNumber === "number" ? Math.max(0, minorTick.splitNumber - 1) : 4;
      ticks +=
        count * minorCount * (Number(minorTick?.show === true) + Number(minorSplit?.show === true));
      if (!Number.isFinite(count) || ticks > chartOptionLimits.ticks) {
        issues.push({
          path: `${path}.${key}[${index}]`,
          message: `Chart exceeds ${chartOptionLimits.ticks} combined axis ticks and split lines`,
        });
        return issues;
      }
    }
  }
  for (const [index, radar] of chartOptionComponents(options.radar).entries()) {
    const indicators = Array.isArray(radar.indicator) ? radar.indicator.length : 0;
    const splits =
      typeof radar.splitNumber === "number" ? Math.max(0, Math.ceil(radar.splitNumber)) : 5;
    ticks += indicators * (splits + 1);
    if (ticks > chartOptionLimits.ticks) {
      issues.push({
        path: `${path}.radar[${index}].indicator`,
        message: `Chart exceeds ${chartOptionLimits.ticks} combined axis ticks and split lines`,
      });
      return issues;
    }
  }
  let cells = 0;
  for (const [index, calendar] of chartOptionComponents(options.calendar).entries()) {
    cells += calendarCellCount(calendar.range);
    if (cells > chartOptionLimits.calendarCells) {
      issues.push({
        path: `${path}.calendar[${index}].range`,
        message: `Chart exceeds ${chartOptionLimits.calendarCells} calendar cells`,
      });
      break;
    }
  }
  for (const [index, dataset] of chartOptionComponents(options.dataset).entries()) {
    const source = dataset.source;
    const rows = Array.isArray(source)
      ? source.length
      : isChartOptionObject(source)
        ? Math.max(
            0,
            ...Object.values(source).map((column) => (Array.isArray(column) ? column.length : 0)),
          )
        : 0;
    if (rows > chartOptionLimits.marks) {
      issues.push({
        path: `${path}.dataset[${index}].source`,
        message: `Chart dataset exceeds ${chartOptionLimits.marks} rows`,
      });
    }
  }
  let graphics = graphicElementCount(options.graphic);
  for (const [index, matrix] of chartOptionComponents(options.matrix).entries()) {
    const x = axisMatrixNodes(matrix.x);
    const y = axisMatrixNodes(matrix.y);
    // The pinned matrix view traverses both axis headers and the body/corner Cartesian product.
    graphics += x + y + 2 * x * y;
    if (graphics > chartOptionLimits.graphicElements) {
      issues.push({
        path: `${path}.matrix[${index}]`,
        message: `Chart exceeds ${chartOptionLimits.graphicElements} generated matrix cells and graphic elements`,
      });
      return issues;
    }
  }
  for (const [index, legend] of chartOptionComponents(options.legend).entries()) {
    if (Array.isArray(legend.data) && legend.data.length > chartOptionLimits.graphicElements) {
      issues.push({
        path: `${path}.legend[${index}].data`,
        message: `Chart exceeds ${chartOptionLimits.graphicElements} legend items`,
      });
    }
  }
  let marks = 0;
  for (const [index, series] of chartOptionComponents(options.series).entries()) {
    const seriesPath = `${path}.series[${index}]`;
    const data = Array.isArray(series.data) ? series.data : [];
    if (series.type === "graph" && isChartOptionObject(series.force)) {
      const friction = series.force.friction;
      if (typeof friction === "number" && (friction < 0 || friction > 1)) {
        issues.push({
          path: `${seriesPath}.force.friction`,
          message: "Expected force friction between 0 and 1",
        });
      }
    }
    if (series.type === "gauge") {
      const splits = typeof series.splitNumber === "number" ? Math.ceil(series.splitNumber) : 10;
      const tick = isChartOptionObject(series.axisTick) ? series.axisTick : undefined;
      const minor = typeof tick?.splitNumber === "number" ? Math.ceil(tick.splitNumber) : 5;
      const splitLines = !isChartOptionObject(series.splitLine) || series.splitLine.show !== false;
      ticks += Number(splitLines) * (splits + 1) + (tick?.show === false ? 0 : splits * minor);
      if (splits < 0 || minor < 0 || ticks > chartOptionLimits.ticks) {
        issues.push({
          path: `${seriesPath}.splitNumber`,
          message: `Chart exceeds ${chartOptionLimits.ticks} combined axis ticks and split lines`,
        });
      }
    }
    if (series.type === "pictorialBar") {
      for (const [itemIndex, item] of (data.length ? data : [null]).entries()) {
        const repeat =
          (isChartOptionObject(item) ? item.symbolRepeat : undefined) ?? series.symbolRepeat;
        const repeatPath =
          repeat === series.symbolRepeat
            ? `${seriesPath}.symbolRepeat`
            : `${seriesPath}.data[${itemIndex}].symbolRepeat`;
        if ((repeat === true || repeat === "fixed") && viewport) {
          const count = automaticPictorialRepeatBound(options, series, item, viewport);
          if (count === undefined) {
            issues.push({
              path: repeatPath,
              message: "Symbol repeats need a bounded axis and symbol spacing at this viewport",
            });
            break;
          }
          graphics += count;
          if (graphics > chartOptionLimits.graphicElements) {
            issues.push({
              path: repeatPath,
              message: `Chart exceeds ${chartOptionLimits.graphicElements} generated symbols at this viewport`,
            });
            return issues;
          }
        }
        if (typeof repeat === "number" || (typeof repeat === "string" && /^\d+$/.test(repeat))) {
          graphics += Math.max(0, Math.ceil(Number(repeat)) - 1);
        }
      }
    }
    if (
      series.type === "effectScatter" &&
      isChartOptionObject(series.rippleEffect) &&
      typeof series.rippleEffect.number === "number"
    ) {
      graphics += Math.max(0, Math.ceil(series.rippleEffect.number)) * Math.max(1, data.length);
    }
    for (const key of ["data", "nodes", "links", "edges"]) {
      const items = series[key];
      if (Array.isArray(items)) marks += hierarchyItemCount(items);
    }
    if (marks > chartOptionLimits.marks) {
      issues.push({
        path: `${path}.series[${index}].data`,
        message: `Chart exceeds ${chartOptionLimits.marks} generated items`,
      });
      break;
    }
    for (const marker of ["markArea", "markLine", "markPoint"]) {
      const annotation = series[marker];
      if (isChartOptionObject(annotation) && Array.isArray(annotation.data)) {
        graphics += annotation.data.length;
      }
    }
  }
  if (graphics > chartOptionLimits.graphicElements) {
    issues.push({
      path: `${path}.graphic`,
      message: `Chart exceeds ${chartOptionLimits.graphicElements} generated annotation and graphic elements`,
    });
  }
  return issues;
}

/** Verify each timeline frame and any responsive option active in this viewport before calling ECharts. */
export function validateChartViewportWork(
  input: ChartOptionObject,
  viewport: ChartViewport,
): ChartOptionIssue[] {
  const base = isChartOptionObject(input.baseOption) ? input.baseOption : input;
  const clauses = chartOptionComponents(input.media).flatMap((entry): ChartMediaClause[] =>
    isChartOptionObject(entry.option)
      ? [
          {
            option: entry.option,
            ...(isChartOptionObject(entry.query) ? { query: entry.query } : {}),
          },
        ]
      : [],
  );
  const active = chartMediaSelection(clauses, viewport).flatMap((index) => {
    const clause = clauses[index];
    return clause ? [clause.option] : [];
  });
  return [base, ...chartOptionComponents(input.options), ...active].flatMap((options) =>
    validateChartRenderWork(options, "$", {}, viewport),
  );
}
