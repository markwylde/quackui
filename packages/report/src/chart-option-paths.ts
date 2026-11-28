import {
  type ChartJson,
  type ChartOptionIssue,
  type ChartOptionObject,
  chartOptionLimits,
  isChartOptionObject,
} from "@quackui/shared";
import { type ChartOptionIndexEntry, chartOptionIndex } from "./chart-option-index";
import {
  chartOptionComponentKeys,
  isModelChartSeriesId,
  validateComponentOwnership,
} from "./chart-option-ownership";

import { validateDatasetTransformShape } from "./chart-option-transforms";
import { validateChartRenderWork } from "./chart-option-work";

let indexed: Map<string, ChartOptionIndexEntry> | undefined;
const knownKinds = new Set(["Array", "Object", "Color", "Function", "boolean", "number", "string"]);
const datasetItem = /^series\[\]<[^>]+>\.data\[\]$/;

function valueKind(value: ChartJson): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "Array";
  if (isChartOptionObject(value)) return "Object";
  return typeof value;
}

function shapeFits(
  descriptor: ChartOptionIndexEntry | undefined,
  candidate: string,
  value: ChartJson,
): boolean {
  if (!descriptor?.kinds.length || descriptor.kinds.some((kind) => !knownKinds.has(kind)))
    return true;
  if (datasetItem.test(candidate)) return true;
  const kind = valueKind(value);
  if (kind === "null") return descriptor.nullable === true;
  if ((kind === "Array" || kind === "Object") && chartOptionComponentKeys.has(candidate))
    return true;
  return (
    descriptor.kinds.includes(kind) ||
    (descriptor.kinds.includes("Color") && (kind === "string" || kind === "Object"))
  );
}

const gradientKeys = new Set(["type", "x", "y", "x2", "y2", "r", "colorStops", "global"]);

function validGradient(value: ChartOptionObject): boolean {
  return (
    (value.type === "linear" || value.type === "radial") &&
    Array.isArray(value.colorStops) &&
    value.colorStops.length > 0 &&
    value.colorStops.every(
      (stop) =>
        isChartOptionObject(stop) &&
        typeof stop.offset === "number" &&
        stop.offset >= 0 &&
        stop.offset <= 1 &&
        typeof stop.color === "string" &&
        Object.keys(stop).every((key) => key === "offset" || key === "color"),
    ) &&
    Object.keys(value).every((key) => gradientKeys.has(key)) &&
    ["x", "y", "x2", "y2", "r"].every(
      (key) => value[key] === undefined || typeof value[key] === "number",
    ) &&
    (value.global === undefined || typeof value.global === "boolean")
  );
}
const dynamicObject = /(?:^legend\.selected|^dataset\.source|^series\[\]<[^>]+>\.encode)$/;
const localTransformConfig = /^dataset\.transform\[\]<(?:filter|sort)>\.config$/;
const variantName = /^(?:series|visualMap|dataZoom|dataset\.transform|graphic\.elements)$/;

function chartPaths(): Map<string, ChartOptionIndexEntry> {
  indexed ??= new Map(chartOptionIndex().map((entry) => [entry.path, entry]));
  return indexed;
}

function availableVariants(path: string, types: readonly string[], entry: ChartJson): string[] {
  if (!variantName.test(path)) return [];
  if (isChartOptionObject(entry) && typeof entry.type === "string") return [entry.type];
  if (path === "series") return [...types];
  if (path === "visualMap") return ["continuous", "piecewise"];
  if (path === "dataZoom") return ["inside", "slider"];
  return [];
}

export function validateChartOptionPaths(
  overrides: ChartOptionObject,
  allowedSeriesTypes: readonly string[],
): ChartOptionIssue[] {
  const paths = chartPaths();
  const issues: ChartOptionIssue[] = [];
  let componentCount = 0;

  function inspectItemStyles(value: ChartJson, contexts: string[], path: string) {
    if (!isChartOptionObject(value)) {
      issues.push({ path, message: "Expected styles keyed by stable chart item ID" });
      return;
    }
    for (const [id, override] of Object.entries(value)) {
      const itemPath = `${path}[${JSON.stringify(id)}]`;
      if (!id || !isChartOptionObject(override)) {
        issues.push({ path: itemPath, message: "Expected a chart item style object" });
        continue;
      }
      for (const [key, item] of Object.entries(override)) {
        if (!["itemStyle", "label", "emphasis", "blur", "select"].includes(key)) {
          issues.push({
            path: `${itemPath}.${key}`,
            message: "Only chart item styles can be overridden here",
          });
          continue;
        }
        inspect(
          item,
          contexts.map((context) => `${context}.data[].${key}`),
          `${itemPath}.${key}`,
        );
      }
    }
  }

  function inspect(value: ChartJson, candidates: string[], path: string) {
    const known = candidates.filter((candidate) => paths.has(candidate));
    if (!known.length) {
      issues.push({ path, message: "Unknown chart option path" });
      return;
    }
    if (
      known.some(
        (candidate) => dynamicObject.test(candidate) || localTransformConfig.test(candidate),
      )
    ) {
      return;
    }
    if (
      value !== null &&
      known.every((candidate) => {
        const kinds = paths.get(candidate)?.kinds;
        return kinds?.length === 1 && kinds[0] === "Function";
      })
    ) {
      issues.push({ path, message: "Use the relevant chart control for executable options" });
      return;
    }
    const applicable = known.filter((candidate) =>
      shapeFits(paths.get(candidate), candidate, value),
    );
    if (!applicable.length) {
      issues.push({ path, message: "Invalid chart option value shape" });
      return;
    }
    if (
      typeof value === "string" &&
      applicable.every((candidate) => {
        const values = paths.get(candidate)?.enumValues;
        return values?.length && !values.includes(value);
      })
    ) {
      const allowed = [
        ...new Set(applicable.flatMap((candidate) => paths.get(candidate)?.enumValues ?? [])),
      ];
      issues.push({ path, message: `Choose one of ${allowed.join(", ")}` });
      return;
    }
    if (
      isChartOptionObject(value) &&
      applicable.some((candidate) => paths.get(candidate)?.kinds.includes("Color"))
    ) {
      if (!validGradient(value))
        issues.push({ path, message: "Expected a valid declarative chart gradient" });
      return;
    }
    if (Array.isArray(value)) {
      for (const [index, item] of value.entries()) {
        const itemPath = `${path}[${index}]`;
        if (
          applicable.every((candidate) => {
            const itemKinds = paths.get(candidate)?.itemKinds;
            return itemKinds?.length && !itemKinds.includes(valueKind(item));
          })
        ) {
          issues.push({ path: itemPath, message: "Invalid chart option array item" });
          continue;
        }
        const children = applicable.flatMap((candidate) => [
          `${candidate}[]`,
          `${candidate}[${index}]`,
          ...availableVariants(candidate, allowedSeriesTypes, item).map(
            (variant) => `${candidate}[]<${variant}>`,
          ),
        ]);
        if (children.some((child) => paths.has(child))) inspect(item, children, itemPath);
        else if (isChartOptionObject(item)) {
          if (applicable.includes("color") && validGradient(item)) continue;
          inspect(item, applicable, itemPath);
        }
      }
      return;
    }
    if (!isChartOptionObject(value)) return;
    const variants = applicable
      .flatMap((candidate) =>
        availableVariants(candidate, allowedSeriesTypes, value).map(
          (variant) => `${candidate}[]<${variant}>`,
        ),
      )
      .filter((candidate) => paths.has(candidate));
    const context = variants.length ? variants : applicable;
    for (const [key, item] of Object.entries(value)) {
      const childPath = `${path}.${key}`;
      if (key === "itemStyles") {
        const seriesVariants = context.filter((candidate) => /^series\[\]<[^>]+>$/.test(candidate));
        if (seriesVariants.length) {
          inspectItemStyles(item, seriesVariants, childPath);
          continue;
        }
      }
      if (
        (key === "$remove" || key === "id") &&
        context.some(
          (candidate) =>
            chartOptionComponentKeys.has(candidate) ||
            /^(?:series|visualMap|dataZoom)\[\]<[^>]+>$/.test(candidate),
        )
      )
        continue;
      inspect(
        item,
        context.flatMap((candidate) => [
          `${candidate}.${key}`,
          `${candidate}.<style_name>`,
          `${candidate}.<name>`,
        ]),
        childPath,
      );
    }
  }

  function inspectRoot(options: ChartOptionObject, path: string, allowVariants: boolean) {
    issues.push(...validateChartRenderWork(options, path));
    for (const [key, value] of Object.entries(options)) {
      const childPath = `${path}.${key}`;
      if (key === "baseOption" || key === "options" || key === "media") {
        if (!allowVariants) {
          issues.push({ path: childPath, message: "Nested option branches are unavailable" });
          continue;
        }
        if (key === "baseOption") {
          if (isChartOptionObject(value)) inspectRoot(value, childPath, false);
          else issues.push({ path: childPath, message: "Expected a base option object" });
          continue;
        }
        if (!Array.isArray(value) || value.length > chartOptionLimits.branches) {
          issues.push({
            path: childPath,
            message: `Expected at most ${chartOptionLimits.branches} branches`,
          });
          continue;
        }
        for (const [index, item] of value.entries()) {
          const branch = `${childPath}[${index}]`;
          if (!isChartOptionObject(item)) {
            issues.push({ path: branch, message: "Expected a chart option branch object" });
            continue;
          }
          if (key === "options") {
            inspectRoot(item, branch, false);
            continue;
          }
          if (isChartOptionObject(item.option)) inspectRoot(item.option, `${branch}.option`, false);
          else issues.push({ path: branch, message: "Expected a responsive option object" });
          if (item.query !== undefined) {
            if (!isChartOptionObject(item.query))
              issues.push({ path: `${branch}.query`, message: "Expected a media query object" });
            else inspect(item.query, ["media[].query"], `${branch}.query`);
          }
          for (const name of Object.keys(item)) {
            if (name !== "option" && name !== "query") {
              issues.push({ path: `${branch}.${name}`, message: "Unknown chart option path" });
            }
          }
        }
        continue;
      }
      inspect(value, [key], childPath);
      if (!chartOptionComponentKeys.has(key)) continue;
      const logicalComponents = Array.isArray(value) ? value : [value];
      componentCount += logicalComponents.length;
      const ids = new Set<string>();
      for (const [index, entry] of logicalComponents.entries()) {
        const entryPath = Array.isArray(value) ? `${childPath}[${index}]` : childPath;
        if (
          !isChartOptionObject(entry) ||
          typeof entry.id !== "string" ||
          !entry.id ||
          ids.has(entry.id)
        ) {
          issues.push({
            path: `${entryPath}.id`,
            message: "Expected a unique stable component ID",
          });
          continue;
        }
        ids.add(entry.id);
        if (Object.hasOwn(entry, "$remove") && entry.$remove !== true) {
          issues.push({
            path: `${entryPath}.$remove`,
            message: "Only true is a valid removal marker",
          });
        }
        const ownership = validateComponentOwnership(
          key,
          entry.id,
          entry,
          entryPath,
          key === "series" && isModelChartSeriesId(entry.id),
        );
        if (ownership) issues.push(ownership);
        if (
          key === "dataset" &&
          entry.transform !== undefined &&
          !validateDatasetTransformShape(entry.transform)
        ) {
          issues.push({
            path: `${entryPath}.transform`,
            message: "Use a bounded built-in local filter or sort with valid configuration",
          });
        }
        if (
          key === "series" &&
          entry.type !== undefined &&
          (typeof entry.type !== "string" || !allowedSeriesTypes.includes(entry.type))
        ) {
          issues.push({
            path: `${entryPath}.type`,
            message: "This series type is unavailable for the template",
          });
        }
      }
    }
  }

  inspectRoot(overrides, "$", true);
  if (componentCount > chartOptionLimits.components) {
    issues.push({
      path: "$",
      message: `Chart options exceed ${chartOptionLimits.components} authored components`,
    });
  }
  return issues;
}
