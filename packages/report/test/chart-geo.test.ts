import { describe, expect, test } from "bun:test";
import {
  ChartAssetSchema,
  type ChartBlock,
  defaultChartConfig,
  ReportDefinitionSchema,
} from "@quackui/shared";
import {
  createChartMapRegistry,
  MAX_GEO_ROWS,
  type MapGeometry,
  resolveChartMap,
  shapeGeographicLines,
  shapeMapRegions,
} from "../src/chart-geo.ts";
import { report, result } from "./helpers.ts";

const ring = [
  [0, 0],
  [0, 1],
  [1, 1],
  [0, 0],
];
const feature = (region: string | number, other: string) => ({
  type: "Feature",
  properties: { region, other },
  geometry: { type: "Polygon", coordinates: [ring] },
});
const asset = {
  kind: "inline" as const,
  revision: 1 as const,
  featureKey: "region",
  geometry: { type: "FeatureCollection", features: [feature("FR", "129"), feature(2, "245")] },
};
const slot = (id: string, field: string) => [{ id, field }];
const chart = (id: "map" | "geoLines", bindings: ChartBlock["bindings"]): ChartBlock => {
  const block = report({
    blocks: [
      { type: "chart", id, chart: id, bindings, chartConfig: { ...defaultChartConfig(), asset } },
    ],
  }).blocks[0];
  if (block?.type !== "chart") throw new Error("Missing chart fixture");
  return block;
};

describe("geographic report charts", () => {
  test("retains the saved local world revision and matches Natural Earth keys", async () => {
    const definition = report({
      blocks: [
        {
          type: "chart",
          id: "world",
          chart: "map",
          chartConfig: {
            ...defaultChartConfig(),
            asset: { kind: "builtin", id: "world", revision: 1 },
          },
        },
      ],
    });
    expect(ReportDefinitionSchema.parse(JSON.parse(JSON.stringify(definition)))).toEqual(
      definition,
    );
    const block = definition.blocks[0];
    if (block?.type !== "chart" || !block.chartConfig?.asset) throw new Error("Missing map asset");
    const map = await resolveChartMap(block.chartConfig.asset);
    expect(map.id).toBe("quackui-world-v1");
    expect(map.geometry.features).toHaveLength(177);
    const packedAsset = await Bun.file(
      new URL("../src/assets/world-v1.json", import.meta.url),
    ).arrayBuffer();
    expect(new Bun.CryptoHasher("sha256").update(packedAsset).digest("hex")).toBe(
      "1c3a4462c67396416058239e2996f2de7555b16d1f0459d1170d45ad0621f743",
    );
    expect(map.labels.get("region:FRA")).toBe("France");
    expect(map.labels.size).toBe(map.geometry.features.length);
  });

  test("canonicalizes content and key choice and keeps distinct assets registered", async () => {
    const resolved = await resolveChartMap(asset);
    const reordered = await resolveChartMap({
      ...asset,
      geometry: { features: [feature("FR", "129"), feature(2, "245")], type: "FeatureCollection" },
    });
    const differentKey = await resolveChartMap({ ...asset, featureKey: "other" });
    expect(reordered.id).toBe(resolved.id);
    expect(differentKey.id).not.toBe(resolved.id);
    expect(differentKey.labels.has("region:129")).toBe(true);

    const registered = new Map<string, MapGeometry>();
    const register = createChartMapRegistry((id, geometry) => registered.set(id, geometry));
    expect(register(resolved)).toBe(resolved.id);
    expect(register(reordered)).toBe(resolved.id);
    const collision = { ...differentKey, id: resolved.id };
    expect(register(collision)).not.toBe(resolved.id);
    expect(registered.size).toBe(2);
    expect(registered.get(resolved.id)).toEqual(resolved.geometry);
    expect(resolved.geometry.features[0]?.properties).toEqual({ name: "region:FR" });
  });

  test("validates unique region keys, bounds, shape and resource limits", () => {
    const features = (value: typeof asset.geometry.features) => ({
      ...asset,
      geometry: { ...asset.geometry, features: value },
    });
    expect(ChartAssetSchema.safeParse(asset).success).toBe(true);
    expect(ChartAssetSchema.safeParse({ ...asset, featureKey: "unknown" }).success).toBe(false);
    expect(
      ChartAssetSchema.safeParse(features([feature("a", "1"), feature("a", "2")])).success,
    ).toBe(false);
    expect(
      ChartAssetSchema.safeParse(features(Array.from({ length: 501 }, (_, i) => feature(i, "2"))))
        .success,
    ).toBe(false);
    const overVertices = {
      ...feature("a", "1"),
      geometry: {
        type: "Polygon",
        coordinates: [Array.from({ length: 8_001 }, () => [0, 0])],
      },
    };
    expect(ChartAssetSchema.safeParse(features([overVertices])).success).toBe(false);
    expect(ChartAssetSchema.safeParse(features([feature("a", "a".repeat(131_072))])).success).toBe(
      false,
    );
    const invalid = {
      ...feature("a", "1"),
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [181, 0],
            [0, 1],
            [1, 1],
            [181, 0],
          ],
        ],
      },
    };
    expect(ChartAssetSchema.safeParse(features([invalid])).success).toBe(false);
  });

  test("preserves source rows and exact measure display with clear match diagnostics", async () => {
    const block = chart("map", { region: slot("key", "r"), values: slot("reading", "v") });
    const map = await resolveChartMap(asset);
    const recorded = result(
      [
        ["r", "dimension", "text"],
        ["v", "measure"],
      ],
      [
        ["FR", 4],
        [2, "9007199254740993"],
        ["FR", 5],
        [null, 1],
        ["GB", 8],
      ],
      true,
    );
    expect(shapeMapRegions(block, recorded, map)).toEqual({
      marks: [
        {
          name: "region:2",
          label: "2",
          value: { value: 9007199254740992, text: "9007199254740993" },
          row: 1,
        },
      ],
      sourceTruncated: true,
      inputOmitted: 0,
      itemsOmitted: 0,
      invalid: 1,
      unmatched: 1,
      duplicates: 1,
    });
  });

  test("a geographic line consumes both endpoints as a unit and keeps bounds and provenance", () => {
    const block = chart("geoLines", {
      fromLongitude: slot("x1", "x1"),
      fromLatitude: slot("y1", "y1"),
      toLongitude: slot("x2", "x2"),
      toLatitude: slot("y2", "y2"),
      weight: slot("weight", "weight"),
    });
    const rows = result(
      [
        ["x1", "dimension"],
        ["y1", "dimension"],
        ["x2", "dimension"],
        ["y2", "dimension"],
        ["weight", "measure"],
      ],
      [
        ["-180", 90, 180, -90, 0],
        [0, 0, 181, 0, 5],
        [null, 0, 20, 89, 7],
        [0, 0, 90, 0, null],
        ...Array.from({ length: MAX_GEO_ROWS }, () => [51, -42, 12, 35, 8]),
      ],
    );
    const data = shapeGeographicLines(block, rows);
    expect(data.invalid).toBe(3);
    expect(data.inputOmitted).toBe(4);
    expect(data.marks).toHaveLength(MAX_GEO_ROWS - 3);
    expect(data.marks[0]).toEqual({
      coords: [
        [-180, 90],
        [180, -90],
      ],
      weight: { value: 0, text: "0" },
      row: 0,
    });
    expect(data.marks.at(-1)?.row).toBe(MAX_GEO_ROWS - 1);
  });
});
