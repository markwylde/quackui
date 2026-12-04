import {
  type DataBlock,
  type FilterValue,
  isDataBlock,
  type ReportDefinition,
} from "@quackui/shared";

/** One selected value: a field and what it equals. */
export type SelectionTerm = { field: string; value: FilterValue };

/** The viewer's selections by sending block id (cross-filter D2). Never saved. */
export type Selections = Record<string, SelectionTerm[]>;

/** One active selection, as the Filtered by bar lists it. */
export type ActiveSelection = { block: DataBlock; terms: SelectionTerm[] };

const sameTerms = (a: SelectionTerm[], b: SelectionTerm[]) =>
  a.length === b.length && a.every((t, i) => t.field === b[i]?.field && t.value === b[i]?.value);

/** Selects `terms` in a block, or clears its selection when they are the ones already selected. */
export function toggleSelection(
  selections: Selections,
  blockId: string,
  terms: SelectionTerm[],
): Selections {
  const { [blockId]: current, ...rest } = selections;
  if (!terms.length || (current && sameTerms(current, terms))) return rest;
  return { ...rest, [blockId]: terms };
}

/** Whether `field` = `value` is part of a block's selection. */
export const isSelected = (
  selections: Selections,
  blockId: string,
  field: string,
  value: unknown,
): boolean => !!selections[blockId]?.some((t) => t.field === field && t.value === value);

/** The selections that apply: their block still exists and still sends, in report order. */
export function activeSelections(
  report: Pick<ReportDefinition, "blocks">,
  selections: Selections,
  tabId?: string,
): ActiveSelection[] {
  const out: ActiveSelection[] = [];
  for (const block of report.blocks) {
    const terms = selections[block.id];
    if (!terms?.length || !isDataBlock(block) || !block.crossFilter) continue;
    if (tabId !== undefined && block.tabId !== tabId) continue;
    out.push({ block, terms });
  }
  return out;
}

/**
 * The report as the viewer queries it (cross-filter D3): every receiving data block carries the
 * selections of the other sending blocks on its tab as `eq` block filters. Blocks that change
 * nothing, and the report itself when nothing applies, are returned as the same objects.
 */
export function applySelections(
  report: ReportDefinition,
  selections: Selections,
): ReportDefinition {
  const active = activeSelections(report, selections);
  if (!active.length) return report;
  let changed = false;
  const blocks = report.blocks.map((block) => {
    if (!isDataBlock(block) || block.ignoreCrossFilters) return block;
    const terms = active
      .filter((a) => a.block.id !== block.id && a.block.tabId === block.tabId)
      .flatMap((a) => a.terms);
    if (!terms.length) return block;
    changed = true;
    return {
      ...block,
      filters: [
        ...block.filters,
        ...terms.map((t) => ({ field: t.field, op: "eq" as const, values: [t.value] })),
      ],
    };
  });
  return changed ? { ...report, blocks } : report;
}
