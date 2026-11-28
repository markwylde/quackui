import {
  type Block,
  type BlockLayout,
  type BlockType,
  FREE_MAX_H,
  FREE_MAX_Y,
  FREE_MIN,
  GRID_COLUMNS,
  GRID_MAX_H,
  GRID_MAX_Y,
  GRID_MIN,
  GRID_ROW,
  GUTTER,
  type LayoutMode,
  NEW_BLOCK_SIZE,
  PAGE_WIDTH,
  placeBelow,
  type ReportDefinition,
  type ReportProblem,
  SNAP,
} from "@quackui/shared";

/** Width of one grid column, and the distance from one column's start to the next. */
export const GRID_COL = (PAGE_WIDTH - (GRID_COLUMNS - 1) * GUTTER) / GRID_COLUMNS;
export const GRID_PITCH = GRID_COL + GUTTER;

export const snapTo = (v: number, on: boolean, step = SNAP) =>
  on ? Math.round(v / step) * step : Math.round(v);

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Keeps a rectangle on the page and at least the minimum size for the mode. */
export function clampRect(r: BlockLayout, mode: LayoutMode): BlockLayout {
  if (mode === "grid") {
    const w = clamp(Math.round(r.w), GRID_MIN.w, GRID_COLUMNS);
    const h = clamp(Math.round(r.h), GRID_MIN.h, GRID_MAX_H);
    return {
      x: clamp(Math.round(r.x), 0, GRID_COLUMNS - w),
      y: clamp(Math.round(r.y), 0, GRID_MAX_Y),
      w,
      h,
    };
  }
  const w = clamp(Math.round(r.w), FREE_MIN.w, PAGE_WIDTH);
  const h = clamp(Math.round(r.h), FREE_MIN.h, FREE_MAX_H);
  return {
    x: clamp(Math.round(r.x), 0, PAGE_WIDTH - w),
    y: clamp(Math.round(r.y), 0, FREE_MAX_Y),
    w,
    h,
  };
}

/** Whether a rectangle is within the page and limits for its mode. */
export function rectFits(r: BlockLayout, mode: LayoutMode): boolean {
  const c = clampRect(r, mode);
  return c.x === r.x && c.y === r.y && c.w === r.w && c.h === r.h;
}

export const overlaps = (a: BlockLayout, b: BlockLayout) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** A tab's blocks, in stacking order. */
export const tabBlocks = (def: Pick<ReportDefinition, "blocks">, tabId: string): Block[] =>
  def.blocks.filter((b) => b.tabId === tabId);

/** The whole report's blocks: tabs in order, then reading order within each. */
export function orderedBlocks(def: Pick<ReportDefinition, "blocks" | "tabs">): Block[] {
  return def.tabs.flatMap((tab) => {
    const blocks = tabBlocks(def, tab.id);
    return readingOrder(blocks.map((b) => b.layout)).map((i) => blocks[i] as Block);
  });
}

/** Indices in reading order: top to bottom, then left to right. */
export function readingOrder(rects: BlockLayout[]): number[] {
  return rects
    .map((r, i) => ({ r, i }))
    .sort((a, b) => a.r.y - b.r.y || a.r.x - b.r.x || a.i - b.i)
    .map((x) => x.i);
}

/**
 * Removes overlaps (grid mode): in reading order, a block overlapping one already placed moves
 * down below it. `pinned` (an index) is placed first, so the block being moved or resized stays.
 */
export function compact(rects: BlockLayout[], pinned?: number): BlockLayout[] {
  const out = rects.map((r) => ({ ...r }));
  const order = readingOrder(rects).filter((i) => i !== pinned);
  if (pinned !== undefined && out[pinned]) order.unshift(pinned);
  const placed: BlockLayout[] = [];
  for (const i of order) {
    const r = out[i] as BlockLayout;
    for (;;) {
      const hit = placed.filter((p) => overlaps(p, r));
      if (hit.length === 0) break;
      r.y = Math.max(...hit.map((p) => p.y + p.h));
    }
    placed.push(r);
  }
  return out;
}

/** Converts free-form rectangles (pixels) to grid cells, then removes overlaps. */
export function toGrid(rects: BlockLayout[]): BlockLayout[] {
  return compact(
    rects.map((r) => {
      const w = clamp(Math.round((r.w + GUTTER) / GRID_PITCH), GRID_MIN.w, GRID_COLUMNS);
      return {
        x: clamp(Math.round(r.x / GRID_PITCH), 0, GRID_COLUMNS - w),
        y: Math.round(r.y / GRID_ROW),
        w,
        h: Math.max(GRID_MIN.h, Math.round((r.h + GUTTER) / GRID_ROW)),
      };
    }),
  );
}

/** Converts grid cells to free-form pixels. */
export function toFree(rects: BlockLayout[]): BlockLayout[] {
  return rects.map((r) =>
    clampRect(
      {
        x: Math.round(r.x * GRID_PITCH),
        y: r.y * GRID_ROW,
        w: Math.round(r.w * GRID_PITCH - GUTTER),
        h: r.h * GRID_ROW - GUTTER,
      },
      "free",
    ),
  );
}

/** Pixel rectangle of a block on screen, for either mode. */
export function toPixels(r: BlockLayout, mode: LayoutMode): BlockLayout {
  if (mode === "free") return r;
  return {
    x: Math.round(r.x * GRID_PITCH),
    y: r.y * GRID_ROW,
    w: Math.round(r.w * GRID_PITCH - GUTTER),
    h: r.h * GRID_ROW - GUTTER,
  };
}

/** A pixel point on the page in the mode's units. */
export function fromPixels(p: { x: number; y: number }, mode: LayoutMode) {
  return mode === "free" ? p : { x: Math.floor(p.x / GRID_PITCH), y: Math.floor(p.y / GRID_ROW) };
}

/** Where a new block goes: at a drop point (in the mode's units) or below everything. */
export function placeNew(
  rects: BlockLayout[],
  type: BlockType,
  mode: LayoutMode,
  snap: boolean,
  at?: { x: number; y: number },
): BlockLayout {
  const size = NEW_BLOCK_SIZE[mode][type];
  const r = at
    ? mode === "free"
      ? { x: snapTo(at.x, snap), y: snapTo(at.y, snap), ...size }
      : { x: at.x, y: at.y, ...size }
    : placeBelow(rects, size, mode);
  return clampRect(r, mode);
}

export type Guides = { x: number[]; y: number[] };

/**
 * Alignment guides for a moving or resizing rectangle against the others (free mode): any edge or
 * centre within `tol` of another block's edge or centre snaps to it.
 */
export function guides(
  r: BlockLayout,
  others: BlockLayout[],
  tol = 4,
  edges: { x: ("start" | "mid" | "end")[]; y: ("start" | "mid" | "end")[] } = {
    x: ["start", "mid", "end"],
    y: ["start", "mid", "end"],
  },
): { rect: BlockLayout; guides: Guides } {
  const xs = (b: BlockLayout) => ({ start: b.x, mid: b.x + b.w / 2, end: b.x + b.w });
  const ys = (b: BlockLayout) => ({ start: b.y, mid: b.y + b.h / 2, end: b.y + b.h });
  const best = (mine: Record<string, number>, keys: string[], lines: number[]) => {
    let pick: { delta: number; line: number } | null = null;
    for (const k of keys)
      for (const line of lines) {
        const delta = line - (mine[k] as number);
        if (Math.abs(delta) <= tol && (!pick || Math.abs(delta) < Math.abs(pick.delta)))
          pick = { delta, line };
      }
    return pick;
  };
  const vLines = others.flatMap((o) => Object.values(xs(o)));
  const hLines = others.flatMap((o) => Object.values(ys(o)));
  const gx = best(xs(r), edges.x, vLines);
  const gy = best(ys(r), edges.y, hLines);
  const rect = { ...r };
  const moving = edges.x.length === 3;
  if (gx) {
    if (moving) rect.x = Math.round(r.x + gx.delta);
    else if (edges.x.includes("end")) rect.w = Math.round(r.w + gx.delta);
    else {
      rect.x = Math.round(r.x + gx.delta);
      rect.w = Math.round(r.w - gx.delta);
    }
  }
  if (gy) {
    if (moving) rect.y = Math.round(r.y + gy.delta);
    else if (edges.y.includes("end")) rect.h = Math.round(r.h + gy.delta);
    else {
      rect.y = Math.round(r.y + gy.delta);
      rect.h = Math.round(r.h - gy.delta);
    }
  }
  return { rect, guides: { x: gx ? [gx.line] : [], y: gy ? [gy.line] : [] } };
}

/** Converts every block of a definition to another layout mode. */
export function convertLayout(def: ReportDefinition, mode: LayoutMode): ReportDefinition {
  if (def.layout.mode === mode) return def;
  // Each tab is its own page.
  const next = new Map<string, BlockLayout>();
  for (const tab of def.tabs) {
    const blocks = tabBlocks(def, tab.id);
    const rects = blocks.map((b) => b.layout);
    const out = mode === "grid" ? toGrid(rects) : toFree(rects);
    for (const [i, b] of blocks.entries()) next.set(b.id, out[i] as BlockLayout);
  }
  return {
    ...def,
    layout: { ...def.layout, mode },
    blocks: def.blocks.map((b) => ({ ...b, layout: next.get(b.id) ?? b.layout })),
  };
}

/** Problems for blocks outside the page or limits of the report's layout. */
export function layoutProblems(def: ReportDefinition): ReportProblem[] {
  const overlapping: ReportProblem[] =
    def.layout.mode === "grid"
      ? def.blocks
          .filter((b, i) =>
            def.blocks.some((o, j) => j < i && o.tabId === b.tabId && overlaps(o.layout, b.layout)),
          )
          .map((b) => ({
            code: "layout_overlap",
            message: "On the grid, this block must not overlap another",
            blockId: b.id,
          }))
      : [];
  const bounds: ReportProblem[] = def.blocks
    .filter((b: Block) => !rectFits(b.layout, def.layout.mode))
    .map((b) => ({
      code: "layout_bounds",
      message:
        def.layout.mode === "grid"
          ? `This block must fit the ${GRID_COLUMNS}-column grid`
          : `This block must fit the ${PAGE_WIDTH}px page`,
      blockId: b.id,
    }));
  return [...bounds, ...overlapping];
}
