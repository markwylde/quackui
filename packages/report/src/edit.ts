/** Pure edits of a report definition: fields in blocks, drops, blocks on the page. */
import {
  type Block,
  type BlockLayout,
  type BlockType,
  CALC_LIMITS,
  type Calculation,
  type ChartType,
  type DataBlock,
  type DataBlockType,
  DEFAULT_TABLE_LIMIT,
  type DrillThrough,
  defaultChartConfig,
  type Filter,
  isDataBlock,
  type LayoutMode,
  MAX_BLOCK_FIELDS,
  MAX_DRILL_THROUGH_COLUMNS,
  MAX_REPORT_BLOCKS,
  MAX_REPORT_TABS,
  MAX_TAB_BLOCKS,
  MAX_TAB_NAME,
  type ModelDefinition,
  parseMeasureRef,
  type ReportDefinition,
  type ReportFilter,
  type ReportTab,
  type TableColumn,
  type TabSection,
  type ValueFormat,
} from "@quackui/shared";
import { withMeasureFormats } from "./conditional.ts";
import {
  blockFields,
  type FieldIndex,
  type MeasureKinds,
  reportFieldIndex,
  tableFields,
  ZONE_LABEL,
  ZONE_ROLE,
  type Zone,
} from "./fields.ts";
import { clampRect, compact, convertLayout, rectFits, tabBlocks } from "./layout.ts";
import { calculationProblems, fieldUses } from "./validate.ts";

export type FieldRef = { kind: "dimension" | "measure" | "hierarchy"; id: string };
export type ResolvedField = {
  id: string;
  role: "dimension" | "measure";
  /** For a dimension: the ref it becomes where only measures go (Sum, or Count distinct). */
  asMeasure?: string;
};

export const BLOCK_LIMIT_MESSAGE = `A report holds at most ${MAX_REPORT_BLOCKS} blocks`;
export const TAB_BLOCK_LIMIT_MESSAGE = `A tab holds at most ${MAX_TAB_BLOCKS} blocks`;
export const TAB_LIMIT_MESSAGE = `A report holds at most ${MAX_REPORT_TABS} tabs`;

/** Why a block can't be added to a tab, or null when there is room. */
export function blockLimitProblem(def: ReportDefinition, tabId: string): string | null {
  if (def.blocks.length >= MAX_REPORT_BLOCKS) return BLOCK_LIMIT_MESSAGE;
  return tabBlocks(def, tabId).length >= MAX_TAB_BLOCKS ? TAB_BLOCK_LIMIT_MESSAGE : null;
}

const foldName = (s: string) => s.trim().toLowerCase();

/** Why a tab can't have a name, or null. Names are unique in the report ignoring case. */
export function tabNameProblem(
  def: Pick<ReportDefinition, "tabs">,
  name: string,
  exceptId?: string,
): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "A tab needs a name";
  if (trimmed.length > MAX_TAB_NAME) return `A tab name holds at most ${MAX_TAB_NAME} characters`;
  return def.tabs.some((t) => t.id !== exceptId && foldName(t.name) === foldName(trimmed))
    ? `Another tab is already called "${trimmed}"`
    : null;
}

/** "Page 2", or a copy's "Sales (copy)", that no tab has yet. */
export function freeTabName(def: Pick<ReportDefinition, "tabs">, copyOf?: string): string {
  for (let i = copyOf === undefined ? def.tabs.length + 1 : 1; ; i++) {
    const suffix = i === 1 ? " (copy)" : ` (copy ${i})`;
    const name =
      copyOf === undefined
        ? `Page ${i}`
        : `${copyOf.slice(0, MAX_TAB_NAME - suffix.length)}${suffix}`;
    if (!tabNameProblem(def, name)) return name;
  }
}

/** Why a tab can't be duplicated, or null. */
export function duplicateTabProblem(def: ReportDefinition, tabId: string): string | null {
  if (def.tabs.length >= MAX_REPORT_TABS) return TAB_LIMIT_MESSAGE;
  return def.blocks.length + tabBlocks(def, tabId).length > MAX_REPORT_BLOCKS
    ? BLOCK_LIMIT_MESSAGE
    : null;
}

/** A dragged or picked field as a model item id; hierarchies become their top level. */
export function resolveField(
  ref: FieldRef,
  model: ModelDefinition,
  /** The report's own calculations, besides the model's. */
  calculations: readonly Calculation[] = [],
): ResolvedField | null {
  const calc = [...(model.calculations ?? []), ...calculations].find((c) => c.id === ref.id);
  if (calc) {
    if (calc.role === "measure") return { id: calc.id, role: "measure" };
    const kind = reportFieldIndex(model, { calculations: [...calculations] }).get(calc.id)?.kind;
    return {
      id: calc.id,
      role: "dimension",
      asMeasure: `${calc.id}~${kind === "number" ? "sum" : "count_distinct"}`,
    };
  }
  if (ref.kind === "hierarchy") {
    const top = model.hierarchies.find((h) => h.id === ref.id)?.levels[0];
    return top ? { id: top, role: "dimension" } : null;
  }
  if (ref.kind === "measure") {
    const byId = new Map(model.measures.map((m) => [m.id, m]));
    const dims = new Map(model.dimensions.map((d) => [d.id, d]));
    return parseMeasureRef(ref.id, byId, dims) ? { id: ref.id, role: "measure" } : null;
  }
  const d = model.dimensions.find((x) => x.id === ref.id);
  if (!d) return null;
  const asMeasure = `${d.id}~${d.kind === "number" ? "sum" : "count_distinct"}`;
  return { id: d.id, role: "dimension", asMeasure };
}

export function nextId(prefix: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  for (let i = 1; ; i++) if (!used.has(`${prefix}${i}`)) return `${prefix}${i}`;
}

export function newBlock<T extends BlockType>(
  type: T,
  id: string,
  layout: BlockLayout,
  tabId: string,
): Extract<Block, { type: T }>;
export function newBlock(type: BlockType, id: string, layout: BlockLayout, tabId: string): Block {
  const content = { id, tabId, layout };
  const base = { ...content, filters: [], sort: [] };
  switch (type) {
    case "table":
      return { ...base, type, columns: [], limit: DEFAULT_TABLE_LIMIT };
    case "chart":
      return { ...base, type, chart: "column", category: null, series: null, measures: [] };
    case "crosstab":
      return {
        ...base,
        type,
        rows: [],
        columns: [],
        measures: [],
        totals: { rows: true, columns: true, grand: true },
      };
    case "kpi":
      return { ...base, type, measure: null };
    case "text":
      return { ...content, type, markdown: "" };
    case "image":
      return { ...content, type, imageId: null, alt: "", decorative: false, fit: "contain" };
  }
}

/** The zones a block type has, in field-bar order. */
export const BLOCK_ZONES: Record<DataBlockType, Zone[]> = {
  table: ["columns"],
  chart: ["category", "series", "measures"],
  crosstab: ["rows", "crossColumns", "measures"],
  kpi: ["value"],
};

/** The ids in a zone. */
export function zoneIds(block: DataBlock, zone: Zone): string[] {
  switch (zone) {
    case "columns":
      return block.type === "table" ? tableFields(block) : [];
    case "category":
      return block.type === "chart" && block.category ? [block.category] : [];
    case "series":
      return block.type === "chart" && block.series ? [block.series] : [];
    case "measures":
      return block.type === "chart" || block.type === "crosstab" ? block.measures : [];
    case "rows":
      return block.type === "crosstab" ? block.rows : [];
    case "crossColumns":
      return block.type === "crosstab" ? block.columns : [];
    case "value":
      return block.type === "kpi" && block.measure ? [block.measure] : [];
  }
}

function otherZoneIds(block: DataBlock, zone: Zone): string[] {
  return BLOCK_ZONES[block.type].filter((z) => z !== zone).flatMap((z) => zoneIds(block, z));
}

/**
 * The block with a field's value format set, or cleared with undefined: a table column's format,
 * else the block's field formats. Returns the block itself when it doesn't show the field.
 */
export function setFieldFormat(
  block: DataBlock,
  field: string,
  format: ValueFormat | undefined,
): DataBlock {
  if (!blockFields(block).includes(field)) return block;
  if (block.type === "table") return setColumn(block, field, { format });
  if (block.type === "kpi") {
    if (field !== block.measure) return block;
    const { format: _old, ...rest } = block;
    return format ? { ...rest, format } : rest;
  }
  const { [field]: _old, ...rest } = block.fieldFormats ?? {};
  const next = format ? { ...rest, [field]: format } : rest;
  const { fieldFormats: _all, ...without } = block;
  return Object.keys(next).length ? { ...without, fieldFormats: next } : without;
}

/** The block without value formats of fields it no longer shows. */
export function pruneFieldFormats(block: DataBlock): DataBlock {
  if (block.type === "table" || block.type === "kpi" || !block.fieldFormats) return block;
  const shown = new Set(blockFields(block));
  const kept = Object.entries(block.fieldFormats).filter(([id]) => shown.has(id));
  if (kept.length === Object.keys(block.fieldFormats).length) return block;
  const { fieldFormats: _all, ...rest } = block;
  return kept.length ? { ...rest, fieldFormats: Object.fromEntries(kept) } : rest;
}

function withZone(block: DataBlock, zone: Zone, ids: string[]): DataBlock {
  return pruneFieldFormats(zoneSet(block, zone, ids));
}

function zoneSet(block: DataBlock, zone: Zone, ids: string[]): DataBlock {
  const kept = new Set([...otherZoneIds(block, zone), ...ids]);
  // Sorts on fields that left the block go with them.
  const sort = block.sort.filter((s) => kept.has(s.field));
  switch (zone) {
    case "columns": {
      if (block.type !== "table") return block;
      // Columns keep their settings as they move; new ones start with none.
      const byField = new Map(block.columns.map((c) => [c.field, c]));
      return { ...block, sort, columns: ids.map((field) => byField.get(field) ?? { field }) };
    }
    case "category":
      return block.type === "chart" ? { ...block, sort, category: ids[0] ?? null } : block;
    case "series":
      return block.type === "chart" ? { ...block, sort, series: ids[0] ?? null } : block;
    case "measures":
      if (block.type === "chart") return { ...block, sort, measures: ids };
      // A measure's formatting goes with it.
      return block.type === "crosstab"
        ? withMeasureFormats({ ...block, sort, measures: ids }, block.measureFormats)
        : block;
    case "rows":
      return block.type === "crosstab" ? { ...block, sort, rows: ids } : block;
    case "crossColumns":
      return block.type === "crosstab" ? { ...block, sort, columns: ids } : block;
    case "value": {
      if (block.type !== "kpi") return block;
      const measure = ids[0] ?? null;
      if (measure === block.measure) return block;
      // A format and rules were written for the old measure's values.
      const { format: _format, conditional: _rules, ...rest } = block;
      return { ...rest, sort: [], measure };
    }
  }
}

export const ZONE_CAP: Partial<Record<Zone, number>> = { category: 1, series: 1, value: 1 };

/** Why a field can't go in a zone, or null when it can. */
export function refuseDrop(
  block: DataBlock,
  zone: Zone,
  field: ResolvedField,
  label: string,
): string | null {
  const role = ZONE_ROLE[zone];
  const zoneName = ZONE_LABEL[zone];
  if (role !== "any" && field.role !== role)
    return `${zoneName} ${zone === "value" ? "takes" : "take"} ${role === "dimension" ? "dimensions" : "measures"}; ${label} is a ${field.role}`;
  if (zoneIds(block, zone).includes(field.id)) return `${label} is already there`;
  if (otherZoneIds(block, zone).includes(field.id)) return `${label} is already in this block`;
  const replaces = ZONE_CAP[zone] === 1 && zoneIds(block, zone).length > 0;
  if (!replaces && blockFields(block).length >= MAX_BLOCK_FIELDS)
    return `A block shows at most ${MAX_BLOCK_FIELDS} fields`;
  if (block.type === "chart" && zone === "measures") {
    if (block.chart === "pie" && block.measures.length >= 1) return "A pie shows one measure";
    if (block.series && block.measures.length >= 1)
      return "A chart with a series shows one measure";
  }
  if (block.type === "chart" && zone === "series") {
    if (block.chart === "pie") return "A pie can't have a series";
    if (block.measures.length > 1)
      return "A chart with a series shows one measure; remove the others first";
  }
  return null;
}

/** Adds a field to a zone at an index (end by default), replacing it in single-field zones. */
export function addToZone(block: DataBlock, zone: Zone, id: string, index?: number): DataBlock {
  const current = zoneIds(block, zone);
  let ids: string[];
  if (ZONE_CAP[zone] === 1) ids = [id];
  else {
    const at = index === undefined ? current.length : Math.max(0, Math.min(index, current.length));
    ids = [...current.slice(0, at), id, ...current.slice(at)];
  }
  const out = withZone(block, zone, ids);
  if (out.type === "chart" && zone === "series") return { ...out, limit: undefined };
  return out;
}

/** Inserts a field into a table's columns at a position. */
export function insertColumn(block: DataBlock, id: string, index: number): DataBlock {
  return block.type === "table" ? addToZone(block, "columns", id, index) : block;
}

/** Removes a field; a measure's block filters go with it (they need it shown). */
export function removeFromZone(
  block: DataBlock,
  zone: Zone,
  id: string,
  isMeasure: boolean,
): DataBlock {
  const kept = withZone(
    block,
    zone,
    zoneIds(block, zone).filter((x) => x !== id),
  );
  return isMeasure
    ? { ...kept, filters: kept.filters.filter((f: Filter) => f.field !== id) }
    : kept;
}

/** Removes a field from whichever zone holds it. */
export function removeField(block: DataBlock, id: string, isMeasure: boolean): DataBlock {
  const zone = BLOCK_ZONES[block.type].find((z) => zoneIds(block, z).includes(id));
  return zone ? removeFromZone(block, zone, id, isMeasure) : block;
}

export function moveInZone(block: DataBlock, zone: Zone, id: string, delta: -1 | 1): DataBlock {
  const ids = [...zoneIds(block, zone)];
  const i = ids.indexOf(id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= ids.length) return block;
  [ids[i], ids[j]] = [ids[j] as string, ids[i] as string];
  return withZone(block, zone, ids);
}

/** Moves a field already in a zone to an insertion index (as counted before the move). */
export function moveToIndex(block: DataBlock, zone: Zone, id: string, index: number): DataBlock {
  const ids = zoneIds(block, zone);
  const from = ids.indexOf(id);
  if (from < 0) return block;
  const to = index > from ? index - 1 : index;
  if (to === from) return block;
  const rest = ids.filter((x) => x !== id);
  return withZone(block, zone, [...rest.slice(0, to), id, ...rest.slice(to)]);
}

/**
 * A measure aggregated another way: `from` becomes `to` in place, and its sorts and filters
 * follow. Returns the block itself when `to` is already in it or `from` isn't.
 */
export function setAggregation(
  block: DataBlock,
  from: string,
  to: string,
  /** False when a dimension gains or loses its aggregation: its filters keep their meaning. */
  moveFilters = true,
): DataBlock {
  if (from === to || !blockFields(block).includes(from) || blockFields(block).includes(to))
    return block;
  const swap = (id: string) => (id === from ? to : id);
  // Rename sorts first: setting a zone prunes sorts on fields it no longer holds.
  let out: DataBlock = {
    ...block,
    sort: block.sort.map((s) => (s.field === from ? { ...s, field: to } : s)),
    filters: moveFilters
      ? block.filters.map((f: Filter) => (f.field === from ? { ...f, field: to } : f))
      : block.filters,
  };
  if (out.type === "kpi")
    // The measure keeps its format and rules; a target or comparison field follows too.
    return {
      ...out,
      measure: out.measure && swap(out.measure),
      ...(out.target?.kind === "measure"
        ? { target: { ...out.target, field: swap(out.target.field) } }
        : {}),
      ...(out.comparison
        ? { comparison: { ...out.comparison, field: swap(out.comparison.field) } }
        : {}),
    };
  if (out.type === "table")
    // The column keeps its header text, width, format, alignment and formatting.
    return {
      ...out,
      columns: out.columns.map((c) => (c.field === from ? { ...c, field: to } : c)),
    };
  // A value format follows its field, as it follows a table column.
  if (out.fieldFormats)
    out = {
      ...out,
      fieldFormats: Object.fromEntries(
        Object.entries(out.fieldFormats).map(([id, f]) => [swap(id), f]),
      ),
    };
  // Formatting follows its measure, as it follows a table column.
  if (out.type === "crosstab" && out.measureFormats)
    out = {
      ...out,
      measureFormats: Object.fromEntries(
        Object.entries(out.measureFormats).map(([id, f]) => [swap(id), f]),
      ),
    };
  for (const zone of BLOCK_ZONES[block.type]) {
    const ids = zoneIds(out, zone);
    if (ids.includes(from)) out = { ...withZone(out, zone, ids.map(swap)), sort: out.sort };
  }
  return out;
}

export function setChartType(block: DataBlock, chart: ChartType): DataBlock {
  if (block.type !== "chart") return block;
  if (chart !== "pie") return { ...block, chart };
  const measures = block.measures.slice(0, 1);
  const kept = new Set([block.category, ...measures].filter(Boolean));
  return {
    ...block,
    chart,
    series: null,
    measures,
    sort: block.sort.filter((s) => kept.has(s.field)),
    filters: block.filters.filter((f) => !block.measures.slice(1).includes(f.field)),
  };
}

export type ColumnPatch = Partial<Omit<TableColumn, "field">>;

/**
 * A table column with some settings changed; `undefined` in the patch clears a setting and empty
 * header text means the field's label. Returns the block itself when nothing changes.
 */
/** A block with its drill-through set, or turned off when `drillThrough` is undefined. */
export function setDrillThrough(
  block: DataBlock,
  drillThrough: DrillThrough | undefined,
): DataBlock {
  const { drillThrough: _old, ...rest } = block;
  return drillThrough ? ({ ...rest, drillThrough } as DataBlock) : (rest as DataBlock);
}

/**
 * Show rows columns to start from: the block's dimensions, then its measures that have a value
 * per row, so a reader sees the rows in the block's own terms.
 */
export function defaultThroughColumns(block: DataBlock, fields: FieldIndex): string[] {
  const ids = blockFields(block);
  const info = (id: string) => fields.get(id);
  const dims = ids.filter((id) => info(id)?.role === "dimension");
  const measures = ids.filter((id) => {
    const f = info(id);
    return f?.role === "measure" && !f.calculation && !id.includes("~") && f.base.column !== null;
  });
  return [...new Set([...dims, ...measures])].slice(0, MAX_DRILL_THROUGH_COLUMNS);
}

export function setColumn(block: DataBlock, field: string, patch: ColumnPatch): DataBlock {
  if (block.type !== "table") return block;
  const i = block.columns.findIndex((c) => c.field === field);
  const col = block.columns[i];
  if (!col) return block;
  const next: TableColumn = { field };
  const merged = { ...col, ...patch };
  if (merged.label?.trim()) next.label = merged.label.trim();
  if (merged.width !== undefined) next.width = merged.width;
  if (merged.format !== undefined) next.format = merged.format;
  if (merged.align !== undefined) next.align = merged.align;
  if (merged.conditional !== undefined) next.conditional = merged.conditional;
  if (JSON.stringify(next) === JSON.stringify(col)) return block;
  return { ...block, columns: block.columns.map((c, j) => (j === i ? next : c)) };
}

/** Where a field is dropped on a block: a field-bar zone (with insertion index), or its data. */
export type DropTarget =
  | { kind: "zone"; zone: Zone; index?: number }
  /** `isMeasure` says whether the replaced field is a measure: its block filters go with it. */
  | { kind: "replace"; zone: Zone; field: string; isMeasure: boolean }
  | { kind: "data" };

export type DropResult =
  | { ok: true; block: DataBlock; zone: Zone; replaced: string | null }
  | { ok: false; message: string };

/** The outcome of dropping a field on a block (D3 / D10.6). */
export function dropOn(
  block: DataBlock,
  target: DropTarget,
  dropped: ResolvedField,
  label: (id: string) => string,
): DropResult {
  const field = dropped;
  const into = (zone: Zone, index?: number): DropResult => {
    // A dimension dropped where only measures go is aggregated.
    const field =
      ZONE_ROLE[zone] === "measure" && dropped.role === "dimension" && dropped.asMeasure
        ? { id: dropped.asMeasure, role: "measure" as const }
        : dropped;
    const why = refuseDrop(block, zone, field, label(field.id));
    if (why) return { ok: false, message: why };
    const before = ZONE_CAP[zone] === 1 ? (zoneIds(block, zone)[0] ?? null) : null;
    return { ok: true, block: addToZone(block, zone, field.id, index), zone, replaced: before };
  };
  if (target.kind === "zone") return into(target.zone, target.index);
  if (target.kind === "replace") return replaceIn(block, target, dropped, label);
  switch (block.type) {
    case "table":
      return into("columns");
    case "crosstab":
      return into(field.role === "measure" ? "measures" : "rows");
    case "kpi":
      return into("value");
    case "chart": {
      if (field.role === "measure") return into("measures");
      if (!block.category) return into("category");
      if (block.category === field.id)
        return { ok: false, message: `${label(field.id)} is already in this block` };
      if (!block.series) return into("series");
      return {
        ok: false,
        message: "This chart already has an axis and a legend; drop on one to replace it",
      };
    }
  }
}

/**
 * Drops a field in place of another in a zone. A table column keeps its width and alignment; its
 * header text, format and conditional formatting belonged to the old field and go.
 */
function replaceIn(
  block: DataBlock,
  { zone, field: old, isMeasure }: { zone: Zone; field: string; isMeasure: boolean },
  dropped: ResolvedField,
  label: (id: string) => string,
): DropResult {
  const ids = zoneIds(block, zone);
  const at = ids.indexOf(old);
  if (at < 0) return dropOn(block, { kind: "zone", zone }, dropped, label);
  const field =
    ZONE_ROLE[zone] === "measure" && dropped.role === "dimension" && dropped.asMeasure
      ? { id: dropped.asMeasure, role: "measure" as const }
      : dropped;
  if (field.id === old) return { ok: false, message: `${label(old)} is already there` };
  const without = removeFromZone(block, zone, old, isMeasure);
  const why = refuseDrop(without, zone, field, label(field.id));
  if (why) return { ok: false, message: why };
  let out = addToZone(without, zone, field.id, at);
  if (out.type === "table" && block.type === "table") {
    const prev = block.columns[at];
    out = {
      ...out,
      columns: out.columns.map((c) =>
        c.field === field.id
          ? {
              field: c.field,
              ...(prev?.width !== undefined ? { width: prev.width } : {}),
              ...(prev?.align !== undefined ? { align: prev.align } : {}),
            }
          : c,
      ),
    };
  }
  return { ok: true, block: out, zone, replaced: old };
}

export type Action =
  | { type: "reset"; definition: ReportDefinition }
  | { type: "filters"; filters: ReportFilter[] }
  | { type: "block"; id: string; block: Block }
  | { type: "place"; block: Block }
  | { type: "remove"; id: string }
  | { type: "duplicate"; id: string; newId: string; layout: BlockLayout; tabId?: string }
  /** A copied block, placed, with the report calculations it brings (see `preparePaste`). */
  | { type: "paste"; block: Block; calculations: Calculation[] }
  /** Moves a block to another tab. */
  | { type: "moveBlock"; id: string; tabId: string; layout: BlockLayout }
  | { type: "addTab"; tab: ReportTab; index?: number }
  | { type: "renameTab"; tabId: string; name: string }
  | { type: "moveTab"; tabId: string; index: number }
  /** A copy of a tab with its blocks, after the original. */
  | { type: "duplicateTab"; tabId: string; newId: string }
  | { type: "removeTab"; tabId: string }
  | { type: "section"; tabId: string; section: TabSection | undefined }
  | { type: "front"; id: string }
  | { type: "back"; id: string }
  | { type: "layout"; id: string; rect: BlockLayout }
  | { type: "reportLayout"; mode?: LayoutMode; snap?: boolean }
  /** The report's time zone for period filters; undefined means UTC. */
  | { type: "timeZone"; timeZone: string | undefined }
  /** The report's own calculations, as checked by `calculationEdit`. */
  | { type: "calculations"; calculations: Calculation[] };

/** Rects for a definition after one block moved or resized: its tab is compacted in grid mode. */
function relayout(def: ReportDefinition, id: string, rect: BlockLayout): ReportDefinition {
  const mode = def.layout.mode;
  const blocks = def.blocks.map((b) => (b.id === id ? { ...b, layout: clampRect(rect, mode) } : b));
  if (mode !== "grid") return { ...def, blocks };
  const tabId = blocks.find((b) => b.id === id)?.tabId;
  const mine = blocks.filter((b) => b.tabId === tabId);
  const rects = compact(
    mine.map((b) => b.layout),
    mine.findIndex((b) => b.id === id),
  );
  // Pushing a block below the bottom of the grid is refused rather than saved out of bounds.
  if (!rects.every((r) => rectFits(r, "grid"))) return def;
  const byId = new Map(mine.map((b, i) => [b.id, rects[i] as BlockLayout]));
  return { ...def, blocks: blocks.map((b) => ({ ...b, layout: byId.get(b.id) ?? b.layout })) };
}

/** A copied chart keeps drawing as its original does. */
export const copied = (src: Block): Block =>
  src.type === "chart" && !src.chartConfig
    ? { ...src, chartConfig: defaultChartConfig("legacy") }
    : src;

/**
 * The definition after an action. Refused or empty actions return `def` itself, so callers can
 * tell nothing changed.
 */
export function reduce(def: ReportDefinition, a: Action): ReportDefinition {
  const idx = "id" in a ? def.blocks.findIndex((b) => b.id === a.id) : -1;
  switch (a.type) {
    case "reset":
      return a.definition;
    case "filters":
      return { ...def, filters: a.filters };
    case "block": {
      if (idx < 0) return def;
      // Value formats of fields the block no longer shows go (template chart edits, say).
      const block = isDataBlock(a.block) ? pruneFieldFormats(a.block) : a.block;
      return { ...def, blocks: def.blocks.map((b, i) => (i === idx ? block : b)) };
    }
    case "place": {
      if (blockLimitProblem(def, a.block.tabId)) return def;
      if (!def.tabs.some((t) => t.id === a.block.tabId)) return def;
      const added = { ...def, blocks: [...def.blocks, a.block] };
      return relayout(added, a.block.id, a.block.layout);
    }
    case "remove":
      return idx < 0 ? def : { ...def, blocks: def.blocks.filter((_, i) => i !== idx) };
    case "duplicate": {
      const src = def.blocks[idx];
      const tabId = a.tabId ?? src?.tabId ?? "";
      if (!src || !def.tabs.some((t) => t.id === tabId) || blockLimitProblem(def, tabId))
        return def;
      const copy: Block = { ...copied(src), id: a.newId, tabId, layout: a.layout };
      return relayout({ ...def, blocks: [...def.blocks, copy] }, a.newId, a.layout);
    }
    case "paste": {
      const { block } = a;
      if (def.blocks.some((b) => b.id === block.id)) return def;
      if (!def.tabs.some((t) => t.id === block.tabId) || blockLimitProblem(def, block.tabId))
        return def;
      const mine = def.calculations ?? [];
      if (a.calculations.some((c) => mine.some((m) => m.id === c.id))) return def;
      if (mine.length + a.calculations.length > CALC_LIMITS.reportCalculations) return def;
      const added = {
        ...def,
        ...(a.calculations.length ? { calculations: [...mine, ...a.calculations] } : {}),
        blocks: [...def.blocks, block],
      };
      const next = relayout(added, block.id, block.layout);
      // Grid placement that pushes a block off the grid is refused.
      return next === added && def.layout.mode === "grid" ? def : next;
    }
    case "front":
    case "back": {
      const b = def.blocks[idx];
      if (!b) return def;
      const rest = def.blocks.filter((_, i) => i !== idx);
      const blocks = a.type === "front" ? [...rest, b] : [b, ...rest];
      // Only the order within the block's own tab shows.
      const before = tabBlocks(def, b.tabId);
      return blocks.filter((x) => x.tabId === b.tabId).every((x, i) => x === before[i])
        ? def
        : { ...def, blocks };
    }
    case "moveBlock": {
      const b = def.blocks[idx];
      if (!b || b.tabId === a.tabId || !def.tabs.some((t) => t.id === a.tabId)) return def;
      if (tabBlocks(def, a.tabId).length >= MAX_TAB_BLOCKS) return def;
      const rest = def.blocks.filter((_, i) => i !== idx);
      const moved = { ...def, blocks: [...rest, { ...b, tabId: a.tabId, layout: a.layout }] };
      const next = relayout(moved, b.id, a.layout);
      return next === moved && def.layout.mode === "grid" ? def : next;
    }
    case "addTab": {
      if (def.tabs.length >= MAX_REPORT_TABS || def.tabs.some((t) => t.id === a.tab.id)) return def;
      if (tabNameProblem(def, a.tab.name)) return def;
      const at = Math.max(0, Math.min(a.index ?? def.tabs.length, def.tabs.length));
      return { ...def, tabs: [...def.tabs.slice(0, at), a.tab, ...def.tabs.slice(at)] };
    }
    case "renameTab": {
      const tab = def.tabs.find((t) => t.id === a.tabId);
      const name = a.name.trim();
      if (!tab || tab.name === name || tabNameProblem(def, name, tab.id)) return def;
      return { ...def, tabs: def.tabs.map((t) => (t === tab ? { ...t, name } : t)) };
    }
    case "moveTab": {
      const tab = def.tabs.find((t) => t.id === a.tabId);
      if (!tab) return def;
      const rest = def.tabs.filter((t) => t !== tab);
      const at = Math.max(0, Math.min(a.index, rest.length));
      const tabs = [...rest.slice(0, at), tab, ...rest.slice(at)];
      return tabs.every((t, i) => t === def.tabs[i]) ? def : { ...def, tabs };
    }
    case "duplicateTab": {
      const at = def.tabs.findIndex((t) => t.id === a.tabId);
      const tab = def.tabs[at];
      if (!tab || def.tabs.some((t) => t.id === a.newId) || duplicateTabProblem(def, tab.id))
        return def;
      const taken = new Set(def.blocks.map((b) => b.id));
      const copies = tabBlocks(def, tab.id).map((b): Block => {
        const id = nextId("b", taken);
        taken.add(id);
        return { ...copied(b), id, tabId: a.newId };
      });
      const copy = { ...tab, id: a.newId, name: freeTabName(def, tab.name) };
      return {
        ...def,
        tabs: [...def.tabs.slice(0, at + 1), copy, ...def.tabs.slice(at + 1)],
        blocks: [...def.blocks, ...copies],
      };
    }
    case "removeTab":
      if (def.tabs.length <= 1 || !def.tabs.some((t) => t.id === a.tabId)) return def;
      return {
        ...def,
        tabs: def.tabs.filter((t) => t.id !== a.tabId),
        blocks: def.blocks.filter((b) => b.tabId !== a.tabId),
      };
    case "section": {
      const tab = def.tabs.find((t) => t.id === a.tabId);
      if (!tab || JSON.stringify(tab.section) === JSON.stringify(a.section)) return def;
      const { section: _old, ...rest } = tab;
      const next = a.section ? { ...rest, section: a.section } : rest;
      return { ...def, tabs: def.tabs.map((t) => (t === tab ? next : t)) };
    }
    case "layout": {
      const b = def.blocks[idx];
      if (!b) return def;
      const r = clampRect(a.rect, def.layout.mode);
      if (r.x === b.layout.x && r.y === b.layout.y && r.w === b.layout.w && r.h === b.layout.h)
        return def;
      return relayout(def, a.id, r);
    }
    case "timeZone": {
      if (a.timeZone === def.timeZone) return def;
      const { timeZone: _old, ...rest } = def;
      return a.timeZone ? { ...rest, timeZone: a.timeZone } : rest;
    }
    case "calculations": {
      const { calculations: _old, ...rest } = def;
      return a.calculations.length ? { ...rest, calculations: a.calculations } : rest;
    }
    case "reportLayout": {
      let next = def;
      if (a.mode && a.mode !== def.layout.mode) next = convertLayout(next, a.mode);
      if (a.snap !== undefined && a.snap !== next.layout.snap)
        next = { ...next, layout: { ...next.layout, snap: a.snap } };
      return next;
    }
  }
}

/**
 * Creates, replaces (`next` with an existing id) or deletes (`next` null) a report calculation.
 * Refused, with the uses, when deleting one in use or changing the role or result type of one
 * in use; refused when the new formula has a problem, so a draft never holds an invalid one.
 */
export function calculationEdit(
  def: ReportDefinition,
  model: ModelDefinition,
  id: string,
  next: Calculation | null,
  kinds?: MeasureKinds,
): { ok: true; calculations: Calculation[] } | { ok: false; message: string; uses: string[] } {
  const current = def.calculations ?? [];
  const before = reportFieldIndex(model, def, kinds);
  const label = (x: string) => before.get(x)?.label ?? x;
  const calculations = next
    ? current.some((c) => c.id === id)
      ? current.map((c) => (c.id === id ? next : c))
      : [...current, next]
    : current.filter((c) => c.id !== id);
  const uses = fieldUses(def, id, label);
  const old = before.get(id);
  if (!next) {
    if (uses.length)
      return {
        ok: false,
        message: `${label(id)} is used by ${uses.join(", ")}; remove those uses first`,
        uses,
      };
    return { ok: true, calculations };
  }
  if (calculations.length > CALC_LIMITS.reportCalculations)
    return {
      ok: false,
      message: `A report can have at most ${CALC_LIMITS.reportCalculations} calculations`,
      uses: [],
    };
  const fold = (x: string) => x.trim().toLowerCase();
  const clash = [
    ...model.dimensions,
    ...model.measures,
    ...(model.calculations ?? []),
    ...calculations.filter((c) => c.id !== next.id),
  ].find((x) => x.id !== next.id && fold(x.label) === fold(next.label));
  if (clash)
    return { ok: false, message: `Another field is already called "${clash.label}"`, uses: [] };
  const after = reportFieldIndex(model, { calculations }, kinds);
  const checked = after.check(next.id);
  if (!checked?.ok)
    return {
      ok: false,
      message: checked?.error.message ?? "This calculation can't be used",
      uses: [],
    };
  const problem = calculationProblems({ calculations }, model, after).find(
    (p) => p.itemId === next.id,
  );
  if (problem) return { ok: false, message: problem.message, uses: [] };
  const now = after.get(next.id);
  if (old && now && uses.length && (old.role !== now.role || old.kind !== now.kind))
    return {
      ok: false,
      message: `${label(id)} is used by ${uses.join(", ")}, so its role and result type can't change`,
      uses,
    };
  return { ok: true, calculations };
}
