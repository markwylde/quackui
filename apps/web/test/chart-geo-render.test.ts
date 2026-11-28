import { expect, test } from "bun:test";
import { chartModelSeriesId, resolveChartMap } from "@quackui/report";
import { resolveChartOptions } from "@quackui/report/chart-options";
import { ChartBlockSchema, defaultChartConfig, type QueryResult } from "@quackui/shared";
import { LinesChart } from "echarts/charts";
import { GeoComponent } from "echarts/components";
import { init, registerMap, use } from "echarts/core";
import { SVGRenderer } from "echarts/renderers";
import { templatePlot } from "../src/components/report/charts/templateOptions";

use([LinesChart, GeoComponent, SVGRenderer]);

test("the geographic lines adapter renders valid recorded coordinates on the local World revision", async () => {
  const asset = { kind: "builtin", id: "world", revision: 1 } as const;
  const block = ChartBlockSchema.parse({
    tabId: "tab1",
    id: "lines",
    type: "chart",
    chart: "geoLines",
    layout: { x: 0, y: 0, w: 480, h: 240 },
    chartConfig: { ...defaultChartConfig(), asset },
    bindings: {
      fromLongitude: [{ id: "x1", field: "x1" }],
      fromLatitude: [{ id: "y1", field: "y1" }],
      toLongitude: [{ id: "x2", field: "x2" }],
      toLatitude: [{ id: "y2", field: "y2" }],
    },
  });
  const result: QueryResult = {
    columns: ["x1", "y1", "x2", "y2"].map((id) => ({
      id,
      label: id,
      role: "dimension",
      kind: "number",
      type: "DOUBLE",
    })),
    rows: [
      [2, 48, 14, 50],
      [188, 0, 0, 0],
    ],
    rowCount: 2,
    truncated: false,
    sql: "",
    params: [],
    durationMs: 0,
    cached: false,
    modelVersion: 1,
    ranAt: "2026-01-01T00:00:00.000Z",
  };
  const map = await resolveChartMap(asset);
  registerMap(map.id, map.geometry);
  const plot = templatePlot(block, result, map);
  expect(plot.rows).toEqual([0]);
  expect(plot.warnings).toEqual(["1 map rows have invalid values or coordinates."]);
  if (!plot.defaults) throw new Error("Geographic line fixture is missing renderer options");
  const resolved = resolveChartOptions({
    defaults: plot.defaults,
    modelSeriesIds: [chartModelSeriesId("main")],
    allowedSeriesTypes: plot.seriesTypes,
    overrides: { series: [{ id: chartModelSeriesId("main"), lineStyle: { color: "#234567" } }] },
  });
  if (!resolved.ok) throw new Error(JSON.stringify(resolved.issues));
  const chart = init(null, undefined, { renderer: "svg", ssr: true, width: 480, height: 240 });
  try {
    chart.setOption({ ...resolved.options, animation: false });
    expect(chart.renderToSVGString()).toMatch(/<path[^>]*stroke="#234567"/);
  } finally {
    chart.dispose();
  }
});
