import { isChartOptionObject, type ResultValue } from "@quackui/shared";
import type { ECElementEvent, EChartsCoreOption } from "echarts/core";

const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
export const formatCompactChartValue = (value: number) => compact.format(value);

export type TooltipItem = Pick<
  ECElementEvent,
  "dataIndex" | "seriesId" | "seriesName" | "name" | "value"
>;

export function chartText(value: unknown): string {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    return String(value);
  if (Array.isArray(value)) return value.map(chartText).join(", ");
  return "";
}

export function tooltipTemplate(
  template: string,
  item: TooltipItem,
  row?: Record<string, ResultValue>,
): string {
  return template.replace(
    /\{(field|value|series|name)(?::([a-z][a-zA-Z0-9_-]*))?\}/g,
    (_, token, field) => {
      if (token === "field") return field ?? item.seriesName ?? "";
      if (token === "value") return chartText(field ? row?.[field] : item.value);
      if (token === "series") return item.seriesName ?? "";
      return item.name ?? "";
    },
  );
}

function constrainTooltip(
  tooltip: unknown,
  describe: (item: TooltipItem, template?: string) => string,
): unknown {
  if (Array.isArray(tooltip)) return tooltip.map((item) => constrainTooltip(item, describe));
  const authored =
    tooltip && typeof tooltip === "object" ? (tooltip as Record<string, unknown>) : {};
  const template = typeof authored.formatter === "string" ? authored.formatter : undefined;
  return {
    trigger: "item",
    ...authored,
    renderMode: "html",
    appendTo: undefined,
    confine: true,
    formatter: (value: TooltipItem | TooltipItem[]) => {
      const content = document.createElement("span");
      const items = Array.isArray(value) ? value : [value];
      content.textContent = items
        .map((item) => describe(item, template))
        .filter(Boolean)
        .join(" · ");
      return content;
    },
  };
}

function componentSet(
  value: unknown,
  visit: (entry: Record<string, unknown>) => Record<string, unknown>,
) {
  if (Array.isArray(value))
    return value.map((entry) => (isChartOptionObject(entry) ? visit(entry) : entry));
  return isChartOptionObject(value) ? visit(value) : value;
}

export function chartRuntimeOptions(
  options: EChartsCoreOption,
  describeTooltip: (item: TooltipItem, template?: string) => string,
  reducedMotion: boolean,
  editing: boolean,
  compactValueAxis = false,
): EChartsCoreOption {
  const apply = (branch: EChartsCoreOption, root = false): EChartsCoreOption => {
    const next = { ...branch };
    if (reducedMotion || (root && next.animation === undefined)) next.animation = false;
    if (root || next.tooltip !== undefined)
      next.tooltip = constrainTooltip(next.tooltip, describeTooltip);
    if (next.toolbox !== undefined) {
      next.toolbox = componentSet(next.toolbox, (entry) => {
        const feature = isChartOptionObject(entry.feature) ? entry.feature : undefined;
        const dataView = isChartOptionObject(feature?.dataView) ? feature.dataView : undefined;
        return feature && dataView
          ? { ...entry, feature: { ...feature, dataView: { ...dataView, readOnly: true } } }
          : entry;
      });
    }
    if (compactValueAxis) {
      for (const axis of ["xAxis", "yAxis"] as const) {
        if (next[axis] === undefined) continue;
        next[axis] = componentSet(next[axis], (entry) => {
          if (entry.id !== "value-axis") return entry;
          const axisLabel = isChartOptionObject(entry.axisLabel) ? entry.axisLabel : {};
          return Object.hasOwn(axisLabel, "formatter")
            ? entry
            : { ...entry, axisLabel: { ...axisLabel, formatter: formatCompactChartValue } };
        });
      }
    }
    if (editing) {
      if (next.legend !== undefined)
        next.legend = componentSet(next.legend, (entry) => ({ ...entry, selectedMode: false }));
      if (next.dataZoom !== undefined)
        next.dataZoom = componentSet(next.dataZoom, (entry) => ({
          ...entry,
          disabled: true,
          show: false,
        }));
      if (next.geo !== undefined)
        next.geo = componentSet(next.geo, (entry) => ({ ...entry, roam: false }));
      if (next.series !== undefined)
        next.series = componentSet(next.series, (entry) => ({
          ...entry,
          roam: false,
          ...(entry.type === "sunburst" || entry.type === "treemap" ? { nodeClick: false } : {}),
          ...(entry.type === "tree" ? { expandAndCollapse: false } : {}),
        }));
    }
    return next;
  };
  const output = apply(options, true);
  if (isChartOptionObject(output.baseOption)) {
    output.baseOption = apply(output.baseOption, true);
    delete output.tooltip;
  }
  if (Array.isArray(output.options))
    output.options = output.options.map((option) =>
      isChartOptionObject(option) ? apply(option) : option,
    );
  if (Array.isArray(output.media))
    output.media = output.media.map((media) =>
      isChartOptionObject(media) && isChartOptionObject(media.option)
        ? { ...media, option: apply(media.option) }
        : media,
    );
  return output;
}
