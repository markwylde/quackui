import { afterEach, describe, expect, mock, test } from "bun:test";
import { chartData, chartModelSeriesId, OTHER_KEY, sectionSplitter } from "@quackui/report";
import {
  type ChartBlock,
  ChartBlockSchema,
  type QueryResult,
  type ResultValue,
} from "@quackui/shared";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { BlockResultView } from "./components/report/BlockView";
import { Chart } from "./components/report/charts/Chart";
import { categoricalTemplate } from "./components/report/charts/cartesianTemplates";
import { otherColor } from "./components/report/charts/chartPalette";
import * as plotModule from "./components/report/charts/EChartsPlot";
import { legacyOption } from "./components/report/charts/legacyOptions";
import { rangeTemplate } from "./components/report/charts/specialTemplates";
import { rowTooltipText, TemplateChart } from "./components/report/charts/TemplateChart";
import {
  styleTemplateSeries,
  templatePaletteIdentities,
} from "./components/report/charts/templatePalette";

const OTHER_NEUTRAL = otherColor("light");

// The plot as it is, with its click handler kept: jsdom draws no marks to click.
type PlotProps = ComponentProps<typeof plotModule.default>;
const RealPlot = plotModule.default;
const realPlot = { ...plotModule };
let click: PlotProps["onSeriesClick"];
mock.module("./components/report/charts/EChartsPlot", () => ({
  ...realPlot,
  default: (props: PlotProps) => {
    click = props.onSeriesClick;
    return <RealPlot {...props} />;
  },
}));
const clickMark = async (seriesId: string, dataIndex: number) => {
  await waitFor(() => expect(click).toBeDefined());
  click?.({ seriesId, dataIndex } as never, () => ({}));
};

afterEach(() => {
  cleanup();
  click = undefined;
});

const L = { x: 0, y: 0, w: 480, h: 240 };
const label = (id: string) => (id === "d:cat" ? "Category" : id === "m:qty" ? "Quantity" : id);

type Col = [id: string, role: "dimension" | "measure", kind?: "text" | "number" | "date"];
const CAT_QTY: Col[] = [
  ["d:cat", "dimension", "text"],
  ["m:qty", "measure", "number"],
];

function result(
  rows: ResultValue[][],
  extra: Partial<QueryResult> = {},
  cols: Col[] = CAT_QTY,
): QueryResult {
  return {
    columns: cols.map(([id, role, kind = role === "measure" ? "number" : "text"]) => ({
      id,
      label: label(id),
      role,
      kind,
      type: "X",
    })),
    rows,
    rowCount: rows.length,
    truncated: false,
    sql: "",
    params: [],
    durationMs: 1,
    cached: false,
    modelVersion: 1,
    ranAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  } as QueryResult;
}

const block = ChartBlockSchema.parse({
  tabId: "tab1",
  layout: L,
  id: "c",
  type: "chart",
  chart: "column",
  category: "d:cat",
  measures: ["m:qty"],
});

test("Other is drawn last with what it combines, and nothing drills from it", () => {
  const folded = result(
    [
      ["Toys", 15],
      [null, 40],
      ["Home", 10],
    ],
    { folds: [{ field: "d:cat", rows: [{ row: 1, values: 7 }] }] },
  );
  const data = chartData(block, folded);
  expect(data.categories.map((c) => c.label)).toEqual(["Toys", "Home", "Other"]);
  render(<Chart type="column" data={data} title="T" drill={{ can: true, onDrill: () => {} }} />);
  const fig = screen.getByRole("figure", { name: "T" });
  expect(within(fig).getByText("Other combines 7 more categories.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Drill into Home" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Drill into Other/ })).toBeNull();
});

test("a chart the server cut says there's too much data instead of drawing part of it", () => {
  const cut = result(
    [
      ["Toys", 15],
      [null, 40],
    ],
    { truncated: true, folds: [{ field: "d:cat", rows: [{ row: 1, values: 3 }] }] },
  );
  render(<BlockResultView block={block} title="T" results={{ main: cut }} label={label} />);
  expect(
    screen.getByText("Too much data to draw this chart. Add filters to narrow it."),
  ).toBeTruthy();
  expect(screen.queryByText(/Data incomplete/)).toBeNull();
  expect(screen.queryByRole("figure")).toBeNull();
});

test("a whole result with Other draws, with no incomplete-data warning", () => {
  const whole = result(
    [
      ["Toys", 15],
      [null, 40],
    ],
    { folds: [{ field: "d:cat", rows: [{ row: 1, values: 3 }] }] },
  );
  render(<BlockResultView block={block} title="T" results={{ main: whole }} label={label} />);
  expect(screen.queryByText(/Too much data/)).toBeNull();
  expect(screen.queryByText(/Data incomplete/)).toBeNull();
  expect(screen.getByRole("figure")).toBeTruthy();
});

describe("template charts", () => {
  const doughnut = ChartBlockSchema.parse({
    tabId: "tab1",
    layout: L,
    id: "d",
    type: "chart",
    chart: "doughnut",
    bindings: {
      category: [{ id: "slice", field: "d:cat" }],
      values: [{ id: "size", field: "m:qty" }],
    },
  });
  const folded = result(
    [
      ["Toys", 15],
      ["Home", 10],
      [null, 40],
    ],
    { folds: [{ field: "d:cat", rows: [{ row: 2, values: 7 }] }] },
  );

  test("the tooltip names Other and what it combines; other rows are unchanged", () => {
    expect(rowTooltipText(doughnut, folded, folded.rows[2] as ResultValue[])).toBe(
      "Category: Other (7 categories) · Quantity: 40",
    );
    expect(rowTooltipText(doughnut, folded, folded.rows[0] as ResultValue[])).toBe(
      "Category: Toys · Quantity: 15",
    );
  });

  test("the data view shows Other with its count, and nothing drills from it", async () => {
    const hits: ResultValue[] = [];
    render(
      <TemplateChart
        block={doughnut}
        result={folded}
        title="T"
        drill={{ can: () => true, drill: (_, value) => void hits.push(value) }}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Show chart data" }));
    const table = screen.getByRole("table");
    expect(within(table).getByText("Other (7 categories)", { exact: true })).toBeTruthy();
    expect(within(table).queryByTitle(/^Drill into Other/)).toBeNull();
    await user.click(within(table).getByTitle("Drill into Toys"));
    expect(hits).toEqual(["Toys"]);
  });
});

describe("marks", () => {
  const split = ChartBlockSchema.parse({
    tabId: "tab1",
    layout: L,
    id: "s",
    type: "chart",
    chart: "column",
    category: "d:year",
    series: "d:cat",
    measures: ["m:qty"],
  });
  const cols: Col[] = [
    ["d:year", "dimension", "number"],
    ["d:cat", "dimension", "text"],
    ["m:qty", "measure"],
  ];
  const both = result(
    [
      [2024, "Toys", 7],
      [2024, null, 3],
      [null, "Toys", 5],
    ],
    {
      folds: [
        { field: "d:cat", rows: [{ row: 1, values: 4 }] },
        { field: "d:year", rows: [{ row: 2, values: 9 }] },
      ],
    },
    cols,
  );

  test("clicks on an Other category, or a named one in the Other series, filter nothing", async () => {
    const data = chartData(split, both);
    expect(data.categories.map((c) => c.label)).toEqual(["2024", "Other"]);
    expect(data.series.map((s) => s.label)).toEqual(["Toys", "Other"]);
    const hits: [ResultValue, ResultValue | undefined][] = [];
    render(
      <Chart
        type="column"
        data={data}
        title="T"
        drill={{
          can: true,
          bySeries: true,
          selects: true,
          onDrill: (v, s) => void hits.push([v, s]),
        }}
      />,
    );
    const toys = chartModelSeriesId(JSON.stringify("Toys"));
    await clickMark(toys, 1);
    await clickMark(chartModelSeriesId(OTHER_KEY), 0);
    expect(hits).toEqual([]);
    await clickMark(toys, 0);
    expect(hits).toEqual([[2024, "Toys"]]);
  });

  test("a template chart's Other slice drills nowhere; a named one does", async () => {
    const doughnut = ChartBlockSchema.parse({
      tabId: "tab1",
      layout: L,
      id: "d",
      type: "chart",
      chart: "doughnut",
      bindings: {
        category: [{ id: "slice", field: "d:cat" }],
        values: [{ id: "size", field: "m:qty" }],
      },
    });
    const folded = result(
      [
        ["Toys", 15],
        [null, 40],
      ],
      { folds: [{ field: "d:cat", rows: [{ row: 1, values: 7 }] }] },
    );
    const hits: ResultValue[] = [];
    render(
      <TemplateChart
        block={doughnut}
        result={folded}
        title="T"
        drill={{ can: () => true, drill: (_, value) => void hits.push(value) }}
      />,
    );
    const id = chartModelSeriesId("size");
    await clickMark(id, 1);
    expect(hits).toEqual([]);
    await clickMark(id, 0);
    expect(hits).toEqual(["Toys"]);
  });
});

test("a drill-through opens nothing from an Other mark, legacy or template", async () => {
  const folded = result(
    [
      ["Toys", 15],
      [null, 40],
    ],
    { folds: [{ field: "d:cat", rows: [{ row: 1, values: 7 }] }] },
  );
  const opened: unknown[] = [];
  const onMark = (point: unknown) => void opened.push(point);
  const legacyView = render(
    <Chart type="column" data={chartData(block, folded)} title="T" onMark={onMark} />,
  );
  const series = chartModelSeriesId("m:qty");
  await clickMark(series, 1);
  expect(opened).toEqual([]);
  await clickMark(series, 0);
  expect(opened).toHaveLength(1);
  legacyView.unmount();
  click = undefined;
  opened.length = 0;
  const doughnut = ChartBlockSchema.parse({
    tabId: "tab1",
    layout: L,
    id: "d",
    type: "chart",
    chart: "doughnut",
    bindings: {
      category: [{ id: "slice", field: "d:cat" }],
      values: [{ id: "size", field: "m:qty" }],
    },
  });
  render(<TemplateChart block={doughnut} result={folded} title="T" onMark={onMark} />);
  await clickMark(chartModelSeriesId("size"), 1);
  expect(opened).toEqual([]);
  await clickMark(chartModelSeriesId("size"), 0);
  expect(opened).toHaveLength(1);
});

test("a scatter the server cut says there's too much data", () => {
  const scatter = ChartBlockSchema.parse({
    tabId: "tab1",
    layout: L,
    id: "p",
    type: "chart",
    chart: "scatter",
    bindings: {
      x: [{ id: "x", field: "m:qty" }],
      y: [{ id: "y", field: "m:qty" }],
      pointId: [{ id: "p", field: "d:cat" }],
    },
  });
  const cut = result([["Toys", 15]], { truncated: true });
  const view = render(
    <BlockResultView block={scatter} title="T" results={{ main: cut }} label={label} />,
  );
  expect(screen.getByText(/Too much data to draw this chart/)).toBeTruthy();
  expect(screen.queryByText(/Data incomplete/)).toBeNull();
  view.unmount();
  render(
    <BlockResultView
      block={scatter}
      title="T"
      results={{ main: { ...cut, truncated: false } }}
      label={label}
    />,
  );
  expect(screen.queryByText(/Too much data/)).toBeNull();
});

describe("sectioned charts", () => {
  test("the server's cut stops only the last section; earlier sections draw", () => {
    const cols: Col[] = [
      ["d:year", "dimension", "number"],
      ["d:cat", "dimension", "text"],
      ["m:qty", "measure"],
    ];
    const whole = result(
      [
        [2023, "Toys", 1],
        [2023, null, 2],
        [2024, "Home", 3],
      ],
      {
        truncated: true,
        limitedPartitions: [],
        folds: [{ field: "d:cat", rows: [{ row: 1, values: 5 }] }],
      },
      cols,
    );
    const split = sectionSplitter(block, "d:year", { main: whole });
    const show = (value: ResultValue) =>
      render(
        <BlockResultView
          block={block}
          title="T"
          results={{ main: split(value).main as QueryResult }}
          label={label}
        />,
      );
    const first = show(2023);
    expect(screen.getByRole("figure")).toBeTruthy();
    expect(screen.queryByText(/Too much data/)).toBeNull();
    first.unmount();
    const last = show(2024);
    expect(screen.getByText(/Too much data to draw this chart/)).toBeTruthy();
    last.unmount();
    show(2025);
    expect(screen.getByText(/Too much data to draw this chart/)).toBeTruthy();
  });
});

describe("run history", () => {
  const top = (limit: number) => ({ ...block, limit }) as ChartBlock;
  const rows: ResultValue[][] = Array.from({ length: 15 }, (_, i) => [`C${i}`, i]);

  test("a top-N snapshot from before folding still draws; a server cut doesn't", () => {
    const old = result(rows, { truncated: true });
    const drawn = render(
      <BlockResultView block={top(15)} title="T" results={{ main: old }} label={label} />,
    );
    expect(screen.getByRole("figure")).toBeTruthy();
    expect(screen.queryByText(/Too much data|Data incomplete/)).toBeNull();
    drawn.unmount();
    render(<BlockResultView block={top(20)} title="T" results={{ main: old }} label={label} />);
    expect(screen.getByText(/Too much data to draw this chart/)).toBeTruthy();
    expect(screen.queryByRole("figure")).toBeNull();
  });
});

describe("charts that need complete data", () => {
  const slot = (id: string, field: string) => [{ id, field }];
  const statCols: Col[] = [
    ["d:cat", "dimension", "text"],
    ["m:a", "measure"],
    ["m:b", "measure"],
    ["m:c", "measure"],
    ["m:d", "measure"],
    ["m:e", "measure"],
  ];
  const charts: [string, Record<string, { id: string; field: string }[]>, Col[], string][] = [
    [
      "boxplot",
      {
        category: slot("c", "d:cat"),
        minimum: slot("1", "m:a"),
        q1: slot("2", "m:b"),
        median: slot("3", "m:c"),
        q3: slot("4", "m:d"),
        maximum: slot("5", "m:e"),
      },
      statCols,
      "This chart needs the complete result. Available rows are shown below.",
    ],
    [
      "candlestick",
      {
        category: slot("c", "d:cat"),
        open: slot("1", "m:a"),
        close: slot("2", "m:b"),
        low: slot("3", "m:c"),
        high: slot("4", "m:d"),
      },
      statCols,
      "This chart needs the complete result. Available rows are shown below.",
    ],
    [
      "themeRiver",
      {
        date: slot("d", "d:day"),
        stream: slot("s", "d:cat"),
        values: slot("v", "m:a"),
      },
      [
        ["d:day", "dimension", "date"],
        ["d:cat", "dimension", "text"],
        ["m:a", "measure"],
      ],
      "The theme river needs the complete date and stream matrix. Available rows are shown below.",
    ],
  ];
  for (const [chart, bindings, cols, budget] of charts)
    test(`${chart}: a server cut says too much data; past its budget it keeps its notice`, () => {
      const b = ChartBlockSchema.parse({
        tabId: "tab1",
        layout: L,
        id: "x",
        type: "chart",
        chart,
        bindings,
      });
      const row = (i: number): ResultValue[] =>
        cols.map(([, role, kind]) =>
          role === "measure"
            ? i
            : kind === "date"
              ? `2024-01-${String((i % 28) + 1).padStart(2, "0")}`
              : `C${i}`,
        );
      const cut = result([row(1), row(2)], { truncated: true }, cols);
      const view = render(
        <BlockResultView block={b} title="T" results={{ main: cut }} label={label} />,
      );
      expect(screen.getByText(/Too much data to draw this chart/)).toBeTruthy();
      view.unmount();
      const big = result(
        Array.from({ length: 2001 }, (_, i) => row(i)),
        {},
        cols,
      );
      render(<BlockResultView block={b} title="T" results={{ main: big }} label={label} />);
      expect(screen.getByText(budget)).toBeTruthy();
      expect(screen.queryByText(/Too much data/)).toBeNull();
    });
});

describe("range bars", () => {
  const range = ChartBlockSchema.parse({
    tabId: "tab1",
    layout: L,
    id: "r",
    type: "chart",
    chart: "rangeBar",
    bindings: {
      category: [{ id: "c", field: "d:cat" }],
      low: [{ id: "l", field: "m:low" }],
      high: [{ id: "h", field: "m:high" }],
    },
  });
  const cols: Col[] = [
    ["d:cat", "dimension", "text"],
    ["m:low", "measure"],
    ["m:high", "measure"],
  ];
  const folds = [{ field: "d:cat", rows: [{ row: 1, values: 6 }] }];

  test("Other is a neutral bar, labelled and noted", () => {
    const plot = rangeTemplate(
      range,
      result(
        [
          ["A", 1, 2],
          [null, 0, 9],
        ],
        { folds },
        cols,
      ),
    );
    const yAxis = plot.defaults?.yAxis as { data: string[] };
    expect(yAxis.data).toEqual(["A", "Other"]);
    const series = (plot.defaults?.series as { data: unknown[] }[] | undefined)?.[0];
    expect(series?.data).toEqual([
      [0, 1, 2],
      { value: [1, 0, 9], itemStyle: { color: OTHER_NEUTRAL } },
    ]);
    expect(plot.warnings).toContain("Other combines 6 more categories.");
    expect(plot.rows).toEqual([0, 1]);
  });

  test("an Other range left out for its bounds isn't noted", () => {
    const plot = rangeTemplate(
      range,
      result(
        [
          ["A", 1, 2],
          [null, 9, 0],
        ],
        { folds },
        cols,
      ),
    );
    expect(plot.warnings.some((w) => w.startsWith("Other combines"))).toBe(false);
    expect(plot.warnings).toContain("1 ranges have missing or reversed bounds.");
  });
});

describe("template palette", () => {
  const palette = {
    categorical: ["#111111", "#222222"],
    boundary: "#999999",
  } as never;

  test("Other takes no palette slot and is one grey in line, area, symbol and legend", () => {
    const other = chartModelSeriesId(OTHER_KEY);
    expect(
      templatePaletteIdentities([
        { id: "a", type: "line" },
        { id: other, type: "line" },
        { id: "p", type: "pie", data: [{ id: "x" }, { id: OTHER_KEY }] },
      ]),
    ).toEqual(["a", 'item:"x"']);
    const styled = styleTemplateSeries(
      { id: other, type: "line", areaStyle: {} },
      { palette, slots: new Map() },
    );
    expect(styled).toMatchObject({
      lineStyle: { color: OTHER_NEUTRAL },
      itemStyle: { color: OTHER_NEUTRAL },
      areaStyle: { color: OTHER_NEUTRAL },
    });
  });
});

describe("category templates", () => {
  const bound = (chart: string, kind: "text" | "date" = "text") => ({
    block: ChartBlockSchema.parse({
      tabId: "tab1",
      layout: L,
      id: "t",
      type: "chart",
      chart,
      bindings: {
        category: [{ id: "c", field: "d:cat" }],
        values: [{ id: "v", field: "m:qty" }],
      },
    }),
    cols: [
      ["d:cat", "dimension", kind],
      ["m:qty", "measure"],
    ] as Col[],
  });

  for (const chart of ["stackedColumn", "stackedBar", "pictorialBar"])
    test(`${chart}: a lone series' Other category is neutral`, () => {
      const { block: b, cols } = bound(chart);
      const plot = categoricalTemplate(
        b,
        result(
          [
            ["A", 1],
            [null, 5],
          ],
          { folds: [{ field: "d:cat", rows: [{ row: 1, values: 3 }] }] },
          cols,
        ),
      );
      const series = (plot.defaults?.series as { data: unknown[] }[] | undefined)?.[0];
      expect(series?.data).toEqual([1, { value: 5, itemStyle: { color: OTHER_NEUTRAL } }]);
      expect(plot.warnings).toContain("Other combines 3 more categories.");
    });

  test("dates sort in order, then the empty date, then Other", () => {
    const { block: b, cols } = bound("stackedColumn", "date");
    const plot = categoricalTemplate(
      b,
      result(
        [
          [null, 1],
          ["2024-02-01", 2],
          [null, 3],
          ["2024-01-01", 4],
        ],
        { folds: [{ field: "d:cat", rows: [{ row: 2, values: 8 }] }] },
        cols,
      ),
    );
    const axis = plot.defaults?.xAxis as { data: string[] };
    expect(axis.data.slice(0, 2)).toEqual(["2024-01-01", "2024-02-01"]);
    expect(axis.data.slice(2)).toEqual(["(empty)", "Other"]);
  });
});

describe("legacy options", () => {
  const legacy = (chart: string, extra: object = {}) =>
    ChartBlockSchema.parse({
      tabId: "tab1",
      layout: L,
      id: "l",
      type: "chart",
      chart,
      category: "d:cat",
      measures: ["m:qty"],
      ...extra,
    });

  test("a pie keeps (empty) and Other apart, and Other is neutral on each surface", () => {
    const pie = legacy("pie");
    const data = chartData(
      pie,
      result(
        [
          ["Toys", 5],
          [null, 2],
          [null, 9],
        ],
        { folds: [{ field: "d:cat", rows: [{ row: 2, values: 4 }] }] },
      ),
    );
    for (const surface of ["light", "dark"] as const) {
      const option = legacyOption("pie", data, false, undefined, surface);
      const slices =
        (
          option.series as { data: { id: string; name: string; itemStyle: { color: string } }[] }[]
        )[0]?.data ?? [];
      expect(slices.map((s) => [s.id, s.name])).toEqual([
        ['"Toys"', "Toys"],
        ["null", "(empty)"],
        [OTHER_KEY, "Other"],
      ]);
      expect(new Set(slices.map((s) => s.id)).size).toBe(3);
      expect(slices[2]?.itemStyle.color).toBe(otherColor(surface));
      expect(slices[1]?.itemStyle.color).not.toBe(otherColor(surface));
    }
  });

  test("a bar's Other category, alone, and its Other series are neutral", () => {
    const lone = chartData(
      legacy("bar"),
      result(
        [
          ["Toys", 5],
          [null, 9],
        ],
        { folds: [{ field: "d:cat", rows: [{ row: 1, values: 4 }] }] },
      ),
    );
    const one = legacyOption("bar", lone, false, undefined, "dark");
    expect((one.series as { data: unknown[] }[])[0]?.data).toEqual([
      5,
      { value: 9, itemStyle: { color: otherColor("dark") } },
    ]);
    const split = chartData(
      legacy("bar", { category: "d:year", series: "d:cat" }),
      result(
        [
          [2024, "Toys", 5],
          [2024, null, 9],
        ],
        { folds: [{ field: "d:cat", rows: [{ row: 1, values: 4 }] }] },
        [
          ["d:year", "dimension", "number"],
          ["d:cat", "dimension", "text"],
          ["m:qty", "measure"],
        ],
      ),
    );
    const many = legacyOption("bar", split, false);
    const series = many.series as { id: string; itemStyle?: { color: string }; data: unknown[] }[];
    expect(series.map((s) => s.id)).toEqual([
      chartModelSeriesId('"Toys"'),
      chartModelSeriesId(OTHER_KEY),
    ]);
    expect(series[1]?.itemStyle?.color).toBe(otherColor("light"));
    expect(series[0]?.itemStyle?.color).not.toBe(otherColor("light"));
    // With several series a category keeps each series' colour.
    expect(series[0]?.data).toEqual([5]);
  });
});
