import {
  type ChartData,
  categoryKey,
  chartModelSeriesId,
  chartPrimaryDataset,
  isOtherRow,
  OTHER_KEY,
  otherNotes,
  otherText,
  primaryChartDatasetId,
} from "@quackui/report";
import type { ResolveChartOptionsInput } from "@quackui/report/chart-options";
import {
  type ChartConfig,
  type ChartOptionObject,
  type ChartType,
  isChartOptionObject,
  type QueryResult,
  type ResultValue,
} from "@quackui/shared";
import type { ECElementEvent, EChartsCoreOption } from "echarts/core";
import { type ReactNode, useCallback, useId, useMemo, useState } from "react";
import { ChartPlot, ChartRenderError } from "./ChartPlot";
import { modelDatasetRow } from "./chartDatasetProvenance";
import {
  type ChartSlotMemory,
  chartSlot,
  otherColor,
  overrideChartColors,
  useChartPalette,
  useChartSlots,
  useChartSurface,
} from "./chartPalette";
import { chartText, type TooltipItem, tooltipTemplate } from "./chartRuntime";
import { chartMark, legacyOption, legacyPalette, type Mark } from "./legacyOptions";
import { SupplementalChartData } from "./SupplementalChartData";
import { useResolvedChartOptions } from "./useResolvedChartOptions";

export type ChartParts = {
  measures: string[];
  bySeries: boolean;
  selectMeasure?: (field: string) => void;
  contextMeasure?: (field: string) => void;
};

type LegendItem = { label: string; color: string; extra?: string; key?: string };

function Legend({
  items,
  part,
  itemPart,
}: {
  items: LegendItem[];
  /** The part the whole legend is (a series dimension, or a pie's categories). */
  part?: "legend" | "axis";
  /** Items are value series: each is its own part. */
  itemPart?: boolean;
}) {
  return (
    <ul
      aria-label="Chart legend"
      data-part={part}
      className="mt-2 flex shrink-0 flex-wrap gap-x-4 px-3 gap-y-1 text-xs text-stone-600"
    >
      {items.map((it) => (
        <li
          key={it.key ?? it.label}
          className="flex items-center gap-1.5"
          {...(itemPart && it.key ? { "data-part": "value", "data-field": it.key } : {})}
        >
          <span className="inline-block size-2.5 rounded-sm" style={{ background: it.color }} />
          {it.label}
          {it.extra && <span className="text-stone-400">{it.extra}</span>}
        </li>
      ))}
    </ul>
  );
}

/** A chart with its legend, notes and a hidden data table as its text equivalent. */
export function Chart({
  type,
  data,
  title,
  drill,
  parts,
  config,
  slotMemory,
  result,
  resultRefs,
  renderer = config?.renderer ?? "canvas",
  onMark,
}: {
  type: ChartType;
  data: ChartData;
  title: string;
  /** Set in the builder: tags the axis, legend and series as selectable parts. */
  parts?: ChartParts;
  config?: ChartConfig;
  slotMemory?: ChartSlotMemory;
  result?: QueryResult;
  resultRefs?: { category: string; series?: string };
  renderer?: "canvas" | "svg";
  /** `bySeries`: the block has a series dimension, whose value a drill also captures. */
  drill?: {
    can: boolean;
    /** A click selects the mark to filter other blocks rather than drilling. */
    selects?: boolean;
    bySeries?: boolean;
    onDrill: (value: ResultValue, series: ResultValue | undefined) => void;
  };
  /**
   * A clicked mark's drill-through: its measure (null for the block's first) and category and
   * series values, with the hierarchy drill when there is one to offer alongside.
   */
  onMark?: (
    mark: { measure: string | null; category: ResultValue; series: ResultValue | undefined },
    drill: (() => void) | undefined,
  ) => void;
}) {
  const [showData, setShowData] = useState(false);
  const bySeries = !!drill?.bySeries && type !== "pie";
  const verb = drill?.selects ? "Filter other blocks by" : "Drill into";
  const activate = useCallback(
    ({ category, series }: Mark) => {
      const field = parts?.bySeries ? parts.measures[0] : data.series[series]?.key;
      if (field) parts?.selectMeasure?.(field);
      const row = data.categories[category];
      if (!row) return;
      // "Other" stands for many values: nothing to drill into, through or filter by.
      if (row.other || data.series[series]?.other) return;
      const split = bySeries ? (data.series[series]?.value ?? null) : undefined;
      const drillTo = drill?.can ? () => drill.onDrill(row.value, split) : undefined;
      if (onMark)
        onMark(
          {
            measure: drill?.bySeries ? null : (data.series[series]?.key ?? null),
            category: row.value,
            series: drill?.bySeries ? (data.series[series]?.value ?? null) : undefined,
          },
          drillTo,
        );
      else drillTo?.();
    },
    [data, bySeries, drill, parts, onMark],
  );
  const interactive = !!(drill?.can || parts?.selectMeasure || onMark);
  const presetPalette = useChartPalette(config?.preset ?? "legacy");
  const palette = useMemo(
    () => overrideChartColors(presetPalette, config?.overrides?.color),
    [presetPalette, config?.overrides?.color],
  );
  const surface = useChartSurface();
  const identities = useMemo(
    () =>
      type === "pie"
        ? data.categories
            .filter((category) => !category.other)
            .map((category) => categoryKey(category))
            .sort()
        : parts?.bySeries || bySeries
          ? data.series
              .filter((series) => !series.other)
              .map((series) => series.key)
              .sort()
          : data.series.map((series) => series.key),
    [type, data, bySeries, parts?.bySeries],
  );
  const slots = useChartSlots(identities, type, slotMemory);
  const option = useMemo(
    () => legacyOption(type, data, interactive, palette ? { palette, slots } : undefined, surface),
    [type, data, interactive, palette, slots, surface],
  );
  const resolutionInput = useMemo<ResolveChartOptionsInput | undefined>(() => {
    if (!config?.overrides) return;
    const series = Array.isArray(option.series) ? option.series : [];
    const defaults = JSON.parse(JSON.stringify(option)) as ChartOptionObject;
    const primary = result && type !== "pie" ? chartPrimaryDataset(result) : undefined;
    const numbers = data.series.flatMap((series) =>
      series.points.flatMap((point) => (point.value == null ? [] : [point.value])),
    );
    const rowIds = data.categories.map(categoryKey);
    const modelSeriesIds = series.flatMap((series) =>
      typeof series.id === "string" ? [series.id] : [],
    );
    return {
      defaults: { ...defaults, ...(primary ? { dataset: [primary.dataset] } : {}) },
      overrides: config.overrides,
      modelSeriesIds,
      primaryDatasetId: primary ? primaryChartDatasetId : undefined,
      itemIdsBySeries:
        type === "pie" ? undefined : Object.fromEntries(modelSeriesIds.map((id) => [id, rowIds])),
      axisDomains: { "value-axis": [Math.min(0, ...numbers), Math.max(0, ...numbers)] },
      allowedSeriesTypes: [type === "column" ? "bar" : type],
    };
  }, [config?.overrides, option, type, result, data]);
  const resolution = useResolvedChartOptions(resolutionInput);
  const effectiveOption = useMemo(
    () => (resolution?.ok ? resolution.options : option),
    [resolution, option],
  );
  const colorFor = (id: string, index: number) => {
    if (id === OTHER_KEY) return otherColor(surface);
    const slot = palette ? chartSlot(slots, id) : index;
    const colors = palette?.categorical ?? legacyPalette(surface);
    return colors[slot % colors.length] as string;
  };
  const markFor = useCallback(
    (event: TooltipItem) => {
      const series = data.series.findIndex(
        (series) => chartModelSeriesId(series.key) === event.seriesId,
      );
      return chartMark(type, data, series, event.dataIndex);
    },
    [type, data],
  );
  const selectMark = useCallback(
    (event: ECElementEvent, readOption: () => EChartsCoreOption) => {
      const mark = markFor(event);
      if (mark) {
        activate(mark);
        return;
      }
      if (!result || !resultRefs || !(drill?.can || onMark)) return;
      const row = modelDatasetRow(readOption(), event, result);
      const category = result.columns.findIndex(({ id }) => id === resultRefs.category);
      const split = result.columns.findIndex(({ id }) => id === resultRefs.series);
      if (!row || category < 0) return;
      if (isOtherRow(result, result.rows.indexOf(row))) return;
      const value = row[category] ?? null;
      const series = split >= 0 ? (row[split] ?? null) : undefined;
      const drillTo = drill?.can ? () => drill.onDrill(value, series) : undefined;
      const measure = bySeries
        ? null
        : (data.series.find(({ key }) => chartModelSeriesId(key) === event.seriesId)?.key ?? null);
      if (onMark) onMark({ measure, category: value, series }, drillTo);
      else drillTo?.();
    },
    [markFor, activate, result, resultRefs, drill, onMark, bySeries, data],
  );
  const contextMark = useCallback(
    (event: ECElementEvent) => {
      const mark = markFor(event);
      if (!mark) return;
      const field = parts?.bySeries ? parts.measures[0] : data.series[mark.series]?.key;
      if (field) parts?.contextMeasure?.(field);
    },
    [markFor, data, parts],
  );
  const tooltip = useCallback(
    (event: TooltipItem, template?: string) => {
      const mark = markFor(event);
      if (template)
        return tooltipTemplate(template, {
          ...event,
          value: mark ? (data.series[mark.series]?.points[mark.category]?.text ?? "") : event.value,
        });
      if (!mark)
        return [event.seriesName, event.name, chartText(event.value)].filter(Boolean).join(" · ");
      const category = data.categories[mark.category];
      const series = data.series[mark.series];
      const point = series?.points[mark.category];
      const categoryLabel = category?.other
        ? otherText(data.other.categories, "categories")
        : category?.label;
      const seriesLabel = series?.other ? otherText(data.other.series, "series") : series?.label;
      if (type === "pie") {
        const total = (series?.points ?? []).reduce(
          (sum, point) => sum + Math.max(0, point.value ?? 0),
          0,
        );
        return `${categoryLabel}: ${point?.text} (${(((point?.value ?? 0) / total) * 100).toFixed(1)}%)`;
      }
      return `${categoryLabel} · ${seriesLabel}: ${point?.text}`;
    },
    [markFor, data, type],
  );
  const notes: ReactNode[] = [];
  if (data.nonNumeric.length)
    notes.push(
      `${data.nonNumeric.join(", ")} ${data.nonNumeric.length === 1 ? "isn't" : "aren't"} numeric and can't be charted.`,
    );
  if (data.categories.length < data.totalCategories)
    notes.push(`Showing ${data.categories.length} of ${data.totalCategories} categories.`);
  if (data.series.length < data.totalSeries)
    notes.push(`Showing ${data.series.length} of ${data.totalSeries} series.`);
  notes.push(...otherNotes(data.other));
  if (data.dropped)
    notes.push(
      `${data.dropped} negative value${data.dropped === 1 ? "" : "s"} left out of the pie.`,
    );
  const pieTotal =
    type === "pie"
      ? (data.series[0]?.points ?? []).reduce((a, p) => a + Math.max(0, p.value ?? 0), 0)
      : 0;
  if (type === "pie" && data.categories.length && pieTotal <= 0)
    notes.push("Nothing to show: the values aren't positive.");
  if (type === "pie" && data.categories.length < data.totalCategories)
    notes.push("Percentages are of the slices shown.");

  const authoredLegend = effectiveOption.legend;
  const legendOptions = (Array.isArray(authoredLegend) ? authoredLegend : [authoredLegend]).filter(
    isChartOptionObject,
  );
  const legendHidden = legendOptions.some(
    (option) => option.id === "legend" && option.show === false,
  );
  const legacyLegend =
    type === "pie"
      ? data.categories
          .map((c, i) => ({ c, i, v: data.series[0]?.points[i]?.value ?? 0 }))
          .filter((x) => x.v > 0)
          .map(({ c, i, v }) => ({
            label: c.label,
            key: categoryKey(c),
            color: colorFor(categoryKey(c), i),
            extra: pieTotal > 0 ? `${((v / pieTotal) * 100).toFixed(1)}%` : undefined,
          }))
      : data.series.length > 1
        ? data.series.map((s, i) => ({
            label: s.label,
            key: s.key,
            color: colorFor(s.key, i),
          }))
        : [];
  const dataId = useId();
  return (
    <figure
      aria-label={title}
      className="flex h-full min-h-40 flex-col"
      style={palette ? { backgroundColor: palette.background, color: palette.text } : undefined}
    >
      {/* Chart options still resolving: a printout waits for the final drawing. */}
      {resolutionInput && !resolution && <span data-print-pending="" hidden />}
      {data.categories.length === 0 ? (
        <p className="py-8 text-center text-sm text-stone-400">No data</p>
      ) : resolution?.ok === false ? (
        <>
          <ChartRenderError />
          {resolution.issues.map(({ path, message }) => (
            <p key={`${path}/${message}`} className="px-3 py-1 text-xs">
              {path} — {message}
            </p>
          ))}
        </>
      ) : type !== "pie" || pieTotal > 0 ? (
        <ChartPlot
          resolveAt={resolution?.ok ? resolution.resolveAt : undefined}
          resetKey={data}
          option={effectiveOption}
          renderer={renderer}
          onSeriesClick={interactive ? selectMark : undefined}
          onSeriesContextMenu={parts?.contextMeasure ? contextMark : undefined}
          tooltip={tooltip}
          editing={!!parts}
          compactValueAxis
        />
      ) : null}
      {legacyLegend.length > 0 && !legendHidden && (!palette || !!parts) && (
        <Legend
          items={legacyLegend}
          part={
            parts ? (type === "pie" ? "axis" : parts.bySeries ? "legend" : undefined) : undefined
          }
          itemPart={!!parts && type !== "pie" && !parts.bySeries}
        />
      )}
      {notes.map((n, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: notes are positional
        <p key={i} className="mt-1 text-xs text-stone-500">
          {n}
        </p>
      ))}
      {data.categories.length > 0 && (
        <button
          type="button"
          aria-expanded={showData}
          aria-controls={dataId}
          onClick={() => setShowData((shown) => !shown)}
          className="print-hide mx-3 my-1 w-fit text-xs text-duck-700 underline"
        >
          {showData ? "Hide chart data" : "Show chart data"}
        </button>
      )}
      <div
        id={dataId}
        className={
          showData
            ? "max-h-48 overflow-auto px-3 text-xs"
            : "sr-only focus-within:not-sr-only focus-within:max-h-48 focus-within:overflow-auto"
        }
      >
        <table>
          <caption>{title}</caption>
          <thead>
            <tr>
              <th>Category</th>
              {data.series.map((s) => (
                <th key={s.key}>{s.other ? otherText(data.other.series, "series") : s.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.categories.map((c, i) => (
              <tr key={categoryKey(c)}>
                <th scope="row">
                  {drill?.can &&
                  !bySeries &&
                  !c.other &&
                  (type !== "pie" || (data.series[0]?.points[i]?.value ?? 0) > 0) ? (
                    <button
                      type="button"
                      className="underline"
                      aria-label={`${verb} ${c.label}`}
                      onClick={() => activate({ category: i, series: 0 })}
                    >
                      {c.label}
                    </button>
                  ) : c.other ? (
                    otherText(data.other.categories, "categories")
                  ) : (
                    c.label
                  )}
                </th>
                {data.series.map((s, series) => {
                  const point = s.points[i];
                  return (
                    <td key={s.key} className="px-2 text-right">
                      {drill?.can &&
                      bySeries &&
                      !c.other &&
                      !s.other &&
                      point?.value !== null &&
                      point?.value !== undefined ? (
                        <button
                          type="button"
                          className="underline"
                          aria-label={`${verb} ${c.label} · ${s.label}`}
                          onClick={() => activate({ category: i, series })}
                        >
                          {point.text}
                        </button>
                      ) : (
                        point?.text
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        {showData && resolution?.ok && <SupplementalChartData option={resolution.options} />}
      </div>
    </figure>
  );
}
