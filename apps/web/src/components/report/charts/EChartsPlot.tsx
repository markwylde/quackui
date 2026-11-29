import { createChartMapRegistry, type ResolvedChartMap } from "@quackui/report";
import { validateChartViewportWork } from "@quackui/report/chart-option-work";
import {
  type ChartOptionIssue,
  type ChartOptionObject,
  isChartOptionObject,
} from "@quackui/shared";
import {
  BarChart,
  BoxplotChart,
  CandlestickChart,
  ChordChart,
  CustomChart,
  EffectScatterChart,
  FunnelChart,
  GaugeChart,
  GraphChart,
  HeatmapChart,
  LineChart,
  LinesChart,
  MapChart,
  ParallelChart,
  PictorialBarChart,
  PieChart,
  RadarChart,
  SankeyChart,
  ScatterChart,
  SunburstChart,
  ThemeRiverChart,
  TreeChart,
  TreemapChart,
} from "echarts/charts";
import {
  AriaComponent,
  AxisPointerComponent,
  BrushComponent,
  CalendarComponent,
  DatasetComponent,
  DataZoomComponent,
  GeoComponent,
  GraphicComponent,
  GridComponent,
  LegendComponent,
  MarkAreaComponent,
  MarkLineComponent,
  MarkPointComponent,
  MatrixComponent,
  ParallelComponent,
  PolarComponent,
  RadarComponent,
  SingleAxisComponent,
  ThumbnailComponent,
  TimelineComponent,
  TitleComponent,
  ToolboxComponent,
  TooltipComponent,
  TransformComponent,
  VisualMapComponent,
} from "echarts/components";
import {
  type ECElementEvent,
  type EChartsCoreOption,
  type EChartsType,
  graphic,
  init,
  registerCustomSeries,
  registerMap,
  use,
} from "echarts/core";
import { LabelLayout } from "echarts/features";
import { CanvasRenderer, SVGRenderer } from "echarts/renderers";
import { useEffect, useRef, useState } from "react";
import { ChartRenderError } from "./ChartPlot";
import { useChartSurface } from "./chartPalette";
import { darkChartTheme } from "./chartTheme";
import type { ChartViewportSelection } from "./useResolvedChartOptions";

use([
  BarChart,
  BoxplotChart,
  CandlestickChart,
  ChordChart,
  CustomChart,
  EffectScatterChart,
  FunnelChart,
  GaugeChart,
  GraphChart,
  HeatmapChart,
  LineChart,
  LinesChart,
  MapChart,
  ParallelChart,
  PictorialBarChart,
  PieChart,
  RadarChart,
  SankeyChart,
  ScatterChart,
  SunburstChart,
  ThemeRiverChart,
  TreeChart,
  TreemapChart,
  AriaComponent,
  AxisPointerComponent,
  BrushComponent,
  CalendarComponent,
  DataZoomComponent,
  DatasetComponent,
  GeoComponent,
  GraphicComponent,
  GridComponent,
  LegendComponent,
  MarkAreaComponent,
  MarkLineComponent,
  MarkPointComponent,
  MatrixComponent,
  ParallelComponent,
  PolarComponent,
  RadarComponent,
  SingleAxisComponent,
  ThumbnailComponent,
  TimelineComponent,
  TitleComponent,
  ToolboxComponent,
  TooltipComponent,
  TransformComponent,
  VisualMapComponent,
  LabelLayout,
  CanvasRenderer,
  SVGRenderer,
]);
const register = createChartMapRegistry((id, geometry) => registerMap(id, geometry));
registerCustomSeries("quackuiRangeBar", ({ coordSys }, api) => {
  if (coordSys.type !== "cartesian2d") return null;
  const category = api.value(0);
  const [left, center] = api.coord([api.value(1), category]);
  const [right] = api.coord([api.value(2), category]);
  const size = api.size?.([0, 1]);
  if (left === undefined || right === undefined || center === undefined || !Array.isArray(size))
    return null;
  const height = (size[1] ?? 1) * 0.55;
  const clip = coordSys as unknown as { x: number; y: number; width: number; height: number };
  const shape = graphic.clipRectByRect(
    { x: left, y: center - height / 2, width: Math.max(right - left, 1), height },
    clip,
  );
  return shape ? { type: "rect", shape, style: { fill: api.visual("color") } } : null;
});

function withMapNames(option: EChartsCoreOption, map?: ResolvedChartMap) {
  if (!map) return option;
  const id = register(map);
  if (id === map.id) return option;
  function replace(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(replace);
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
          key,
          key === "map" && item === map?.id ? id : replace(item),
        ]),
      );
    }
    return value;
  }
  return replace(option) as EChartsCoreOption;
}

type Controls = {
  legend: { name: string; enabled: boolean }[];
  zoom: { start: number; end: number } | undefined;
};

const emptyControls: Controls = { legend: [], zoom: undefined };
const objects = (value: unknown) =>
  (Array.isArray(value) ? value : [value]).filter(isChartOptionObject);

/** The items a series puts in the legend one by one, or undefined when it is one entry itself. */
function legendItems(series: ChartOptionObject): unknown {
  switch (series.type) {
    case "pie":
    case "funnel":
    case "themeRiver":
    case "radar":
      return series.data ?? [];
    case "chord":
      return series.data ?? series.nodes ?? [];
    case "graph":
      return series.categories ?? [];
    default:
      return undefined;
  }
}

export function chartControls(chart: EChartsType): Controls {
  const options = chart.getOption();
  const legend = objects(options.legend).find(
    (entry) => entry.show !== false && entry.selectedMode !== false,
  );
  const labels = new Set<string>();
  if (legend) {
    const names = objects(options.series).flatMap((series) => {
      const items = legendItems(series);
      if (items) {
        return objects(items).flatMap((item) => (typeof item.name === "string" ? [item.name] : []));
      }
      return typeof series.name === "string" ? [series.name] : [];
    });
    for (const name of names) labels.add(name);
  }
  const selected = legend && isChartOptionObject(legend.selected) ? legend.selected : {};
  const zoom = objects(options.dataZoom).find((entry) => entry.disabled !== true);
  return {
    legend: [...labels].map((name) => ({ name, enabled: selected[name] !== false })),
    zoom: zoom
      ? {
          start: typeof zoom.start === "number" ? zoom.start : 0,
          end: typeof zoom.end === "number" ? zoom.end : 100,
        }
      : undefined,
  };
}

function interactionSignature(option: EChartsCoreOption) {
  const base = isChartOptionObject(option.baseOption) ? option.baseOption : option;
  return JSON.stringify({
    legend: objects(base.legend).map(({ id, selectedMode, selected }) => [
      id,
      selectedMode,
      selected,
    ]),
    zoom: objects(base.dataZoom).map(({ id, type, xAxisIndex, yAxisIndex, start, end }) => [
      id,
      type,
      xAxisIndex,
      yAxisIndex,
      start,
      end,
    ]),
  });
}

function preserveControls(chart: EChartsType, previous: Controls, current: Controls) {
  for (const { name, enabled } of previous.legend) {
    const active = current.legend.find((entry) => entry.name === name);
    if (active && active.enabled !== enabled) {
      chart.dispatchAction({ type: enabled ? "legendSelect" : "legendUnSelect", name });
    }
  }
  if (
    previous.zoom &&
    current.zoom &&
    (current.zoom.start !== previous.zoom.start || current.zoom.end !== previous.zoom.end)
  ) {
    chart.dispatchAction({ type: "dataZoom", ...previous.zoom });
  }
}

class ChartWorkError extends Error {}

function boundedPlotOption(
  option: EChartsCoreOption,
  viewport: { width: number; height: number },
): EChartsCoreOption {
  const issue = validateChartViewportWork(option as ChartOptionObject, viewport)[0];
  if (issue) throw new ChartWorkError(`${issue.path} — ${issue.message}`);
  return option;
}

function frameOption(option: EChartsCoreOption, frameIndex: number): EChartsCoreOption {
  if (Array.isArray(option.timeline)) {
    return {
      ...option,
      timeline: option.timeline.map((entry, index) =>
        index === 0 ? { ...entry, currentIndex: frameIndex } : entry,
      ),
    };
  }
  if (!option.timeline) return option;
  const timeline = { ...option.timeline, currentIndex: frameIndex };
  return { ...option, timeline };
}

export default function EChartsPlot({
  option,
  resolveAt,
  renderer,
  onSeriesClick,
  onSeriesContextMenu,
  map,
  keyboardInteractions = false,
}: {
  option: EChartsCoreOption;
  resolveAt?: (
    selection: ChartViewportSelection,
  ) => { ok: true; options: EChartsCoreOption } | { ok: false; issues: ChartOptionIssue[] };
  renderer: "canvas" | "svg";
  onSeriesClick?: (event: ECElementEvent, readOption: () => EChartsCoreOption) => void;
  onSeriesContextMenu?: (event: ECElementEvent) => void;
  keyboardInteractions?: boolean;
  map?: ResolvedChartMap;
}) {
  const surface = useChartSurface();
  const host = useRef<HTMLDivElement>(null);
  const instance = useRef<EChartsType | null>(null);
  const retryWithCurrentOption = useRef<(() => void) | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const lastError = useRef<string | null>(null);
  const frame = useRef<number | undefined>(undefined);
  const failed = error !== null;
  const [controls, setControls] = useState<Controls>(emptyControls);
  const priorControls = useRef<Controls>(emptyControls);
  const priorSignature = useRef("");
  const current = useRef({
    option,
    resolveAt,
    onSeriesClick,
    onSeriesContextMenu,
    map,
    keyboardInteractions,
  });

  useEffect(() => {
    current.current = {
      option,
      resolveAt,
      onSeriesClick,
      onSeriesContextMenu,
      map,
      keyboardInteractions,
    };
  }, [option, resolveAt, onSeriesClick, onSeriesContextMenu, map, keyboardInteractions]);

  const updateControls = useRef((chart: EChartsType) => {
    const state = current.current.keyboardInteractions ? chartControls(chart) : emptyControls;
    priorControls.current = state;
    setControls((previous) =>
      JSON.stringify(previous) === JSON.stringify(state) ? previous : state,
    );
  });

  const apply = useRef((chart: EChartsType, option: EChartsCoreOption, map?: ResolvedChartMap) => {
    const nextSignature = interactionSignature(option);
    // Drawing until ECharts says it has finished (the print page waits for this).
    if (host.current) host.current.dataset.chartState = "drawing";
    chart.setOption(withMapNames(option, map), { notMerge: true });
    if (current.current.keyboardInteractions && nextSignature === priorSignature.current) {
      preserveControls(chart, priorControls.current, chartControls(chart));
    }
    priorSignature.current = nextSignature;
    updateControls.current(chart);
  });

  const selectOption = useRef(
    (
      next: EChartsCoreOption,
      viewport: { width: number; height: number },
      resolve = current.current.resolveAt,
    ) => {
      if (!resolve) return boundedPlotOption(next, viewport);
      const base = isChartOptionObject(next.baseOption) ? next.baseOption : next;
      const firstTimeline = objects(base.timeline)[0];
      const declared =
        typeof firstTimeline?.currentIndex === "number" ? firstTimeline.currentIndex : 0;
      const frameIndex = Array.isArray(next.options)
        ? Math.max(0, Math.min(frame.current ?? declared, next.options.length - 1))
        : 0;
      const selected = resolve({ viewport, frameIndex });
      if (!selected.ok) {
        const issue = selected.issues[0];
        throw new ChartWorkError(issue ? `${issue.path} — ${issue.message}` : "");
      }
      return boundedPlotOption(frameOption(selected.options, frameIndex), viewport);
    },
  );

  const recordResult = useRef((failure: string | null) => {
    lastError.current = failure;
    setError(failure);
  });
  const recordError = useRef((cause: unknown) => {
    if (host.current) host.current.dataset.chartState = "failed";
    instance.current?.dispose();
    instance.current = null;
    recordResult.current(cause instanceof ChartWorkError ? cause.message : "");
  });

  useEffect(() => {
    const chart = instance.current;
    if (!chart) {
      retryWithCurrentOption.current?.();
      return;
    }
    try {
      const selected = selectOption.current(
        option,
        {
          width: chart.getWidth(),
          height: chart.getHeight(),
        },
        resolveAt,
      );
      apply.current(chart, selected, map);
      recordResult.current(null);
    } catch (cause) {
      recordError.current(cause);
    }
  }, [option, resolveAt, map]);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    recordResult.current(null);
    let previousViewport: { width: number; height: number } | undefined;
    const resize = (force = false) => {
      const viewport = { width: element.clientWidth, height: element.clientHeight };
      if (!viewport.width || !viewport.height) return;
      if (
        !force &&
        lastError.current !== null &&
        previousViewport?.width === viewport.width &&
        previousViewport.height === viewport.height
      )
        return;
      previousViewport = viewport;
      try {
        const active = instance.current;
        if (
          active &&
          active.getWidth() === viewport.width &&
          active.getHeight() === viewport.height &&
          lastError.current === null
        )
          return;
        const selected = selectOption.current(current.current.option, viewport);
        if (active) {
          if (current.current.resolveAt || lastError.current !== null) {
            active.clear();
            active.resize();
            apply.current(active, selected, current.current.map);
          } else {
            active.resize();
            if (Array.isArray(current.current.option.media)) updateControls.current(active);
          }
          recordResult.current(null);
          return;
        }
        const chart = init(element, surface === "dark" ? darkChartTheme : undefined, { renderer });
        instance.current = chart;
        chart.on("click", "series", (event) =>
          current.current.onSeriesClick?.(event, () => chart.getOption()),
        );
        chart.on("contextmenu", "series", (event) => current.current.onSeriesContextMenu?.(event));
        chart.on("finished", () => {
          if (instance.current === chart) element.dataset.chartState = "drawn";
        });
        chart.on("legendselectchanged", () => updateControls.current(chart));
        chart.on("datazoom", () => updateControls.current(chart));
        chart.on("timelinechanged", (event) => {
          if (
            !current.current.resolveAt ||
            !isChartOptionObject(event) ||
            typeof event.currentIndex !== "number" ||
            !Number.isSafeInteger(event.currentIndex)
          )
            return;
          frame.current = event.currentIndex;
          queueMicrotask(() => {
            if (instance.current !== chart) return;
            try {
              const effective = selectOption.current(current.current.option, {
                width: chart.getWidth(),
                height: chart.getHeight(),
              });
              apply.current(chart, effective, current.current.map);
              recordResult.current(null);
            } catch (cause) {
              recordError.current(cause);
            }
          });
        });
        apply.current(chart, selected, current.current.map);
        recordResult.current(null);
      } catch (cause) {
        recordError.current(cause);
      }
    };
    retryWithCurrentOption.current = () => resize(true);
    const observer = new ResizeObserver(() => resize());
    observer.observe(element);
    resize();
    return () => {
      retryWithCurrentOption.current = undefined;
      observer.disconnect();
      instance.current?.dispose();
      instance.current = null;
    };
  }, [renderer, surface]);

  const zoom = (direction: "in" | "out" | "reset") => {
    const chart = instance.current;
    if (!chart || !controls.zoom) return;
    const { start, end } = controls.zoom;
    const shift = direction === "in" ? 5 : -5;
    chart.dispatchAction({
      type: "dataZoom",
      start: direction === "reset" ? 0 : Math.max(0, start + shift),
      end: direction === "reset" ? 100 : Math.min(100, end - shift),
    });
  };
  return (
    <>
      <div className="relative min-h-24 w-full flex-1">
        <div
          ref={host}
          data-chart-renderer={renderer}
          data-chart-state="drawing"
          aria-hidden
          className={failed ? "invisible absolute inset-0" : "absolute inset-0"}
        />
        {failed && <ChartRenderError detail={error ?? undefined} />}
      </div>
      {keyboardInteractions && !failed && (controls.legend.length > 0 || controls.zoom) && (
        <nav
          aria-label="Chart controls"
          className="flex shrink-0 flex-wrap gap-2 px-3 py-1 text-xs text-fg-3"
        >
          {controls.legend.length > 0 && (
            <details>
              <summary className="cursor-pointer">Legend controls</summary>
              <ul className="max-h-20 overflow-auto">
                {controls.legend.map(({ name, enabled }) => (
                  <li key={name}>
                    <button
                      type="button"
                      aria-pressed={enabled}
                      className="underline"
                      onClick={() => {
                        instance.current?.dispatchAction({ type: "legendToggleSelect", name });
                      }}
                    >
                      {name}
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {controls.zoom && (
            <>
              <button
                type="button"
                className="underline disabled:no-underline"
                disabled={controls.zoom.end - controls.zoom.start <= 15}
                onClick={() => zoom("in")}
              >
                Zoom in
              </button>
              <button
                type="button"
                className="underline disabled:no-underline"
                disabled={controls.zoom.start === 0 && controls.zoom.end === 100}
                onClick={() => zoom("out")}
              >
                Zoom out
              </button>
              <button type="button" className="underline" onClick={() => zoom("reset")}>
                Reset zoom
              </button>
            </>
          )}
        </nav>
      )}
    </>
  );
}
