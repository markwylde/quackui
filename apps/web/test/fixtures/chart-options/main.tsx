import type { ChartData } from "@quackui/report";
import { type ChartConfig, defaultChartConfig, validateInlineChartAsset } from "@quackui/shared";
import { getInstanceByDom } from "echarts/core";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Chart } from "../../../src/components/report/charts/Chart";
import { ChartPlot } from "../../../src/components/report/charts/ChartPlot";
import "../../../src/styles.css";

const chartData: ChartData = {
  other: { categories: 0, series: 0 },
  categories: [
    { value: "North", label: "North" },
    { value: "South", label: "South" },
  ],
  series: [
    {
      key: "amount",
      label: "Amount",
      value: null,
      points: [
        { value: 12, text: "12" },
        { value: 20, text: "20" },
      ],
    },
  ],
  truncated: false,
  incomplete: false,
  dropped: 0,
  totalCategories: 2,
  totalSeries: 1,
  nonNumeric: [],
};

const config: ChartConfig = {
  ...defaultChartConfig(),
  renderer: "svg",
  overrides: {
    title: [
      { id: "frame-title", text: "Base frame" },
      { id: "wide-title", text: "Wide layout only", top: 30 },
    ],
    timeline: [{ id: "frames", axisType: "category", data: ["First", "Second"] }],
    options: [
      { title: [{ id: "frame-title", text: "First frame title" }] },
      { title: [{ id: "frame-title", text: "Second frame title" }] },
    ],
    media: [{ query: { maxWidth: 480 }, option: { title: [{ id: "wide-title", $remove: true }] } }],
  },
};

const pictorialOption = {
  animation: false,
  xAxis: { type: "category", data: ["North", "South"] },
  yAxis: { type: "value", min: 0, max: 100 },
  series: [{ type: "pictorialBar", symbolRepeat: true, symbolSize: 0.5, data: [40, 70] }],
};

const hostileLabel =
  '<img src="/unexpected-chart-resource" onerror="window.chartFixtureRan = true">';
const hostileData = {
  ...chartData,
  categories: [{ value: hostileLabel, label: hostileLabel }, ...chartData.categories.slice(1)],
};
const hostileConfig: ChartConfig = {
  ...defaultChartConfig(),
  renderer: "svg",
  overrides: {
    toolbox: [
      {
        id: "tools",
        show: true,
        right: 0,
        top: 0,
        itemSize: 20,
        feature: { dataView: { show: true, readOnly: true } },
      },
    ],
  },
};
const hostileGeometry = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      properties: { key: "region-1", name: hostileLabel },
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
    },
  ],
};

function toolboxPoint() {
  const host = document.querySelector<HTMLElement>("[data-chart-renderer]");
  const chart = host && getInstanceByDom(host);
  const icon = chart
    ?.getZr()
    .storage.getDisplayList()
    .find((entry) => {
      const title: unknown = Reflect.get(entry, "__title");
      return typeof title === "string" && /data view/i.test(title);
    });
  if (!host || !icon) return null;
  const bounds = icon.getBoundingRect().clone();
  const transform = icon.getComputedTransform();
  if (transform) bounds.applyTransform(transform);
  const root = host.getBoundingClientRect();
  return { x: root.x + bounds.x + bounds.width / 2, y: root.y + bounds.y + bounds.height / 2 };
}
Object.assign(window, { chartFixtureToolboxPoint: toolboxPoint });

function SafetyFixture() {
  const [assetError, setAssetError] = useState("");
  return (
    <>
      <button
        type="button"
        onClick={() => {
          const host = document.querySelector<HTMLElement>("[data-chart-renderer]");
          if (host)
            getInstanceByDom(host)?.dispatchAction({
              type: "showTip",
              seriesIndex: 0,
              dataIndex: 0,
            });
        }}
      >
        Show hostile tooltip
      </button>
      <button
        type="button"
        onClick={() => {
          const issue = validateInlineChartAsset(hostileGeometry, "key")[0];
          setAssetError(issue ? `${issue.path} — ${issue.message}` : "");
        }}
      >
        Validate inline map
      </button>
      <div className="h-96" style={{ width: 720 }}>
        <Chart type="column" title="Hostile labels" data={hostileData} config={hostileConfig} />
      </div>
      {assetError && <p role="alert">{assetError}</p>}
    </>
  );
}

function Fixture() {
  const [mode] = useState(() => new URLSearchParams(location.search).get("mode"));
  const [small, setSmall] = useState(false);
  const [tall, setTall] = useState(false);
  if (mode === "safety") return <SafetyFixture />;
  if (mode === "repeat") {
    return (
      <>
        <button type="button" onClick={() => setTall(!tall)}>
          {tall ? "Restore small viewport" : "Increase viewport height"}
        </button>
        <div className="flex w-96 flex-col" style={{ height: tall ? 1200 : 150 }}>
          <ChartPlot
            option={pictorialOption}
            renderer="svg"
            resetKey={chartData}
            tooltip={() => ""}
          />
        </div>
      </>
    );
  }
  return (
    <>
      <button type="button" onClick={() => setSmall(!small)}>
        {small ? "Use wide layout" : "Use compact layout"}
      </button>
      <button
        type="button"
        onClick={() => {
          const host = document.querySelector<HTMLElement>("[data-chart-renderer]");
          if (host)
            getInstanceByDom(host)?.dispatchAction({ type: "timelineChange", currentIndex: 1 });
        }}
      >
        Choose second frame
      </button>
      <div className="h-96" style={{ width: small ? 360 : 720 }}>
        <Chart type="column" data={chartData} title="Frame and media chart" config={config} />
      </div>
    </>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing chart fixture host");
createRoot(root).render(<Fixture />);
