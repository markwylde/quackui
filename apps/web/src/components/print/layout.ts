import { readingOrder, toPixels } from "@quackui/report";
import { type Block, type BlockLayout, type LayoutMode, PAGE_WIDTH } from "@quackui/shared";

/** The print page is the report page: 1120px wide, scaled to the paper's width. */
export const PRINT_WIDTH = PAGE_WIDTH;
/**
 * The height of one printed page at that width (A4 landscape with 10mm margins is 277 by 190mm,
 * so 1120px across leaves about 768px down), with a little room to spare.
 */
export const PRINT_PAGE_HEIGHT = 740;
/** Rows a printed table or crosstab shows (the API's `QUACKUI_EXPORT_PDF_MAX_ROWS` default). */
export const PRINT_MAX_ROWS = 2000;

/** Estimated heights used to decide what fits a block's box (CSS px). */
export const PRINT_ROW_HEIGHT = 25;
export const PRINT_HEADER_HEIGHT = 30;
export const PRINT_TITLE_HEIGHT = 34;
export const PRINT_NOTE_HEIGHT = 22;

/** A block and its box, relative to the top of its band. */
export type PlacedBlock = { block: Block; rect: BlockLayout };

/**
 * A printed report is a run of sections: a band keeps blocks that sat side by side together, and
 * a flowed block runs full width over as many pages as it needs.
 */
export type PrintSection =
  | { kind: "band"; key: string; height: number; items: PlacedBlock[] }
  | { kind: "flow"; key: string; block: Block };

/** The height a table needs to show its rows: title, header rows, rows and notes. */
export function tableHeight(rows: number, headerRows = 1, notes = 0): number {
  return (
    PRINT_TITLE_HEIGHT +
    headerRows * PRINT_HEADER_HEIGHT +
    Math.max(rows, 1) * PRINT_ROW_HEIGHT +
    notes * PRINT_NOTE_HEIGHT +
    8
  );
}

/** Blocks whose content may run past their box: they grow on paper instead of being cut. */
const isFlowable = (b: Block) => isGridBlock(b) || b.type === "text";

/** A generous height for a text block's Markdown in a box of a width (13px Inter). */
export function textHeight(markdown: string, width: number, titled = false): number {
  let height = titled ? PRINT_TITLE_HEIGHT : 0;
  for (const line of markdown.split("\n"))
    height += Math.max(1, Math.ceil((line.length * 7.5) / Math.max(40, width - 48))) * 24;
  return height + 24;
}

const isGridBlock = (b: Block) => b.type === "table" || b.type === "crosstab";

/**
 * Lays blocks out for paper in reading order (top to bottom, then left to right). Blocks whose
 * boxes overlap vertically form a band and stay side by side while the band fits on a page. A
 * table, crosstab or text taller than its box (`overflows`), or in a band taller than a page, is taken
 * out of its band and flows full width after it. A chart taller than a page is shrunk to one.
 */
export function printSections(
  blocks: Block[],
  mode: LayoutMode,
  overflows: (block: Block, rect: BlockLayout) => boolean,
): PrintSection[] {
  const placed = readingOrder(blocks.map((b) => b.layout)).map((i) => {
    const block = blocks[i] as Block;
    return { block, rect: toPixels(block.layout, mode) };
  });
  const bands: PlacedBlock[][] = [];
  let bottom = Number.NEGATIVE_INFINITY;
  for (const p of placed) {
    const band = bands[bands.length - 1];
    if (band && p.rect.y < bottom) {
      band.push(p);
      bottom = Math.max(bottom, p.rect.y + p.rect.h);
    } else {
      bands.push([p]);
      bottom = p.rect.y + p.rect.h;
    }
  }

  const sections: PrintSection[] = [];
  const band = (items: PlacedBlock[]) => {
    const top = Math.min(...items.map((p) => p.rect.y));
    const shifted = items.map((p) => ({
      block: p.block,
      rect: { ...p.rect, y: p.rect.y - top, h: Math.min(p.rect.h, PRINT_PAGE_HEIGHT) },
    }));
    sections.push({
      kind: "band",
      key: shifted.map((p) => p.block.id).join(","),
      height: Math.max(...shifted.map((p) => p.rect.y + p.rect.h)),
      items: shifted,
    });
  };
  for (const items of bands) {
    const top = Math.min(...items.map((p) => p.rect.y));
    const height = Math.max(...items.map((p) => p.rect.y + p.rect.h)) - top;
    const tooTall = height > PRINT_PAGE_HEIGHT;
    const flows = items.filter(
      (p) => isFlowable(p.block) && (tooTall || overflows(p.block, p.rect)),
    );
    const stay = items.filter((p) => !flows.includes(p));
    if (stay.length) {
      const stayTop = Math.min(...stay.map((p) => p.rect.y));
      const stayHeight = Math.max(...stay.map((p) => p.rect.y + p.rect.h)) - stayTop;
      // Side by side only while the band fits on a page; otherwise one block after another.
      if (stayHeight <= PRINT_PAGE_HEIGHT || stay.length === 1) band(stay);
      else for (const p of stay) band([p]);
    }
    for (const p of flows) sections.push({ kind: "flow", key: p.block.id, block: p.block });
  }
  return sections;
}

/** A rough width for a column of text at the print size (12px Inter, 12px side padding). */
export function textWidth(text: string): number {
  return Math.min(240, Math.max(44, Math.ceil(text.length * 7) + 24));
}

/**
 * Splits column groups into segments that each fit the page beside the repeated row headers.
 * `groups` are the widths of the column groups in order; a segment always holds at least one.
 * Returns the group indexes of each segment.
 */
export function columnSegments(groups: number[], fixed: number, available: number): number[][] {
  const segments: number[][] = [];
  let current: number[] = [];
  let used = fixed;
  groups.forEach((width, i) => {
    if (current.length && used + width > available) {
      segments.push(current);
      current = [];
      used = fixed;
    }
    current.push(i);
    used += width;
  });
  if (current.length) segments.push(current);
  return segments;
}
