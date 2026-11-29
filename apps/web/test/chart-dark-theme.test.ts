import { expect, test } from "bun:test";
import type { ChartData } from "@quackui/report";
import {
  BarChart,
  FunnelChart,
  HeatmapChart,
  LineChart,
  PieChart,
  SunburstChart,
  TreemapChart,
} from "echarts/charts";
import { GridComponent, LegendComponent, VisualMapComponent } from "echarts/components";
import { type EChartsCoreOption, init, use } from "echarts/core";
import { SVGRenderer } from "echarts/renderers";
import { CHART_DARK, chartPalette } from "../src/components/report/charts/chartPalette";
import { darkChartTheme } from "../src/components/report/charts/chartTheme";
import { legacyOption, legacyPalette } from "../src/components/report/charts/legacyOptions";
import { styleTemplateSeries } from "../src/components/report/charts/templatePalette";

use([BarChart, FunnelChart, HeatmapChart, LineChart, PieChart, SunburstChart, TreemapChart]);
use([GridComponent, LegendComponent, VisualMapComponent, SVGRenderer]);

function draw(option: EChartsCoreOption, dark = true) {
  const chart = init(null, dark ? darkChartTheme : undefined, {
    renderer: "svg",
    ssr: true,
    width: 480,
    height: 320,
  });
  chart.setOption({ animation: false, ...option });
  const svg = chart.renderToSVGString();
  chart.dispose();
  return svg;
}
/** The drawn <text> element holding a string. */
const textOf = (svg: string, text: string) =>
  svg.match(new RegExp(`<text[^>]*>(?:<tspan[^>]*>)?${text}`))?.[0] ?? "";

const funnel = {
  color: legacyPalette("dark"),
  legend: { id: "legend", bottom: 4 },
  series: [
    {
      type: "funnel",
      label: { formatter: "at {b}", position: "right" },
      data: [
        { name: "Germany", value: 1 },
        { name: "Spain", value: 2 },
      ],
    },
  ],
};

test("a Legacy funnel's legend and labels are light, with no white halo or border", () => {
  const svg = draw(funnel);
  expect(textOf(svg, "Germany")).toContain(`fill="${CHART_DARK.text}"`);
  expect(textOf(svg, "at Germany")).toContain(`fill="${CHART_DARK.text}"`);
  expect(textOf(svg, "at Germany")).toContain(`stroke="${CHART_DARK.ink}"`);
  expect(svg).not.toMatch(/(stroke|fill)="(#fff|#ffffff|rgb\(255,255,255\))"/i);
});

test("light charts use no theme", () => {
  expect(textOf(draw(funnel, false), "Germany")).not.toContain(CHART_DARK.text);
});

test("authored colours win over the theme", () => {
  const svg = draw({ ...funnel, legend: { ...funnel.legend, textStyle: { color: "#ff0000" } } });
  expect(textOf(svg, "Germany")).toContain('fill="#ff0000"');
});

const data = {
  categories: [
    { value: "A", label: "A" },
    { value: "B", label: "B" },
  ],
  series: [{ key: "m", label: "M", points: [{ value: 3 }, { value: 5 }] }],
} as unknown as ChartData;

test.each(["column", "bar", "line", "pie"] as const)(
  "a Legacy %s keeps its layout and swaps only colours in dark",
  (type) => {
    const strip = (option: unknown) =>
      JSON.stringify(option, (key, value) => (/color$/i.test(key) ? undefined : value));
    const light = legacyOption(type, data, false);
    const dark = legacyOption(type, data, false, undefined, "dark");
    expect(strip(dark)).toBe(strip(light));
    expect(legacyOption(type, data, false, undefined, "light")).toEqual(light);
    const svg = draw(dark as EChartsCoreOption);
    expect(svg).not.toMatch(/#fff\b|#e7e5e4|#78716c|#57534e|#a8a29e/i);
    if (type === "pie") expect(svg).toMatch(/<path d="M[^"]+A/);
    else expect(textOf(svg, "A")).toContain(`fill="${CHART_DARK.text}"`);
  },
);

test("heatmap cells have an outline, whatever their ramp colour", () => {
  const palette = chartPalette("harbour", "dark");
  if (!palette) throw new Error("Missing palette");
  const svg = draw({
    xAxis: { type: "category", data: ["x"] },
    yAxis: { type: "category", data: ["y"] },
    visualMap: { min: 0, max: 1, inRange: { color: palette.sequential } },
    series: [
      styleTemplateSeries(
        { id: "h", type: "heatmap", data: [[0, 0, 0]] },
        { palette, slots: new Map() },
      ),
    ],
  });
  // The lowest value takes the ramp's first colour, which is below 3:1 on the surface.
  const cell = svg.match(/<path[^>]*fill="(?:#164e63|rgb\(22,78,99\))"[^>]*>/i)?.[0] ?? "";
  expect(cell).toContain(`stroke="${CHART_DARK.boundary}"`);
});

test("treemap labels are dark ink with a halo in the tile's colour", () => {
  const svg = draw({
    color: legacyPalette("dark"),
    series: [
      {
        type: "treemap",
        data: [
          { name: "One", value: 3 },
          { name: "Two", value: 2 },
        ],
      },
    ],
  });
  const label = textOf(svg, "One");
  expect(label).toContain(`fill="${CHART_DARK.ink}"`);
  const halo = /stroke="([^"]+)"/.exec(label)?.[1];
  expect(svg).toContain(`fill="${halo}"`);
});

test("sunburst labels are light with an ink outline, so they read off their slice too", () => {
  const svg = draw({
    color: legacyPalette("dark"),
    series: [{ type: "sunburst", radius: "90%", data: [{ name: "One", value: 1 }] }],
  });
  expect(textOf(svg, "One")).toContain(`fill="${CHART_DARK.strong}"`);
  expect(textOf(svg, "One")).toContain(`stroke="${CHART_DARK.ink}"`);
});

test.each([
  ["bar", { type: "bar", data: [3], label: { show: true, position: "inside" } }],
  ["pie", { type: "pie", data: [{ name: "One", value: 3 }], label: { position: "inside" } }],
  ["funnel", { type: "funnel", data: [{ name: "One", value: 3 }], label: { position: "inside" } }],
])("a %s label placed inside its mark is light with an ink outline", (type, series) => {
  const svg = draw({
    color: legacyPalette("dark"),
    ...(type === "bar"
      ? { xAxis: { type: "category", data: ["One"] }, yAxis: { show: false } }
      : {}),
    series: [series],
  });
  expect(textOf(svg, type === "bar" ? "3" : "One")).toContain(`stroke="${CHART_DARK.ink}"`);
});

test("treemap parent labels read on the parent band", () => {
  const leaf = { name: "Leaf", value: 2, children: [{ name: "Tip", value: 2 }] };
  const svg = draw({
    series: [
      {
        type: "treemap",
        upperLabel: { show: true, height: 20 },
        data: [{ name: "Parent", value: 2, children: [leaf] }],
      },
    ],
  });
  expect(textOf(svg, "Parent")).toContain(`fill="${CHART_DARK.text}"`);
});
