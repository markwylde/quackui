import { chartModelSeriesId, OTHER_KEY } from "@quackui/report";
import { type ChartJson, type ChartOptionObject, isChartOptionObject } from "@quackui/shared";
import { type ChartVisualStyle, chartPattern, chartPointSymbol, chartSlot } from "./chartPalette";

const itemColors = new Set(["pie", "funnel", "radar", "parallel", "tree", "sunburst", "treemap"]);

function itemIdentity(item: ChartJson): string | undefined {
  if (!isChartOptionObject(item)) return;
  const identity = item.id ?? item.name;
  if (typeof identity === "string" || typeof identity === "number")
    return `item:${JSON.stringify(identity)}`;
}

const OTHER_IDENTITY = `item:${JSON.stringify(OTHER_KEY)}`;

export function templatePaletteIdentities(series: ChartOptionObject[]) {
  return series.flatMap((entry) => {
    if (itemColors.has(String(entry.type)) && Array.isArray(entry.data)) {
      return entry.data.flatMap((item) => {
        const identity = itemIdentity(item);
        return identity ? [identity] : [];
      });
    }
    return typeof entry.id === "string" ? [entry.id] : [];
  });
}

export function styleTemplateSeries(
  entry: ChartOptionObject,
  { palette, slots }: ChartVisualStyle,
): ChartOptionObject {
  const colors = palette.categorical;
  const slot = chartSlot(slots, String(entry.id));
  // "Other" is neutral, never a colour another series could take.
  const color =
    entry.id === chartModelSeriesId(OTHER_KEY)
      ? palette.boundary
      : (colors[slot % colors.length] ?? palette.boundary);
  const pattern = chartPattern(slot);
  if (entry.type === "line") {
    return { ...entry, symbol: pattern.symbol, lineStyle: { color, type: pattern.dash } };
  }
  if (entry.type === "bar" || entry.type === "pictorialBar") {
    return { ...entry, itemStyle: { color, decal: pattern.decal } };
  }
  if (entry.type === "scatter" || entry.type === "effectScatter") {
    return { ...entry, symbol: chartPointSymbol(slot), itemStyle: { color } };
  }
  if (entry.type === "map" || entry.type === "heatmap") {
    return {
      ...entry,
      itemStyle: {
        borderColor: palette.boundary,
        borderWidth: 1,
        ...(isChartOptionObject(entry.itemStyle) ? entry.itemStyle : {}),
      },
    };
  }
  const type = String(entry.type);
  if (itemColors.has(type) && Array.isArray(entry.data)) {
    return {
      ...entry,
      data: entry.data.map((item): ChartJson => {
        const identity = itemIdentity(item);
        if (!identity || !isChartOptionObject(item)) return item;
        const index = chartSlot(slots, identity);
        const fill =
          identity === OTHER_IDENTITY
            ? palette.boundary
            : (colors[index % colors.length] ?? palette.boundary);
        const cue = chartPattern(index);
        const line = type === "radar" || type === "parallel";
        return {
          ...item,
          itemStyle: { color: fill, ...(line ? {} : { decal: cue.decal }) },
          ...(line ? { symbol: cue.symbol, lineStyle: { color: fill, type: cue.dash } } : {}),
        };
      }),
    };
  }
  return entry;
}
