import {
  CHART_TEMPLATES,
  type ChartConfig,
  type ChartTemplateId,
  type CrosstabBlock,
  type DataBlock,
  type DataBlockType,
  DEFAULT_TABLE_LIMIT,
  defaultChartConfig,
  type Filter,
  isLegacyChartType,
  type KpiBlock,
  type ValueFormat,
} from "@quackui/shared";
import { chartRoleSlots, dropChartRole } from "./chart-edit.ts";
import { chartRoleFields } from "./chart-roles.ts";
import { formattedFields, withMeasureFormats } from "./conditional.ts";
import { type FieldInfo, tableFields } from "./fields.ts";
import { MAX_CHART_CATEGORIES } from "./folds.ts";
import { blockFieldFormat } from "./format.ts";

/** What a block can turn into: never a KPI (kpi-tiles). */
export type TurnTarget = { type: Exclude<DataBlockType, "kpi">; chart?: ChartTemplateId };
type Turned = Exclude<DataBlock, KpiBlock>;

const commonOptions = new Set([
  "color",
  "backgroundColor",
  "textStyle",
  "legend",
  "tooltip",
  "aria",
  "animation",
  "animationDuration",
  "animationEasing",
]);

function compatibleOptions(
  source: ChartTemplateId,
  target: ChartTemplateId,
  options: ChartConfig["overrides"],
) {
  if (!options) return undefined;
  const horizontal = (chart: ChartTemplateId) => chart === "bar" || chart === "stackedBar";
  if (
    CHART_TEMPLATES[source].series === CHART_TEMPLATES[target].series &&
    horizontal(source) === horizontal(target)
  )
    return options;
  const preserved = Object.fromEntries(
    Object.entries(options).filter(([key]) => commonOptions.has(key)),
  );
  return Object.keys(preserved).length ? preserved : undefined;
}

/** The block's fields in display order (D10.5). */
function sourceOrder(block: DataBlock): string[] {
  switch (block.type) {
    case "table":
      return tableFields(block);
    case "crosstab":
      return [...block.rows, ...block.columns, ...block.measures];
    case "kpi":
      return block.measure ? [block.measure] : [];
    case "chart":
      return [
        ...new Set(
          CHART_TEMPLATES[block.chart].roles.flatMap((role) => chartRoleFields(block, role.id)),
        ),
      ];
  }
}

/**
 * Turns a block into another type, keeping every field, filter and setting the new type allows.
 * `dropped` names what was left out, for the builder to say so.
 */
export function turnInto(
  block: DataBlock,
  to: TurnTarget,
  fields: Map<string, FieldInfo>,
  label: (id: string) => string = (id) => fields.get(id)?.label ?? id,
): { block: DataBlock; dropped: string[] } {
  const chart = to.chart ?? "column";
  if (
    block.type === to.type &&
    (to.type !== "chart" || (block.type === "chart" && block.chart === chart))
  )
    return { block, dropped: [] };
  const order = sourceOrder(block);
  const isMeasure = (id: string) => fields.get(id)?.role === "measure";
  const dims = order.filter((id) => !isMeasure(id));
  const measures = order.filter(isMeasure);
  const base = {
    id: block.id,
    title: block.title,
    tabId: block.tabId,
    layout: block.layout,
    // Cross-filter settings belong to the block, whatever it shows.
    ...(block.crossFilter ? { crossFilter: true as const } : {}),
    ...(block.ignoreCrossFilters ? { ignoreCrossFilters: true as const } : {}),
    ...(block.drillThrough ? { drillThrough: block.drillThrough } : {}),
  };
  // A table turned crosstab (or back) keeps its header setting.
  const headers =
    (block.type === "table" || block.type === "crosstab") && block.fixedHeaders === false
      ? { fixedHeaders: false }
      : {};
  const formats = new Map(formattedFields(block).map((f) => [f.field, f.conditional]));
  let next: Turned;
  if (to.type === "table") {
    next = {
      ...base,
      ...headers,
      type: "table",
      columns: order.map((field) => {
        const formatting = formats.get(field);
        if (!formatting) return { field };
        const { includeTotals: _totals, ...conditional } = formatting;
        return { field, conditional };
      }),
      filters: [],
      sort: [],
    };
  } else if (to.type === "crosstab") {
    const fromChart = block.type === "chart";
    const crosstab: CrosstabBlock = {
      ...base,
      ...headers,
      type: "crosstab",
      rows: fromChart ? dims.slice(0, 1) : dims,
      columns: fromChart ? dims.slice(1, 2) : [],
      measures,
      totals: block.type === "crosstab" ? block.totals : { rows: true, columns: true, grand: true },
      filters: [],
      sort: [],
    };
    next = withMeasureFormats(crosstab, Object.fromEntries(formats));
  } else {
    const pie = chart === "pie";
    const template = CHART_TEMPLATES[chart];
    const priorConfig = block.type === "chart" ? block.chartConfig : undefined;
    const chartConfig =
      priorConfig ?? defaultChartConfig(block.type === "chart" ? "legacy" : "automatic");
    const { asset, overrides, ...style } = chartConfig;
    const preserved =
      block.type === "chart" ? compatibleOptions(block.chart, chart, overrides) : undefined;
    let converted = {
      ...base,
      type: "chart" as const,
      chart,
      category: null as string | null,
      series: null as string | null,
      measures: [] as string[],
      bindings: undefined as Extract<DataBlock, { type: "chart" }>["bindings"],
      filters: [] as Filter[],
      sort: [] as DataBlock["sort"],
      chartConfig: {
        ...style,
        ...(asset && template.requiresAsset ? { asset } : {}),
        ...(preserved ? { overrides: preserved } : {}),
      },
    };
    if (isLegacyChartType(chart)) {
      converted.category =
        block.type === "chart"
          ? (chartRoleFields(block, "category")[0] ?? dims[0] ?? null)
          : (dims[0] ?? null);
      converted.series = pie
        ? null
        : ((block.type === "chart" ? chartRoleFields(block, "split")[0] : undefined) ??
          dims.find((id) => id !== converted.category) ??
          null);
      const originalValues = block.type === "chart" ? chartRoleFields(block, "values") : [];
      const orderedMeasures = [...new Set([...originalValues, ...measures])];
      converted.measures = pie || converted.series ? orderedMeasures.slice(0, 1) : orderedMeasures;
    } else {
      const placed = new Set<string>();
      const bind = (roleId: (typeof template.roles)[number]["id"], id: string, slotId?: string) => {
        const info = fields.get(id);
        if (!info) return;
        const role = template.roles.find((definition) => definition.id === roleId);
        const slots = chartRoleSlots(converted, roleId);
        if (!role || slots.length >= role.max) return;
        const dropped = dropChartRole(converted, roleId, { id, role: info.role }, fields);
        if (!dropped.ok) return;
        converted = {
          ...converted,
          bindings: dropped.block.bindings,
        };
        if (slotId && converted.bindings) {
          converted.bindings[roleId] = chartRoleSlots(dropped.block, roleId).map((slot) =>
            slot.id === dropped.slot.id ? { ...slot, id: slotId } : slot,
          );
        }
        placed.add(id);
      };
      if (block.type === "chart") {
        for (const role of template.roles) {
          if (isLegacyChartType(block.chart)) {
            for (const id of chartRoleFields(block, role.id)) bind(role.id, id);
          } else {
            for (const slot of chartRoleSlots(block, role.id)) bind(role.id, slot.field, slot.id);
          }
        }
      }
      // Give required roles a compatible field before using the remaining fields.
      for (const role of template.roles) {
        for (const id of order) {
          if (chartRoleSlots(converted, role.id).length >= role.min) break;
          if (!placed.has(id)) bind(role.id, id);
        }
      }
      for (const id of order) {
        if (placed.has(id)) continue;
        for (const role of template.roles) {
          bind(role.id, id);
          if (placed.has(id)) break;
        }
      }
    }
    next = converted;
  }
  const shown = new Set(sourceOrder(next));
  next = withValueFormats(
    next,
    order.flatMap((id) => {
      const format = blockFieldFormat(block, id);
      return format && shown.has(id) ? [[id, format] as const] : [];
    }),
  );
  const dropped = order.filter((id) => !shown.has(id)).map(label);
  const formatted = new Set(formattedFields(next).map((f) => f.field));
  for (const id of formats.keys())
    if (shown.has(id) && !formatted.has(id)) dropped.push(`formatting of ${label(id)}`);
    else if (shown.has(id) && formats.get(id)?.includeTotals && next.type === "table")
      dropped.push(`totals formatting of ${label(id)}`);
  if (block.type === "chart" && block.chartConfig?.overrides) {
    const retained = next.type === "chart" ? (next.chartConfig?.overrides ?? {}) : {};
    dropped.push(
      ...Object.keys(block.chartConfig.overrides)
        .filter((path) => !Object.hasOwn(retained, path))
        .map((path) => `chart option ${path}`),
    );
  }
  if (
    block.type === "chart" &&
    block.chartConfig?.asset &&
    (next.type !== "chart" || !next.chartConfig?.asset)
  )
    dropped.push("map asset");
  // Dimension filters always stay; measure filters only where allowed and still shown.
  const measureFilters = next.type !== "crosstab";
  const keepFilter = (f: Filter) => !isMeasure(f.field) || (measureFilters && shown.has(f.field));
  next.filters = block.filters.filter(keepFilter);
  for (const f of block.filters) if (!keepFilter(f)) dropped.push(`filter on ${label(f.field)}`);
  next.sort = block.sort.filter((s) => shown.has(s.field));
  const limit = "limit" in block ? block.limit : undefined;
  if (limit !== undefined) {
    if (
      next.type !== "chart" ||
      (CHART_TEMPLATES[next.chart].maxRows && !chartRoleFields(next, "split").length)
    )
      next.limit = next.type === "chart" ? Math.min(limit, MAX_CHART_CATEGORIES) : limit;
    else dropped.push(`top ${limit}`);
  } else if (block.type === "crosstab" && next.type === "table") {
    next.limit = DEFAULT_TABLE_LIMIT;
  }
  if (
    (block.type === "table" || block.type === "crosstab") &&
    next.type !== "chart" &&
    block.pageSize !== undefined
  )
    next.pageSize = block.pageSize;
  return { block: next, dropped };
}

/** The block with these fields' value formats: table column formats, else field formats. */
function withValueFormats(
  block: Turned,
  formats: readonly (readonly [string, ValueFormat])[],
): Turned {
  if (!formats.length) return block;
  const byField = new Map(formats);
  if (block.type === "table")
    return {
      ...block,
      columns: block.columns.map((c) => {
        const format = byField.get(c.field);
        return format ? { ...c, format } : c;
      }),
    };
  return { ...block, fieldFormats: Object.fromEntries(byField) };
}
