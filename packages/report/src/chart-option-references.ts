import {
  type ChartJson,
  type ChartOptionIssue,
  type ChartOptionObject,
  isChartOptionObject,
} from "@quackui/shared";
import { chartOptionComponentKeys } from "./chart-option-ownership";
import { chartOptionComponents } from "./chart-option-work";

const referenceTargets = new Set([
  "xAxis",
  "yAxis",
  "angleAxis",
  "radiusAxis",
  "parallelAxis",
  "singleAxis",
  "grid",
  "polar",
  "radar",
  "parallel",
  "calendar",
  "matrix",
  "geo",
  "series",
]);

export type ModelChartComponentIds = Record<string, readonly string[]>;

export function resolveChartComponentReferences(
  branch: ChartOptionObject,
  basePath: string,
  issues: ChartOptionIssue[],
  modelTargets?: ModelChartComponentIds,
): ChartOptionObject {
  function resolveEntry(component: ChartOptionObject, path: string): ChartOptionObject {
    const output = { ...component };
    for (const [key, option] of Object.entries(component)) {
      const isId = key.endsWith("Id");
      const isIndex = key.endsWith("Index");
      const target = key.slice(0, isId ? -2 : -5);
      if (
        (!isId && !isIndex) ||
        !referenceTargets.has(target) ||
        option === null ||
        option === false ||
        option === "all" ||
        option === "none"
      )
        continue;
      const candidates = chartOptionComponents(branch[target]);
      function position(reference: ChartJson): number | undefined {
        if (isId && typeof reference === "string") {
          const index = candidates.findIndex((candidate) => candidate.id === reference);
          if (index >= 0) return index;
          if (modelTargets?.[target]?.includes(reference)) return -1;
        } else if (
          isIndex &&
          typeof reference === "number" &&
          Number.isInteger(reference) &&
          reference >= 0
        ) {
          if (reference < candidates.length) return reference;
          if (reference < (modelTargets?.[target]?.length ?? 0)) return -1;
        }
        issues.push({
          path: `${path}.${key}`,
          message: `Expected an available ${target} ${isId ? "ID" : "index"}`,
        });
        return undefined;
      }
      const references = Array.isArray(option) ? option.map(position) : [position(option)];
      if (isId && references.every((index): index is number => index !== undefined && index >= 0)) {
        output[`${target}Index`] = Array.isArray(option) ? references : (references[0] ?? 0);
        delete output[key];
      }
    }
    return output;
  }

  const output = { ...branch };
  for (const [key, option] of Object.entries(branch)) {
    if (!chartOptionComponentKeys.has(key)) continue;
    if (isChartOptionObject(option)) {
      output[key] = resolveEntry(option, `${basePath}.${key}`);
    } else if (Array.isArray(option)) {
      output[key] = option.map((entry, index) =>
        isChartOptionObject(entry) ? resolveEntry(entry, `${basePath}.${key}[${index}]`) : entry,
      );
    }
  }
  return output;
}
