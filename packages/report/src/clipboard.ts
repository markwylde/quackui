/** Copying a block out of one report and pasting it into this one or another (copy-paste). */
import { calculationClosure } from "@quackui/formula";
import {
  type Block,
  BlockSchema,
  CALC_LIMITS,
  type Calculation,
  CalculationSchema,
  chartOptionBytes,
  chartOptionLimits,
  isDataBlock,
  type LayoutMode,
  placeBelow,
  type ReportDefinition,
} from "@quackui/shared";
import { blockLimitProblem, copied } from "./edit.ts";
import { blockFields } from "./fields.ts";
import { clampRect, rectFits, tabBlocks, toFree, toGrid } from "./layout.ts";

export const CLIPBOARD_KIND = "quackui/block";

/** A copied block with what it needs from its report. */
export type BlockEnvelope = {
  kind: typeof CLIPBOARD_KIND;
  version: 1;
  reportId: string;
  tabId: string;
  modelId: string;
  modelName: string;
  layoutMode: LayoutMode;
  block: Block;
  calculations: Calculation[];
};

const str = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;

/** Every field id a block refers to: what it shows, its filters and its sort. */
function blockRefs(block: Block): string[] {
  if (!isDataBlock(block)) return [];
  return [
    ...blockFields(block),
    ...block.filters.map((f) => f.field),
    ...block.sort.map((s) => s.field),
  ];
}

/** The report calculations a block uses, with the ones they use in turn. */
export function blockCalculations(def: ReportDefinition, block: Block): Calculation[] {
  return calculationClosure(blockRefs(block), def.calculations ?? []);
}

/** The envelope for copying one of a report's blocks, or null when there's no such block. */
export function copyEnvelope(
  def: ReportDefinition,
  blockId: string,
  meta: { reportId: string; modelId: string; modelName: string },
): BlockEnvelope | null {
  const block = def.blocks.find((b) => b.id === blockId);
  if (!block) return null;
  return {
    kind: CLIPBOARD_KIND,
    version: 1,
    ...meta,
    tabId: block.tabId,
    layoutMode: def.layout.mode,
    block,
    calculations: blockCalculations(def, block),
  };
}

/** A stored envelope, checked; null for anything else. */
export function parseEnvelope(text: string | null | undefined): BlockEnvelope | null {
  if (!text) return null;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || raw.kind !== CLIPBOARD_KIND || raw.version !== 1)
    return null;
  const { reportId, tabId, modelId, modelName, layoutMode, calculations } = raw;
  if (!str(reportId, 100) || !str(tabId, 100) || !str(modelId, 100) || !str(modelName, 500))
    return null;
  if (layoutMode !== "free" && layoutMode !== "grid") return null;
  if (!Array.isArray(calculations) || calculations.length > CALC_LIMITS.reportCalculations)
    return null;
  const block = BlockSchema.safeParse(raw.block);
  const calcs = calculations.map((c) => CalculationSchema.safeParse(c));
  if (!block.success || calcs.some((c) => !c.success)) return null;
  return {
    kind: CLIPBOARD_KIND,
    version: 1,
    reportId,
    tabId,
    modelId,
    modelName,
    layoutMode,
    block: block.data,
    calculations: calcs.map((c) => c.data as Calculation),
  };
}

/** A rectangle from one layout mode in another, as switching the report's layout would make it. */
export function convertRect(r: Block["layout"], from: LayoutMode, to: LayoutMode): Block["layout"] {
  if (from === to) return r;
  return (to === "grid" ? toGrid([r]) : toFree([r]))[0] as Block["layout"];
}

const fold = (s: string) => s.trim().toLowerCase();

export type PastePlan =
  | { ok: true; block: Block; calculations: Calculation[] }
  | { ok: false; problem: string };

/**
 * What pasting an envelope onto a tab adds: the block under its new id, placed, and the
 * calculations the report lacks. Refuses, with the reason, whatever the report can't take.
 */
export function preparePaste(
  def: ReportDefinition,
  envelope: BlockEnvelope,
  target: { reportId: string; tabId: string; modelId: string; newId: string },
): PastePlan {
  const src = envelope.block;
  if (isDataBlock(src) && envelope.modelId !== target.modelId)
    return { ok: false, problem: `This block needs the ${envelope.modelName} model` };
  if (!def.tabs.some((t) => t.id === target.tabId))
    return { ok: false, problem: "That tab is gone" };
  const limit = blockLimitProblem(def, target.tabId);
  if (limit) return { ok: false, problem: limit };

  // Calculations: the same ones are reused, missing ones added, different ones refused.
  const mine = def.calculations ?? [];
  const add: Calculation[] = [];
  for (const c of envelope.calculations) {
    const same = mine.find((m) => m.id === c.id);
    if (same) {
      if (same.formula !== c.formula || same.role !== c.role)
        return { ok: false, problem: `${c.label} differs in this report` };
      continue;
    }
    if (mine.some((m) => fold(m.label) === fold(c.label)))
      return { ok: false, problem: `${c.label} differs in this report` };
    add.push(c);
  }
  if (mine.length + add.length > CALC_LIMITS.reportCalculations)
    return {
      ok: false,
      problem: `A report holds at most ${CALC_LIMITS.reportCalculations} calculations`,
    };

  // Placement: offset from the original on its own tab, below everything elsewhere.
  const mode = def.layout.mode;
  const size = convertRect(src.layout, envelope.layoutMode, mode);
  const sameTab = envelope.reportId === target.reportId && envelope.tabId === target.tabId;
  const raw = sameTab
    ? mode === "grid"
      ? { ...size, y: size.y + size.h }
      : { ...size, x: size.x + 24, y: size.y + 24 }
    : placeBelow(
        tabBlocks(def, target.tabId).map((b) => b.layout),
        { w: size.w, h: size.h },
        mode,
      );
  // Sideways a block is pulled back onto the page; below the page's end there's no room.
  const rect = clampRect(raw, mode);
  if (!rectFits({ ...rect, y: raw.y }, mode))
    return { ok: false, problem: "There's no room left on this tab" };

  const block = { ...copied(src), id: target.newId, tabId: target.tabId, layout: rect } as Block;

  // Charts share one settings budget per report.
  if (block.type === "chart" && block.chartConfig) {
    let bytes = chartOptionBytes(block.chartConfig);
    for (const b of def.blocks)
      if (b.type === "chart" && b.chartConfig) bytes += chartOptionBytes(b.chartConfig);
    if (bytes > chartOptionLimits.reportBytes)
      return { ok: false, problem: "This report's charts have no room for more chart settings" };
  }
  return { ok: true, block, calculations: add };
}
