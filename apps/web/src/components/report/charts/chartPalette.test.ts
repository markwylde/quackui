import { expect, test } from "bun:test";
import { renderHook } from "@testing-library/react";
import { contrast } from "@/test/contrast";
import {
  chartPalette,
  chartPattern,
  chartPointSymbol,
  chartSlot,
  useChartSlots,
} from "./chartPalette";

test("each named palette meets text and mark contrast on both surfaces", () => {
  for (const preset of ["harbour", "orchid", "terracotta"] as const) {
    for (const mode of ["light", "dark"] as const) {
      const palette = chartPalette(preset, mode);
      if (!palette) throw new Error("Missing chart palette");
      expect(palette.categorical).toHaveLength(12);
      expect(contrast(palette.text, palette.background)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(palette.boundary, palette.background)).toBeGreaterThanOrEqual(3);
      for (const color of palette.categorical) {
        expect(contrast(color, palette.background)).toBeGreaterThanOrEqual(3);
      }
      expect(palette.sequential).toHaveLength(3);
      expect(palette.diverging).toHaveLength(3);
    }
  }
  expect(chartPalette("automatic", "light")).toEqual(chartPalette("harbour", "light"));
  expect(chartPalette("legacy", "light")).toBeUndefined();
});

test("twelve identities have distinct non-colour cues and keep slots across prompt refresh", () => {
  const identities = Array.from({ length: 12 }, (_, index) => `s${index + 1}`);
  const { result, rerender } = renderHook(
    ({ shown }: { shown: string[] }) => useChartSlots(shown, "line"),
    { initialProps: { shown: identities } },
  );
  const first = [...result.current];
  const cues = identities.map((identity) => chartPattern(chartSlot(result.current, identity)));
  expect(new Set(cues.map(({ symbol, dash }) => `${symbol}|${dash}`)).size).toBe(12);
  expect(new Set(cues.map(({ decal }) => JSON.stringify(decal))).size).toBe(12);
  expect(
    new Set(identities.map((identity) => chartPointSymbol(chartSlot(result.current, identity))))
      .size,
  ).toBe(12);
  rerender({ shown: identities.slice(5) });
  rerender({ shown: [identities[2] as string, ...identities.slice(5)] });
  expect([...result.current]).toEqual(first);
});
