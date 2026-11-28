import { describe, expect, test } from "bun:test";
import { chartModelSeriesId, shapePreparedStatistics } from "@quackui/report";
import { type ChartBlock, ChartBlockSchema, type ChartTemplateId } from "@quackui/shared";
import { result } from "../../../packages/report/test/helpers";
import { templatePlot } from "../src/components/report/charts/templateOptions";

const slot = (id: string, field = id) => [{ id, field }];
const block = (chart: ChartTemplateId, bindings: ChartBlock["bindings"]) =>
  ChartBlockSchema.parse({
    tabId: "tab1",
    id: "fixture",
    type: "chart",
    chart,
    bindings,
    layout: { x: 0, y: 0, w: 480, h: 240 },
  });
const cartesian = [
  "area",
  "stackedBar",
  "stackedColumn",
  "stackedArea",
  "pictorialBar",
  "mixed",
] as const;
const primary = chartModelSeriesId("main");

describe("chart semantic adapters", () => {
  test.each(cartesian)("%s preserves null gaps and stable value slots", (chart) => {
    const config = block(chart, {
      category: slot("category", "day"),
      values: [
        { id: "a", field: "m1" },
        { id: "b", field: "m2" },
      ],
    });
    const recorded = result(
      [
        ["day", "dimension", "date"],
        ["m1", "measure"],
        ["m2", "measure"],
      ],
      [
        ["2024-03-12", 12, 55],
        ["2024-03-10", null, 40],
      ],
    );
    const plot = templatePlot(config, recorded);
    expect(plot.rows).toEqual([1, 0]);
    expect(plot.markRows).toEqual({
      [chartModelSeriesId("a")]: [1, 0],
      [chartModelSeriesId("b")]: [1, 0],
    });
    expect(plot.defaults?.series).toMatchObject([
      { id: chartModelSeriesId("a"), data: [null, 12] },
      { id: chartModelSeriesId("b"), data: [40, 55] },
    ]);
    if (chart === "mixed") {
      expect(plot.seriesTypes).toEqual(["bar", "line"]);
      expect(plot.defaults?.series).toMatchObject([
        { type: "bar" },
        { type: "line", yAxisIndex: 1 },
      ]);
      expect(plot.defaults?.yAxis).toMatchObject([
        { id: "value-axis" },
        { id: "value-axis-secondary" },
      ]);
    }
  });

  test("category and split caps retain only complete category and series identities", () => {
    const config = block("stackedColumn", {
      category: slot("category"),
      split: slot("split"),
      values: slot("read", "v"),
    });
    const recorded = result(
      [
        ["category", "dimension", "text"],
        ["split", "dimension", "text"],
        ["v", "measure"],
      ],
      Array.from({ length: 101 }, (_, i) =>
        Array.from({ length: 13 }, (_, j) => [`cat-${i}`, `split-${j}`, i + j]),
      ).flat(),
    );
    const plot = templatePlot(config, recorded);
    expect(plot.rows).toHaveLength(1_200);
    expect(plot.warnings).toEqual(["Showing 100 of 101 categories.", "Showing 12 of 13 series."]);
    expect(plot.defaults?.series).toHaveLength(12);
    expect(plot.defaults?.series).toMatchObject([
      { stack: "model" },
      ...Array.from({ length: 11 }, () => ({ stack: "model" })),
    ]);
  });

  test.each(["doughnut", "funnel"] as const)("%s omits negative and null readings", (chart) => {
    const config = block(chart, { category: slot("category"), values: slot("size", "v") });
    const plot = templatePlot(
      config,
      result(
        [
          ["category", "dimension", "text"],
          ["v", "measure"],
        ],
        [
          ["valid", 7],
          ["negative", -5],
          ["missing", null],
        ],
      ),
    );
    expect(plot.rows).toEqual([0]);
    expect(plot.warnings).toContain("1 negative values omitted.");
    expect(plot.defaults?.series).toMatchObject([
      { id: chartModelSeriesId("size"), data: [{ name: "valid", value: 7 }] },
    ]);
  });

  test.each(["scatter", "effectScatter", "bubble"] as const)(
    "%s retains exact typed source rows for distinct points",
    (chart) => {
      const config = block(chart, {
        x: slot("x"),
        y: slot("y"),
        size: slot("size"),
        pointId: slot("id"),
        split: slot("split"),
      });
      const recorded = result(
        [
          ["x", "dimension"],
          ["y", "measure"],
          ["size", "measure"],
          ["id", "dimension", "text"],
          ["split", "dimension", "text"],
        ],
        [
          [1, 3, "9007199254740993", "first", "A"],
          [1, 3, 5, "second", "B"],
          [null, 3, 0, "third", "B"],
        ],
      );
      const plot = templatePlot(config, recorded);
      expect(plot.drillField).toBe("id");
      expect(plot.markRows).toEqual({
        [chartModelSeriesId('"A"')]: [0],
        [chartModelSeriesId('"B"')]: [1],
      });
      expect(recorded.rows[plot.rows[0] ?? -1]?.[2]).toBe("9007199254740993");
      expect(plot.warnings).toContain("1 points had missing or invalid coordinates or size.");
    },
  );

  test("heatmap axes and data view keep a coordinate whose reading is null", () => {
    const config = block("heatmap", { x: slot("x"), y: slot("y"), values: slot("v") });
    const plot = templatePlot(
      config,
      result(
        [
          ["x", "dimension", "text"],
          ["y", "dimension", "text"],
          ["v", "measure"],
        ],
        [
          ["x1", "y1", null],
          ["x2", "y1", 2],
          [null, "y2", 3],
        ],
      ),
    );
    expect(plot.rows).toEqual([0, 1]);
    expect(plot.markRows?.[primary]).toEqual([1]);
    expect(plot.defaults?.xAxis).toMatchObject({ data: ["x1", "x2"] });
    expect(plot.warnings).toContain("1 cells have missing or invalid coordinates.");
  });

  test("calendar dates retain their calendar day and an empty reading remains visible", () => {
    const config = block("calendarHeatmap", { date: slot("day"), values: slot("v") });
    const plot = templatePlot(
      config,
      result(
        [
          ["day", "dimension", "date"],
          ["v", "measure"],
        ],
        [
          ["2024-03-10", null],
          ["2024-03-11", 7],
          ["2024-02-31", 1],
        ],
      ),
    );
    expect(plot.defaults?.calendar).toMatchObject({ range: ["2024-03-10", "2024-03-11"] });
    expect(plot.defaults?.series).toMatchObject([{ data: [["2024-03-11", 7]] }]);
    expect(plot.rows).toEqual([0, 1]);
  });

  test.each(["radar", "parallel"] as const)(
    "%s sends null readings without inventing zero",
    (chart) => {
      const config = block(chart, {
        values: [
          { id: "a", field: "a" },
          { id: "b", field: "b" },
          { id: "c", field: "c" },
        ],
        entity: slot("entity"),
      });
      const plot = templatePlot(
        config,
        result(
          [
            ["entity", "dimension", "text"],
            ["a", "measure"],
            ["b", "measure"],
            ["c", "measure"],
          ],
          [["one", null, 4, 0]],
        ),
      );
      expect(plot.rows).toEqual([0]);
      expect(plot.defaults?.series).toMatchObject([
        { data: [{ name: "one", value: [null, 4, 0] }] },
      ]);
    },
  );

  test("theme river retains UTC dates and records generated gaps as missing data cells", () => {
    const config = block("themeRiver", {
      date: slot("day"),
      stream: slot("stream"),
      values: slot("v"),
    });
    const columns = [
      ["day", "dimension", "date"],
      ["stream", "dimension", "text"],
      ["v", "measure"],
    ] as Parameters<typeof result>[0];
    const recording = result(columns, [
      ["2024-03-11", "B", 2],
      ["2024-03-10", "A", 1],
    ]);
    const plot = templatePlot(config, recording);
    expect(plot.defaults?.useUTC).toBe(true);
    expect(plot.defaults?.series).toMatchObject([
      {
        data: [
          [Date.UTC(2024, 2, 10), 0, "B"],
          [Date.UTC(2024, 2, 10), 1, "A"],
          [Date.UTC(2024, 2, 11), 2, "B"],
          [Date.UTC(2024, 2, 11), 0, "A"],
        ],
      },
    ]);
    expect(plot.dataViewRows).toEqual([
      ["2024-03-10", "B", null],
      ["2024-03-10", "A", 1],
      ["2024-03-11", "B", 2],
      ["2024-03-11", "A", null],
    ]);
    const over = result(
      columns,
      Array.from({ length: 45 }, (_, i) => [
        new Date(Date.UTC(2024, 0, i + 1)).toISOString().slice(0, 10),
        `stream-${i}`,
        1,
      ]),
    );
    for (const incomplete of [{ ...recording, truncated: true }, over]) {
      const unavailable = templatePlot(config, incomplete);
      expect(unavailable.defaults).toBeUndefined();
      expect(unavailable.dataViewRows).toBeUndefined();
      expect(unavailable.warnings[0]).toContain("complete date and stream matrix");
    }
  });

  test("prepared range diagnostics retain exact source rows and remove reversed bars", () => {
    const config = block("rangeBar", {
      category: slot("category"),
      low: slot("low"),
      high: slot("high"),
    });
    const plot = templatePlot(
      config,
      result(
        [
          ["category", "dimension", "text"],
          ["low", "measure"],
          ["high", "measure"],
        ],
        [
          ["ok", -5, 4],
          ["reversed", 10, 2],
          ["missing", null, 6],
        ],
      ),
    );
    expect(plot.rows).toEqual([0]);
    expect(plot.defaults?.series).toMatchObject([
      { data: [[0, -5, 4]], renderItem: "quackuiRangeBar" },
    ]);
    expect(plot.warnings).toContain("2 ranges have missing or reversed bounds.");
  });

  test("statistical rows reject ambiguous observations and sort retained dates", () => {
    const fixture = block("candlestick", {
      category: slot("date"),
      observation: slot("key"),
      open: slot("open"),
      close: slot("close"),
      low: slot("low"),
      high: slot("high"),
    });
    const recording = result(
      [
        ["date", "dimension", "date"],
        ["key", "dimension", "text"],
        ["open", "dimension"],
        ["close", "dimension"],
        ["low", "dimension"],
        ["high", "dimension"],
      ],
      [
        ["2024-01-05", "later", 1, 2, 0, 3],
        ["2024-01-03", "first", 1, 2, 0, 3],
        ["2024-01-01", "same", 1, 2, 0, 3],
        ["2024-01-01", "same", 1, 2, 0, 4],
        ["2024-01-02", "one", 1, 2, 0, 3],
        ["2024-01-02", "two", 1, 2, 0, 3],
        ["2024-01-04", "reversed", 2, 3, 6, 5],
      ],
    );
    const shape = shapePreparedStatistics(fixture, recording);
    expect(shape.marks.map(({ row }) => row)).toEqual([1, 0]);
    expect(shape.ambiguous).toBe(2);
    expect(shape.invalid).toBe(1);
    expect(shapePreparedStatistics(fixture, { ...recording, truncated: true })).toMatchObject({
      incomplete: true,
      marks: [],
    });
  });

  test("boxplots leave gaps for a missing statistic and reject decreasing quartiles", () => {
    const fixture = block("boxplot", {
      category: slot("category"),
      observation: slot("key"),
      minimum: slot("min"),
      q1: slot("q1"),
      median: slot("median"),
      q3: slot("q3"),
      maximum: slot("max"),
    });
    const recording = result(
      [
        ["category", "dimension", "text"],
        ["key", "dimension", "text"],
        ["min", "dimension"],
        ["q1", "dimension"],
        ["median", "dimension"],
        ["q3", "dimension"],
        ["max", "dimension"],
      ],
      [
        ["valid", "a", 1, 2, 3, 4, 5],
        ["missing", "b", 1, 2, null, 4, 5],
        ["decreasing", "c", 1, 4, 3, 2, 5],
      ],
    );
    expect(shapePreparedStatistics(fixture, recording)).toMatchObject({
      invalid: 2,
      marks: [{ key: "valid", values: [1, 2, 3, 4, 5], row: 0 }],
    });
  });

  test("hierarchy nodes count with their whole leaf path and explicit drill remains available", () => {
    const config = block("treemap", {
      path: [
        { id: "g", field: "group" },
        { id: "l", field: "leaf" },
      ],
      weight: slot("w"),
    });
    const plot = templatePlot(
      config,
      result(
        [
          ["group", "dimension", "text"],
          ["leaf", "dimension", "text"],
          ["w", "measure"],
        ],
        Array.from({ length: 1001 }, (_, i) => [`group-${i}`, `leaf-${i}`, 3]),
      ),
    );
    expect(plot.rows).toHaveLength(1000);
    expect(plot.warnings[0]).toContain("complete hierarchy paths");
    expect(plot.drillFields).toEqual(["group", "leaf"]);
    expect(plot.nativeNavigation).toBe(true);
    const incomplete = templatePlot(
      config,
      result(
        [
          ["group", "dimension", "text"],
          ["leaf", "dimension", "text"],
          ["w", "measure"],
        ],
        [
          ["one", null, 5],
          ["one", "two", 4],
          ["invalid", "negative", -2],
        ],
      ),
    );
    expect(incomplete.rows).toEqual([1]);
    expect(incomplete.warnings).toContain("2 rows have missing or invalid values.");
  });

  test("relationship marks use typed keys, count complete pairs, and reject Sankey cycles", () => {
    const bindings = { source: slot("source"), target: slot("target"), weight: slot("w") };
    const columns = [
      ["source", "dimension"],
      ["target", "dimension"],
      ["w", "measure"],
    ] as Parameters<typeof result>[0];
    const graph = templatePlot(
      block("graph", bindings),
      result(columns, [
        [1, "1", 3],
        ["1", 2, 4],
        [null, 4, 1],
        [2, 3, -1],
      ]),
    );
    expect(graph.rows).toEqual([0, 1]);
    expect(graph.defaults?.series).toMatchObject([
      {
        data: [{ id: "1" }, { id: '"1"' }, { id: "2" }],
        links: [
          { source: "1", target: '"1"', value: 3 },
          { source: '"1"', target: "2", value: 4 },
        ],
      },
    ]);
    const capped = templatePlot(
      block("graph", bindings),
      result(
        columns,
        Array.from({ length: 700 }, (_, i) => [`left-${i}`, `right-${i}`, 1]),
      ),
    );
    expect(capped.rows).toHaveLength(666);
    expect(capped.warnings[0]).toContain("edge and its endpoints");
    const cyclic = templatePlot(
      block("sankey", bindings),
      result(columns, [
        [1, 2, 3],
        [2, 1, 4],
      ]),
    );
    expect(cyclic.error).toContain("cannot lay out cycles");
    expect(cyclic.defaults).toBeUndefined();
    expect(cyclic.rows).toEqual([0, 1]);
    expect(cyclic.drillFields).toEqual(["source", "target"]);
  });
});

test("the registered range renderer clips a crossing interval and omits an offscreen one", async () => {
  await import("../src/components/report/charts/EChartsPlot");
  const { init } = await import("echarts/core");
  const config = block("rangeBar", {
    category: slot("category"),
    low: slot("low"),
    high: slot("high"),
  });
  const plot = templatePlot(
    config,
    result(
      [
        ["category", "dimension", "text"],
        ["low", "measure"],
        ["high", "measure"],
      ],
      [
        ["crosses", -50, 50],
        ["outside", 30, 40],
      ],
    ),
  );
  const svg = init(null, undefined, { renderer: "svg", ssr: true, width: 480, height: 240 });
  try {
    const series = plot.defaults?.series;
    if (!Array.isArray(series) || !series[0] || typeof series[0] !== "object")
      throw new Error("Missing range fixture");
    svg.setOption({
      ...plot.defaults,
      animation: false,
      xAxis: { id: "value-axis", type: "value", min: -5, max: 5 },
      series: [{ ...series[0], itemStyle: { color: "#234567" } }],
    });
    const output = svg.renderToSVGString();
    const marks = [...output.matchAll(/<path[^>]*fill="#234567"/g)];
    expect(marks).toHaveLength(1);
    expect(marks[0]?.[0]).toContain("M70");
  } finally {
    svg.dispose();
  }
});
