import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CHART_DARK, chartPalette, otherColor } from "./components/report/charts/chartPalette";
import { legacyPalette, PALETTE } from "./components/report/charts/legacyOptions";
import { contrast } from "./test/contrast";

const css = await Bun.file(new URL("./styles.css", import.meta.url)).text();
const block = (selector: string) => css.split(`\n${selector} {`)[1]?.split("\n}")[0] ?? "";
const read = (selector: string) =>
  [...block(selector).matchAll(/--color-([\w-]+):\s*(#[0-9a-f]+);/g)].map(
    ([, name, value = ""]) =>
      [name, value.length === 4 ? value.replace(/[0-9a-f]/g, "$&$&") : value] as const,
  );
const tokens = new Map([...read("@theme"), ...read(".dark")]);
const token = (name: string) => {
  const value = tokens.get(name);
  if (!value) throw new Error(`No dark token ${name}`);
  return value;
};
const ratio = (a: string, b: string) => contrast(token(a), token(b));

/** Pairs below the target, named so a failure says which. */
const short = (names: string[], grounds: string[], target: number) =>
  names.flatMap((name) =>
    grounds.flatMap((ground) =>
      ratio(name, ground) < target ? [`${name} on ${ground}: ${ratio(name, ground)}`] : [],
    ),
  );
const grounds = ["canvas", "surface", "chrome", "strip", "hover", "selected"];

describe("dark theme contrast (WCAG 2.2 AA)", () => {
  test("text is 4.5:1 on every ground, hovered and selected included", () => {
    const text = [
      ...["fg", "fg-2", "fg-3", "fg-4", "fg-muted", "accent-ink", "accent-deep"],
      ...["stone-400", "stone-500", "stone-600", "stone-700", "stone-800", "stone-900"],
      ...["ok", "bad", "info", "warn-icon", "red-600", "red-700", "red-800"],
      ...["emerald-700", "amber-600", "amber-800", "sky-700", "sky-900", "duck-600"],
    ];
    expect(short(text, grounds, 4.5)).toEqual([]);
  });

  test("text is 4.5:1 on its own tinted, inked or title ground", () => {
    const pairs = [
      ["warn-fg", "warn-bg"],
      ["warn-icon", "warn-bg"],
      ["ok", "ok-bg"],
      ["bad", "bad-bg"],
      ["info", "info-bg"],
      ["accent-deep", "tint"],
      ["fg", "tint"],
      ["white", "ink"],
      ["white", "stone-800"],
      ["white", "bad"],
      ["white", "duck-600"],
      ["red-700", "red-50"],
      ["emerald-700", "emerald-50"],
      ["amber-800", "amber-50"],
      ["sky-700", "sky-50"],
      ["title-fg", "title"],
      ["title-muted", "title"],
      ["title-muted", "title-field"],
      ["title-badge-fg", "title-badge"],
      ["menu-fg", "menu"],
      ["menu-fg", "menu-active"],
      ["menu-muted", "menu"],
      ["menu-muted", "menu-active"],
    ] as const;
    expect(pairs.flatMap(([a, b]) => short([a], [b], 4.5))).toEqual([]);
    // The accent button, at rest and hovered.
    for (const ground of ["duck-400", "duck-500"]) {
      expect(contrast("#1c1b18", token(ground))).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("control borders, icons and focus rings are 3:1, hovered included", () => {
    expect(short(["field", "fg-faint", "accent-rule"], grounds, 3)).toEqual([]);
  });

  test("charts draw on the app's own dark colours", () => {
    expect(CHART_DARK).toEqual({
      surface: token("surface"),
      raised: token("hover"),
      text: token("fg-3"),
      strong: token("fg"),
      boundary: token("fg-muted"),
      grid: token("stone-200"),
      ink: token("canvas"),
    });
    expect(chartPalette("harbour", "dark")?.background).toBe(token("surface"));
  });
});

describe("chart colours on the dark surface", () => {
  const { surface, raised, text, strong, boundary, ink } = CHART_DARK;
  const palettes = {
    legacy: legacyPalette("dark"),
    ...Object.fromEntries(
      (["harbour", "orchid", "terracotta"] as const).map((preset) => [
        preset,
        chartPalette(preset, "dark")?.categorical ?? [],
      ]),
    ),
  };

  test("text is 4.5:1 and lines are 3:1", () => {
    expect(contrast(text, surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(strong, raised)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(boundary, surface)).toBeGreaterThanOrEqual(3);
  });

  test.each(Object.entries(palettes))("%s marks show, and dark ink reads on them", (_, colors) => {
    expect(colors).toHaveLength(12);
    for (const color of colors) {
      expect(contrast(color, surface)).toBeGreaterThanOrEqual(3);
      expect(contrast(ink, color)).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("Other's neutral is 3:1 on each surface and no series colour", () => {
    expect(contrast(otherColor("dark"), surface)).toBeGreaterThanOrEqual(3);
    expect(contrast(otherColor("dark"), raised)).toBeGreaterThanOrEqual(3);
    const light = (["harbour", "orchid", "terracotta"] as const).map(
      (preset) => chartPalette(preset, "light")?.background ?? "#ffffff",
    );
    for (const ground of ["#ffffff", ...light])
      expect(contrast(otherColor("light"), ground)).toBeGreaterThanOrEqual(3);
    for (const colors of Object.values(palettes)) expect(colors).not.toContain(otherColor("dark"));
    expect(PALETTE).not.toContain(otherColor("light"));
  });

  test("Legacy keeps its light colours, and in dark only replaces those below 4.5:1", () => {
    expect(legacyPalette("light")).toEqual(PALETTE);
    const dark = legacyPalette("dark");
    PALETTE.forEach((color, slot) => {
      if (contrast(color, surface) >= 4.5) expect(dark[slot]).toBe(color);
      expect(contrast(dark[slot] ?? "", surface)).toBeGreaterThanOrEqual(4.5);
    });
    expect(new Set(dark).size).toBe(12);
  });
});

const components = [...new Bun.Glob("**/*.tsx").scanSync(import.meta.dir)]
  .filter((path) => !path.includes(".test."))
  .map((path) => ({ path, source: readFileSync(join(import.meta.dir, path), "utf8") }));

test("no form control uses a hairline as its border in dark", () => {
  const faint = components.flatMap(({ path, source }) =>
    [...source.matchAll(/<(?:input|textarea|select)\b[^<]*?className="([^"]*)"/g)]
      .map((match) => match[1] ?? "")
      .filter((classes) => /\bborder-line\b/.test(classes) && !/dark:border-field/.test(classes))
      .map((classes) => `${path}: ${classes}`),
  );
  expect(faint).toEqual([]);
});

test("menu items that drop the outline have a dark focus ring", () => {
  for (const name of ["components/ui/dropdown.tsx", "components/report/canvas/ContextMenu.tsx"]) {
    const source = components.find(({ path }) => path === name)?.source;
    expect(source).toContain(
      "dark:focus-visible:shadow-[inset_0_0_0_2px_var(--color-accent-rule)]",
    );
  }
});
