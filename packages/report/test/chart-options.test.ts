import { expect, test } from "bun:test";
import {
  AuthoredChartOptionsSchema,
  type ChartOptionObject,
  defaultChartConfig,
  ReportDefinitionSchema,
  validateAuthoredChartOptions,
  validateInlineChartAsset,
} from "@quackui/shared";
import { primaryChartDatasetId, resolveChartOptions } from "../src/chart-options";
import { chartPrimaryDataset } from "../src/chart-primary-dataset";

const defaults: ChartOptionObject = {
  animation: true,
  backgroundColor: "transparent",
  color: ["blue", "green"],
  dataset: [{ id: "model", source: [["A", 2]] }],
  series: [
    { id: "active", type: "bar", name: "Revenue", data: [2], itemStyle: { borderWidth: 1 } },
    { id: "supplement", type: "bar", data: [3] },
  ],
};

function resolve(overrides: ChartOptionObject, modelSeriesIds = ["active", "dormant"]) {
  return resolveChartOptions({
    defaults,
    overrides,
    allowedSeriesTypes: ["bar", "line"],
    modelSeriesIds,
    primaryDatasetId: "model",
  });
}

test("option components merge by ID, primitive arrays replace, and dormant IDs stay dormant", () => {
  const result = resolve({
    animation: false,
    backgroundColor: null,
    color: [],
    series: [
      { id: "active", itemStyle: { borderWidth: 0 } },
      { id: "dormant", itemStyle: { borderWidth: 2 } },
      { id: "supplement", $remove: true },
      { id: "new", type: "line", datasetId: "$primary" },
    ],
  });
  expect(result).toEqual({
    ok: true,
    options: {
      ...defaults,
      animation: false,
      backgroundColor: null,
      color: [],
      series: [
        { id: "active", type: "bar", name: "Revenue", data: [2], itemStyle: { borderWidth: 0 } },
        { id: "new", type: "line", datasetId: "model" },
      ],
    },
  });
  expect(resolve({})).toEqual({ ok: true, options: defaults });
});

test("protects model data and requires a selected model-backed series in every branch", () => {
  const cases: ChartOptionObject[] = [
    { series: [{ id: "active", data: [88] }] },
    { series: [{ id: "active", type: "pie" }] },
    { series: [{ id: "active", $remove: true }] },
    { dataset: [{ id: "model", $remove: true }] },
    { options: [{ series: [{ id: "active", show: false }] }] },
    { media: [{ option: { legend: [{ id: "legend", selected: { Revenue: false } }] } }] },
    { series: [{ id: "new", type: "line", datasetId: "missing" }] },
  ];
  for (const overrides of cases) {
    expect(resolve(overrides).ok).toBe(false);
  }
});

test("validates option limits, resource sinks, executable values and prototype properties", () => {
  for (const options of [
    { title: { text: "<img src=x>" } },
    { title: { link: "https://example.org" } },
    { tooltip: { extraCssText: "color: red", renderMode: "html" } },
    { graphic: { elements: [{ during: "opaque" }] } },
    { toolbox: { feature: { saveAsImage: { name: "../report" } } } },
    { graphic: { elements: [{ onclick() {} }] } },
    { animationDuration: 10_001 },
    { tooltip: { textStyle: { fontFamily: "sans;color:red" } } },
    { grid: { width: "4097px" } },
    { title: { text: "é".repeat(65_536) } },
    JSON.parse('{"__proto__":{"danger":true}}'),
  ]) {
    expect(validateAuthoredChartOptions(options).length).toBeGreaterThan(0);
  }
});

test("reports work limits before rendering with authored and result-driven domains", () => {
  const override: ChartOptionObject = { yAxis: [{ id: "values", interval: 0.75 }] };
  const withDomains = {
    defaults,
    overrides: override,
    modelSeriesIds: ["active"],
    allowedSeriesTypes: ["bar"],
  };
  expect(resolveChartOptions(withDomains).ok).toBe(true);
  expect(resolveChartOptions({ ...withDomains, axisDomains: { values: [0, 1_000] } })).toEqual({
    ok: false,
    issues: [
      {
        path: "$.yAxis[0]",
        message: "Chart exceeds 1000 combined axis ticks and split lines",
      },
    ],
  });
  expect(resolve({ calendar: [{ id: "dates", range: ["2000-01-01", "2012-01-01"] }] }).ok).toBe(
    false,
  );
  expect(
    resolve({
      graphic: [
        { id: "graphics", elements: Array.from({ length: 2_001 }, () => ({ type: "rect" })) },
      ],
    }).ok,
  ).toBe(false);
});

test("checks inline geometry keys, coordinates and closure", () => {
  const feature = {
    type: "Feature",
    properties: { region: "r0" },
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [0, 1],
          [1, 1],
          [0, 0],
        ],
      ],
    },
  };
  const collection = { type: "FeatureCollection", features: [feature] };
  expect(validateInlineChartAsset(collection, "region")).toEqual([]);
  expect(validateInlineChartAsset(collection, "name")).toHaveLength(1);
  expect(
    validateInlineChartAsset({ ...collection, features: [feature, feature] }, "region"),
  ).toHaveLength(1);
  feature.geometry.coordinates[0]?.[1]?.splice(1, 1, 120);
  expect(validateInlineChartAsset(collection, "region")).toHaveLength(1);
});

test("recognizes contextual option paths and rejects unknown nested variants", () => {
  expect(
    resolve({
      title: [{ id: "title", textStyle: { rich: { style: { color: "green" } } } }],
      series: [{ id: "active", emphasis: { itemStyle: { color: "green" } } }],
    }).ok,
  ).toBe(true);
  expect(
    resolve({
      series: [{ id: "active", emphasis: { itemStyle: { imaginaryColor: "green" } } }],
    }),
  ).toEqual({
    ok: false,
    issues: [
      {
        path: "$.series[0].emphasis.itemStyle.imaginaryColor",
        message: "Unknown chart option path",
      },
    ],
  });
});

test("resolves bounded local transform pipelines and rejects cycles and regex", () => {
  const one = {
    id: "typed",
    fromDatasetId: "$primary",
    transform: { type: "filter", config: { dimension: 1, gt: 1 } },
  };
  const sort = { type: "sort", config: { dimension: 1, order: "asc" } };
  const two = { id: "ordered", fromDatasetId: "typed", transform: sort };
  const output = resolve({
    dataset: [one, two],
    series: [{ id: "filtered", type: "bar", datasetId: "ordered" }],
  });
  expect(output.ok).toBe(true);
  if (output.ok)
    expect(output.options.dataset).toEqual([
      { id: "model", source: [["A", 2]] },
      { ...one, fromDatasetId: "model" },
      two,
    ]);
  expect(resolve({ dataset: [{ ...one, fromDatasetId: "ordered" }, two] }).ok).toBe(false);
  expect(
    resolve({ dataset: [{ ...two, fromDatasetId: "$primary", transform: Array(5).fill(sort) }] })
      .ok,
  ).toBe(false);
  expect(
    resolve({
      dataset: [{ ...one, transform: { type: "filter", config: { dimension: 1, reg: ".*" } } }],
    }).ok,
  ).toBe(false);
});

test("combines the selected timeline and media by component ID without restoring removed entries", () => {
  const overrides: ChartOptionObject = {
    options: [{ series: [{ id: "active", itemStyle: { borderWidth: 3 } }] }],
    media: [
      { query: { maxWidth: 450 }, option: { series: [{ id: "supplement", $remove: true }] } },
      { option: { series: [{ id: "active", itemStyle: { borderWidth: 9 } }] } },
    ],
  };
  const base = { defaults, overrides, modelSeriesIds: ["active"], allowedSeriesTypes: ["bar"] };
  const compact = resolveChartOptions({
    ...base,
    selection: { viewport: { width: 420, height: 300 } },
  });
  expect(compact).toEqual({
    ok: true,
    options: {
      ...defaults,
      series: [
        { id: "active", type: "bar", name: "Revenue", data: [2], itemStyle: { borderWidth: 3 } },
      ],
    },
  });
  const wide = resolveChartOptions({
    ...base,
    selection: { viewport: { width: 720, height: 300 } },
  });
  expect(wide.ok).toBe(true);
  if (wide.ok)
    expect(wide.options.series).toEqual([
      { id: "active", type: "bar", name: "Revenue", data: [2], itemStyle: { borderWidth: 9 } },
      { id: "supplement", type: "bar", data: [3] },
    ]);
});

test("checks combined frame and responsive visibility before save", () => {
  const result = resolveChartOptions({
    defaults,
    overrides: {
      options: [{ series: [{ id: "active", show: false }] }],
      media: [
        {
          query: { minWidth: 400, maxHeight: 900 },
          option: { series: [{ id: "supplement", show: false }] },
        },
        { query: { minHeight: 1000 }, option: { animation: false } },
      ],
    },
    modelSeriesIds: ["active", "supplement"],
    allowedSeriesTypes: ["bar"],
  });
  expect(result).toEqual({
    ok: false,
    issues: [
      {
        path: "$.effective.series",
        message: "Each chart branch must display a selected model-backed series",
      },
    ],
  });
});

test("bounds an interval against data taken from a refreshed render option", () => {
  const result = resolveChartOptions({
    defaults: {
      xAxis: { id: "category-axis", type: "category", data: ["A", "B"] },
      yAxis: { id: "value-axis", type: "value" },
      series: [{ id: "active", type: "bar", data: [1, 1001] }],
    },
    overrides: { yAxis: [{ id: "value-axis", interval: 0.75 }] },
    modelSeriesIds: ["active"],
    allowedSeriesTypes: ["bar"],
  });
  expect(result).toEqual({
    ok: false,
    issues: [
      {
        path: "$.yAxis[0]",
        message: "Chart exceeds 1000 combined axis ticks and split lines",
      },
    ],
  });
});

test("restores a dormant item style when the typed item identity returns", () => {
  const input = {
    defaults,
    overrides: {
      series: [{ id: "active", itemStyles: { '"B"': { itemStyle: { color: "red" } } } }],
    },
    modelSeriesIds: ["active"],
    allowedSeriesTypes: ["bar"],
  } satisfies Parameters<typeof resolveChartOptions>[0];
  expect(resolveChartOptions({ ...input, itemIdsBySeries: { active: ['"A"'] } })).toEqual({
    ok: true,
    options: defaults,
  });
  const restored = resolveChartOptions({ ...input, itemIdsBySeries: { active: ['"B"'] } });
  expect(restored.ok).toBe(true);
  if (restored.ok)
    expect(restored.options.series).toEqual([
      {
        id: "active",
        name: "Revenue",
        type: "bar",
        itemStyle: { borderWidth: 1 },
        data: [{ id: '"B"', value: 2, itemStyle: { color: "red" } }],
      },
      { id: "supplement", type: "bar", data: [3] },
    ]);
});

test("primary datasets retain typed row provenance and use a collision-free dimension", () => {
  const { dataset, provenanceDimension } = chartPrimaryDataset({
    columns: [
      {
        id: "__quackui_row",
        label: "Existing field",
        role: "dimension",
        kind: "text",
        type: "VARCHAR",
      },
      { id: "amount", label: "Amount", role: "measure", kind: "number", type: "DOUBLE" },
    ],
    rows: [
      ["001", 2],
      ["02", null],
    ],
  });
  expect(dataset).toEqual({
    id: primaryChartDatasetId,
    dimensions: ["__quackui_row", "amount", provenanceDimension],
    sourceHeader: false,
    source: [
      ["001", 2, 0],
      ["02", null, 1],
    ],
  });
  expect(provenanceDimension).not.toBe("__quackui_row");
});

test("rejects gauge ticks and generated pictorial symbols beyond shared work limits", () => {
  const cases: (ChartOptionObject & { type: string })[] = [
    { id: "active", type: "gauge", splitNumber: 1100 },
    { id: "active", type: "pictorialBar", symbolRepeat: 3000 },
  ];
  for (const series of cases) {
    expect(
      resolveChartOptions({
        defaults: { series: [{ id: "active", type: series.type, data: [1] }] },
        overrides: { series: [{ ...series }] },
        modelSeriesIds: ["active"],
        allowedSeriesTypes: [series.type],
      }).ok,
    ).toBe(false);
  }
});

test("defers automatic repetition until layout and enforces its viewport bound", () => {
  const input = {
    defaults: {
      xAxis: { id: "category-axis", type: "category", data: ["A", "B"] },
      yAxis: { id: "value-axis", type: "value", min: 0, max: 100 },
      series: [{ id: "active", type: "pictorialBar", data: [40, 70] }],
    },
    modelSeriesIds: ["active"],
    allowedSeriesTypes: ["pictorialBar"],
    overrides: { series: [{ id: "active", symbolRepeat: true, symbolSize: 0.5 }] },
  } satisfies Parameters<typeof resolveChartOptions>[0];
  expect(resolveChartOptions(input).ok).toBe(true);
  expect(
    resolveChartOptions({ ...input, selection: { viewport: { width: 200, height: 80 } } }).ok,
  ).toBe(true);
  expect(
    resolveChartOptions({ ...input, selection: { viewport: { width: 200, height: 1_000 } } }),
  ).toMatchObject({
    ok: false,
    issues: [
      {
        path: "$.effective.series[0].symbolRepeat",
        message: "Chart exceeds 2000 generated symbols at this viewport",
      },
    ],
  });
});

test("checks radar indicators and Cartesian matrix cell expansion", () => {
  const indicator = Array.from({ length: 30 }, (_, index) => ({ name: `Axis ${index}` }));
  const dimension = Array.from({ length: 40 }, (_, index) => `Value ${index}`);
  expect(resolve({ radar: [{ id: "radar", indicator, splitNumber: 50 }] })).toMatchObject({
    ok: false,
    issues: [{ path: "$.radar[0].indicator" }],
  });
  expect(
    resolve({ matrix: [{ id: "matrix", x: { data: dimension }, y: { data: dimension } }] }),
  ).toMatchObject({
    ok: false,
    issues: [{ path: "$.matrix[0]" }],
  });
});

test("media branches cannot replace a model-backed Sankey's links", () => {
  const result = resolveChartOptions({
    defaults: {
      series: [
        {
          id: "model:main",
          type: "sankey",
          nodes: [{ name: "A" }, { name: "B" }],
          links: [{ source: "A", target: "B", value: 5 }],
        },
      ],
    },
    overrides: {
      media: [
        {
          query: { maxWidth: 480 },
          option: {
            series: [{ id: "model:main", links: [{ source: "A", target: "B", value: 600 }] }],
          },
        },
      ],
    },
    modelSeriesIds: ["model:main"],
    allowedSeriesTypes: ["sankey"],
  });
  expect(result).toMatchObject({
    ok: false,
    issues: [{ path: "$.media[0].option.series[0].links" }],
  });
});

test("a transformed logical primary source can be the selected model-backed series", () => {
  const draft: ChartOptionObject = {
    dataset: [
      {
        id: "selected",
        fromDatasetId: "$primary",
        transform: [
          { type: "filter", config: { dimension: 1, gt: 1 } },
          { type: "sort", config: { dimension: 1, order: "asc" } },
        ],
      },
    ],
    series: [
      { id: "active", show: false },
      { id: "comparison", type: "line", datasetId: "selected" },
    ],
  };
  expect(resolve(draft).ok).toBe(true);
  expect(
    resolve({
      ...draft,
      series: [
        { id: "active", show: false },
        { id: "comparison", type: "line", datasetId: "selected", data: [20] },
      ],
    }).ok,
  ).toBe(false);
});

test("resolves a coordinate ID to its index after a branch removes an earlier axis", () => {
  const input = {
    defaults: {
      ...defaults,
      xAxis: [
        { id: "first", type: "value" },
        { id: "target", type: "value" },
      ],
    },
    modelSeriesIds: ["active"],
    allowedSeriesTypes: ["bar"],
    overrides: {
      xAxis: [{ id: "first", $remove: true }],
      series: [{ id: "active", xAxisId: "target" }],
    },
  } satisfies Parameters<typeof resolveChartOptions>[0];
  const resolved = resolveChartOptions(input);
  expect(resolved.ok).toBe(true);
  if (resolved.ok)
    expect(resolved.options.series).toEqual([
      {
        id: "active",
        type: "bar",
        name: "Revenue",
        data: [2],
        itemStyle: { borderWidth: 1 },
        xAxisIndex: 0,
      },
      { id: "supplement", type: "bar", data: [3] },
    ]);
  expect(
    resolveChartOptions({
      ...input,
      overrides: { series: [{ id: "active", xAxisId: "missing" }] },
    }),
  ).toMatchObject({
    ok: false,
    issues: [{ path: "$.series[0].xAxisId", message: "Expected an available xAxis ID" }],
  });
});

test("validates shapes and enum unions while preserving valid nulls", () => {
  const invalidOptions: { draft: ChartOptionObject; path: string }[] = [
    {
      draft: { title: [{ id: "title", textStyle: { fontSize: {} } }] },
      path: "$.title[0].textStyle.fontSize",
    },
    { draft: { legend: [{ id: "legend", show: [] }] }, path: "$.legend[0].show" },
    { draft: { xAxis: [{ id: "axis", type: "impossible" }] }, path: "$.xAxis[0].type" },
    {
      draft: { visualMap: [{ id: "map", type: "continuous", range: ["1", 3] }] },
      path: "$.visualMap[0].range[0]",
    },
  ];
  for (const { draft, path } of invalidOptions) {
    expect(resolve(draft)).toMatchObject({ ok: false, issues: [{ path }] });
  }
  expect(
    resolve({
      backgroundColor: null,
      grid: [{ id: "grid", width: "70%" }],
      xAxis: [{ id: "axis", type: "category" }],
      visualMap: [{ id: "map", type: "continuous", range: [1, 3] }],
      series: [
        {
          id: "active",
          itemStyle: {
            color: {
              type: "linear",
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: "blue" },
                { offset: 1, color: "white" },
              ],
            },
          },
        },
      ],
    }).ok,
  ).toBe(true);
});

test("applies UTF-8 options and combined report bytes before saving", () => {
  const overrides = { title: [{ id: "title", text: "é".repeat(62_000) }] };
  const blocks = Array.from({ length: 9 }, (_, index) => ({
    id: `chart-${index}`,
    type: "chart",
    chart: "column",
    layout: { x: 0, y: index * 250, w: 500, h: 220 },
    chartConfig: { ...defaultChartConfig(), overrides },
  }));
  expect(ReportDefinitionSchema.safeParse({ blocks: blocks.slice(0, 8) }).success).toBe(true);
  const overBudget = ReportDefinitionSchema.safeParse({ blocks });
  expect(overBudget.success).toBe(false);
  if (!overBudget.success) expect(overBudget.error.issues[0]?.message).toContain("1048576 bytes");
});

test("rejects circular and over-deep browser options before recursive schema parsing", () => {
  const cyclic: Record<string, unknown> = {};
  cyclic.child = cyclic;
  let deep: Record<string, unknown> = {};
  for (let index = 0; index < 33; index++) deep = { child: deep };
  expect(AuthoredChartOptionsSchema.safeParse(cyclic).success).toBe(false);
  expect(AuthoredChartOptionsSchema.safeParse(deep).success).toBe(false);
});

test("rejects an inline map that exceeds its vertex or feature limit", () => {
  const one = {
    type: "Feature",
    properties: { key: "one" },
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [1, 0],
          [0, 1],
          [0, 0],
        ],
      ],
    },
  };
  const tooManyFeatures = Array.from({ length: 501 }, (_, index) => ({
    ...one,
    properties: { key: `k${index}` },
  }));
  expect(
    validateInlineChartAsset({ type: "FeatureCollection", features: tooManyFeatures }, "key")[0]
      ?.message,
  ).toContain("500 features");

  const ring = Array.from({ length: 8_001 }, () => [0, 0]);
  const tooManyVertices = { ...one, geometry: { type: "Polygon", coordinates: [ring] } };
  expect(
    validateInlineChartAsset({ type: "FeatureCollection", features: [tooManyVertices] }, "key")[0]
      ?.message,
  ).toContain("8000 vertices");
});
