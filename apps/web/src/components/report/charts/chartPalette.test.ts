import { expect, test } from "bun:test";
import { renderHook } from "@testing-library/react";
import {
  chartPalette,
  chartPattern,
  chartPointSymbol,
  chartSlot,
  useChartSlots,
} from "./chartPalette";

function luminance(hex: string) {
  const value = Number.parseInt(hex.slice(1), 16);
  const channels = [value >> 16, (value >> 8) & 255, value & 255].map((channel) => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return (channels[0] ?? 0) * 0.2126 + (channels[1] ?? 0) * 0.7152 + (channels[2] ?? 0) * 0.0722;
}

function contrast(a: string, b: string) {
  const levels = [luminance(a), luminance(b)];
  return (Math.max(...levels) + 0.05) / (Math.min(...levels) + 0.05);
}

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
