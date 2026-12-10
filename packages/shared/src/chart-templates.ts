import { z } from "zod";

export const CHART_TYPES = ["column", "bar", "line", "pie"] as const;
export type ChartType = (typeof CHART_TYPES)[number];

export const CHART_TEMPLATE_IDS = [
  ...CHART_TYPES,
  "area",
  "stackedBar",
  "stackedColumn",
  "stackedArea",
  "pictorialBar",
  "mixed",
  "doughnut",
  "funnel",
  "scatter",
  "effectScatter",
  "bubble",
  "heatmap",
  "calendarHeatmap",
  "gauge",
  "radar",
  "parallel",
  "themeRiver",
  "boxplot",
  "candlestick",
  "rangeBar",
  "tree",
  "treemap",
  "sunburst",
  "graph",
  "sankey",
  "chord",
  "map",
  "geoLines",
] as const;
export type ChartTemplateId = (typeof CHART_TEMPLATE_IDS)[number];
export const isLegacyChartType = (id: ChartTemplateId): id is ChartType =>
  (CHART_TYPES as readonly ChartTemplateId[]).includes(id);

export const CHART_ROLE_IDS = [
  "category",
  "split",
  "values",
  "x",
  "y",
  "size",
  "pointId",
  "entity",
  "date",
  "stream",
  "observation",
  "minimum",
  "q1",
  "median",
  "q3",
  "maximum",
  "open",
  "close",
  "low",
  "high",
  "path",
  "source",
  "target",
  "weight",
  "region",
  "fromLongitude",
  "fromLatitude",
  "toLongitude",
  "toLatitude",
] as const;
export type ChartRoleId = (typeof CHART_ROLE_IDS)[number];

const slotId = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/);
export const ChartRoleSlotSchema = z.strictObject({
  id: slotId,
  field: z.string().min(1).max(320),
});
export type ChartRoleSlot = z.infer<typeof ChartRoleSlotSchema>;
export const ChartBindingsSchema = z.partialRecord(
  z.enum(CHART_ROLE_IDS),
  z.array(ChartRoleSlotSchema).max(50),
);

export type ChartRole = {
  id: ChartRoleId;
  label: string;
  accepts:
    | "dimension"
    | "numericDimension"
    | "dateDimension"
    | "numericMeasure"
    | "numericField"
    | "additiveMeasure";
  min: number;
  max: number;
};
export type ChartTemplate = {
  label: string;
  series:
    | "bar"
    | "line"
    | "barLine"
    | "pictorialBar"
    | "pie"
    | "funnel"
    | "scatter"
    | "effectScatter"
    | "heatmap"
    | "gauge"
    | "radar"
    | "parallel"
    | "themeRiver"
    | "boxplot"
    | "candlestick"
    | "custom"
    | "tree"
    | "treemap"
    | "sunburst"
    | "graph"
    | "sankey"
    | "chord"
    | "map"
    | "lines";
  roles: readonly ChartRole[];
  /**
   * A category chart: its Max rows is Max categories, and categories past it are combined into
   * "Other" (charts-cut-off-data).
   */
  maxRows: boolean;
  /** Offered Max rows before charts-cut-off-data: a saved limit is tolerated and ignored. */
  ignoresLimit?: boolean;
  complete?: boolean;
  requiresAsset?: boolean;
};
const role = (
  id: ChartRoleId,
  label: string,
  accepts: ChartRole["accepts"],
  min = 1,
  max = 1,
): ChartRole => ({ id, label, accepts, min, max });
const dim = (id: ChartRoleId, label: string, min = 1, max = 1) =>
  role(id, label, "dimension", min, max);
const raw = (id: ChartRoleId, label: string) => role(id, label, "numericDimension");
const measure = (id: ChartRoleId, label: string, min = 1, max = 1) =>
  role(id, label, "numericMeasure", min, max);
const category = dim("category", "Category");
const split = dim("split", "Split", 0);
const date = role("date", "Date", "dateDimension");
const values = measure("values", "Values", 1, 50);
const single = measure("values", "Value");
const categorical = [category, split, values];
const slice = [category, single];
const position = [
  role("x", "X", "numericField"),
  role("y", "Y", "numericField"),
  dim("pointId", "Point identity", 0),
  split,
];
const shape = [category, dim("observation", "Observation key")];
const leaf = [
  dim("path", "Hierarchy path", 1, 50),
  role("weight", "Leaf weight", "additiveMeasure"),
];
const edge = [dim("source", "Source"), dim("target", "Target")];
const entity = dim("entity", "Entity", 0);
const template = (
  label: string,
  series: ChartTemplate["series"],
  roles: ChartTemplate["roles"],
  flags: Partial<
    Pick<ChartTemplate, "maxRows" | "ignoresLimit" | "complete" | "requiresAsset">
  > = {},
): ChartTemplate => ({ label, series, roles, maxRows: true, ...flags });
/** No single category to fold: draws all of its data, and ignores a Max rows saved earlier. */
const whole = { maxRows: false, ignoresLimit: true } as const;

/** Catalogue version 1. Persisted template defaults must retain this meaning. */
export const CHART_TEMPLATES: Readonly<Record<ChartTemplateId, ChartTemplate>> = {
  column: template("Column", "bar", categorical),
  bar: template("Bar", "bar", categorical),
  line: template("Line", "line", categorical),
  pie: template("Pie", "pie", slice),
  area: template("Area", "line", categorical),
  stackedBar: template("Stacked bar", "bar", categorical),
  stackedColumn: template("Stacked column", "bar", categorical),
  stackedArea: template("Stacked area", "line", categorical),
  pictorialBar: template("Pictorial bar", "pictorialBar", categorical),
  mixed: template("Mixed bar and line", "barLine", [category, measure("values", "Values", 2, 50)]),
  doughnut: template("Doughnut", "pie", slice),
  funnel: template("Funnel", "funnel", slice),
  scatter: template("Scatter", "scatter", [...position, measure("size", "Size", 0)], whole),
  effectScatter: template(
    "Effect scatter",
    "effectScatter",
    [...position, measure("size", "Size", 0)],
    whole,
  ),
  bubble: template("Bubble", "scatter", [...position, measure("size", "Size")], whole),
  heatmap: template("Heatmap", "heatmap", [dim("x", "X"), dim("y", "Y"), single], whole),
  calendarHeatmap: template("Calendar heatmap", "heatmap", [date, single], whole),
  gauge: template("Gauge", "gauge", [single], { maxRows: false }),
  radar: template("Radar", "radar", [entity, measure("values", "Values", 3, 50)], whole),
  parallel: template("Parallel", "parallel", [entity, measure("values", "Values", 2, 50)], whole),
  themeRiver: template("Theme river", "themeRiver", [date, dim("stream", "Stream"), single], {
    complete: true,
    maxRows: false,
  }),
  boxplot: template(
    "Boxplot",
    "boxplot",
    [
      ...shape,
      raw("minimum", "Minimum"),
      raw("q1", "Q1"),
      raw("median", "Median"),
      raw("q3", "Q3"),
      raw("maximum", "Maximum"),
    ],
    { complete: true, maxRows: false },
  ),
  candlestick: template(
    "Candlestick",
    "candlestick",
    [...shape, raw("open", "Open"), raw("close", "Close"), raw("low", "Low"), raw("high", "High")],
    { complete: true, maxRows: false },
  ),
  rangeBar: template("Range bar", "custom", [
    category,
    measure("low", "Low"),
    measure("high", "High"),
  ]),
  tree: template("Tree", "tree", leaf, whole),
  treemap: template("Treemap", "treemap", leaf, whole),
  sunburst: template("Sunburst", "sunburst", leaf, whole),
  graph: template("Graph", "graph", [...edge, measure("weight", "Weight", 0)], whole),
  sankey: template("Sankey", "sankey", [...edge, measure("weight", "Weight")], whole),
  chord: template("Chord", "chord", [...edge, measure("weight", "Weight")], whole),
  map: template("Map", "map", [dim("region", "Region key"), single], {
    ...whole,
    requiresAsset: true,
  }),
  geoLines: template(
    "Geographic lines",
    "lines",
    [
      raw("fromLongitude", "Source longitude"),
      raw("fromLatitude", "Source latitude"),
      raw("toLongitude", "Target longitude"),
      raw("toLatitude", "Target latitude"),
      measure("weight", "Weight", 0),
    ],
    { ...whole, requiresAsset: true },
  ),
};
