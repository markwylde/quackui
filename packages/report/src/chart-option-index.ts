import { type ChartOptionPolicy, optionPathPolicy } from "./chart-option-policy";
import { constraints, rows, vocabulary } from "./generated/chart-option-index.generated";

export interface ChartOptionIndexEntry {
  path: string;
  kinds: readonly string[];
  enumValues?: readonly string[];
  itemKinds?: readonly string[];
  nullable?: true;
}

const supplements: Record<string, { kinds: string[]; help: string }> = {
  baseOption: {
    kinds: ["Object"],
    help: "Options shared by timeline and responsive configurations.",
  },
  "options[]": { kinds: ["Object"], help: "Overrides for one timeline frame." },
  "media[].query.maxWidth": { kinds: ["number"], help: "Maximum chart width in CSS pixels." },
  "media[].query.minHeight": { kinds: ["number"], help: "Minimum chart height in CSS pixels." },
  "media[].query.maxAspectRatio": {
    kinds: ["number"],
    help: "Maximum ratio of chart width to height.",
  },
  colorLayer: {
    kinds: ["Array"],
    help: "A collection of layered color palettes that support different numbers of data items.",
  },
};

// ECharts 6.1.0's VisualOptionUnit types declare these channels. The published
// schema only carries the inRange/outOfRange object, without its properties.
const visualChannels: Record<string, { kind: string; help: string }> = {
  color: { kind: "Color", help: "Fill colors mapped to values." },
  colorAlpha: { kind: "number", help: "Alpha values mapped to colors." },
  colorHue: { kind: "number", help: "Hue values mapped to colors." },
  colorLightness: { kind: "number", help: "Lightness values mapped to colors." },
  colorSaturation: { kind: "number", help: "Saturation values mapped to colors." },
  opacity: { kind: "number", help: "Mark opacity mapped to values." },
  symbol: { kind: "string", help: "Built-in symbols mapped to values." },
  symbolSize: { kind: "number", help: "Symbol sizes mapped to values." },
  liftZ: { kind: "number", help: "Additional drawing order mapped to values." },
  decal: { kind: "Object", help: "Decal patterns mapped to values." },
};
for (const variant of ["continuous", "piecewise"]) {
  for (const scope of ["inRange", "outOfRange"]) {
    for (const [key, { kind, help }] of Object.entries(visualChannels)) {
      supplements[`visualMap[]<${variant}>.${scope}.${key}`] = { kinds: [kind, "Array"], help };
    }
  }
}

const stableReferences = new Set([
  "xAxisId",
  "yAxisId",
  "angleAxisId",
  "radiusAxisId",
  "parallelAxisId",
  "singleAxisId",
  "gridId",
  "polarId",
  "radarId",
  "parallelId",
  "calendarId",
  "matrixId",
  "geoId",
  "seriesId",
]);
const authoredReferences =
  /^(?:series\[\]<[^>]+>|dataZoom\[\]<[^>]+>|visualMap\[\]<[^>]+>|xAxis|yAxis)\.([a-zA-Z]+Id)$/;
const supplementReferences = [
  "xAxis.gridId",
  "yAxis.gridId",
  ...["inside", "slider"].flatMap((variant) =>
    ["xAxisId", "yAxisId", "radiusAxisId", "angleAxisId", "singleAxisId"].map(
      (key) => `dataZoom[]<${variant}>.${key}`,
    ),
  ),
];
for (const path of supplementReferences) {
  supplements[path] = {
    kinds: path.startsWith("dataZoom") ? ["string", "Array"] : ["string"],
    help: "Stable ID of the referenced chart component.",
  };
}

const manualEnums: Record<string, readonly string[]> = {
  "xAxis.type": ["category", "value", "time", "log"],
  "yAxis.type": ["category", "value", "time", "log"],
  "singleAxis.type": ["category", "value", "time", "log"],
  "parallelAxis.type": ["category", "value", "time", "log"],
  "radiusAxis.type": ["category", "value", "time", "log"],
  "angleAxis.type": ["category", "value", "time", "log"],
  "legend.type": ["plain", "scroll"],
  "timeline.axisType": ["category", "time", "value"],
  "tooltip.renderMode": ["auto", "richText", "html"],
};

let entries: readonly ChartOptionIndexEntry[] | undefined;

export function chartOptionIndex(): readonly ChartOptionIndexEntry[] {
  if (entries) return entries;
  let path = "";
  const constraintsByRow = new Map(
    constraints.map(
      ([row, enumToken, itemToken, nullable, additionalToken]) =>
        [
          row,
          {
            enumOptions: vocabulary[enumToken],
            itemKinds: vocabulary[itemToken],
            nullable,
            additionalKinds: vocabulary[additionalToken],
          },
        ] as const,
    ),
  );
  const generatedEntries = rows.map(([prefixLength, suffix, kind], row): ChartOptionIndexEntry => {
    path = path.slice(0, prefixLength) + (vocabulary[suffix] ?? "");
    const constraint = constraintsByRow.get(row);
    const kinds = [
      ...new Set(
        [vocabulary[kind] ?? "", constraint?.additionalKinds ?? ""]
          .flatMap((value) => value.split("|"))
          .filter(Boolean),
      ),
    ];
    if (path === "dataset.transform" && !kinds.includes("Object")) kinds.push("Object");
    const ref = authoredReferences.exec(path)?.[1];
    const enumValues =
      manualEnums[path] ??
      (constraint?.enumOptions ? constraint.enumOptions.split("\t") : undefined);
    return {
      path,
      kinds:
        ref && stableReferences.has(ref)
          ? ["string", ...kinds.filter((entry) => entry !== "number" && entry !== "string")]
          : kinds,
      ...(enumValues ? { enumValues } : {}),
      ...(constraint?.itemKinds ? { itemKinds: constraint.itemKinds.split("|") } : {}),
      ...(constraint?.nullable || /(?:^|\.)(?:color|backgroundColor)$/.test(path)
        ? { nullable: true }
        : {}),
    };
  });
  const published = new Set(generatedEntries.map(({ path }) => path));
  for (const { path } of generatedEntries) {
    if (!/^series\[\]<[^>]+>$/.test(path)) continue;
    supplements[`${path}.datasetId`] = {
      kinds: ["string"],
      help: "Stable dataset reference. The logical primary dataset is selected with $primary.",
    };
    supplements[`${path}.show`] = {
      kinds: ["boolean"],
      help: "Include this series in the effective chart. Each branch keeps a visible model-backed series.",
    };
    supplements[`${path}.itemStyles`] = {
      kinds: ["Object"],
      help: "Style overrides keyed by stable chart item ID. The styles return with a filtered item.",
    };
  }
  entries = [
    ...generatedEntries,
    ...Object.entries(supplements)
      .filter(([path]) => !published.has(path))
      .map(([path, { kinds }]) => ({ path, kinds })),
  ];
  return entries;
}

export async function chartOptionHelp(path: string): Promise<string | undefined> {
  const entries = chartOptionIndex();
  if (Object.hasOwn(supplements, path)) return supplements[path]?.help;
  const index = entries.findIndex((entry) => entry.path === path);
  if (index === -1) return undefined;
  const [{ descriptionRows }, { descriptions }] = await Promise.all([
    import("./generated/chart-option-help-rows.generated"),
    import("./generated/chart-option-help.generated"),
  ]);
  const id = descriptionRows[index];
  return id === undefined ? undefined : descriptions[id];
}

export function chartOptionPolicy(path: string): ChartOptionPolicy | undefined {
  const descriptor = chartOptionIndex().find((entry) => entry.path === path);
  return descriptor && optionPathPolicy(descriptor.path, descriptor.kinds);
}
