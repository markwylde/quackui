import { chartOptionLimits } from "@quackui/shared";
import { modelChartSeriesDataKeys } from "./chart-option-ownership";

type ChartOptionUnavailableReason =
  | "executable-callback"
  | "unsafe-sink"
  | "remote-resource"
  | "excluded-extension";

export type ChartOptionPolicy =
  | { availability: "editable"; workLimit?: string }
  | { availability: "managed"; control: string; condition?: string; workLimit?: string }
  | { availability: "reference"; control: string; condition?: string; workLimit?: string }
  | {
      availability: "unavailable";
      reason: ChartOptionUnavailableReason;
      evidence: string;
      alternative?: string;
    };

const seriesField = /^series\[\]<[^>]+>\.([a-zA-Z]+)(?:\.|\[|$)/;
const externalTransform = /^dataset\.transform\[\]<xxx:xxx>(?:\.|\[|$)/;
const customCallbackHelp =
  /^series\[\]<custom>\.renderItem\.(?:arguments|return(?:_\w+)?)(?:\.|\[|$)/;
const remote = /\.(?:link|sublink|url|src|image)(?:\[|$)/;
const rawCss = /\.(?:extraCssText|appendTo|appendToBody)$/;
const isCallbackPath = /\.(?:on[a-z]+|during|optionToContent|contentToOption)$/;
const animation =
  /(?:Duration|Delay)(?:Update)?$|\.(?:duration|delay|playInterval)$|\.(?:effect|rippleEffect)\.period$/;
const isTickPath =
  /^(?:(?:xAxis|yAxis|angleAxis|radiusAxis|parallelAxis|singleAxis)\.|series\[\]<gauge>\.)(?:interval|minInterval|maxInterval|splitNumber|minorTick|minorSplitLine|axisTick|splitLine)(?:\.|$)/;
const generatedGraphics =
  /(?:^graphic\.|\.(?:markLine|markPoint|markArea)\.data|\.rippleEffect\.number|\.symbolRepeat)/;

function workLimit(path: string): string | undefined {
  if (isTickPath.test(path) || /^radar\.(?:indicator|splitNumber)(?:\.|\[|$)/.test(path))
    return `${chartOptionLimits.ticks} combined axis ticks and split lines`;
  if (path === "calendar.range") return `${chartOptionLimits.calendarCells} calendar cells`;
  if (
    generatedGraphics.test(path) ||
    /^matrix\.[xy]\.(?:data|length)(?:\.|\[|$)/.test(path) ||
    path === "legend.data"
  )
    return `${chartOptionLimits.graphicElements} generated elements`;
  if (animation.test(path))
    return `${chartOptionLimits.milliseconds} ms per animation delay or duration`;
  if (path === "dataset.source" || /^series\[\]<[^>]+>\.data(?:\.|\[|$)/.test(path)) {
    return `${chartOptionLimits.marks} generated items`;
  }
  if (path.startsWith("series[]<graph>.force"))
    return "At most 2000 generated items and friction at most 1 before renderer decay.";
  if (path === "options" || path === "media") return `${chartOptionLimits.branches} clauses`;
  return undefined;
}

export function optionPathPolicy(path: string, kinds: readonly string[]): ChartOptionPolicy {
  if (externalTransform.test(path)) {
    return {
      availability: "unavailable",
      reason: "excluded-extension",
      evidence: "The pinned TransformComponent installs only the built-in filter and sort.",
      alternative: "Use local filter or sort.",
    };
  }
  if (
    customCallbackHelp.test(path) ||
    isCallbackPath.test(path) ||
    (kinds.length === 1 && kinds[0] === "Function" && !path.endsWith(".renderItem"))
  ) {
    return {
      availability: "unavailable",
      reason: "executable-callback",
      evidence: "This branch accepts executable input or describes a callback interface.",
      ...(path.split(".").includes("renderItem")
        ? { alternative: "Select the registered Range bar template." }
        : {}),
    };
  }
  if (remote.test(path)) {
    return {
      availability: "unavailable",
      reason: "remote-resource",
      evidence: "These properties can load a resource or navigate away from the report.",
      alternative: "Use an included chart asset or declarative style.",
    };
  }
  if (rawCss.test(path)) {
    return {
      availability: "unavailable",
      reason: "unsafe-sink",
      evidence: "This option takes inline CSS or attaches content outside the chart.",
      alternative: "Use the chart’s declarative style options.",
    };
  }
  const limit = workLimit(path);
  const field = seriesField.exec(path)?.[1];
  if (field === "type") {
    return {
      availability: "managed",
      control: "Turn into",
      condition: "Compatible variants stay editable in Advanced.",
    };
  }
  if (field && field !== "renderItem" && field !== "map" && modelChartSeriesDataKeys.has(field)) {
    return {
      availability: "managed",
      control: "Data",
      condition: "For model-backed series. Supplemental series have their own data options.",
      ...(limit ? { workLimit: limit } : {}),
    };
  }
  if (path === "geo.map" || (path.endsWith(".map") && path.startsWith("series[]<"))) {
    return { availability: "reference", control: "Map asset" };
  }
  if (path.endsWith(".renderItem")) {
    return {
      availability: "reference",
      control: "Chart type",
      condition: "Registered Range bar renderer.",
    };
  }
  return { availability: "editable", ...(limit ? { workLimit: limit } : {}) };
}
