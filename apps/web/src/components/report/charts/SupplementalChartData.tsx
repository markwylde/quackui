import { chartModelSeriesId, primaryChartDatasetId } from "@quackui/report";
import { isChartOptionObject } from "@quackui/shared";
import type { EChartsCoreOption } from "echarts/core";
import { useState } from "react";
import { modelDatasetSeries } from "./chartDatasetProvenance";
import { chartText } from "./chartRuntime";

const PAGE = 50;

function rowText(input: unknown) {
  if (isChartOptionObject(input)) return JSON.stringify(input.value ?? input);
  return chartText(input);
}

function dataList(
  component: unknown,
  fallback: string,
  sourceKey: string,
  excluded: (id: unknown) => boolean,
) {
  const components = Array.isArray(component) ? component : [component];
  return components.filter(isChartOptionObject).flatMap((entry, index) => {
    const source = entry[sourceKey];
    if (excluded(entry.id) || !Array.isArray(source) || !source.length) return [];
    const id = `${sourceKey}:${typeof entry.id === "string" ? entry.id : index}`;
    const title =
      typeof entry.name === "string"
        ? entry.name
        : typeof entry.id === "string"
          ? entry.id
          : fallback;
    return [{ id, title, rows: source.map(rowText) }];
  });
}

function InlineRows({ title, rows }: { title: string; rows: string[] }) {
  const [shown, setShown] = useState(PAGE);
  return (
    <details className="space-y-1 px-3 py-2 text-xs">
      <summary className="cursor-pointer font-medium">{title} · Supplemental inline data</summary>
      <ul className="list-disc space-y-0.5 pl-4">
        {rows.slice(0, shown).map((row, index) => (
          // Retain repeated observations and their authored row positions.
          // biome-ignore lint/suspicious/noArrayIndexKey: inline values can repeat
          <li key={index} className="break-words">
            {row}
          </li>
        ))}
      </ul>
      {shown < rows.length && (
        <button
          type="button"
          className="underline"
          onClick={() => setShown((count) => count + PAGE)}
        >
          Show more rows
        </button>
      )}
    </details>
  );
}

export function SupplementalChartData({ option }: { option: EChartsCoreOption }) {
  const base = isChartOptionObject(option.baseOption) ? option.baseOption : option;
  const datasets = dataList(
    base.dataset,
    "Dataset",
    "source",
    (id) => id === primaryChartDatasetId,
  );
  const series = dataList(
    base.series,
    "Inline series",
    "data",
    (id) =>
      typeof id === "string" &&
      (id.startsWith(chartModelSeriesId("")) || modelDatasetSeries(base, id)),
  );
  return (
    <>
      {[...datasets, ...series].map((entry) => (
        <InlineRows key={entry.id} {...entry} />
      ))}
    </>
  );
}
