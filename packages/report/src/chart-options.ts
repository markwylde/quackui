import {
  type ChartJson,
  type ChartOptionIssue,
  type ChartOptionObject,
  chartOptionLimits,
  isChartOptionObject,
  validateAuthoredChartOptions,
} from "@quackui/shared";

import {
  type ChartMediaClause,
  type ChartViewport,
  chartMediaSelection,
  possibleChartMediaSelections,
} from "./chart-option-media";
import {
  chartOptionComponentKeys,
  isModelChartSeriesId,
  validateComponentOwnership,
} from "./chart-option-ownership";
import { validateChartOptionPaths } from "./chart-option-paths";
import {
  type ModelChartComponentIds,
  resolveChartComponentReferences,
} from "./chart-option-references";
import { chartModelDatasetIds, resolveDatasetTransforms } from "./chart-option-transforms";
import { type ChartAxisDomains, validateChartRenderWork } from "./chart-option-work";

export type { ChartOptionIssue, ChartOptionObject } from "@quackui/shared";
export { chartModelSeriesId, primaryChartDatasetId } from "./chart-option-ownership";

export interface ResolveChartOptionsInput {
  defaults: ChartOptionObject;
  overrides?: ChartOptionObject;
  modelSeriesIds: readonly string[];
  allowedSeriesTypes: readonly string[];
  primaryDatasetId?: string;
  axisDomains?: ChartAxisDomains;
  itemIdsBySeries?: Record<string, readonly string[]>;
  modelComponentIds?: ModelChartComponentIds;
  selection?: {
    frameIndex?: number;
    viewport?: ChartViewport;
  };
}

export type ChartOptionResolution =
  | { ok: true; options: ChartOptionObject }
  | { ok: false; issues: ChartOptionIssue[] };

const variantKeys = new Set(["baseOption", "options", "media"]);

function objects(value: ChartJson | undefined): ChartOptionObject[] {
  if (isChartOptionObject(value)) return [value];
  return Array.isArray(value) ? value.filter(isChartOptionObject) : [];
}

function componentId(value: ChartOptionObject): string | undefined {
  return typeof value.id === "string" && value.id.length > 0 ? value.id : undefined;
}

function mergeObject(base: ChartOptionObject, override: ChartOptionObject): ChartOptionObject {
  const output = { ...base };
  for (const [key, value] of Object.entries(override)) {
    const current = output[key];
    output[key] =
      isChartOptionObject(value) && isChartOptionObject(current)
        ? mergeObject(current, value)
        : value;
  }
  return output;
}

export function resolveChartOptions({
  defaults,
  overrides = {},
  modelSeriesIds,
  allowedSeriesTypes,
  primaryDatasetId,
  axisDomains,
  itemIdsBySeries,
  modelComponentIds,
  selection,
}: ResolveChartOptionsInput): ChartOptionResolution {
  const issues = validateAuthoredChartOptions(overrides);
  if (issues.length) return { ok: false, issues };
  issues.push(...validateChartOptionPaths(overrides, allowedSeriesTypes));
  if (issues.length) return { ok: false, issues };
  const add = (path: string, message: string) => issues.push({ path, message });
  const modelIds = new Set(modelSeriesIds);

  function mergeComponents(
    key: string,
    inherited: ChartJson | undefined,
    authored: ChartJson,
    path: string,
  ): ChartOptionObject[] {
    const baseline = objects(inherited);
    const changes = objects(authored);
    if (!(Array.isArray(authored) ? changes.length === authored.length : changes.length > 0)) {
      add(path, "Expected one or more component objects, or an empty component array");
      return baseline;
    }
    const output = [...baseline];
    const ids = new Set<string>();
    for (const [index, entry] of changes.entries()) {
      const id = componentId(entry);
      const entryPath = `${path}[${index}]`;
      if (!id || ids.has(id)) {
        add(`${entryPath}.id`, "Expected a unique stable component ID");
        continue;
      }
      ids.add(id);
      const position = output.findIndex((component) => component.id === id);
      const managed = key === "series" && (modelIds.has(id) || isModelChartSeriesId(id));
      const ownership = validateComponentOwnership(key, id, entry, entryPath, managed);
      if (ownership) {
        issues.push(ownership);
        continue;
      }
      if (key === "dataset" && (id === primaryDatasetId || id === "$primary")) {
        add(entryPath, "Change the primary dataset through the Data controls");
        continue;
      }
      if (entry.$remove === true) {
        if (position !== -1) output.splice(position, 1);
        continue;
      }
      if (Object.hasOwn(entry, "$remove")) {
        add(`${entryPath}.$remove`, "Only true is a valid removal marker");
        continue;
      }
      if (
        key === "series" &&
        entry.type !== undefined &&
        (typeof entry.type !== "string" || !allowedSeriesTypes.includes(entry.type))
      ) {
        add(`${entryPath}.type`, "This series type is unavailable for the template");
        continue;
      }
      if (managed && position === -1) {
        continue; // The managed identity can return in a later result.
      }
      const prior = output[position];
      if (key === "series" && !prior && typeof entry.type !== "string") {
        add(`${entryPath}.type`, "A supplemental series requires a chart type");
        continue;
      }
      if (!prior) output.push(entry);
      else output[position] = mergeObject(prior, entry);
    }
    return output;
  }

  function mergeBranch(base: ChartOptionObject, authored: ChartOptionObject, path: string) {
    const output = { ...base };
    for (const [key, value] of Object.entries(authored)) {
      const childPath = `${path}.${key}`;
      if (variantKeys.has(key)) {
        add(childPath, "Nested option branches are unavailable");
        continue;
      }
      if (chartOptionComponentKeys.has(key)) {
        output[key] = mergeComponents(key, output[key], value, childPath);
      } else {
        const current = output[key];
        output[key] =
          isChartOptionObject(value) && isChartOptionObject(current)
            ? mergeObject(current, value)
            : value;
      }
    }
    return output;
  }

  function resolveItemStyles(entry: ChartOptionObject): ChartOptionObject {
    const { itemStyles, ...series } = entry;
    if (!isChartOptionObject(itemStyles) || !Array.isArray(series.data)) return series;
    const activeIds = typeof series.id === "string" ? itemIdsBySeries?.[series.id] : undefined;
    const data = series.data.map((point, index) => {
      const id =
        isChartOptionObject(point) && typeof point.id === "string" ? point.id : activeIds?.[index];
      const style = id === undefined ? undefined : itemStyles[id];
      if (!isChartOptionObject(style)) return point;
      const item = isChartOptionObject(point) ? point : { id: id ?? "", value: point };
      return mergeObject(item, style);
    });
    return { ...series, data };
  }

  function validateBranch(
    branch: ChartOptionObject,
    path: string,
    viewport?: ChartViewport,
  ): ChartOptionObject {
    issues.push(...validateChartRenderWork(branch, path, axisDomains, viewport));
    const dataset = resolveDatasetTransforms(
      branch.dataset,
      primaryDatasetId,
      `${path}.dataset`,
      issues,
    );
    const datasets = new Set(dataset.map(componentId));
    const modelDatasets = chartModelDatasetIds(dataset, primaryDatasetId);
    const selected = objects(branch.legend)
      .map((legend) => legend.selected)
      .filter(isChartOptionObject);
    const series = objects(branch.series).map((entry, index) => {
      const reference = entry.datasetId === "$primary" ? primaryDatasetId : entry.datasetId;
      if (
        entry.datasetId !== undefined &&
        (typeof reference !== "string" || !datasets.has(reference))
      ) {
        add(`${path}.series[${index}].datasetId`, "Expected an available dataset ID");
      }
      return resolveItemStyles(
        typeof reference === "string" ? { ...entry, datasetId: reference } : entry,
      );
    });
    if (
      modelIds.size &&
      !series.some(
        (entry) =>
          typeof entry.id === "string" &&
          (modelIds.has(entry.id) ||
            (entry.data === undefined &&
              typeof entry.datasetId === "string" &&
              modelDatasets.has(entry.datasetId))) &&
          entry.show !== false &&
          !selected.some((state) => typeof entry.name === "string" && state[entry.name] === false),
      )
    ) {
      add(`${path}.series`, "Each chart branch must display a selected model-backed series");
    }
    return resolveChartComponentReferences(
      {
        ...branch,
        ...(branch.series === undefined
          ? {}
          : { series: series.filter((entry) => entry.show !== false) }),
        ...(branch.dataset === undefined ? {} : { dataset }),
      },
      path,
      issues,
      modelComponentIds,
    );
  }

  const { baseOption, media, options, ...root } = overrides;
  let base = mergeBranch(defaults, root, "$");
  if (baseOption !== undefined) {
    if (isChartOptionObject(baseOption)) base = mergeBranch(base, baseOption, "$.baseOption");
    else add("$.baseOption", "Expected a base option object");
  }

  function branches(authored: ChartJson | undefined, path: string): ChartJson[] {
    if (authored === undefined) return [];
    if (!Array.isArray(authored) || authored.length > chartOptionLimits.branches) {
      add(path, `Expected at most ${chartOptionLimits.branches} branches`);
      return [];
    }
    return authored;
  }

  const frameInputs = branches(options, "$.options");
  const frames = frameInputs.flatMap((frame, index) => {
    const path = `$.options[${index}]`;
    if (!isChartOptionObject(frame)) {
      add(path, "Expected a timeline option object");
      return [];
    }
    return [validateBranch(mergeBranch(base, frame, path), path)];
  });
  const mediaInputs = branches(media, "$.media");
  const clauses = mediaInputs.flatMap((clause, index): ChartMediaClause[] => {
    const path = `$.media[${index}]`;
    if (!isChartOptionObject(clause) || !isChartOptionObject(clause.option)) {
      add(path, "Expected a responsive option object");
      return [];
    }
    if (clause.query !== undefined && !isChartOptionObject(clause.query)) {
      add(`${path}.query`, "Expected a media query object");
      return [];
    }
    return [
      {
        ...(clause.query === undefined ? {} : { query: clause.query }),
        option: clause.option,
      },
    ];
  });
  const responsive = clauses.map((clause, index) => {
    const path = `$.media[${index}].option`;
    return { ...clause, option: validateBranch(mergeBranch(base, clause.option, path), path) };
  });
  const validatedBase = validateBranch(base, "$");
  if (issues.length) return { ok: false, issues };
  function selectedBranch(frameIndex: number, mediaSelection: number[]): ChartOptionObject {
    let active = base;
    const frame = frameInputs[frameIndex];
    if (isChartOptionObject(frame)) {
      active = mergeBranch(active, frame, `$.options[${frameIndex}]`);
    }
    for (const index of mediaSelection) {
      const clause = clauses[index];
      if (clause) active = mergeBranch(active, clause.option, `$.media[${index}].option`);
    }
    return validateBranch(active, "$.effective", selection?.viewport);
  }

  if (selection) {
    const effective = selectedBranch(
      selection.frameIndex ?? 0,
      chartMediaSelection(clauses, selection.viewport),
    );
    return issues.length ? { ok: false, issues } : { ok: true, options: effective };
  }
  if (clauses.length && (frameInputs.length || clauses.length > 1)) {
    const mediaSelections = possibleChartMediaSelections(clauses);
    for (let frame = 0; frame < Math.max(1, frameInputs.length); frame++) {
      for (const mediaSelection of mediaSelections) {
        selectedBranch(frame, mediaSelection);
        if (issues.length) return { ok: false, issues };
      }
    }
  }
  return {
    ok: true,
    options:
      frames.length || responsive.length
        ? {
            baseOption: validatedBase,
            ...(frames.length ? { options: frames } : {}),
            ...(responsive.length ? { media: responsive } : {}),
          }
        : validatedBase,
  };
}
