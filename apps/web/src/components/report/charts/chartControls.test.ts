import { expect, test } from "bun:test";
import type { EChartsType } from "echarts/core";
import { chartControls } from "./EChartsPlot";

test.each([
  ["radar", { type: "radar", data: [{ name: "a" }, { name: "b" }] }],
  ["chord", { type: "chord", data: [{ name: "a" }, { name: "b" }] }],
  ["graph", { type: "graph", name: "series", categories: [{ name: "a" }, { name: "b" }] }],
])("a %s legend's entries are its items, so a redraw keeps them off", (_, series) => {
  const chart = {
    getOption: () => ({ legend: [{ selected: { b: false } }], series: [series] }),
  } as unknown as EChartsType;
  expect(chartControls(chart).legend).toEqual([
    { name: "a", enabled: true },
    { name: "b", enabled: false },
  ]);
});
