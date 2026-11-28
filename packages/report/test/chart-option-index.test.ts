import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chartOptionHelp, chartOptionIndex } from "../src/chart-option-index";

test("the generated index preserves unique contextual and variant paths", () => {
  const index = chartOptionIndex();
  const paths = new Set(index.map((entry) => entry.path));
  expect(paths.size).toBe(58_933);
  expect(createHash("sha256").update(JSON.stringify(index)).digest("hex")).toBe(
    "241b27642bc3df30a470c392a2a61fc33ed6738505047068f9ec67b1c068e942",
  );
  // The Docker upstream probe records this digest before packing the published paths.
  const published = index.slice(0, 58_806).map(({ path }) => path);
  expect(createHash("sha256").update(JSON.stringify(published)).digest("hex")).toBe(
    "c25ec2fa0086643e20ac3745419a53e04946b0dde2f498a9cb454b446f71df7d",
  );
  expect(paths.has("series[]<bar>.emphasis.itemStyle.color")).toBe(true);
  expect(paths.has("series[]<line>.emphasis.lineStyle.color")).toBe(true);
  expect(paths.has("dataZoom[]<inside>.zoomOnMouseWheel")).toBe(true);
  expect(paths.has("dataZoom[]<slider>.backgroundColor")).toBe(true);
  expect(paths.has("dataset.transform[]<filter>.config")).toBe(true);
  expect(paths.has("dataset.transform[]<sort>.config")).toBe(true);
  expect(paths.has("media[].query.maxWidth")).toBe(true);
  expect(paths.has("series[]<bar>.itemStyles")).toBe(true);
  expect(paths.has("series[]<bar>.datasetId")).toBe(true);
  expect(paths.has("visualMap[]<continuous>.inRange.color")).toBe(true);
  expect(paths.has("visualMap[]<piecewise>.outOfRange.opacity")).toBe(true);
});

test("loads descriptions by full path from a separate chunk", async () => {
  expect(await chartOptionHelp("title.text")).toContain("main title text");
  expect(await chartOptionHelp("title.text")).not.toContain("<p>");
  expect(await chartOptionHelp("title.imaginary")).toBeUndefined();
});

test("option policies link managed paths to controls and identify exact exceptions and bounds", async () => {
  const { chartOptionPolicy } = await import("../src/chart-option-index");
  expect(chartOptionPolicy("series[]<bar>.encode")).toMatchObject({
    availability: "managed",
    control: "Data",
  });
  expect(chartOptionPolicy("series[]<sankey>.links")).toMatchObject({
    availability: "managed",
    control: "Data",
  });
  expect(chartOptionPolicy("series[]<graph>.categories")).toMatchObject({
    availability: "managed",
    control: "Data",
  });
  expect(chartOptionPolicy("series[]<sankey>.type")).toMatchObject({
    availability: "managed",
    control: "Turn into",
  });
  expect(chartOptionPolicy("series[]<map>.map")).toMatchObject({
    availability: "reference",
    control: "Map asset",
  });
  expect(chartOptionPolicy("dataset.transform[]<xxx:xxx>")).toMatchObject({
    availability: "unavailable",
    reason: "excluded-extension",
  });
  expect(chartOptionPolicy("graphic.elements[]<rect>.during")).toMatchObject({
    availability: "unavailable",
    reason: "executable-callback",
  });
  expect(chartOptionPolicy("title.link")).toMatchObject({
    availability: "unavailable",
    reason: "remote-resource",
  });
  expect(chartOptionPolicy("tooltip.extraCssText")).toMatchObject({
    availability: "unavailable",
    reason: "unsafe-sink",
  });
  expect(chartOptionPolicy("series[]<pictorialBar>.symbolRepeat")).toMatchObject({
    availability: "editable",
    workLimit: "2000 generated elements",
  });
  expect(chartOptionPolicy("unknown.path")).toBeUndefined();
});

test("classification covers published contexts and keeps the reviewed exceptions stable", async () => {
  const { optionPathPolicy } = await import("../src/chart-option-policy");
  const controls = new Set(["Data", "Chart type", "Map asset", "Turn into"]);
  const index = chartOptionIndex();
  const exceptions: string[][] = [];
  const counts = { editable: 0, managed: 0, reference: 0, unavailable: 0 };
  for (const { path, kinds } of index) {
    const policy = optionPathPolicy(path, kinds);
    counts[policy.availability]++;
    if (policy.availability === "unavailable") {
      expect(policy.evidence.length).toBeGreaterThan(0);
      exceptions.push([path, policy.reason, policy.alternative ?? ""]);
    }
    if (policy.availability === "managed" || policy.availability === "reference") {
      expect(controls.has(policy.control)).toBe(true);
    }
  }
  expect(counts).toEqual({ editable: 48_808, managed: 8638, reference: 3, unavailable: 1484 });
  expect(createHash("sha256").update(JSON.stringify(exceptions)).digest("hex")).toBe(
    "1cb7559adc8d377b605999a9793fb4c898da9d7532e7d1f0d61aacfdf1d97569",
  );
});

test("the runtime work paths used by documented expansion loops have a limit", async () => {
  const { chartOptionPolicy } = await import("../src/chart-option-index");
  for (const path of [
    "xAxis.interval",
    "yAxis.minorTick.splitNumber",
    "calendar.range",
    "matrix.x.length",
    "radar.indicator",
    "series[]<graph>.force.friction",
    "graphic.elements[]<group>.children",
    "series[]<gauge>.axisTick.splitNumber",
    "series[]<effectScatter>.rippleEffect.number",
    "series[]<pictorialBar>.symbolRepeat",
    "series[]<bar>.markPoint.data",
    "series[]<line>.animationDurationUpdate",
    "dataset.source",
    "options",
    "media",
  ]) {
    expect(chartOptionPolicy(path), path).toHaveProperty("workLimit");
  }
});
