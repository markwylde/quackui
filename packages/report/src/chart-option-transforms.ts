import {
  type ChartJson,
  type ChartOptionIssue,
  type ChartOptionObject,
  chartOptionLimits,
  isChartOptionObject,
} from "@quackui/shared";
import { primaryChartDatasetId } from "./chart-option-ownership";
import { chartOptionComponents } from "./chart-option-work";

const comparators = new Set([
  "=",
  "!=",
  "<>",
  "<",
  "<=",
  ">",
  ">=",
  "value",
  "eq",
  "ne",
  "lt",
  "lte",
  "gt",
  "gte",
]);
const parsers = new Set(["number", "time", "trim"]);

function dimension(value: ChartJson | undefined): boolean {
  return (
    (typeof value === "string" && value.length > 0) ||
    (typeof value === "number" && Number.isInteger(value) && value >= 0)
  );
}

function validParser(value: ChartJson | undefined): boolean {
  return value === undefined || (typeof value === "string" && parsers.has(value));
}

function validFilter(value: unknown): boolean {
  if (typeof value === "boolean") return true;
  if (!isChartOptionObject(value)) return false;
  const keys = Object.keys(value);
  if (keys.length === 1) {
    const [key] = keys;
    if (key === "not") return validFilter(value.not);
    if (key === "and" || key === "or") {
      const list = value[key];
      return Array.isArray(list) && list.length > 0 && list.every(validFilter);
    }
  }
  return (
    dimension(value.dimension) &&
    validParser(value.parser) &&
    keys.some((key) => comparators.has(key)) &&
    Object.entries(value).every(
      ([key, item]) =>
        key === "dimension" ||
        key === "parser" ||
        (comparators.has(key) && (item === null || typeof item !== "object")),
    )
  );
}

function validSort(value: unknown): boolean {
  const orders = Array.isArray(value) ? value : [value];
  return (
    orders.length > 0 &&
    orders.every(
      (order) =>
        isChartOptionObject(order) &&
        dimension(order.dimension) &&
        validParser(order.parser) &&
        (order.order === "asc" || order.order === "desc") &&
        (order.incomparable === undefined ||
          order.incomparable === "min" ||
          order.incomparable === "max") &&
        Object.keys(order).every((key) =>
          ["dimension", "order", "parser", "incomparable"].includes(key),
        ),
    )
  );
}

export function chartModelDatasetIds(
  input: unknown,
  primaryId = primaryChartDatasetId,
): ReadonlySet<string> {
  const dataset = Array.isArray(input)
    ? input.filter(isChartOptionObject)
    : isChartOptionObject(input)
      ? [input]
      : [];
  const byId = new Map(
    dataset.flatMap((entry) => (typeof entry.id === "string" ? [[entry.id, entry] as const] : [])),
  );
  const modelDerived = new Map<string, boolean>([[primaryId, byId.has(primaryId)]]);
  const isModelDerived = (id: string): boolean => {
    const known = modelDerived.get(id);
    if (known !== undefined) return known;
    modelDerived.set(id, false);
    const entry = byId.get(id);
    const upstream = entry?.fromDatasetId;
    const backed =
      entry?.transform !== undefined &&
      typeof upstream === "string" &&
      validateDatasetTransformShape(entry.transform) &&
      isModelDerived(upstream);
    modelDerived.set(id, backed);
    return backed;
  };
  return new Set([...byId.keys()].filter(isModelDerived));
}

export function validateDatasetTransformShape(value: ChartJson): boolean {
  const pipeline = Array.isArray(value) ? value : [value];
  return (
    pipeline.length > 0 &&
    pipeline.length <= chartOptionLimits.transforms &&
    pipeline.every(
      (step) =>
        isChartOptionObject(step) &&
        ((step.type === "filter" && validFilter(step.config)) ||
          (step.type === "sort" && validSort(step.config))) &&
        Object.keys(step).every((key) => key === "type" || key === "config"),
    )
  );
}

export function resolveDatasetTransforms(
  input: ChartJson | undefined,
  primaryDatasetId: string | undefined,
  path: string,
  issues: ChartOptionIssue[],
): ChartOptionObject[] {
  const entries = chartOptionComponents(input).map((entry) =>
    entry.fromDatasetId === "$primary" && primaryDatasetId
      ? { ...entry, fromDatasetId: primaryDatasetId }
      : entry,
  );
  const ids = new Map(entries.map((entry) => [entry.id, entry]));
  for (const [index, entry] of entries.entries()) {
    const pathPrefix = `${path}[${index}]`;
    if (entry.transform === undefined) continue;
    if (entry.source !== undefined || entry.fromDatasetIndex !== undefined) {
      issues.push({
        path: pathPrefix,
        message: "A transform input must use its linked dataset ID",
      });
    }
    if (entry.fromTransformResult != null && entry.fromTransformResult !== 0) {
      issues.push({
        path: `${pathPrefix}.fromTransformResult`,
        message: "Local transforms return a single result",
      });
    }
    const pipeline = Array.isArray(entry.transform) ? entry.transform : [entry.transform];
    if (!validateDatasetTransformShape(entry.transform)) {
      issues.push({
        path: `${pathPrefix}.transform`,
        message: "Use a bounded built-in local filter or sort with valid configuration",
      });
    }
    let count = pipeline.length;
    const visited = new Set([entry.id]);
    let parentId = entry.fromDatasetId;
    for (;;) {
      if (typeof parentId !== "string" || !ids.has(parentId) || visited.has(parentId)) {
        issues.push({
          path: `${pathPrefix}.fromDatasetId`,
          message: "Expected an available dataset ID without a reference cycle",
        });
        break;
      }
      const parent = ids.get(parentId);
      if (!parent || parent.transform === undefined) break;
      visited.add(parentId);
      count += Array.isArray(parent.transform) ? parent.transform.length : 1;
      if (count > chartOptionLimits.transforms) break;
      parentId = parent.fromDatasetId;
    }
    if (count > chartOptionLimits.transforms) {
      issues.push({
        path: `${pathPrefix}.transform`,
        message: `Chart exceeds ${chartOptionLimits.transforms} chained local transforms`,
      });
    }
  }
  return entries;
}
