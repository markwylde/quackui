import { expect, test } from "bun:test";
import type { EChartsOption } from "echarts";
import { BarChart, PieChart } from "echarts/charts";
import {
  DataZoomComponent,
  GridComponent,
  TimelineComponent,
  TitleComponent,
  VisualMapComponent,
} from "echarts/components";
import { init, use } from "echarts/core";
import { LabelLayout } from "echarts/features";
import { SVGRenderer } from "echarts/renderers";

use([
  BarChart,
  PieChart,
  GridComponent,
  DataZoomComponent,
  TitleComponent,
  VisualMapComponent,
  SVGRenderer,
  TimelineComponent,
  LabelLayout,
]);

function svgChart(run: (chart: ReturnType<typeof init>) => void) {
  const chart = init(null, null, { renderer: "svg", ssr: true, width: 420, height: 260 });
  try {
    run(chart);
  } finally {
    chart.dispose();
  }
}

const bars = {
  animation: false,
  xAxis: { type: "category", data: ["Alpha", "Bravo", "Charlie"] },
  yAxis: { type: "value" },
  series: [
    {
      type: "bar",
      data: [1, 3, 5],
      emphasis: { itemStyle: { color: "#a010b0", borderColor: "#0acab0", borderWidth: 3 } },
    },
  ],
} satisfies EChartsOption;

test("ECharts renders nested emphasis styles, visual mapping and zoom", () => {
  svgChart((chart) => {
    chart.setOption({
      ...bars,
      visualMap: { show: false, min: 1, max: 5, inRange: { color: ["#ff0000", "#0000ff"] } },
      dataZoom: [{ type: "inside", start: 0, end: 100 }],
    });
    const rendered = chart.renderToSVGString();
    expect(rendered).toContain('fill="rgb(255,0,0)"');
    expect(rendered).toContain('fill="rgb(0,0,255)"');
    expect(rendered).toContain("fill:#a010b0");
    expect(rendered).toContain("stroke:#0acab0");
    expect(rendered).toContain("Charlie");

    chart.dispatchAction({ type: "dataZoom", start: 0, end: 30 });
    expect(chart.renderToSVGString()).not.toContain("Charlie");
  });
});

test("ECharts applies media and timeline branches when TimelineComponent is registered", () => {
  const responsive = {
    baseOption: { ...bars, title: { text: "Baseline" } },
    media: [
      { query: { maxWidth: 450 }, option: { title: { text: "Compact" } } },
      { option: { title: { text: "Wide" } } },
    ],
  };
  svgChart((chart) => {
    chart.setOption(responsive);
    expect(chart.renderToSVGString()).toContain("Compact");
    chart.resize({ width: 620, height: 260 });
    expect(chart.renderToSVGString()).toContain("Wide");

    const timeline: EChartsOption = {
      baseOption: { ...bars, timeline: { axisType: "category", data: ["start", "end"] } },
      options: [{ title: { text: "First frame" } }, { title: { text: "Second frame" } }],
    };
    chart.setOption(timeline, { notMerge: true });
    expect(chart.renderToSVGString()).toContain("First frame");
    chart.dispatchAction({ type: "timelineChange", currentIndex: 1 });
    expect(chart.renderToSVGString()).toContain("Second frame");
  });
});

test("ECharts uses a documented rich-text flag and a type-only layered palette", () => {
  svgChart((chart) => {
    const textStyle = {
      color: "#284665",
      fontSize: 26,
      richInheritPlainLabel: false,
      rich: { token: {} },
    };
    const option: EChartsOption = {
      animation: false,
      title: { text: "{token|Rich title}", textStyle },
      color: ["#d05917"],
      colorLayer: [["#7642aa", "#227788", "#338899"]],
      series: [
        {
          type: "pie",
          data: [
            { name: "Left", value: 2 },
            { name: "Right", value: 3 },
          ],
        },
      ],
    };
    chart.setOption(option);
    const before = chart.renderToSVGString();
    expect(before).toContain('fill="#7642aa"');
    expect(before).toContain('fill="#227788"');
    expect(before).not.toMatch(/font-size:26px[^>]+>Rich title/);
    chart.setOption({ title: { textStyle: { ...textStyle, richInheritPlainLabel: true } } });
    expect(chart.renderToSVGString()).toMatch(/font-size:26px[^>]+>Rich title/);
  });
});

test("ECharts LabelLayout renders a published bar label guide line", () => {
  svgChart((chart) => {
    const bar = bars.series[0];
    if (!bar) throw new Error("Expected the fixture series");
    const series = {
      ...bar,
      label: { show: true, position: "outside" as const },
      labelLine: { show: true, lineStyle: { color: "#1267bd" } },
      emphasis: {
        ...bar.emphasis,
        labelLine: { show: true, lineStyle: { color: "#b31492" } },
      },
    };
    chart.setOption({ ...bars, series: [series] });
    const rendered = chart.renderToSVGString();
    expect(rendered).toContain('stroke="#1267bd"');
    expect(rendered).toContain("stroke:#b31492");
  });
});

test("ECharts can exceed the combined report tick and split-line budget", () => {
  svgChart((chart) => {
    const option: EChartsOption = {
      ...bars,
      yAxis: {
        ...bars.yAxis,
        min: 0,
        max: 1000,
        interval: 0.75,
        splitLine: { show: true, lineStyle: { color: "#217acf" } },
      },
    };
    chart.setOption(option);
    const rendered = chart.renderToSVGString();
    expect(rendered.match(/stroke="#217acf"/g)?.length).toBeGreaterThan(1000);
  });
});
