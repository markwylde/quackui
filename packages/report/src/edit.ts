/** Pure edits of a report definition: fields in blocks, drops, blocks on the page. */
import {
  type Block,
  type BlockLayout,
  type BlockType,
  CALC_LIMITS,
  type Calculation,
  type ChartType,
  DEFAULT_TABLE_LIMIT,
  defaultChartConfig,
  type Filter,
  type LayoutMode,
  MAX_BLOCK_FIELDS,
  MAX_REPORT_BLOCKS,
  type ModelDefinition,
  parseMeasureRef,
  type ReportDefinition,
  type ReportFilter,
  type TableColumn,
} from "@quackui/shared";
import { withMeasureFormats } from "./conditional.ts";
import {
  blockFields,
  type MeasureKinds,
  reportFieldIndex,
  tableFields,
  ZONE_LABEL,
  ZONE_ROLE,
  type Zone,
} from "./fields.ts";
import { clampRect, compact, convertLayout, rectFits } from "./layout.ts";
import { calculationProblems, fieldUses } from "./validate.ts";

export type FieldRef = { kind: "dimension" | "measure" | "hierarchy"; id: string };
export type ResolvedField = {
  id: string;
  role: "dimension" | "measure";
  /** For a dimension: the ref it becomes where only measures go (Sum, or Count distinct). */
  asMeasure?: string;
};

export const BLOCK_LIMIT_MESSAGE = `A report holds at most ${MAX_REPORT_BLOCKS} blocks`;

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

export function newBlock(type: BlockType, id: string, layout: BlockLayout): Block {
  const base = { id, layout, filters: [], sort: [] };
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
  }
}

/** The zones a block type has, in field-bar order. */
export const BLOCK_ZONES: Record<BlockType, Zone[]> = {
  table: ["columns"],
  chart: ["category", "series", "measures"],
  crosstab: ["rows", "crossColumns", "measures"],
};

/** The ids in a zone. */
export function zoneIds(block: Block, zone: Zone): string[] {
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
  }
}

function otherZoneIds(block: Block, zone: Zone): string[] {
  return BLOCK_ZONES[block.type].filter((z) => z !== zone).flatMap((z) => zoneIds(block, z));
}

function withZone(block: Block, zone: Zone, ids: string[]): Block {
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
  }
}

export const ZONE_CAP: Partial<Record<Zone, number>> = { category: 1, series: 1 };

/** Why a field can't go in a zone, or null when it can. */
export function refuseDrop(
  block: Block,
  zone: Zone,
  field: ResolvedField,
  label: string,
): string | null {
  const role = ZONE_ROLE[zone];
  const zoneName = ZONE_LABEL[zone];
  if (role !== "any" && field.role !== role)
    return `${zoneName} take ${role === "dimension" ? "dimensions" : "measures"}; ${label} is a ${field.role}`;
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
export function addToZone(block: Block, zone: Zone, id: string, index?: number): Block {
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
export function insertColumn(block: Block, id: string, index: number): Block {
  return block.type === "table" ? addToZone(block, "columns", id, index) : block;
}

/** Removes a field; a measure's block filters go with it (they need it shown). */
export function removeFromZone(block: Block, zone: Zone, id: string, isMeasure: boolean): Block {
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
export function removeField(block: Block, id: string, isMeasure: boolean): Block {
  const zone = BLOCK_ZONES[block.type].find((z) => zoneIds(block, z).includes(id));
  return zone ? removeFromZone(block, zone, id, isMeasure) : block;
}

export function moveInZone(block: Block, zone: Zone, id: string, delta: -1 | 1): Block {
  const ids = [...zoneIds(block, zone)];
  const i = ids.indexOf(id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= ids.length) return block;
  [ids[i], ids[j]] = [ids[j] as string, ids[i] as string];
  return withZone(block, zone, ids);
}

/** Moves a field already in a zone to an insertion index (as counted before the move). */
export function moveToIndex(block: Block, zone: Zone, id: string, index: number): Block {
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
  block: Block,
  from: string,
  to: string,
  /** False when a dimension gains or loses its aggregation: its filters keep their meaning. */
  moveFilters = true,
): Block {
  if (from === to || !blockFields(block).includes(from) || blockFields(block).includes(to))
    return block;
  const swap = (id: string) => (id === from ? to : id);
  // Rename sorts first: setting a zone prunes sorts on fields it no longer holds.
  let out: Block = {
    ...block,
    sort: block.sort.map((s) => (s.field === from ? { ...s, field: to } : s)),
    filters: moveFilters
      ? block.filters.map((f: Filter) => (f.field === from ? { ...f, field: to } : f))
      : block.filters,
  };
  if (out.type === "table")
    // The column keeps its header text, width, format, alignment and formatting.
    return {
      ...out,
      columns: out.columns.map((c) => (c.field === from ? { ...c, field: to } : c)),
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

export function setChartType(block: Block, chart: ChartType): Block {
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
export function setColumn(block: Block, field: string, patch: ColumnPatch): Block {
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
  | { ok: true; block: Block; zone: Zone; replaced: string | null }
  | { ok: false; message: string };

/** The outcome of dropping a field on a block (D3 / D10.6). */
export function dropOn(
  block: Block,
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
  block: Block,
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
  | { type: "duplicate"; id: string; newId: string; layout: BlockLayout }
  | { type: "front"; id: string }
  | { type: "back"; id: string }
  | { type: "layout"; id: string; rect: BlockLayout }
  | { type: "reportLayout"; mode?: LayoutMode; snap?: boolean }
  /** The report's time zone for period filters; undefined means UTC. */
  | { type: "timeZone"; timeZone: string | undefined }
  /** The report's own calculations, as checked by `calculationEdit`. */
  | { type: "calculations"; calculations: Calculation[] };

/** Rects for a definition after one block moved or resized: compacted in grid mode. */
function relayout(def: ReportDefinition, id: string, rect: BlockLayout): ReportDefinition {
  const mode = def.layout.mode;
  const blocks = def.blocks.map((b) => (b.id === id ? { ...b, layout: clampRect(rect, mode) } : b));
  if (mode !== "grid") return { ...def, blocks };
  const pinned = blocks.findIndex((b) => b.id === id);
  const rects = compact(
    blocks.map((b) => b.layout),
    pinned,
  );
  // Pushing a block below the bottom of the grid is refused rather than saved out of bounds.
  if (!rects.every((r) => rectFits(r, "grid"))) return def;
  return { ...def, blocks: blocks.map((b, i) => ({ ...b, layout: rects[i] as BlockLayout })) };
}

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
    case "block":
      return idx < 0
        ? def
        : { ...def, blocks: def.blocks.map((b, i) => (i === idx ? a.block : b)) };
    case "place": {
      if (def.blocks.length >= MAX_REPORT_BLOCKS) return def;
      const added = { ...def, blocks: [...def.blocks, a.block] };
      return relayout(added, a.block.id, a.block.layout);
    }
    case "remove":
      return idx < 0 ? def : { ...def, blocks: def.blocks.filter((_, i) => i !== idx) };
    case "duplicate": {
      const src = def.blocks[idx];
      if (!src || def.blocks.length >= MAX_REPORT_BLOCKS) return def;
      const copy =
        src.type === "chart" && !src.chartConfig
          ? { ...src, id: a.newId, layout: a.layout, chartConfig: defaultChartConfig("legacy") }
          : { ...src, id: a.newId, layout: a.layout };
      return relayout({ ...def, blocks: [...def.blocks, copy] }, a.newId, a.layout);
    }
    case "front":
    case "back": {
      const b = def.blocks[idx];
      if (!b) return def;
      const rest = def.blocks.filter((_, i) => i !== idx);
      const blocks = a.type === "front" ? [...rest, b] : [b, ...rest];
      return blocks.every((x, i) => x === def.blocks[i]) ? def : { ...def, blocks };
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
