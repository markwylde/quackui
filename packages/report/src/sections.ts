/** Splitting a sectioned tab's partitioned results into sections. Pure; shared by every drawer. */
import {
  type DataBlock,
  MASK,
  type QueryResult,
  type ReportDefinition,
  type ReportTab,
  type ResultValue,
  type RunPart,
  type TabSection,
} from "@quackui/shared";
import { returnedRows } from "./alerts.ts";
import { valueLabel } from "./chart.ts";
import { blockFields } from "./fields.ts";
import { remapFolds } from "./folds.ts";
import { compareValues } from "./pivot.ts";

/** The most sections a tab shows on screen and in a PDF. Data files include every one. */
export const MAX_SECTIONS = 100;

export type PartResults = Partial<Record<RunPart, QueryResult>>;

/** A stable key for a section value. */
export const sectionKey = (value: ResultValue): string => JSON.stringify(value);

/** A section value as its heading shows it. */
export const sectionLabel = (value: ResultValue): string =>
  value === null ? "No value" : valueLabel(value);

/** The section of the tab a block is on. */
export const sectionOf = (
  report: Pick<ReportDefinition, "tabs">,
  block: { tabId: string },
): TabSection | undefined => report.tabs.find((t) => t.id === block.tabId)?.section;

const columnOf = (result: QueryResult, field: string) =>
  result.columns.findIndex((c) => c.id === field);

/** A row's section: masked values are one section, shown as dots. */
const valueAt = (result: QueryResult, row: ResultValue[], at: number): ResultValue =>
  result.columns[at]?.masked ? MASK : (row[at] ?? null);

/** Every section value in the given results of a tab's blocks, in section order, empty last. */
export function sectionValues(
  section: TabSection,
  mains: Iterable<QueryResult | undefined>,
): ResultValue[] {
  const values = new Map<string, ResultValue>();
  for (const main of mains) {
    if (!main) continue;
    const at = columnOf(main, section.field);
    if (at < 0) continue;
    for (const row of main.rows) {
      const value = valueAt(main, row, at);
      values.set(sectionKey(value), value);
    }
  }
  const sign = section.dir === "desc" ? -1 : 1;
  return [...values.values()].sort((a, b) =>
    a === null || b === null ? compareValues(a, b) : sign * compareValues(a, b),
  );
}

/** Whether a block itself shows a field, so its sections keep that column. */
const showsField = (block: DataBlock, field: string) =>
  block.type !== "kpi" && blockFields(block).includes(field);

/** Rows by section value of one result; the partition column goes unless the block shows it. */
function splitResult(
  result: QueryResult,
  field: string,
  keepColumn: boolean,
): (value: ResultValue) => QueryResult {
  const at = columnOf(result, field);
  const groups = new Map<string, ResultValue[][]>();
  /** Each section's rows' indexes in the whole result, to carry "Other" rows over. */
  const origins = new Map<string, number[]>();
  const without = (row: ResultValue[]) => row.filter((_, i) => i !== at);
  if (at >= 0)
    result.rows.forEach((row, r) => {
      const key = sectionKey(valueAt(result, row, at));
      const list = groups.get(key) ?? [];
      list.push(keepColumn ? row : without(row));
      groups.set(key, list);
      const from = origins.get(key) ?? [];
      from.push(r);
      origins.set(key, from);
    });
  const columns = at < 0 || keepColumn ? result.columns : result.columns.filter((_, i) => i !== at);
  const limited = new Set(
    result.limitedPartitions?.map((v) => sectionKey(result.columns[at]?.masked ? MASK : v)),
  );
  return (value) => {
    const rows = groups.get(sectionKey(value)) ?? [];
    const folds = remapFolds(result.folds, origins.get(sectionKey(value)) ?? []);
    return {
      ...result,
      columns,
      rows,
      rowCount: rows.length,
      limitedPartitions: limited.has(sectionKey(value)) ? [value] : [],
      ...(folds ? { folds } : {}),
    };
  };
}

/**
 * Whether the server's row cap may have cut a section of a block's whole result. A partitioned
 * result is in section order (ascending, empty last), so the cap can only have shortened the
 * section of its last row, or left sections out; the sections before it are whole.
 */
export function sectionCut(whole: QueryResult, field: string, value: ResultValue): boolean {
  if (!whole.truncated) return false;
  const at = columnOf(whole, field);
  const last = whole.rows.at(-1);
  if (at < 0 || !last) return true;
  const key = sectionKey(value);
  return (
    key === sectionKey(valueAt(whole, last, at)) ||
    !whole.rows.some((row) => sectionKey(valueAt(whole, row, at)) === key)
  );
}

/** A sectioned block's results for one section value; every part is split the same way. */
export function sectionSplitter(
  block: DataBlock,
  field: string,
  results: PartResults,
): (value: ResultValue) => PartResults {
  const parts = Object.entries(results).flatMap(([part, r]) => {
    if (!r) return [];
    const keep =
      part === "rowTotals"
        ? block.type === "crosstab" && block.rows.includes(field)
        : part === "colTotals"
          ? block.type === "crosstab" && block.columns.includes(field)
          : part === "grand"
            ? false
            : showsField(block, field);
    return [[part, splitResult(r, field, keep)] as const];
  });
  // A chart draws only whole data: a section the cap couldn't have reached isn't cut.
  const whole = block.type === "chart" ? results.main : undefined;
  return (value) =>
    Object.fromEntries(
      parts.map(([part, split]) => {
        const r = split(value);
        return [
          part,
          part === "main" && whole?.truncated
            ? { ...r, truncated: sectionCut(whole, field, value) }
            : r,
        ];
      }),
    );
}

export type TabSections = {
  section: TabSection;
  /** The values to show, in order. */
  values: ResultValue[];
  /** Sections there are, before the cap. */
  total: number;
  /** A result was cut by the server, or not kept, so values may be missing. */
  mayBeMissing: boolean;
  /** One block's results in one section; undefined when the block has no results. */
  results: (blockId: string, value: ResultValue) => PartResults | undefined;
  /** A block's rows across all sections, which set its colour scales' ends. */
  scale: (blockId: string) => QueryResult | undefined;
};

/** A block's main result across all sections, with each section's Max rows applied. */
export function scaleRows(block: DataBlock, main: QueryResult, field: string): QueryResult {
  return { ...main, rows: returnedRows(block, main, field).rows };
}

/**
 * A sectioned tab from its blocks' results. `omitted` says a block's rows exist but were not kept
 * (a run's storage budget). Conditional formatting scales use the unsplit result.
 */
export function tabSections(
  section: TabSection,
  blocks: { block: DataBlock; results?: PartResults; omitted?: boolean }[],
  cap = MAX_SECTIONS,
): TabSections {
  // A KPI's earlier period can hold values its current one lacks (kpi-tiles).
  const all = sectionValues(
    section,
    blocks.flatMap((b) => [
      b.results?.main,
      b.block.type === "kpi" && b.block.comparison?.field === section.field
        ? undefined
        : b.results?.comparison,
    ]),
  );
  const splitters = new Map(
    blocks.flatMap((b) =>
      b.results?.main
        ? [[b.block.id, sectionSplitter(b.block, section.field, b.results)] as const]
        : [],
    ),
  );
  // The same objects each time, so what is drawn from them stays memoised.
  const split = new Map<string, PartResults>();
  const scales = new Map<string, QueryResult | undefined>();
  return {
    section,
    values: all.slice(0, cap),
    total: all.length,
    mayBeMissing: blocks.some(
      (b) => b.omitted || Object.values(b.results ?? {}).some((r) => r?.truncated),
    ),
    results: (blockId, value) => {
      const key = JSON.stringify([blockId, value]);
      const parts = split.get(key) ?? splitters.get(blockId)?.(value);
      if (parts) split.set(key, parts);
      return parts;
    },
    scale: (blockId) => {
      if (!scales.has(blockId)) {
        const b = blocks.find((x) => x.block.id === blockId);
        scales.set(blockId, b?.results?.main && scaleRows(b.block, b.results.main, section.field));
      }
      return scales.get(blockId);
    },
  };
}

/** A tab by id, or the first. */
export const tabOrFirst = (
  report: Pick<ReportDefinition, "tabs">,
  id: string | null | undefined,
): ReportTab => (report.tabs.find((t) => t.id === id) ?? report.tabs[0]) as ReportTab;
