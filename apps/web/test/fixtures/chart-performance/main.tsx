import { type ChartData, resolveChartMap } from "@quackui/report";
import { type ChartPreset, defaultChartConfig } from "@quackui/shared";
import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Chart } from "../../../src/components/report/charts/Chart";
import "../../../src/styles.css";

const settings = new URLSearchParams(location.search);
const sampled = settings.has("sample");
const styleSample = settings.has("itemStyle");
const recovery = settings.has("recovery");
const categories = Array.from({ length: sampled ? 5 : 100 }, (_, index) => ({
  value: index,
  label: `Category ${index + 1}`,
}));
const data: ChartData = {
  other: { categories: 0, series: 0 },
  categories,
  series: Array.from({ length: 12 }, (_, index) => ({
    key: `series-${index + 1}`,
    label: `Series ${index + 1}`,
    value: null,
    points: categories.map(({ value }) => ({
      value: value + index + 1,
      text: String(value + index + 1),
    })),
  })),
  totalCategories: categories.length,
  totalSeries: 12,
  truncated: false,
  incomplete: false,
  nonNumeric: [],
  dropped: 0,
};

function Fixture() {
  const [count, setCount] = useState(0);
  const [axisLabels, setAxisLabels] = useState(false);
  const [filtered, setFiltered] = useState(false);
  const [renderer, setRenderer] = useState<"canvas" | "svg">("canvas");
  const [preset, setPreset] = useState<ChartPreset>("harbour");
  const [loaded, setLoaded] = useState("");
  const failInitialRender = async () => {
    const { registerPreprocessor } = await import("echarts/core");
    let armed = true;
    registerPreprocessor(() => {
      if (!armed) return;
      armed = false;
      throw new Error("Fixture initial setOption failure");
    });
    setCount(1);
  };
  const readFirstMark = async () => {
    const { getInstanceByDom } = await import("echarts/core");
    const host = document.querySelector<HTMLElement>("[data-chart-renderer]");
    const chart = host && getInstanceByDom(host);
    if (!chart) return;
    const position = chart.convertToPixel({ gridIndex: 0 }, [0, 0.5]);
    const rect = host?.getBoundingClientRect();
    if (!Array.isArray(position) || !rect || position[0] === undefined || position[1] === undefined)
      return;
    setLoaded(JSON.stringify({ x: rect.left + position[0], y: rect.top + position[1] }));
  };
  const mountedHosts = useRef<Element[]>([]);
  const closeCharts = () => {
    mountedHosts.current = Array.from(document.querySelectorAll("[data-chart-renderer]"));
    setCount(0);
  };
  const checkDisposal = async () => {
    const { getInstanceByDom } = await import("echarts/core");
    const count = mountedHosts.current.filter(
      (node) => node instanceof HTMLElement && getInstanceByDom(node),
    ).length;
    setLoaded(`${count} chart instances remain`);
    mountedHosts.current = [];
  };
  const checkMotion = async () => {
    const { getInstanceByDom } = await import("echarts/core");
    const host = document.querySelector<HTMLElement>("[data-chart-renderer]");
    const chart = host && getInstanceByDom(host);
    setLoaded(chart?.getOption().animation === false ? "Animation off" : "Animation on");
  };
  const visibleData = filtered
    ? {
        ...data,
        categories: data.categories.filter((category) => category.value !== 2),
        series: data.series.map((series) => ({
          ...series,
          points: series.points.filter((_, index) => data.categories[index]?.value !== 2),
        })),
        totalCategories: data.categories.length - 1,
      }
    : data;
  return (
    <>
      <nav aria-label="Fixture controls" className="flex flex-wrap gap-4 p-2">
        <button type="button" onClick={() => setCount(1)}>
          Open one chart
        </button>
        <button type="button" onClick={() => setCount(20)}>
          Open twenty charts
        </button>
        <button type="button" onClick={closeCharts}>
          Close charts
        </button>
        <button
          type="button"
          onClick={() => setPreset((preset) => (preset === "harbour" ? "orchid" : "harbour"))}
        >
          Change palette
        </button>
        <button type="button" onClick={() => document.documentElement.classList.toggle("dark")}>
          Toggle dark theme
        </button>
        <button
          type="button"
          onClick={() => {
            void import("@quackui/report/chart-option-index").then((api) =>
              setLoaded(String(api.chartOptionIndex().length)),
            );
          }}
        >
          Load options
        </button>
        <button
          type="button"
          onClick={() => {
            void resolveChartMap({ kind: "builtin", id: "world", revision: 1 }).then(({ id }) =>
              setLoaded(id),
            );
          }}
        >
          Load map
        </button>
        {sampled && (
          <label>
            Renderer
            <select
              value={renderer}
              onChange={(event) => setRenderer(event.target.value === "svg" ? "svg" : "canvas")}
            >
              <option value="canvas">Canvas</option>
              <option value="svg">SVG</option>
            </select>
          </label>
        )}
        {sampled && (
          <button type="button" onClick={() => setAxisLabels(true)}>
            Emphasize axis labels
          </button>
        )}
        {sampled && (
          <button type="button" onClick={() => void checkMotion()}>
            Check animation
          </button>
        )}
        {styleSample && (
          <button type="button" onClick={() => setFiltered((hidden) => !hidden)}>
            {filtered ? "Clear category filter" : "Filter the styled category"}
          </button>
        )}
        {recovery && (
          <>
            <button type="button" onClick={() => void failInitialRender()}>
              Fail first draw
            </button>
            <button type="button" onClick={() => void readFirstMark()}>
              Read first mark position
            </button>
          </>
        )}
      </nav>
      <button type="button" onClick={() => void checkDisposal()}>
        Check chart disposal
      </button>
      <p role="status">{loaded}</p>
      <section aria-label="Reference charts" className="grid grid-cols-1 gap-2 p-2 md:grid-cols-2">
        {Array.from({ length: count }, (_, index) => (
          // Each fixture viewport is fixed and has the same data across load repetitions.
          // biome-ignore lint/suspicious/noArrayIndexKey: these fixture positions do not reorder
          <div key={index} className="h-[310px] border border-line">
            <Chart
              type="column"
              title={`Chart ${index + 1}`}
              data={
                recovery
                  ? { ...visibleData, series: visibleData.series.slice(0, 1), totalSeries: 1 }
                  : visibleData
              }
              config={{
                ...defaultChartConfig(preset),
                renderer,
                ...(sampled
                  ? {
                      overrides: {
                        animation: !recovery,
                        ...(axisLabels
                          ? { xAxis: [{ id: "category-axis", axisLabel: { fontSize: 14 } }] }
                          : {}),
                        dataZoom: [{ id: "chart-zoom", type: "inside", xAxisIndex: 0 }],
                        ...(styleSample
                          ? {
                              series: [
                                {
                                  id: "model:series-1",
                                  itemStyles: { "2": { itemStyle: { color: "#bd2242" } } },
                                },
                              ],
                            }
                          : {}),
                      },
                    }
                  : {}),
              }}
              drill={
                sampled
                  ? { can: true, onDrill: (value) => setLoaded(`Drill ${JSON.stringify(value)}`) }
                  : undefined
              }
            />
          </div>
        ))}
      </section>
    </>
  );
}

const root = document.querySelector("#fixture");
if (root) createRoot(root).render(<Fixture />);
