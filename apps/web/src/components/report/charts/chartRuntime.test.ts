import { expect, test } from "bun:test";
import { chartRuntimeOptions, type TooltipItem, tooltipTemplate } from "./chartRuntime";

test("authored tooltip formatting uses approved text tokens and leaves model labels as text", () => {
  const option = chartRuntimeOptions(
    { tooltip: { id: "tooltip", formatter: "{series} · {name}: {value}" } },
    (item, template) => (template ? tooltipTemplate(template, item) : ""),
    false,
    false,
  );
  const input: TooltipItem = {
    seriesName: "Count",
    dataIndex: 0,
    name: '<img src="example.invalid/unsafe">',
    value: "9876543210123456789",
  };
  const tooltip = option.tooltip as { formatter: (event: TooltipItem) => HTMLElement };
  const content = tooltip.formatter(input);
  expect(content.querySelector("img")).toBeNull();
  expect(content.textContent).toBe(
    'Count · <img src="example.invalid/unsafe">: 9876543210123456789',
  );
});

test("legacy value ticks keep compact formatting after JSON resolution and respect explicit overrides", () => {
  const option = chartRuntimeOptions(
    {
      yAxis: [{ id: "value-axis", axisLabel: { fontSize: 12 } }],
      media: [{ option: { yAxis: [{ id: "value-axis", axisLabel: { formatter: "{value}" } }] } }],
    },
    () => "",
    false,
    false,
    true,
  );
  const axes = option.yAxis;
  if (!Array.isArray(axes)) throw new Error("Expected the value axis");
  const formatter = axes[0]?.axisLabel?.formatter;
  if (typeof formatter !== "function") throw new Error("Expected the Legacy formatter");
  expect(axes[0]?.axisLabel?.fontSize).toBe(12);
  expect(formatter(25000)).toBe(
    new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(
      25000,
    ),
  );
  const responsiveAxes = option.media?.[0]?.option?.yAxis;
  if (!Array.isArray(responsiveAxes)) throw new Error("Expected a responsive value axis");
  expect(responsiveAxes[0]?.axisLabel?.formatter).toBe("{value}");
});
