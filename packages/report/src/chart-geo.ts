import type { ChartAsset, ChartBlock, ChartJson, QueryResult, ResultValue } from "@quackui/shared";
import { validateInlineChartAsset } from "@quackui/shared";
import { asChartNumber, chartColumn } from "./chart-prepared.ts";
import { chartRoleFields } from "./chart-roles.ts";
import { isCut } from "./truncation.ts";

type Position = [longitude: number, latitude: number];
type Polygon = Position[][];
type Geometry =
  | { type: "Polygon"; coordinates: Polygon }
  | { type: "MultiPolygon"; coordinates: Polygon[] };
type MapFeature = {
  type: "Feature";
  properties: { name: string };
  geometry: Geometry;
};
export type MapGeometry = { type: "FeatureCollection"; features: MapFeature[] };
type SourceFeature = {
  properties: Record<string, unknown>;
  geometry: Geometry;
};
export type ResolvedChartMap = {
  id: string;
  contentIdentity: string;
  geometry: MapGeometry;
  labels: ReadonlyMap<string, string>;
};

export const MAX_GEO_ROWS = 2_000;
export const MAX_GEO_ITEMS = 2_000;

const regionName = (key: ResultValue): string | undefined =>
  (typeof key === "string" && key !== "") || typeof key === "number" ? `region:${key}` : undefined;

function canonical(value: ChartJson): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key] as ChartJson)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function contentHash(data: string): string {
  // FNV-1a over UTF-8. The registry also compares canonical content before reusing a name.
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(data)) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16, "0");
}

function prepareMap(
  records: SourceFeature[],
  key: string,
  id: string,
  contentIdentity: string,
  builtin = false,
): ResolvedChartMap {
  const labels = new Map<string, string>();
  const features: MapFeature[] = [];
  for (const { properties, geometry } of records) {
    const value = properties[key];
    const name = regionName(value as ResultValue);
    if (!name) throw new Error("Map feature is missing its region key");
    const label =
      builtin && typeof properties.label === "string" ? properties.label : String(value);
    labels.set(name, label);
    features.push({ type: "Feature", properties: { name }, geometry });
  }
  return { id, contentIdentity, geometry: { type: "FeatureCollection", features }, labels };
}

/** The bundled map is imported only when a map chart references this revision. */
export async function resolveChartMap(asset: ChartAsset): Promise<ResolvedChartMap> {
  if (asset.kind === "builtin") {
    const id = `quackui-${asset.id}-v${asset.revision}`;
    const { default: world } = await import("./assets/world-v1.json");
    return prepareMap(world.features as unknown as SourceFeature[], "key", id, id, true);
  }

  const problems = validateInlineChartAsset(asset.geometry, asset.featureKey);
  if (problems.length)
    throw new Error(problems.map(({ path, message }) => `${path} ${message}`).join(". "));
  const contentIdentity = canonical([asset.revision, asset.featureKey, asset.geometry]);
  const id = `quackui-inline-${contentHash(contentIdentity)}`;
  const { features } = asset.geometry as unknown as { features: SourceFeature[] };
  return prepareMap(features, asset.featureKey, id, contentIdentity);
}

/** Create once per ECharts registry so distinct content cannot replace a previous registration. */
export function createChartMapRegistry(register: (id: string, geometry: MapGeometry) => void) {
  const registrations = new Map<string, Map<string, string>>();
  return (asset: ResolvedChartMap): string => {
    const group = registrations.get(asset.id) ?? new Map<string, string>();
    const existing = group.get(asset.contentIdentity);
    if (existing) return existing;
    const id = group.size ? `${asset.id}-${group.size}` : asset.id;
    register(id, asset.geometry);
    group.set(asset.contentIdentity, id);
    registrations.set(asset.id, group);
    return id;
  };
}

type GeoValue = { value: number; text: string };
type MapRegion = { name: string; label: string; value: GeoValue; row: number };
type GeoLine = { coords: [Position, Position]; weight: GeoValue | null; row: number };
type GeoData<T> = {
  marks: T[];
  sourceTruncated: boolean;
  inputOmitted: number;
  itemsOmitted: number;
  invalid: number;
  unmatched: number;
  duplicates: number;
};

function valueFor(value: ResultValue | undefined): GeoValue | null {
  const numeric = asChartNumber(value);
  return numeric === null ? null : { value: numeric, text: String(value) };
}
const diagnostics = (result: QueryResult) => ({
  sourceTruncated: isCut(result),
  inputOmitted: Math.max(0, result.rows.length - MAX_GEO_ROWS),
  itemsOmitted: 0,
  invalid: 0,
  unmatched: 0,
  duplicates: 0,
});

export function shapeMapRegions(
  block: ChartBlock,
  result: QueryResult,
  map: ResolvedChartMap,
): GeoData<MapRegion> {
  const region = chartColumn(block, result, "region");
  const reading = chartColumn(block, result, "values");
  const data: GeoData<MapRegion> = { ...diagnostics(result), marks: [] };
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const [row, values] of result.rows.slice(0, MAX_GEO_ROWS).entries()) {
    const name = regionName(values[region] ?? null);
    if (!name) {
      data.invalid++;
      continue;
    }
    const label = map.labels.get(name);
    if (label === undefined) {
      data.unmatched++;
      continue;
    }
    if (seen.has(name)) duplicates.add(name);
    seen.add(name);
    const value = valueFor(values[reading]);
    if (value) data.marks.push({ name, label, value, row });
    else data.invalid++;
  }
  data.duplicates = duplicates.size;
  data.marks = data.marks.filter(({ name }) => !duplicates.has(name));
  data.itemsOmitted = Math.max(0, data.marks.length - MAX_GEO_ITEMS);
  data.marks = data.marks.slice(0, MAX_GEO_ITEMS);
  return data;
}

function pointAt(row: ResultValue[], x: number, y: number): Position | null {
  const longitude = valueFor(row[x])?.value;
  const latitude = valueFor(row[y])?.value;
  return longitude !== undefined &&
    latitude !== undefined &&
    Math.abs(longitude) <= 180 &&
    Math.abs(latitude) <= 90
    ? [longitude, latitude]
    : null;
}

export function shapeGeographicLines(block: ChartBlock, result: QueryResult): GeoData<GeoLine> {
  const fromLongitude = chartColumn(block, result, "fromLongitude");
  const fromLatitude = chartColumn(block, result, "fromLatitude");
  const toLongitude = chartColumn(block, result, "toLongitude");
  const toLatitude = chartColumn(block, result, "toLatitude");
  const weighted = chartRoleFields(block, "weight").length > 0;
  const weightColumn = chartColumn(block, result, "weight");
  const data: GeoData<GeoLine> = { ...diagnostics(result), marks: [] };
  for (const [row, values] of result.rows.slice(0, MAX_GEO_ROWS).entries()) {
    const from = pointAt(values, fromLongitude, fromLatitude);
    const to = pointAt(values, toLongitude, toLatitude);
    const weight = weighted ? valueFor(values[weightColumn]) : null;
    if (!from || !to || (weighted && !weight)) {
      data.invalid++;
      continue;
    }
    if (data.marks.length === MAX_GEO_ITEMS) data.itemsOmitted++;
    else data.marks.push({ coords: [from, to], weight, row });
  }
  return data;
}
