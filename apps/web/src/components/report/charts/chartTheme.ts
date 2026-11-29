import { CHART_DARK } from "./chartPalette";

const { surface, raised, text, strong, boundary, grid, ink } = CHART_DARK;

const axis = {
  axisLine: { lineStyle: { color: boundary } },
  axisTick: { lineStyle: { color: boundary } },
  minorTick: { lineStyle: { color: boundary } },
  axisLabel: { color: text },
  nameTextStyle: { color: text },
  splitLine: { lineStyle: { color: grid } },
  minorSplitLine: { lineStyle: { color: grid } },
  splitArea: { areaStyle: { color: ["transparent", "rgba(255,255,255,0.03)"] } },
};
const label = { color: text };
const separated = { itemStyle: { borderColor: surface } };
/** Labels inside a mark. The halo takes the mark's colour, so a pattern doesn't cross the text. */
const inside = {
  color: ink,
  textBorderColor: "inherit",
  textBorderWidth: 3,
};
/** Labels that can spill from a mark onto the surface: light, outlined in ink, so both are legible. */
const spilling = { color: strong, textBorderColor: ink, textBorderWidth: 3 };
const land = {
  itemStyle: { areaColor: grid, borderColor: boundary },
  label,
  emphasis: { label: { color: ink }, itemStyle: { areaColor: "#f2cf57" } },
  select: { label: { color: ink }, itemStyle: { areaColor: "#f2cf57" } },
};
const matrixAxis = {
  label,
  itemStyle: { borderColor: grid },
  dividerLineStyle: { color: boundary },
};

/**
 * ECharts' defaults for a dark surface. ECharts merges a theme under the chart's own options, so
 * templates, presets and authored settings all win; on a light surface no theme is used.
 */
export const darkChartTheme = {
  darkMode: true,
  backgroundColor: surface,
  textStyle: { color: text },
  title: { textStyle: { color: strong }, subtextStyle: { color: text } },
  legend: {
    textStyle: { color: text },
    inactiveColor: boundary,
    inactiveBorderColor: boundary,
    pageTextStyle: { color: text },
    pageIconColor: text,
    pageIconInactiveColor: grid,
    selectorLabel: { color: text, borderColor: boundary },
  },
  tooltip: {
    backgroundColor: raised,
    borderColor: boundary,
    defaultBorderColor: boundary,
    textStyle: { color: strong },
  },
  axisPointer: {
    lineStyle: { color: boundary },
    crossStyle: { color: boundary },
    shadowStyle: { color: "rgba(255,255,255,0.08)" },
    label: { color: ink, backgroundColor: text },
  },
  categoryAxis: { ...axis, splitLine: { show: false, lineStyle: { color: grid } } },
  valueAxis: axis,
  timeAxis: axis,
  logAxis: axis,
  radar: { ...axis, axisName: { color: text }, axisLine: { lineStyle: { color: grid } } },
  toolbox: {
    iconStyle: { borderColor: text },
    emphasis: { iconStyle: { borderColor: strong, textFill: strong } },
    feature: {
      dataView: {
        backgroundColor: surface,
        textColor: strong,
        textareaColor: surface,
        textareaBorderColor: boundary,
        buttonColor: text,
        buttonTextColor: ink,
      },
    },
  },
  dataZoom: {
    borderColor: boundary,
    textStyle: { color: text },
    backgroundColor: "transparent",
    fillerColor: "rgba(255,255,255,0.06)",
    brushStyle: { color: "rgba(255,255,255,0.1)" },
    handleStyle: { color: raised, borderColor: text },
    moveHandleStyle: { color: boundary },
    emphasis: { handleStyle: { borderColor: strong }, moveHandleStyle: { color: text } },
    dataBackground: { lineStyle: { color: boundary }, areaStyle: { color: grid } },
    selectedDataBackground: {
      lineStyle: { color: boundary },
      areaStyle: { color: boundary, opacity: 0.15 },
    },
  },
  visualMap: {
    textStyle: { color: text },
    borderColor: boundary,
    inactiveColor: grid,
    handleStyle: { borderColor: text },
    indicatorStyle: { borderColor: strong },
  },
  timeline: {
    lineStyle: { color: boundary },
    itemStyle: { color: boundary },
    label,
    controlStyle: { color: text, borderColor: text },
    checkpointStyle: { color: strong, borderColor: surface },
    emphasis: {
      label: { color: strong },
      itemStyle: { color: text },
      controlStyle: { color: strong, borderColor: strong },
    },
    progress: {
      lineStyle: { color: text },
      itemStyle: { color: text },
      label: { color: strong },
    },
  },
  calendar: {
    itemStyle: { color: surface, borderColor: grid },
    splitLine: { lineStyle: { color: boundary } },
    dayLabel: label,
    monthLabel: label,
    yearLabel: label,
  },
  matrix: {
    x: matrixAxis,
    y: matrixAxis,
    backgroundStyle: { borderColor: boundary },
    body: { itemStyle: { borderColor: grid } },
  },
  // ECharts fills hollow points with white.
  line: { symbol: "circle" },
  pie: { ...separated, label, labelLine: { lineStyle: { color: boundary } } },
  funnel: { ...separated, label: { color: text, textBorderWidth: 0 } },
  sunburst: { ...separated, label: spilling },
  treemap: {
    ...separated,
    label: inside,
    upperLabel: { color: ink },
    breadcrumb: {
      itemStyle: { color: raised, borderColor: boundary, textStyle: { color: strong } },
      emphasis: { itemStyle: { color: grid, textStyle: { color: strong } } },
    },
  },
  gauge: {
    title: { color: text },
    detail: { color: strong },
    axisLine: { lineStyle: { color: [[1, grid]] } },
    axisTick: { lineStyle: { color: boundary } },
    splitLine: { lineStyle: { color: boundary } },
    axisLabel: { color: text },
    anchor: { itemStyle: { color: surface } },
  },
  boxplot: { itemStyle: { color: raised } },
  tree: { label, lineStyle: { color: boundary } },
  graph: { label, lineStyle: { color: boundary } },
  sankey: { label, lineStyle: { color: boundary, opacity: 0.2 } },
  chord: { label },
  themeRiver: { label: spilling },
  map: land,
  geo: land,
  markPoint: { label: { color: ink } },
  markLine: { label },
};
