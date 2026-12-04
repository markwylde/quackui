import { z } from "zod";

/** Free-form page width in pixels. */
export const PAGE_WIDTH = 1120;
/** Gap between grid columns, and between flowed blocks. */
export const GUTTER = 16;
export const GRID_COLUMNS = 12;
/** Height of one grid row in pixels. */
export const GRID_ROW = 40;
/** Free-form snap step. */
export const SNAP = 8;
export const FREE_MIN = { w: 64, h: 64 } as const;
export const GRID_MIN = { w: 1, h: 2 } as const;
export const FREE_MAX_Y = 20_000;
export const FREE_MAX_H = 4_000;
export const GRID_MAX_Y = 500;
export const GRID_MAX_H = 100;

export const LAYOUT_MODES = ["free", "grid"] as const;
export type LayoutMode = (typeof LAYOUT_MODES)[number];

export const ReportLayoutSchema = z.object({
  mode: z.enum(LAYOUT_MODES).default("free"),
  snap: z.boolean().default(true),
});
export type ReportLayout = z.infer<typeof ReportLayoutSchema>;

/** A block's rectangle: pixels in free mode, columns and 40px rows in grid mode. */
export const BlockLayoutSchema = z.object({
  x: z.number().int().min(0),
  y: z.number().int().min(0),
  w: z.number().int().min(1),
  h: z.number().int().min(1),
});
export type BlockLayout = z.infer<typeof BlockLayoutSchema>;

export const LEGACY_WIDTHS = { full: PAGE_WIDTH, half: 552, third: 362 } as const;

/** Default sizes of new blocks, per mode. */
export const NEW_BLOCK_SIZE = {
  free: {
    table: { w: 480, h: 240 },
    chart: { w: 520, h: 320 },
    crosstab: { w: 560, h: 280 },
    kpi: { w: 280, h: 160 },
    text: { w: 480, h: 160 },
    image: { w: 320, h: 200 },
  },
  grid: {
    table: { w: 5, h: 6 },
    chart: { w: 6, h: 8 },
    crosstab: { w: 6, h: 7 },
    kpi: { w: 3, h: 4 },
    text: { w: 5, h: 4 },
    image: { w: 4, h: 5 },
  },
} as const;

/** The lowest edge of a set of rectangles (0 when empty). */
export const bottomOf = (rects: BlockLayout[]) => rects.reduce((m, r) => Math.max(m, r.y + r.h), 0);

/** Where a new block goes when no drop point is given: below everything, at the left. */
export function placeBelow(
  rects: BlockLayout[],
  size: { w: number; h: number },
  mode: LayoutMode,
): BlockLayout {
  const b = bottomOf(rects);
  return { x: 0, y: rects.length ? b + (mode === "free" ? GUTTER : 0) : 0, ...size };
}

/** The tab a report saved before tabs existed is read as. */
export const DEFAULT_TAB = { id: "tab1", name: "Page 1" } as const;

type RawBlock = Record<string, unknown>;

const hasFields = (b: RawBlock) =>
  ["columns", "rows", "measures"].some((k) => Array.isArray(b[k]) && (b[k] as unknown[]).length) ||
  (typeof b.category === "string" && b.category.length > 0);

/** Lays out legacy blocks left to right in order, wrapping rows, using their old widths. */
export function flowLayout(blocks: RawBlock[]): BlockLayout[] {
  const out: BlockLayout[] = [];
  let x = 0;
  let y = 0;
  let rowH = 0;
  for (const b of blocks) {
    const w = LEGACY_WIDTHS[(b.width as keyof typeof LEGACY_WIDTHS) ?? "full"] ?? PAGE_WIDTH;
    const h = hasFields(b) ? 360 : 120;
    if (x > 0 && x + w > PAGE_WIDTH) {
      x = 0;
      y += rowH + GUTTER;
      rowH = 0;
    }
    out.push({ x, y, w, h });
    x += w + GUTTER;
    rowH = Math.max(rowH, h);
  }
  return out;
}

/** Adds one tab to a definition saved before tabs, and puts blocks naming no tab on the first. */
function normalizeTabs(def: Record<string, unknown>): Record<string, unknown> {
  const tabs = def.tabs === undefined ? [{ ...DEFAULT_TAB }] : def.tabs;
  const blocks = def.blocks as RawBlock[];
  const first = Array.isArray(tabs) ? (tabs[0] as RawBlock | undefined)?.id : undefined;
  if (def.tabs !== undefined && blocks.every((b) => b.tabId !== undefined)) return def;
  return {
    ...def,
    tabs,
    blocks: blocks.map((b) =>
      b.tabId === undefined || def.tabs === undefined ? { ...b, tabId: first } : b,
    ),
  };
}

/**
 * Gives every block a layout and a tab. A legacy definition (no block has a layout) is flowed
 * using `width`; otherwise blocks keep their layout and any missing one is placed below the rest
 * of its tab. A definition without tabs gets one. Idempotent.
 */
export function normalizeDefinition(input: unknown): unknown {
  if (!input || typeof input !== "object") return input;
  const raw = input as Record<string, unknown>;
  if (!Array.isArray(raw.blocks)) return input;
  if (!(raw.blocks as unknown[]).every((b) => b && typeof b === "object")) return input;
  const def = normalizeTabs(raw);
  const blocks = def.blocks as RawBlock[];
  const missing = blocks.filter((b) => b.layout === undefined);
  if (missing.length === 0 && def.layout !== undefined) return def;
  const layout = def.layout ?? { mode: "free", snap: true };
  if (missing.length === 0) return { ...def, layout };
  const mode: LayoutMode = (layout as { mode?: string }).mode === "grid" ? "grid" : "free";
  let next: RawBlock[];
  if (raw.tabs === undefined && missing.length === blocks.length && mode === "free") {
    const flowed = flowLayout(blocks);
    next = blocks.map(({ width: _w, ...b }, i) => ({ ...b, layout: flowed[i] }));
  } else {
    const placed = new Map<unknown, BlockLayout[]>();
    const onTab = (b: RawBlock) => {
      const list = placed.get(b.tabId) ?? [];
      placed.set(b.tabId, list);
      return list;
    };
    for (const b of blocks) if (b.layout !== undefined) onTab(b).push(b.layout as BlockLayout);
    next = blocks.map(({ width: _w, ...b }) => {
      if (b.layout !== undefined) return b;
      const type = (b.type as keyof (typeof NEW_BLOCK_SIZE)["free"]) ?? "table";
      const size = NEW_BLOCK_SIZE[mode][type] ?? NEW_BLOCK_SIZE[mode].table;
      const list = onTab(b);
      const rect = placeBelow(list, size, mode);
      list.push(rect);
      return { ...b, layout: rect };
    });
  }
  return { ...def, layout, blocks: next };
}
