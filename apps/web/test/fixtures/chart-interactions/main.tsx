import { type ChartBlock, ChartBlockSchema, QueryResultSchema } from "@quackui/shared";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateChart } from "../../../src/components/report/charts/TemplateChart";
import "../../../src/styles.css";

const base = ChartBlockSchema.parse({
  tabId: "tab1",
  id: "c",
  type: "chart",
  chart: "sunburst",
  layout: { x: 32, y: 40, w: 560, h: 360 },
  bindings: {
    path: [
      { id: "group", field: "year" },
      { id: "child", field: "city" },
    ],
    weight: [{ id: "weight", field: "sales" }],
  },
});
const result = QueryResultSchema.parse({
  columns: [
    { id: "year", label: "Year", kind: "number", role: "dimension", type: "INTEGER" },
    { id: "city", label: "City", kind: "text", role: "dimension", type: "VARCHAR" },
    { id: "sales", label: "Sales", kind: "number", role: "measure", type: "DECIMAL" },
  ],
  rows: [
    [2024, "Oak Hill", 4],
    [2024, "Cedar Brook", 6],
    [2025, "Lake View", 10],
  ],
  rowCount: 3,
  truncated: false,
  sql: "",
  params: [],
  durationMs: 0,
  cached: true,
  modelVersion: 1,
  ranAt: "2026-01-01T00:00:00Z",
});

const settings = new URLSearchParams(location.search);
const renderer = settings.get("renderer") === "svg" ? "svg" : "canvas";
const chart: ChartBlock = {
  ...base,
  chartConfig: {
    version: 1 as const,
    templateRevision: 1 as const,
    preset: "harbour" as const,
    renderer,
  },
};

const showTransform = settings.has("transform");
const transformedChart = ChartBlockSchema.parse({
  ...base,
  chart: "scatter",
  bindings: {
    x: [{ id: "x", field: "x" }],
    y: [{ id: "y", field: "y" }],
    pointId: [{ id: "year", field: "year" }],
  },
  chartConfig: {
    ...chart.chartConfig,
    overrides: {
      dataset: [
        {
          id: "ranked-points",
          fromDatasetId: "$primary",
          transform: [
            { type: "filter", config: { dimension: "x", ">": 1 } },
            { type: "sort", config: { dimension: "x", order: "desc" } },
          ],
        },
      ],
      series: [
        {
          id: "comparison",
          name: "Comparison",
          type: "scatter",
          datasetId: "ranked-points",
          encode: { x: "x", y: "y" },
          symbolSize: 32,
          itemStyle: { color: "#bd2242" },
        },
      ],
    },
  },
});
const resultWithPoints = QueryResultSchema.parse({
  ...result,
  columns: [
    { id: "x", label: "X", kind: "number", role: "dimension", type: "INTEGER" },
    { id: "y", label: "Y", kind: "number", role: "dimension", type: "INTEGER" },
    { id: "year", label: "Year", kind: "number", role: "dimension", type: "INTEGER" },
  ],
  rows: [
    [1, 4, 2024],
    [9, 8, 2025],
    [5, 3, 2030],
  ],
});

function Fixture() {
  const [editing, setEditing] = useState(false);
  const [native, setNative] = useState(0);
  const [drilled, setDrilled] = useState("");
  const [watching, setWatching] = useState(false);
  const [pixel, setPixel] = useState("");
  const readPoint = async () => {
    const { getInstanceByDom } = await import("echarts/core");
    const host = document.querySelector<HTMLElement>("[data-chart-renderer]");
    const instance = host && getInstanceByDom(host);
    if (!instance) return;
    const [x, y] = instance.convertToPixel({ seriesId: "comparison" }, [5, 3]) as number[];
    if (x === undefined || y === undefined) return;
    const bounds = host.getBoundingClientRect();
    setPixel(
      JSON.stringify({
        x: bounds.left + ((x + 10) * bounds.width) / instance.getWidth(),
        y: bounds.top + (y * bounds.height) / instance.getHeight(),
      }),
    );
  };
  const watch = async () => {
    const { getInstanceByDom } = await import("echarts/core");
    const host = document.querySelector<HTMLElement>("[data-chart-renderer]");
    const instance = host && getInstanceByDom(host);
    if (!instance) return;
    instance.on("sunburstroottonode", () => setNative((count) => count + 1));
    setWatching(true);
  };
  return (
    <>
      <nav aria-label="Fixture controls" className="flex items-center gap-2 p-2">
        {showTransform ? (
          <button type="button" onClick={() => void readPoint()}>
            Read transformed point
          </button>
        ) : (
          <button type="button" disabled={watching} onClick={() => void watch()}>
            Watch native navigation
          </button>
        )}
        <label className="flex items-center gap-1">
          <input
            type="checkbox"
            checked={editing}
            onChange={(event) => setEditing(event.target.checked)}
          />
          Editing
        </label>
      </nav>
      <p id="native-events">Native navigations {native}</p>
      <p id="app-drill">{drilled || "No application drill"}</p>
      <p id="mark-position">{pixel}</p>
      <div className="relative h-[420px]">
        <div className="absolute top-10 left-8 h-[360px] w-[560px] origin-top-left scale-[0.65] border border-line">
          <TemplateChart
            block={showTransform ? transformedChart : chart}
            result={showTransform ? resultWithPoints : result}
            title={showTransform ? "Transformed points" : "Sales hierarchy"}
            editing={editing}
            drill={{
              can: (id) => id === "year",
              drill: (field, value, row) => setDrilled(JSON.stringify({ field, value, row })),
            }}
          />
        </div>
      </div>
    </>
  );
}

const root = document.querySelector("#fixture");
if (root) createRoot(root).render(<Fixture />);
