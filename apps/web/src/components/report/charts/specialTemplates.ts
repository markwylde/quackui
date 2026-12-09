import {
  asChartNumber,
  chartColumn,
  chartDateUtc,
  chartModelSeriesId,
  chartRoleFields,
  isCut,
  OTHER_LABEL,
  otherNotes,
  otherRows,
  valueLabel,
} from "@quackui/report";
import type {
  ChartBlock,
  ChartJson,
  ChartOptionObject,
  QueryResult,
  ResultValue,
} from "@quackui/shared";
import { type ChartSurface, otherColor } from "./chartPalette";
import type { TemplatePlot } from "./templateOptions";

const LIMIT = 2_000;
const primary = chartModelSeriesId("main");

function note(result: QueryResult, omitted: number) {
  return [
    ...(omitted ? [`${omitted} rows have missing or invalid values.`] : []),
    ...(result.rows.length > LIMIT ? [`Showing marks from the first ${LIMIT} rows.`] : []),
  ];
}

export function gaugeTemplate(block: ChartBlock, result: QueryResult): TemplatePlot {
  const column = chartColumn(block, result, "values");
  const value = asChartNumber(result.rows[0]?.[column]);
  return {
    defaults:
      value === null
        ? undefined
        : {
            series: [
              {
                id: primary,
                type: "gauge",
                min: Math.min(0, value),
                max: Math.max(100, value),
                data: [{ name: result.columns[column]?.label ?? "Value", value }],
              },
            ],
          },
    seriesTypes: ["gauge"],
    rows: value === null ? [] : [0],
    warnings: [],
  };
}

export function multivariateTemplate(block: ChartBlock, result: QueryResult): TemplatePlot {
  const radar = block.chart === "radar";
  const type = radar ? "radar" : "parallel";
  const columns = chartRoleFields(block, "values").map((id) =>
    result.columns.findIndex((column) => column.id === id),
  );
  const entity = chartColumn(block, result, "entity");
  const rows: number[] = [];
  const data: { name: string; value: (number | null)[] }[] = [];
  const bounds = columns.map(() => ({ min: 0, max: 0 }));
  let invalid = 0;
  for (const [index, row] of result.rows.slice(0, LIMIT).entries()) {
    const values = columns.map((column) => asChartNumber(row[column]));
    if (values.every((value) => value === null)) {
      invalid++;
      continue;
    }
    for (const [i, value] of values.entries()) {
      const bound = bounds[i];
      if (bound && value !== null) {
        bound.min = Math.min(bound.min, value);
        bound.max = Math.max(bound.max, value);
      }
    }
    data.push({ name: entity < 0 ? "Values" : valueLabel(row[entity] ?? null), value: values });
    rows.push(index);
  }
  const dimensions = columns.map((column, index) => ({
    name: result.columns[column]?.label ?? "",
    min: bounds[index]?.min ?? 0,
    max: bounds[index]?.max || 1,
  }));
  return {
    defaults: data.length
      ? {
          ...(radar
            ? { radar: { id: "dimensions", indicator: dimensions, radius: "62%" } }
            : {
                parallel: { id: "dimensions", left: 35, right: 42, top: 30, bottom: 20 },
                parallelAxis: dimensions.map((axis, dim) => ({ ...axis, id: `axis-${dim}`, dim })),
              }),
          series: [{ id: primary, type, data }],
        }
      : undefined,
    seriesTypes: [type],
    rows,
    warnings: note(result, invalid),
    drillField: chartRoleFields(block, "entity")[0],
  };
}

export function riverTemplate(block: ChartBlock, result: QueryResult): TemplatePlot {
  const seriesTypes = ["themeRiver"];
  const incomplete =
    "The theme river needs the complete date and stream matrix. Available rows are shown below.";
  if (isCut(result) || result.rows.length > LIMIT)
    return { rows: [], seriesTypes, warnings: [incomplete] };
  const date = chartColumn(block, result, "date");
  const stream = chartColumn(block, result, "stream");
  const measure = chartColumn(block, result, "values");
  const days = new Map<number, string>();
  const streams = new Set<ResultValue>();
  const cells = new Map<string, { time: number; value: number | null; row: number }>();
  let invalid = 0;
  for (const [index, row] of result.rows.entries()) {
    const day = row[date];
    const time = chartDateUtc(day);
    const identity = row[stream];
    const reading = row[measure];
    const value = asChartNumber(reading);
    if (
      typeof day !== "string" ||
      time === null ||
      identity == null ||
      (reading != null && value === null) ||
      (value !== null && value < 0)
    ) {
      invalid++;
      continue;
    }
    days.set(time, day);
    streams.add(identity);
    cells.set(JSON.stringify([time, identity]), { time, value, row: index });
  }
  if (days.size * streams.size > LIMIT) return { rows: [], seriesTypes, warnings: [incomplete] };
  const rows: number[] = [];
  const dataViewRows: QueryResult["rows"] = [];
  const labels = new Set<string>();
  const duplicates = new Set<string>();
  for (const identity of streams) {
    const label = valueLabel(identity);
    if (labels.has(label)) duplicates.add(label);
    labels.add(label);
  }
  const totals = new Map<number, number>();
  for (const { time, value } of cells.values()) {
    totals.set(time, (totals.get(time) ?? 0) + (value ?? 0));
  }
  const drawable =
    [...totals.values()].some((value) => value > 0) && [...totals.values()].every(Number.isFinite);
  const data = [...days]
    .sort(([a], [b]) => a - b)
    .flatMap(([time, day]) =>
      [...streams].map((identity) => {
        const label = valueLabel(identity);
        const seriesName = duplicates.has(label) ? `${label} (${typeof identity})` : label;
        const cell = cells.get(JSON.stringify([time, identity]));
        const source = cell ? result.rows[cell.row] : undefined;
        if (cell && source) {
          rows.push(cell.row);
          dataViewRows.push(source);
        } else {
          const missing = result.columns.map((_, index) =>
            index === date ? day : index === stream ? identity : null,
          );
          dataViewRows.push(missing);
        }
        return [time, cell?.value ?? 0, seriesName];
      }),
    );
  return {
    defaults: drawable
      ? {
          useUTC: true,
          singleAxis: { id: "date-axis", type: "time", left: 25, right: 25, bottom: 18, top: 32 },
          legend: { id: "legend", top: 4, type: "scroll" },
          series: [{ id: primary, type: "themeRiver", data }],
        }
      : undefined,
    seriesTypes,
    rows,
    dataViewRows,
    warnings: [
      ...note(result, invalid),
      ...(!drawable && data.length ? ["No positive finite stream totals are available."] : []),
    ],
    nativeNavigation: true,
  };
}

export function rangeTemplate(
  block: ChartBlock,
  result: QueryResult,
  surface: ChartSurface = "light",
): TemplatePlot {
  const columns = [
    chartColumn(block, result, "category"),
    chartColumn(block, result, "low"),
    chartColumn(block, result, "high"),
  ];
  const rows: number[] = [];
  const labels: string[] = [];
  const data: ChartJson[] = [];
  let invalid = 0;
  let combined = 0;
  const categoryField = chartRoleFields(block, "category")[0];
  const other = otherRows(result, categoryField);
  for (const [index, row] of result.rows.slice(0, LIMIT).entries()) {
    const [category, low, high] = columns.map((column) => row[column]);
    const from = asChartNumber(low);
    const to = asChartNumber(high);
    // "Other" has an empty category but is a range like any other.
    const folded = other.has(index);
    if ((category == null && !folded) || from === null || to === null || to < from) {
      invalid++;
      continue;
    }
    const value = [labels.length, from, to];
    // "Other" is neutral, and only noted when it is drawn.
    data.push(folded ? { value, itemStyle: { color: otherColor(surface) } } : value);
    if (folded) combined = Math.max(combined, other.get(index) ?? 0);
    labels.push(folded ? OTHER_LABEL : valueLabel(category ?? null));
    rows.push(index);
  }
  return {
    defaults: data.length
      ? {
          grid: { id: "plot", left: 70, right: 25, bottom: 40, top: 16 },
          xAxis: { id: "value-axis", type: "value" },
          yAxis: { id: "category-axis", type: "category", data: labels, inverse: true },
          series: [
            {
              id: primary,
              type: "custom",
              renderItem: "quackuiRangeBar",
              data,
              encode: { x: [1, 2], y: 0 },
            },
          ],
        }
      : undefined,
    seriesTypes: ["custom"],
    rows,
    warnings: [
      ...(invalid ? [`${invalid} ranges have missing or reversed bounds.`] : []),
      ...otherNotes({ categories: combined, series: 0 }),
      ...note(result, 0),
    ],
    drillField: categoryField,
  };
}

type Node = { id: string; name: string; value: number; children: Node[] };

export function hierarchyTemplate(block: ChartBlock, result: QueryResult): TemplatePlot {
  const type = block.chart;
  const columns = chartRoleFields(block, "path").map((id) =>
    result.columns.findIndex((column) => column.id === id),
  );
  const weight = chartColumn(block, result, "weight");
  const nodes = new Map<string, Node>();
  const roots: Node[] = [];
  const rows: number[] = [];
  let invalid = 0;
  let omitted = 0;
  for (const [index, row] of result.rows.slice(0, LIMIT).entries()) {
    const path = columns.map((column) => row[column]);
    const value = asChartNumber(row[weight]);
    if (!path.length || path.some((value) => value == null) || value === null || value < 0) {
      invalid++;
      continue;
    }
    const ids = path.map((_, depth) => JSON.stringify(path.slice(0, depth + 1)));
    if (ids.some((id) => !Number.isFinite((nodes.get(id)?.value ?? 0) + value))) {
      invalid++;
      continue;
    }
    if (nodes.size + ids.filter((id) => !nodes.has(id)).length > LIMIT) {
      omitted = Math.min(LIMIT, result.rows.length) - index;
      break;
    }
    let children = roots;
    for (const [depth, id] of ids.entries()) {
      let node = nodes.get(id);
      if (!node) {
        node = { id, name: valueLabel(path[depth] ?? null), value: 0, children: [] };
        nodes.set(id, node);
        children.push(node);
      }
      node.value += value;
      children = node.children;
    }
    rows.push(index);
  }
  return {
    defaults: roots.length
      ? { series: [{ id: primary, type, data: roots }] as ChartJson }
      : undefined,
    seriesTypes: [type],
    rows,
    warnings: [
      ...note(result, invalid),
      ...(omitted
        ? [`${omitted} rows were omitted to keep complete hierarchy paths within the chart limit.`]
        : []),
    ],
    drillField: chartRoleFields(block, "path")[0],
    nativeNavigation: true,
  };
}

function hasCycle(nodes: Set<string>, edges: { source: string; target: string }[]) {
  const incoming = new Map([...nodes].map((id) => [id, 0]));
  const outgoing = new Map<string, string[]>();
  for (const { source, target } of edges) {
    incoming.set(target, (incoming.get(target) ?? 0) + 1);
    const targets = outgoing.get(source) ?? [];
    targets.push(target);
    outgoing.set(source, targets);
  }
  const ready = [...nodes].filter((id) => !incoming.get(id));
  let visited = 0;
  for (let i = 0; i < ready.length; i++) {
    const id = ready[i];
    if (id === undefined) continue;
    visited++;
    for (const target of outgoing.get(id) ?? []) {
      const count = (incoming.get(target) ?? 0) - 1;
      incoming.set(target, count);
      if (count === 0) ready.push(target);
    }
  }
  return visited !== nodes.size;
}

export function relationshipTemplate(block: ChartBlock, result: QueryResult): TemplatePlot {
  const type = block.chart;
  const source = chartColumn(block, result, "source");
  const target = chartColumn(block, result, "target");
  const weight = chartColumn(block, result, "weight");
  const nodes = new Map<string, { id: string; name: string }>();
  const rows: number[] = [];
  const links: { source: string; target: string; value: number }[] = [];
  let invalid = 0;
  let omitted = 0;
  for (const [index, row] of result.rows.slice(0, LIMIT).entries()) {
    const from = row[source];
    const to = row[target];
    const value = weight < 0 ? 1 : asChartNumber(row[weight]);
    if (from == null || to == null || value === null || value < 0) {
      invalid++;
      continue;
    }
    const sourceId = JSON.stringify(from);
    const targetId = JSON.stringify(to);
    const fresh = new Set([sourceId, targetId].filter((id) => !nodes.has(id)));
    if (nodes.size + links.length + fresh.size + 1 > LIMIT) {
      omitted = Math.min(LIMIT, result.rows.length) - index;
      break;
    }
    nodes.set(sourceId, { id: sourceId, name: valueLabel(from) });
    nodes.set(targetId, { id: targetId, name: valueLabel(to) });
    links.push({ source: sourceId, target: targetId, value });
    rows.push(index);
  }
  const cyclic = type === "sankey" && hasCycle(new Set(nodes.keys()), links);
  return {
    defaults:
      links.length && !cyclic
        ? {
            series: [
              {
                id: primary,
                type,
                data: [...nodes.values()],
                links,
                ...(type === "graph" ? { layout: "circular", roam: true } : {}),
              },
            ] as ChartOptionObject[],
          }
        : undefined,
    seriesTypes: [type],
    rows,
    warnings: [
      ...note(result, invalid),
      ...(omitted
        ? [`${omitted} edges omitted to keep each edge and its endpoints within the chart limit.`]
        : []),
    ],
    error: cyclic
      ? "A Sankey diagram cannot lay out cycles. Available edges are shown below."
      : undefined,
    nativeNavigation: true,
  };
}
