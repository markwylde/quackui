import { chartModelSeriesId } from "@quackui/report";
import {
  CHART_PRESETS,
  CHART_TEMPLATES,
  type ChartBlock,
  type ChartConfig,
  type ChartJson,
  type ChartOptionObject,
  defaultChartConfig,
  isChartOptionObject,
  isLegacyChartType,
} from "@quackui/shared";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { useChartPalette, useChartSurface } from "./chartPalette";
import { legacyPalette } from "./legacyOptions";

const presetLabel = {
  automatic: "Automatic",
  legacy: "Legacy",
  harbour: "Harbour",
  orchid: "Orchid",
  terracotta: "Terracotta",
};

function NumericSetting({
  label,
  value,
  min,
  max,
  onCommit,
}: {
  label: string;
  value: number | undefined;
  min?: number;
  max?: number;
  onCommit: (value: number | undefined) => void;
}) {
  const id = useId();
  return (
    <label htmlFor={id} className="block space-y-1">
      <span>{label}</span>
      <Input
        key={value}
        id={id}
        type="number"
        min={min}
        max={max}
        step="any"
        defaultValue={value}
        placeholder="Preset default"
        onBlur={(event) => {
          const next = event.target.value === "" ? undefined : event.target.valueAsNumber;
          if (
            next === value ||
            (next !== undefined &&
              (!Number.isFinite(next) ||
                (min !== undefined && next < min) ||
                (max !== undefined && next > max)))
          ) {
            event.target.value = value === undefined ? "" : String(value);
            return;
          }
          onCommit(next);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
    </label>
  );
}

export function ChartAppearance({
  block,
  set,
}: {
  block: ChartBlock;
  set: (block: ChartBlock) => void;
}) {
  const id = useId();
  const config = block.chartConfig ?? defaultChartConfig("legacy");
  const overrides = config.overrides ?? {};
  const palette = useChartPalette(config.preset);
  const surface = useChartSurface();
  const apply = (patch: Partial<ChartConfig>) =>
    set({ ...block, chartConfig: { ...config, ...patch } });
  const style = (key: string, componentId: string) => {
    const entries = Array.isArray(overrides[key]) ? overrides[key] : [overrides[key]];
    return entries.filter(isChartOptionObject).find((entry) => entry.id === componentId) ?? {};
  };
  const applyStyle = (key: string, componentId: string, next: ChartOptionObject) => {
    const previous = Array.isArray(overrides[key])
      ? overrides[key]
      : overrides[key]
        ? [overrides[key]]
        : [];
    const entries = previous.filter(
      (entry) => !isChartOptionObject(entry) || entry.id !== componentId,
    );
    if (Object.keys(next).length) entries.push({ ...next, id: componentId });
    const draft = { ...overrides };
    if (entries.length) draft[key] = entries;
    else delete draft[key];
    apply({ overrides: Object.keys(draft).length ? draft : undefined });
  };
  const setNested = (
    key: string,
    componentId: string,
    group: string,
    attribute: string,
    value?: ChartJson,
  ) => {
    const { id: _id, ...outer } = style(key, componentId);
    const attributes = isChartOptionObject(outer[group]) ? { ...outer[group] } : {};
    if (value === undefined) delete attributes[attribute];
    else attributes[attribute] = value;
    if (Object.keys(attributes).length) outer[group] = attributes;
    else delete outer[group];
    applyStyle(key, componentId, outer);
  };
  const nested = (key: string, componentId: string, group: string, attribute: string) => {
    const value = style(key, componentId)[group];
    return isChartOptionObject(value) ? value[attribute] : undefined;
  };
  const rootStyle = (group: string, attribute: string, value?: ChartJson) => {
    const draft = { ...overrides };
    const previous = isChartOptionObject(draft[group]) ? { ...draft[group] } : {};
    if (value === undefined) delete previous[attribute];
    else previous[attribute] = value;
    if (Object.keys(previous).length) draft[group] = previous;
    else delete draft[group];
    apply({ overrides: Object.keys(draft).length ? draft : undefined });
  };
  const setShown = (key: string, componentId: string, value: string) => {
    const { id: _id, show: _show, ...other } = style(key, componentId);
    applyStyle(key, componentId, value === "" ? other : { ...other, show: value === "show" });
  };
  const showStatus = (key: string, componentId: string) => {
    const value = style(key, componentId).show;
    return value === undefined ? "" : value ? "show" : "hide";
  };
  const axis = [
    "bar",
    "line",
    "barLine",
    "candlestick",
    "boxplot",
    "pictorialBar",
    "custom",
  ].includes(CHART_TEMPLATES[block.chart].series);
  const legend = showStatus("legend", "legend");
  const tooltip = showStatus("tooltip", "tooltip");
  const horizontal =
    block.chart === "bar" || block.chart === "stackedBar" || block.chart === "rangeBar";
  const axisKey = horizontal ? "yAxis" : "xAxis";

  const body = isChartOptionObject(overrides.textStyle) ? overrides.textStyle : {};
  const axisSize = nested(axisKey, "category-axis", "axisLabel", "fontSize");
  const heat =
    ["map", "heatmap", "calendarHeatmap"].includes(block.chart) && config.preset !== "legacy";
  const cartesian = axis || ["scatter", "effectScatter", "bubble", "heatmap"].includes(block.chart);
  const zoom = style("dataZoom", "reader-zoom").type === "inside";
  const split = !!(block.series || block.bindings?.split?.length);
  const valueSlot = isLegacyChartType(block.chart)
    ? block.measures[0]
    : block.bindings?.values?.[0]?.id;
  const primary = chartModelSeriesId(
    valueSlot &&
      (isLegacyChartType(block.chart) ||
        [
          "area",
          "stackedBar",
          "stackedColumn",
          "stackedArea",
          "pictorialBar",
          "mixed",
          "doughnut",
          "funnel",
        ].includes(block.chart))
      ? valueSlot
      : "main",
  );
  const showLabels = nested("series", primary, "label", "show");
  const styleSeries =
    !split &&
    [
      "bar",
      "line",
      "barLine",
      "pie",
      "pictorialBar",
      "funnel",
      "scatter",
      "effectScatter",
    ].includes(CHART_TEMPLATES[block.chart].series);
  return (
    <div className="space-y-2 text-xs">
      <label htmlFor={`${id}-preset`} className="block">
        Preset
      </label>
      <div className="flex gap-1">
        <Select
          id={`${id}-preset`}
          value={config.preset}
          onChange={(event) => {
            const preset = CHART_PRESETS.find((preset) => preset === event.target.value);
            if (preset) apply({ preset });
          }}
        >
          {CHART_PRESETS.map((preset) => (
            <option key={preset} value={preset}>
              {presetLabel[preset]}
            </option>
          ))}
        </Select>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={config.preset === "automatic"}
          onClick={() => apply({ preset: "automatic" })}
        >
          Reset preset
        </Button>
      </div>
      <label htmlFor={`${id}-renderer`} className="block">
        Renderer
      </label>
      <Select
        id={`${id}-renderer`}
        value={config.renderer ?? "canvas"}
        onChange={(event) => apply({ renderer: event.target.value === "svg" ? "svg" : undefined })}
      >
        <option value="canvas">Canvas</option>
        <option value="svg">SVG</option>
      </Select>
      <label htmlFor={`${id}-legend`} className="block">
        Legend
      </label>
      <Select
        id={`${id}-legend`}
        value={legend}
        onChange={(event) => setShown("legend", "legend", event.target.value)}
      >
        <option value="">Preset default</option>
        <option value="show">Show</option>
        <option value="hide">Hide</option>
      </Select>
      <label htmlFor={`${id}-tooltip`} className="block">
        Tooltips
      </label>
      <Select
        id={`${id}-tooltip`}
        value={tooltip}
        onChange={(event) => setShown("tooltip", "tooltip", event.target.value)}
      >
        <option value="">Preset default</option>
        <option value="show">Show</option>
        <option value="hide">Hide</option>
      </Select>
      {axis && (
        <>
          <label htmlFor={`${id}-axis`} className="block">
            Category axis
          </label>
          <Select
            id={`${id}-axis`}
            value={showStatus(axisKey, "category-axis")}
            onChange={(event) => setShown(axisKey, "category-axis", event.target.value)}
          >
            <option value="">Preset default</option>
            <option value="show">Show</option>
            <option value="hide">Hide</option>
          </Select>
        </>
      )}
      <NumericSetting
        label="Text size"
        min={6}
        max={64}
        value={typeof body.fontSize === "number" ? body.fontSize : undefined}
        onCommit={(value) => rootStyle("textStyle", "fontSize", value)}
      />
      {axis && (
        <NumericSetting
          label="Category label size"
          min={6}
          max={64}
          value={typeof axisSize === "number" ? axisSize : undefined}
          onCommit={(value) => setNested(axisKey, "category-axis", "axisLabel", "fontSize", value)}
        />
      )}
      {heat && (
        <NumericSetting
          label="Colour scale midpoint"
          value={config.scaleMidpoint}
          onCommit={(scaleMidpoint) => apply({ scaleMidpoint })}
        />
      )}
      {styleSeries && (
        <>
          <label htmlFor={`${id}-labels`}>Data labels</label>
          <Select
            id={`${id}-labels`}
            value={showLabels === undefined ? "" : showLabels ? "show" : "hide"}
            onChange={(event) =>
              setNested(
                "series",
                primary,
                "label",
                "show",
                event.target.value === "" ? undefined : event.target.value === "show",
              )
            }
          >
            <option value="">Preset default</option>
            <option value="show">Show</option>
            <option value="hide">Hide</option>
          </Select>
        </>
      )}
      {cartesian && (
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={zoom}
            onChange={(event) =>
              applyStyle(
                "dataZoom",
                "reader-zoom",
                event.target.checked
                  ? { type: "inside", ...(horizontal ? { yAxisIndex: 0 } : { xAxisIndex: 0 }) }
                  : {},
              )
            }
          />
          Allow reader zoom
        </label>
      )}
      <label htmlFor={`${id}-color`} className="block">
        First palette colour
      </label>
      <div className="flex gap-1">
        <Input
          id={`${id}-color`}
          type="color"
          value={
            Array.isArray(overrides.color) &&
            typeof overrides.color[0] === "string" &&
            /^#[0-9a-f]{6}$/i.test(overrides.color[0])
              ? overrides.color[0]
              : (palette?.categorical[0] ?? legacyPalette(surface)[0])
          }
          onChange={(event) =>
            apply({
              overrides: {
                ...overrides,
                color: [
                  event.target.value,
                  ...(Array.isArray(overrides.color) ? overrides.color.slice(1) : []),
                ],
              },
            })
          }
          className="h-8 w-14"
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!Array.isArray(overrides.color)}
          onClick={() => {
            const { color: _color, ...rest } = overrides;
            apply({ overrides: Object.keys(rest).length ? rest : undefined });
          }}
        >
          Reset colour
        </Button>
      </div>
    </div>
  );
}
