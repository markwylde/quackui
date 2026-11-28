import {
  CHART_TEMPLATE_IDS,
  type ChartRoleId,
  type ChartTemplateId,
  defaultChartConfig,
  isLegacyChartType,
  type ReportDefinitionInput,
} from "@quackui/shared";

export const catalogueStatements = [
  `CREATE TABLE metrics (
    category VARCHAR, split VARCHAR, observation VARCHAR, day DATE,
    x DOUBLE, y DOUBLE, size DOUBLE, amount DOUBLE, high_amount DOUBLE,
    opening DOUBLE, closing DOUBLE, lowest DOUBLE, highest DOUBLE,
    q1 DOUBLE, median DOUBLE, q3 DOUBLE,
    target VARCHAR, from_lon DOUBLE, from_lat DOUBLE, to_lon DOUBLE, to_lat DOUBLE
  )`,
  `INSERT INTO metrics VALUES
    ('FRA', 'one', 'first', '2024-01-01', 1, 2, 4, 11, 18, 5, 6, 1, 9, 3, 5, 7, 'UKR', 2, 48, 30, 50),
    ('DEU', 'two', 'second', '2024-01-02', 4, 3, 7, 13, 19, 6, 8, 2, 12, 4, 7, 9, 'JPN', 13, 52, 139, 35),
    ('ITA', 'one', 'third', '2024-01-03', 2, 5, 9, 16, 23, 3, 5, 1, 11, 3, 4, 7, 'KOR', 12, 42, 127, 38)`,
];

type Columns = Partial<Record<ChartRoleId, string[]>>;
const grouped = { category: ["category"], values: ["amount~sum", "high_amount~sum"] };
const split = { category: ["category"], split: ["split"], values: ["amount~sum"] };
const slice = { category: ["category"], values: ["amount~sum"] };
const points = {
  x: ["x"],
  y: ["y~avg"],
  pointId: ["observation"],
  split: ["split"],
  size: ["size~sum"],
};
const readings = { entity: ["category"], values: ["amount~sum", "high_amount~sum", "size~sum"] };
const hierarchy = { path: ["split", "category"], weight: ["amount~sum"] };
const relationships = { source: ["category"], target: ["target"], weight: ["amount~sum"] };

/** Every catalogue entry has planner roles and a representative renderer fixture. */
export const catalogueCases = {
  column: grouped,
  bar: grouped,
  line: split,
  pie: slice,
  area: grouped,
  stackedBar: split,
  stackedColumn: split,
  stackedArea: split,
  pictorialBar: grouped,
  mixed: grouped,
  doughnut: slice,
  funnel: slice,
  scatter: points,
  effectScatter: points,
  bubble: points,
  heatmap: { x: ["category"], y: ["split"], values: ["amount~sum"] },
  calendarHeatmap: { date: ["day"], values: ["amount~sum"] },
  gauge: { values: ["amount~sum"] },
  radar: readings,
  parallel: readings,
  themeRiver: { date: ["day"], stream: ["split"], values: ["amount~sum"] },
  boxplot: {
    observation: ["observation"],
    category: ["day"],
    minimum: ["lowest"],
    q1: ["q1"],
    median: ["median"],
    q3: ["q3"],
    maximum: ["highest"],
  },
  candlestick: {
    observation: ["observation"],
    category: ["day"],
    open: ["opening"],
    close: ["closing"],
    low: ["lowest"],
    high: ["highest"],
  },
  rangeBar: { category: ["category"], low: ["amount~sum"], high: ["high_amount~sum"] },
  tree: hierarchy,
  treemap: hierarchy,
  sunburst: hierarchy,
  graph: relationships,
  sankey: relationships,
  chord: relationships,
  map: { region: ["category"], values: ["amount~sum"] },
  geoLines: {
    fromLongitude: ["from_lon"],
    fromLatitude: ["from_lat"],
    toLongitude: ["to_lon"],
    toLatitude: ["to_lat"],
    weight: ["amount~sum"],
  },
} satisfies Record<ChartTemplateId, Columns>;

export function catalogueDefinitions(alias: string): ReportDefinitionInput[] {
  const ref = (column: string) => `d:${alias}.main.metrics.${column}`;
  const assets = { kind: "builtin", id: "world", revision: 1 } as const;
  const packs: ReportDefinitionInput[] = [];
  const perReport = 12;
  for (let offset = 0; offset < CHART_TEMPLATE_IDS.length; offset += perReport) {
    packs.push({
      blocks: CHART_TEMPLATE_IDS.slice(offset, offset + perReport).map((id) => {
        const roles: Columns = catalogueCases[id];
        const chartConfig = {
          ...defaultChartConfig(),
          ...(id === "map" || id === "geoLines" ? { asset: assets } : {}),
        };
        const base = { id, type: "chart" as const, chart: id, chartConfig };
        if (isLegacyChartType(id)) {
          return {
            ...base,
            category: ref(roles.category?.[0] ?? ""),
            series: roles.split?.[0] ? ref(roles.split[0]) : null,
            measures: (roles.values ?? []).map(ref),
          };
        }
        return {
          ...base,
          bindings: Object.fromEntries(
            Object.entries(roles).map(([role, fields]) => [
              role,
              fields.map((column, index) => ({ id: `${role}-${index}`, field: ref(column) })),
            ]),
          ),
        };
      }),
    });
  }
  return packs;
}
