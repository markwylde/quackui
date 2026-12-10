import {
  asChartNumber,
  chartModelSeriesId,
  chartPrimaryDataset,
  chartRoleFields,
  chartRoleSlots,
  type FoldIndex,
  foldIndex,
  newBlock,
  OTHER_LABEL,
  otherText,
  primaryChartDatasetId,
  type ResolvedChartMap,
  resolveChartMap,
  resultFieldFormat,
  type ThroughPoint,
  valueLabel,
} from "@quackui/report";
import type { ResolveChartOptionsInput } from "@quackui/report/chart-options";
import {
  type ChartAsset,
  type ChartBlock,
  type ChartOptionObject,
  isChartOptionObject,
  type QueryResult,
  type ResultValue,
} from "@quackui/shared";
import type { ECElementEvent, EChartsCoreOption } from "echarts/core";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { formatValue } from "../results";
import { type DrillHandler, TableView } from "../TableView";
import { ChartPlot, ChartRenderError } from "./ChartPlot";
import { modelDatasetRow } from "./chartDatasetProvenance";
import {
  type ChartSlotMemory,
  overrideChartColors,
  useChartPalette,
  useChartSlots,
  useChartSurface,
} from "./chartPalette";
import { chartText, type TooltipItem, tooltipTemplate } from "./chartRuntime";
import { legacyPalette } from "./legacyOptions";
import { SupplementalChartData } from "./SupplementalChartData";
import { templatePlot } from "./templateOptions";
import { styleTemplateSeries, templatePaletteIdentities } from "./templatePalette";
import { useResolvedChartOptions } from "./useResolvedChartOptions";

function useMap(asset: ChartAsset | undefined) {
  const [state, setState] = useState<{
    asset: ChartAsset;
    map?: ResolvedChartMap;
    error?: string;
  }>();
  useEffect(() => {
    let current = true;
    if (asset) {
      resolveChartMap(asset).then(
        (map) => current && setState({ asset, map }),
        (error: unknown) =>
          current &&
          setState({
            asset,
            error: error instanceof Error ? error.message : "Map could not be loaded.",
          }),
      );
    }
    return () => {
      current = false;
    };
  }, [asset]);
  return state?.asset === asset ? state : undefined;
}

/** "Other" for a folded field of a row, with what it combines; undefined when the row isn't. */
function otherCell(
  block: ChartBlock,
  other: FoldIndex,
  rowIndex: number,
  field: string,
): string | undefined {
  const values = other.count(rowIndex, field);
  if (values === undefined) return;
  const series = chartRoleFields(block, "split")[0] === field || block.series === field;
  return otherText(values, series ? "series" : "categories");
}

/** A template chart's default tooltip: each column of the row, in its effective format. */
export function rowTooltipText(
  block: ChartBlock,
  result: QueryResult,
  row: QueryResult["rows"][number],
): string {
  const at = result.rows.indexOf(row);
  const folds = foldIndex(result);
  return result.columns
    .map(({ id, label, kind, role }, index) => {
      const other = at >= 0 ? otherCell(block, folds, at, id) : undefined;
      if (other) return `${label}: ${other}`;
      const v = row[index] ?? null;
      const format = resultFieldFormat(block, result, id);
      return `${label}: ${format && v !== null ? formatValue(v, kind, role, format) : valueLabel(v)}`;
    })
    .join(" · ");
}

export function TemplateChart({
  block,
  result,
  title,
  drill,
  editing = false,
  slotMemory,
  onMark,
}: {
  block: ChartBlock;
  result: QueryResult;
  title: string;
  drill?: DrillHandler;
  /** A clicked mark's drill-through, with the hierarchy drill when there is one. */
  onMark?: (point: ThroughPoint, drill: (() => void) | undefined) => void;
  editing?: boolean;
  slotMemory?: ChartSlotMemory;
}) {
  const id = useId();
  const [showData, setShowData] = useState(false);
  const asset = block.chartConfig?.asset;
  const geographic = useMap(asset);
  const surface = useChartSurface();
  const plot = useMemo(
    () => templatePlot(block, result, geographic?.map, surface),
    [block, result, geographic?.map, surface],
  );
  const presetPalette = useChartPalette(block.chartConfig?.preset ?? "automatic");
  const palette = useMemo(
    () => overrideChartColors(presetPalette, block.chartConfig?.overrides?.color),
    [presetPalette, block.chartConfig?.overrides?.color],
  );
  const series = useMemo(() => {
    const series = Array.isArray(plot.defaults?.series) ? plot.defaults.series : [];
    return series.filter(isChartOptionObject);
  }, [plot]);
  const ids = useMemo(
    () => series.flatMap((entry) => (typeof entry.id === "string" ? [entry.id] : [])),
    [series],
  );
  const identities = useMemo(() => templatePaletteIdentities(series), [series]);
  const slots = useChartSlots(identities, block.chart, slotMemory);
  const resolutionInput = useMemo<ResolveChartOptionsInput | undefined>(() => {
    if (!plot.defaults) return;
    const scale = isChartOptionObject(plot.defaults.visualMap)
      ? plot.defaults.visualMap
      : undefined;
    const midpoint = block.chartConfig?.scaleMidpoint;
    const domain =
      scale &&
      midpoint !== undefined &&
      typeof scale.min === "number" &&
      typeof scale.max === "number"
        ? Math.max(1, Math.abs(scale.min - midpoint), Math.abs(scale.max - midpoint))
        : undefined;
    const spread =
      midpoint !== undefined &&
      domain !== undefined &&
      Number.isFinite(midpoint - domain) &&
      Number.isFinite(midpoint + domain)
        ? { min: midpoint - domain, max: midpoint + domain }
        : undefined;
    const defaults: ChartOptionObject = !palette
      ? { color: legacyPalette(surface), ...plot.defaults }
      : {
          ...plot.defaults,
          backgroundColor: palette.background,
          color: palette.categorical,
          textStyle: { color: palette.text },
          ...Object.fromEntries(
            ["xAxis", "yAxis", "singleAxis", "parallelAxis"].flatMap((axis) => {
              const value = plot.defaults?.[axis];
              const styleAxis = (entry: unknown) =>
                isChartOptionObject(entry)
                  ? {
                      ...entry,
                      axisLabel: {
                        color: palette.text,
                        ...(isChartOptionObject(entry.axisLabel) ? entry.axisLabel : {}),
                      },
                      axisLine: {
                        lineStyle: { color: palette.boundary },
                        ...(isChartOptionObject(entry.axisLine) ? entry.axisLine : {}),
                      },
                    }
                  : entry;
              return value === undefined
                ? []
                : [[axis, Array.isArray(value) ? value.map(styleAxis) : styleAxis(value)]];
            }),
          ),
          ...(scale
            ? {
                visualMap: {
                  ...scale,
                  ...spread,
                  inRange: {
                    color: spread ? palette.diverging : palette.sequential,
                    ...(isChartOptionObject(scale.inRange) ? scale.inRange : {}),
                  },
                  textStyle: { color: palette.text },
                },
              }
            : {}),
          series: series.map((entry) => styleTemplateSeries(entry, { palette, slots, surface })),
        };
    const primary =
      block.chartConfig?.overrides && defaults.xAxis && defaults.yAxis
        ? chartPrimaryDataset(result)
        : undefined;
    const numbers = (roles: Parameters<typeof chartRoleFields>[1][]) => {
      const fields = roles.flatMap((role) => chartRoleFields(block, role));
      const columns = fields.map((field) =>
        result.columns.findIndex((column) => column.id === field),
      );
      return plot.rows.flatMap((row) =>
        columns.flatMap((column) => {
          const value = asChartNumber(result.rows[row]?.[column]);
          return value === null ? [] : [value];
        }),
      );
    };
    const extent = (values: number[]): [number, number] => [
      values.reduce((min, value) => Math.min(min, value), 0),
      values.reduce((max, value) => Math.max(max, value), 0),
    ];
    return {
      defaults: { ...defaults, ...(primary ? { dataset: [primary.dataset] } : {}) },
      overrides: block.chartConfig?.overrides,
      modelSeriesIds: ids,
      allowedSeriesTypes: plot.seriesTypes,
      primaryDatasetId: primary ? primaryChartDatasetId : undefined,
      axisDomains: block.chartConfig?.overrides
        ? {
            "value-axis": extent(
              numbers(["values", "open", "close", "minimum", "maximum", "low", "high"]),
            ),
            "x-value-axis": extent(numbers(["x"])),
            "y-value-axis": extent(numbers(["y"])),
          }
        : undefined,
    };
  }, [plot, ids, series, slots, palette, surface, block, result]);
  const resolution = useResolvedChartOptions(resolutionInput);
  const table = useMemo(() => {
    const draft = newBlock("table", block.id, block.layout, block.tabId);
    return { ...draft, columns: result.columns.map(({ id }) => ({ field: id })) };
  }, [block.id, block.layout, block.tabId, result.columns]);
  const field = plot.drillField;
  const folds = useMemo(() => foldIndex(result), [result]);
  const canDrill = field && drill?.can(field);
  const rowForMark = useCallback(
    (event: Pick<ECElementEvent, "seriesId" | "dataIndex">) => {
      if (!event.seriesId || event.dataIndex === undefined) return;
      const indices =
        plot.markRows?.[event.seriesId] ??
        (event.seriesId === chartModelSeriesId("main") ? plot.rows : []);
      const row = indices[event.dataIndex];
      return row === undefined ? undefined : result.rows[row];
    },
    [plot, result.rows],
  );
  const selectMark = (event: ECElementEvent, readOption: () => EChartsCoreOption) => {
    if (plot.nativeNavigation) return;
    if (!onMark && (!field || !drill || !canDrill)) return;
    const row = rowForMark(event) ?? modelDatasetRow(readOption(), event, result);
    if (!row) return;
    // "Other" stands for many values: nothing to drill into, through or filter by.
    if (folds.row(result.rows.indexOf(row))) return;
    const context = Object.fromEntries(
      result.columns.map(({ id }, index) => [id, row[index] ?? null]),
    );
    const value = field ? context[field] : null;
    const drillTo =
      field && drill && canDrill && value != null
        ? () => drill.drill(field, value, context)
        : undefined;
    if (!onMark) return drillTo?.();
    const values = Object.fromEntries(
      result.columns.flatMap(({ id, role }, index) =>
        role === "dimension" ? [[id, row[index] ?? null]] : [],
      ),
    );
    // Without a split, each series is one measure: its rows are the ones listed.
    const slot = chartRoleFields(block, "split").length
      ? undefined
      : chartRoleSlots(block, "values").find(
          ({ id, field }) =>
            chartModelSeriesId(id) === event.seriesId ||
            chartModelSeriesId(field) === event.seriesId,
        );
    onMark({ measure: slot?.field ?? null, values }, drillTo);
  };
  const tooltip = useCallback(
    (event: TooltipItem, template?: string) => {
      const row = rowForMark(event);
      if (template)
        return tooltipTemplate(
          template,
          event,
          row
            ? (() => {
                // A custom tooltip reads "Other" in a folded column, never an empty value.
                const at = result.rows.indexOf(row);
                return Object.fromEntries(
                  result.columns.map(({ id, label }, index) => [
                    label,
                    folds.is(at, id) ? OTHER_LABEL : (row[index] ?? null),
                  ]),
                );
              })()
            : undefined,
        );
      return row
        ? rowTooltipText(block, result, row)
        : [event.seriesName, event.name, chartText(event.value)].filter(Boolean).join(" · ");
    },
    [block, result, rowForMark, folds],
  );
  const failed = !!(geographic?.error || plot.error || resolution?.ok === false);
  const shownRows =
    failed || !resolution || !plot.rows.length
      ? result.rows
      : (plot.dataViewRows ??
        plot.rows.flatMap((index) => (result.rows[index] ? [result.rows[index]] : [])));
  // The data view names "Other" with what it combines, and drills from no "Other" row: its rows
  // are told by their place in the view, never by their text.
  const otherShown = new Set<number>();
  const plottedRows = {
    ...result,
    rows: !folds.any
      ? shownRows
      : (() => {
          const at = new Map(result.rows.map((row, index) => [row, index]));
          return shownRows.map((row, shown) => {
            const index = at.get(row);
            if (index === undefined || !folds.row(index)) return row;
            otherShown.add(shown);
            return row.map((value, column): ResultValue => {
              const id = result.columns[column]?.id;
              return (id ? otherCell(block, folds, index, id) : undefined) ?? value;
            });
          });
        })(),
  };
  const allows = (row: number) => !otherShown.has(row);
  const options = resolution?.ok ? resolution.options : undefined;

  return (
    <figure
      aria-label={title}
      className="flex h-full min-h-40 flex-col"
      style={palette ? { backgroundColor: palette.background, color: palette.text } : undefined}
    >
      {/* Chart options still resolving: a printout waits for the final drawing. */}
      {resolutionInput && !resolution && <span data-print-pending="" hidden />}
      {geographic?.error ? (
        <p role="alert" className="px-3 py-2 text-xs text-red-700">
          {geographic.error}
        </p>
      ) : asset && !geographic ? (
        <p data-print-pending="" className="px-3 py-2 text-xs text-fg-3">
          Loading map…
        </p>
      ) : options ? (
        <ChartPlot
          resolveAt={resolution?.ok ? resolution.resolveAt : undefined}
          option={options}
          renderer={block.chartConfig?.renderer ?? "canvas"}
          map={geographic?.map}
          resetKey={result}
          onSeriesClick={canDrill || onMark ? selectMark : undefined}
          tooltip={tooltip}
          editing={editing}
        />
      ) : resolution?.ok === false ? (
        <ChartRenderError />
      ) : null}
      {plot.error && (
        <p role="alert" className="px-3 py-2 text-xs text-red-700">
          {plot.error}
        </p>
      )}
      {resolution?.ok === false &&
        resolution.issues.map((issue) => (
          <p key={`${issue.path}/${issue.message}`} className="px-3 py-1 text-xs text-red-700">
            {issue.path} — {issue.message}
          </p>
        ))}
      {(!asset || geographic?.map) &&
        plot.warnings.map((warning) => (
          <p key={warning} className="px-3 py-1 text-xs text-fg-3">
            {warning}
          </p>
        ))}
      {result.rows.length === 0 ? (
        <p className="px-3 py-2 text-xs text-fg-3">No data</p>
      ) : (
        <button
          type="button"
          aria-controls={id}
          aria-expanded={showData}
          onClick={() => setShowData((shown) => !shown)}
          className="print-hide mx-3 my-1 w-fit text-xs text-duck-700 underline"
        >
          {showData ? "Hide chart data" : "Show chart data"}
        </button>
      )}
      <div id={id} hidden={!showData} className="max-h-48 overflow-auto">
        {showData && (
          <TableView
            block={table}
            result={plottedRows}
            drill={
              drill
                ? {
                    ...drill,
                    can: (id) =>
                      (id === field || !!plot.drillFields?.includes(id)) && drill.can(id),
                    allows,
                  }
                : undefined
            }
          />
        )}
        {showData && resolution?.ok && <SupplementalChartData option={resolution.options} />}
      </div>
    </figure>
  );
}
