import type { ChartOptionObject } from "@quackui/shared";

export type ChartViewport = { width: number; height: number };
export type ChartMediaClause = { query?: ChartOptionObject; option: ChartOptionObject };

function mediaMatches(query: ChartOptionObject, { width, height }: ChartViewport): boolean {
  const dimensions = { Width: width, Height: height, AspectRatio: width / height };
  return Object.entries(dimensions).every(([name, dimension]) => {
    const min = query[`min${name}`];
    const max = query[`max${name}`];
    return (
      (typeof min !== "number" || dimension >= min) && (typeof max !== "number" || dimension <= max)
    );
  });
}

export function chartMediaSelection(
  clauses: readonly ChartMediaClause[],
  viewport?: ChartViewport,
): number[] {
  const selected = clauses.flatMap(({ query }, index) =>
    viewport && query && mediaMatches(query, viewport) ? [index] : [],
  );
  if (selected.length) return selected;
  const fallback = clauses.findIndex((clause) => clause.query === undefined);
  return fallback < 0 ? [] : [fallback];
}

function dimensionStops(clauses: readonly ChartMediaClause[], key: string): number[] {
  return clauses
    .flatMap(({ query }) => [query?.[`min${key}`], query?.[`max${key}`]])
    .filter((value): value is number => typeof value === "number" && value > 0);
}

function representatives(stops: number[]): number[] {
  const sorted = [...new Set(stops)].sort((left, right) => left - right);
  const result: number[] = [];
  let previous = 0;
  for (const stop of sorted) {
    result.push(previous + (stop - previous) / 2, stop);
    previous = stop;
  }
  result.push(previous + 1);
  return result;
}

export function possibleChartMediaSelections(clauses: readonly ChartMediaClause[]): number[][] {
  if (!clauses.length) return [[]];
  const widthStops = dimensionStops(clauses, "Width");
  const heightStops = dimensionStops(clauses, "Height");
  const ratioStops = dimensionStops(clauses, "AspectRatio");
  // A height breakpoint can cross an aspect-ratio breakpoint at width = height × ratio.
  // Between consecutive crossings, the height breakpoint order remains constant.
  const widths = representatives(
    [
      ...widthStops,
      ...heightStops.flatMap((height) => ratioStops.map((ratio) => height * ratio)),
    ].filter(Number.isFinite),
  );
  const selections = new Map<string, number[]>();
  for (const width of widths) {
    const heights = representatives(
      [...heightStops, ...ratioStops.map((ratio) => width / ratio)].filter(Number.isFinite),
    );
    for (const height of heights) {
      const selected = chartMediaSelection(clauses, { width, height });
      selections.set(selected.join(","), selected);
    }
  }
  return [...selections.values()];
}
