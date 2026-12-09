import type { ChartJson, ChartPreset } from "@quackui/shared";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { usePrinting } from "@/components/print/context";

const palettes = {
  harbour: {
    light:
      "#2563EB #0F766E #7C3AED #B45309 #BE185D #0369A1 #4D7C0F #4338CA #B91C1C #0E7490 #A21CAF #4B5563",
    dark: "#60A5FA #2DD4BF #A78BFA #FBBF24 #F472B6 #38BDF8 #A3E635 #818CF8 #F87171 #22D3EE #E879F9 #9CA3AF",
    sequential: { light: "#E0F2FE #38BDF8 #1E3A8A", dark: "#164E63 #38BDF8 #BAE6FD" },
    diverging: { light: "#9A3412 #F1F5F9 #0F766E", dark: "#FB923C #334155 #2DD4BF" },
  },
  orchid: {
    light:
      "#6D28D9 #BE185D #0369A1 #15803D #9A3412 #4338CA #A21CAF #0F766E #B91C1C #4D7C0F #1D4ED8 #4B5563",
    dark: "#A78BFA #F472B6 #38BDF8 #4ADE80 #FB923C #818CF8 #E879F9 #2DD4BF #F87171 #A3E635 #60A5FA #9CA3AF",
    sequential: { light: "#F3E8FF #A78BFA #581C87", dark: "#4C1D95 #A78BFA #E9D5FF" },
    diverging: { light: "#B45309 #F1F5F9 #6D28D9", dark: "#FBBF24 #334155 #C4B5FD" },
  },
  terracotta: {
    light:
      "#B45309 #B91C1C #0F766E #4338CA #4D7C0F #9D174D #0369A1 #6D28D9 #166534 #A21CAF #0C4A6E #4B5563",
    dark: "#FBBF24 #F87171 #2DD4BF #818CF8 #A3E635 #F472B6 #38BDF8 #A78BFA #4ADE80 #E879F9 #7DD3FC #9CA3AF",
    sequential: { light: "#FFEDD5 #FB923C #7C2D12", dark: "#7C2D12 #FB923C #FED7AA" },
    diverging: { light: "#4D7C0F #F1F5F9 #9A3412", dark: "#A3E635 #334155 #FB7185" },
  },
};

export type ChartSurface = "light" | "dark";

/**
 * What charts draw with on a dark surface, apart from series colours. Canvas can't read CSS
 * variables, so these repeat the `.dark` tokens in styles.css; a test keeps them equal.
 */
export const CHART_DARK = {
  surface: "#1f1d1a",
  raised: "#2e2b27",
  text: "#c6c0b6",
  strong: "#f1ede6",
  boundary: "#9b958a",
  grid: "#36332f",
  /** Text on a series colour: they are all light. */
  ink: "#161513",
};

/**
 * The neutral colour of an "Other" category or series in every chart, legacy and template: apart
 * from every series colour, and 3:1 or more against the chart surface.
 */
export const otherColor = (surface: ChartSurface) => (surface === "dark" ? "#9b958a" : "#78716c");

export function chartPalette(preset: ChartPreset, surface: ChartSurface) {
  if (preset === "legacy") return undefined;
  const colors = palettes[preset === "automatic" ? "harbour" : preset];
  const dark = surface === "dark";
  return {
    categorical: colors[surface].split(" "),
    sequential: colors.sequential[surface].split(" "),
    diverging: colors.diverging[surface].split(" "),
    text: dark ? CHART_DARK.text : "#334155",
    boundary: dark ? CHART_DARK.boundary : "#64748B",
    background: dark ? CHART_DARK.surface : "#FFFFFF",
  };
}

const activeSurface = (): ChartSurface =>
  document.documentElement.classList.contains("dark") ? "dark" : "light";
function subscribeSurface(listener: () => void) {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
}
/** The surface charts are drawn on now. Paper is always light. */
export function useChartSurface(): ChartSurface {
  const surface = useSyncExternalStore(
    subscribeSurface,
    activeSurface,
    (): ChartSurface => "light",
  );
  return usePrinting() ? "light" : surface;
}
export function useChartPalette(preset: ChartPreset) {
  const mode = useChartSurface();
  return useMemo(() => chartPalette(preset, mode), [preset, mode]);
}

const hash = (identity: string) =>
  [...identity].reduce(
    (value, character) => (Math.imul(31, value) + character.charCodeAt(0)) | 0,
    0,
  ) >>> 0;

function allocateSlots(previous: ReadonlyMap<string, number>, identities: readonly string[]) {
  const next = new Map(previous);
  for (const identity of identities) {
    if (next.size >= 12) break;
    if (!next.has(identity)) next.set(identity, next.size);
  }
  return next;
}

export type ChartSlotMemory = {
  current: { template: string; slots: Map<string, number> } | undefined;
};

export function useChartSlots(
  identities: readonly string[],
  template: string,
  memory?: ChartSlotMemory,
) {
  const local = useRef<ChartSlotMemory["current"]>(undefined);
  const retained = memory ?? local;
  const slots = useMemo(
    () =>
      allocateSlots(
        retained.current?.template === template ? retained.current.slots : new Map(),
        identities,
      ),
    [identities, template, retained],
  );
  useEffect(() => {
    retained.current = { template, slots };
  }, [retained, template, slots]);
  return slots;
}

export function chartSlot(slots: ReadonlyMap<string, number>, identity: string) {
  return slots.get(identity) ?? 12 + (hash(identity) % 12);
}

export function chartPattern(slot: number) {
  const symbols = ["rect", "circle", "triangle", "diamond"] as const;
  const mode = slot % 3;
  return {
    symbol: symbols[Math.floor(slot / 3) % symbols.length] ?? "rect",
    dash: mode === 0 ? ("solid" as const) : mode === 1 ? ("dashed" as const) : ("dotted" as const),
    decal: {
      symbol: symbols[Math.floor(slot / 3) % symbols.length] ?? "rect",
      color: "rgba(0,0,0,0.48)",
      dashArrayX: mode === 0 ? [2, 2] : mode === 1 ? [1, 3] : [3, 3],
      dashArrayY: [2, 3],
      rotation: ((slot % 2) * Math.PI) / 4,
    },
  };
}

export type ChartVisualStyle = {
  palette: NonNullable<ReturnType<typeof chartPalette>>;
  slots: ReadonlyMap<string, number>;
  /** The surface drawn on, for the "Other" neutral; light when not given. */
  surface?: ChartSurface;
};

export function overrideChartColors(
  palette: ReturnType<typeof chartPalette>,
  override: ChartJson | undefined,
) {
  if (!palette || !Array.isArray(override)) return palette;
  const colors = override.filter((value) => typeof value === "string");
  if (!colors.length) return palette;
  return {
    ...palette,
    categorical: palette.categorical.map((color, index) => colors[index] ?? color),
  };
}

const pointSymbols = [
  "circle",
  "rect",
  "roundRect",
  "triangle",
  "diamond",
  "pin",
  "emptyCircle",
  "emptyRect",
  "emptyRoundRect",
  "emptyTriangle",
  "emptyDiamond",
  "emptyPin",
] as const;

export function chartPointSymbol(slot: number) {
  return pointSymbols[slot % pointSymbols.length] ?? "circle";
}
