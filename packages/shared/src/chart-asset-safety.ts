import {
  type ChartOptionIssue,
  isChartOptionObject,
  validateAuthoredChartOptions,
} from "./chart-option-safety";

const maxFeatures = 500;
const maxVertices = 8_000;

export function validateInlineChartAsset(input: unknown, featureKey: string): ChartOptionIssue[] {
  const issues = validateAuthoredChartOptions(input);
  if (issues.length) return issues;
  if (
    !isChartOptionObject(input) ||
    input.type !== "FeatureCollection" ||
    !Array.isArray(input.features)
  ) {
    return [{ path: "$", message: "Expected a GeoJSON FeatureCollection" }];
  }

  const add = (path: string, message: string) => issues.push({ path, message });
  if (input.features.length > maxFeatures) {
    return [{ path: "$.features", message: `GeoJSON exceeds ${maxFeatures} features` }];
  }
  const keys = new Set<string>();
  let vertices = 0;

  function position(item: unknown): item is [number, number] {
    return (
      Array.isArray(item) &&
      item.length === 2 &&
      typeof item[0] === "number" &&
      Math.abs(item[0]) <= 180 &&
      typeof item[1] === "number" &&
      Math.abs(item[1]) <= 90
    );
  }

  function ring(value: unknown, path: string) {
    if (!Array.isArray(value) || value.length < 4) {
      add(path, "Expected a polygon ring with at least four positions");
      return;
    }
    vertices += value.length;
    if (!value.every(position)) {
      add(path, "Expected longitude and latitude positions within geographic bounds");
      return;
    }
    const first = value[0];
    const last = value.at(-1);
    if (!first || !last || first[0] !== last[0] || first[1] !== last[1]) {
      add(path, "Expected a closed polygon ring");
    }
  }

  for (const [index, feature] of input.features.entries()) {
    const path = `$.features[${index}]`;
    if (
      !isChartOptionObject(feature) ||
      feature.type !== "Feature" ||
      !isChartOptionObject(feature.geometry) ||
      !isChartOptionObject(feature.properties)
    ) {
      add(path, "Expected a GeoJSON Feature with geometry and properties");
      continue;
    }
    const key = Object.hasOwn(feature.properties, featureKey)
      ? feature.properties[featureKey]
      : null;
    const normalizedKey = typeof key === "string" || typeof key === "number" ? String(key) : "";
    if (!normalizedKey || keys.has(normalizedKey)) {
      add(`${path}.properties`, `Expected a unique value for feature key ${featureKey}`);
    }
    keys.add(normalizedKey);

    const { type, coordinates } = feature.geometry;
    const polygons =
      type === "Polygon"
        ? [coordinates]
        : type === "MultiPolygon" && Array.isArray(coordinates)
          ? coordinates
          : [];
    if (!polygons.length) {
      add(`${path}.geometry`, "Expected a Polygon or MultiPolygon");
    }
    for (const [polygonIndex, polygon] of polygons.entries()) {
      const coordinatesPath =
        type === "Polygon"
          ? `${path}.geometry.coordinates`
          : `${path}.geometry.coordinates[${polygonIndex}]`;
      if (!Array.isArray(polygon) || polygon.length === 0) {
        add(coordinatesPath, "Expected at least one polygon ring");
        continue;
      }
      for (const [ringIndex, value] of polygon.entries()) {
        ring(value, `${coordinatesPath}[${ringIndex}]`);
      }
      if (vertices > maxVertices) {
        add(`${path}.geometry.coordinates`, `GeoJSON exceeds ${maxVertices} vertices`);
        return issues;
      }
    }
  }
  return issues;
}
