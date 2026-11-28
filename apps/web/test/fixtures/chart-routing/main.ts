// Test-only prototype for OpenSpec task 1.3.
import { dropOn, newBlock, type ResolvedField, type Zone, zoneIds } from "@quackui/report";
import type { ChartBlock, ChartType } from "@quackui/shared";
import type {
  BarSeriesOption,
  LineSeriesOption,
  MapSeriesOption,
  PieSeriesOption,
} from "echarts/charts";
import { BarChart, LineChart, MapChart, PieChart } from "echarts/charts";
import type { GridComponentOption, LegendComponentOption } from "echarts/components";
import { GeoComponent, GridComponent, LegendComponent } from "echarts/components";
import { type ComposeOption, init, registerMap, use } from "echarts/core";
import { CanvasRenderer, SVGRenderer } from "echarts/renderers";

use([
  BarChart,
  LineChart,
  MapChart,
  PieChart,
  GeoComponent,
  GridComponent,
  LegendComponent,
  CanvasRenderer,
  SVGRenderer,
]);

type Option = ComposeOption<
  | BarSeriesOption
  | LineSeriesOption
  | MapSeriesOption
  | PieSeriesOption
  | GridComponentOption
  | LegendComponentOption
>;

const settings = new URLSearchParams(location.search);
const renderer = settings.get("renderer") === "svg" ? "svg" : "canvas";
const kind = settings.get("kind");
const chartType: ChartType = kind === "pie" || kind === "bar" || kind === "line" ? kind : "column";
const axes = settings.get("axes");
const isMap = kind === "map";
const isPie = kind === "pie";

function element<T extends HTMLElement>(selector: string): T {
  const found = document.querySelector<T>(selector);
  if (!found) throw new Error(`Missing fixture element ${selector}`);
  return found;
}

const frame = element("#frame");
const plot = element("#plot");
const targets = element("#targets");
const selection = element("#selection");
const nativeMark = element("#native-mark");
const picker = element<HTMLSelectElement>("#pick");
const bindings = element("#bindings");
const feedback = element("#feedback");
frame.style.transform = `scale(${settings.get("scale") === "1" ? 1 : 0.65})`;

const chart = init(plot, undefined, { renderer });
let option: Option;
if (isMap) {
  registerMap("fixture-regions", {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: { name: "North" },
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [0, 0],
              [10, 0],
              [10, 10],
              [0, 10],
              [0, 0],
            ],
          ],
        },
      },
    ],
  });
  option = {
    series: [
      {
        type: "map",
        map: "fixture-regions",
        layoutCenter: ["50%", "45%"],
        layoutSize: "56%",
        data: [{ name: "North", value: 8 }],
      },
    ],
  };
} else if (isPie) {
  option = {
    series: [
      {
        type: "pie",
        center: ["50%", "45%"],
        radius: 65,
        label: { show: false },
        data: [{ name: "North", value: 8 }],
      },
    ],
  };
} else {
  const horizontal = chartType === "bar";
  const categoryAxis = {
    type: "category" as const,
    data: ["North", "South"],
    show: axes !== "hidden",
  };
  const valueAxis = { type: "value" as const, min: 0, max: 10, show: axes !== "hidden" };
  const valueAxes =
    axes === "multiple"
      ? [valueAxis, { ...valueAxis, position: horizontal ? ("top" as const) : ("right" as const) }]
      : valueAxis;
  option = {
    grid: { left: 50, right: 50, top: 60, bottom: 40 },
    legend: { show: axes !== "hidden", width: 210, top: 0, selectedMode: false },
    xAxis: horizontal ? valueAxes : categoryAxis,
    yAxis: horizontal ? categoryAxis : valueAxes,
    series: [
      {
        name: "North sales revenue",
        type: chartType === "line" ? "line" : "bar",
        symbolSize: 18,
        data: [8, 6],
      },
      {
        name: "South sales revenue",
        type: "line",
        data: [2, 3],
        ...(axes === "multiple" ? { [horizontal ? "xAxisIndex" : "yAxisIndex"]: 1 } : {}),
      },
      { name: "Central sales revenue", type: "line", data: [3, 2] },
    ],
  };
}
chart.setOption({ ...option, animation: false });

const fields: Record<string, ResolvedField> = {
  price: { id: "price", role: "dimension", asMeasure: "price~sum" },
  brand: { id: "brand", role: "dimension", asMeasure: "brand~count_distinct" },
  region: { id: "region", role: "dimension", asMeasure: "region~count_distinct" },
  revenue: { id: "revenue", role: "measure" },
};
const labels: Record<string, string> = {
  price: "List price",
  "price~sum": "List price (Sum)",
  brand: "Brand",
  "brand~count_distinct": "Brand (Count distinct)",
  region: "Region",
  "region~count_distinct": "Region (Count distinct)",
  revenue: "Revenue",
};
const label = (id: string) => labels[id] ?? id;
const roles: { zone: Zone; name: string }[] = [
  { zone: "category", name: isMap ? "Region key" : "Category" },
  ...(!isPie && !isMap ? [{ zone: "series" as const, name: "Legend" }] : []),
  { zone: "measures", name: "Values" },
];
const empty = newBlock("chart", "fixture", { x: 61, y: 38, w: 390, h: 350 });
if (empty.type !== "chart") throw new Error("Expected chart fixture");
// The map proof needs one dimension and one value. Reuse the legacy pie cardinality here
// until the shared template catalogue defines map roles.
let block: ChartBlock = { ...empty, chart: isMap ? "pie" : chartType };
let selected = false;
let dragging = false;
let selectedRole: Zone | undefined;

function showTargets() {
  targets.hidden = !selected && !dragging;
}

function selectBlock(part = "Chart block") {
  selected = true;
  frame.dataset.selected = "";
  element("#select-block").setAttribute("aria-pressed", "true");
  selection.textContent = part;
  selectedRole = undefined;
  picker.disabled = true;
  for (const target of targets.querySelectorAll("button")) {
    target.setAttribute("aria-pressed", "false");
  }
  showTargets();
}

function selectRole(zone: Zone) {
  selectBlock(roles.find((role) => role.zone === zone)?.name);
  selectedRole = zone;
  for (const target of targets.querySelectorAll("button")) {
    target.setAttribute("aria-pressed", String(target.dataset.role === zone));
  }
  picker.disabled = false;
}

function showBindings() {
  bindings.replaceChildren();
  for (const { zone, name } of roles) {
    const title = document.createElement("dt");
    title.textContent = name;
    const value = document.createElement("dd");
    value.dataset.binding = zone;
    value.textContent = zoneIds(block, zone).map(label).join(", ") || "Unbound";
    bindings.append(title, value);
  }
}

function bind(field: ResolvedField, zone?: Zone) {
  if (isMap && !zone) {
    feedback.textContent = "Choose a named map role";
    return;
  }
  const result = dropOn(block, zone ? { kind: "zone", zone } : { kind: "data" }, field, label);
  if (!result.ok || result.block.type !== "chart") {
    feedback.textContent = result.ok ? "Expected a chart" : result.message;
    return;
  }
  block = result.block;
  feedback.textContent = "";
  selectRole(result.zone);
  showBindings();
}

for (const { zone, name } of roles) {
  const target = document.createElement("button");
  target.type = "button";
  target.dataset.role = zone;
  target.textContent = name;
  target.setAttribute("aria-pressed", "false");
  target.addEventListener("click", () => selectRole(zone));
  targets.append(target);
}

frame.addEventListener("click", () => {
  if (!selected) selectBlock();
});
chart.on("click", "series", (event) => {
  nativeMark.textContent = event.name;
  selectBlock(selected ? `Mark ${event.name}` : undefined);
});

document.querySelectorAll<HTMLElement>("[data-field]").forEach((source) => {
  source.addEventListener("dragstart", (event) => {
    event.dataTransfer?.setData("text/plain", source.dataset.field ?? "");
    dragging = true;
    showTargets();
  });
  source.addEventListener("dragend", () => {
    dragging = false;
    showTargets();
  });
});
frame.addEventListener("dragover", (event) => {
  if (dragging) event.preventDefault();
});
frame.addEventListener("drop", (event) => {
  event.preventDefault();
  dragging = false;
  showTargets();
  const field = fields[event.dataTransfer?.getData("text/plain") ?? ""];
  const hit =
    event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-role]") : null;
  const zone = roles.find((role) => role.zone === hit?.dataset.role)?.zone;
  if (field) bind(field, zone);
});

picker.addEventListener("change", () => {
  const field = fields[picker.value];
  if (field && selectedRole) bind(field, selectedRole);
  picker.value = "";
});
showBindings();

// Expose positions only. Playwright still hits the actual rendered mark and DOM targets.
const mark = isMap
  ? chart.convertToPixel({ seriesIndex: 0 }, [5, 5])
  : isPie
    ? [225, 126]
    : chart.convertToPixel(
        { seriesIndex: 0 },
        chartType === "bar" ? [5, 0] : [0, chartType === "line" ? 8 : 5],
      );
plot.dataset.mark = JSON.stringify(mark);
plot.dataset.inGrid = String(chart.containPixel({ gridIndex: 0 }, [120, 120]));
