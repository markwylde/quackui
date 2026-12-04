import {
  type Action,
  guides as alignGuides,
  type BlockSpecs,
  blockParts,
  canReorder,
  chartRoleSlots,
  type DropTarget,
  dropChartRole,
  dropOn,
  type FieldInfo,
  type FieldRef,
  fromPixels,
  GRID_PITCH,
  type Guides,
  movePartField,
  moveToIndex,
  newBlock,
  nextId,
  type Part,
  partField,
  partFor,
  placeNew,
  removePartField,
  samePart,
  setColumn,
  snapTo,
  toPixels,
  ZONE_LABEL,
  type Zone,
  zoneIds,
} from "@quackui/report";
import {
  type Block,
  type BlockLayout,
  CHART_ROLE_IDS,
  CHART_TEMPLATES,
  type ChartRoleId,
  type ContentBlock,
  type DataBlock,
  GRID_COLUMNS,
  GRID_ROW,
  GUTTER,
  isDataBlock,
  isLegacyChartType,
  MAX_COLUMN_WIDTH,
  MIN_COLUMN_WIDTH,
  type ModelDefinition,
  PAGE_WIDTH,
  type ReportDefinition,
} from "@quackui/shared";
import { GripHorizontal } from "lucide-react";
import {
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { FIELD_MIME } from "@/components/report/edit";
import { fieldDrag } from "@/lib/fieldDrag";
import { cn } from "@/lib/utils";
import {
  BLOCK_TYPE_LABEL,
  BlockBody,
  BlockLoadView,
  blockTitle,
  blockTypeNoun,
  type InSection,
} from "../BlockView";
import type { BlockLoad } from "../blockViews";
import { ContentView } from "../ContentView";
import { readDrag } from "../DropZone";
import { pendingBlock } from "../results";
import { pageHeight } from "./ReportLayout";

type Edge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
const EDGES: Edge[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];
const HANDLE_POS: Record<Edge, string> = {
  n: "top-[-5px] left-1/2 -translate-x-1/2 cursor-ns-resize",
  s: "bottom-[-5px] left-1/2 -translate-x-1/2 cursor-ns-resize",
  e: "right-[-5px] top-1/2 -translate-y-1/2 cursor-ew-resize",
  w: "left-[-5px] top-1/2 -translate-y-1/2 cursor-ew-resize",
  ne: "top-[-5px] right-[-5px] cursor-nesw-resize",
  nw: "top-[-5px] left-[-5px] cursor-nwse-resize",
  se: "bottom-[-5px] right-[-5px] cursor-nwse-resize",
  sw: "bottom-[-5px] left-[-5px] cursor-nesw-resize",
};

const chartRoleClass =
  "pointer-events-auto h-7 min-w-0 flex-1 truncate rounded border border-dashed border-stone-300 bg-white text-xs text-stone-600";

/** Over the top of the chart; only what is in it takes the pointer, so the plot beside it still does. */
const chartRoleLayerClass =
  "pointer-events-none absolute inset-x-0 top-0 z-20 flex max-h-full flex-col gap-1 overflow-x-hidden overflow-y-auto px-2 py-1.5";

export type CanvasApi = {
  def: ReportDefinition;
  /** The tab on the page, and its blocks. */
  tabId: string;
  blocks: Block[];
  /** Why no block can be added to the tab, if none can. */
  limit: string | null;
  /** On a sectioned tab: the loaded blocks and the section drawn on the canvas, the first. */
  section?: { loads: Map<string, BlockLoad>; at: InSection };
  /** The debounced definition whose data is shown. */
  shown: ReportDefinition;
  model: ModelDefinition;
  modelId: string;
  fields: Map<string, FieldInfo>;
  label: (id: string) => string;
  promptLabel: (id: string) => string;
  /** The selected block, if any. */
  selected: string | null;
  /** The selected part of the selected block, if any. */
  part?: Part;
  /** Selects a block (or nothing), and optionally one of its parts. */
  select: (id: string | null, part?: Part) => void;
  dispatch: (a: Action) => void;
  /** Tells the editor what happened (announced, and shown for a few seconds). */
  notify: (message: string, tone?: "info" | "error") => void;
  openMenu: (block: Block, at: { x: number; y: number }, column?: string) => void;
  /** Zoom of the page on screen (1 = 100%). Pointer maths divides by it. */
  scale: number;
};

/** The field being dragged, from the tree (or the drop payload). */
function draggedField(e: DragEvent | null, api: CanvasApi) {
  const ref: FieldRef | null = (e && readDrag(e)) ?? fieldDrag.get();
  if (!ref) return null;
  if (ref.kind === "hierarchy") {
    const top = api.model.hierarchies.find((h) => h.id === ref.id)?.levels[0];
    return top ? { id: top, role: "dimension" as const } : null;
  }
  const f = api.fields.get(ref.id);
  return f ? { id: f.id, role: f.role } : null;
}

const isTyping = (t: Element | null) =>
  t instanceof HTMLElement && ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName);
const isFieldDrag = (e: DragEvent) => e.dataTransfer.types.includes(FIELD_MIME);

/** Pixel rect → the mode's units (grid cells are rounded to the nearest). */
function toUnits(r: BlockLayout, mode: "free" | "grid"): BlockLayout {
  if (mode === "free") return r;
  return {
    x: Math.round(r.x / GRID_PITCH),
    y: Math.round(r.y / GRID_ROW),
    w: Math.max(1, Math.round((r.w + GUTTER) / GRID_PITCH)),
    h: Math.max(2, Math.round((r.h + GUTTER) / GRID_ROW)),
  };
}

/** The editor's page: blocks at their real coordinates; drop a field on empty space for a table. */
export function Canvas({ api }: { api: CanvasApi }) {
  const { def, blocks } = api;
  const page = useRef<HTMLDivElement>(null);
  const [ghost, setGhost] = useState<BlockLayout | null>(null);
  const [guideLines, setGuideLines] = useState<Guides>({ x: [], y: [] });
  const mode = def.layout.mode;
  const height = api.section
    ? // Room to drop below the blocks, without pushing the next section far away.
      Math.max(240, pageHeight(blocks, def.layout) + 64)
    : Math.max(720, pageHeight(blocks, def.layout) + 320);

  const pointAt = (e: { clientX: number; clientY: number }) => {
    const r = page.current?.getBoundingClientRect();
    return {
      x: ((e.clientX || 0) - (r?.left ?? 0)) / api.scale,
      y: ((e.clientY || 0) - (r?.top ?? 0)) / api.scale,
    };
  };
  const newTableAt = (e: { clientX: number; clientY: number }) =>
    placeNew(
      blocks.map((b) => b.layout),
      "table",
      mode,
      def.layout.snap,
      fromPixels(pointAt(e), mode),
    );

  const onDragOver = (e: DragEvent) => {
    if (!isFieldDrag(e) || e.target !== e.currentTarget) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = api.limit ? "none" : "copy";
    setGhost(toPixels(newTableAt(e), mode));
  };
  const onDrop = (e: DragEvent) => {
    setGhost(null);
    if (!isFieldDrag(e)) return;
    e.preventDefault();
    fieldDrag.end();
    const f = draggedField(e, api);
    if (!f) return;
    if (api.limit) {
      api.notify(api.limit, "error");
      return;
    }
    const id = nextId(
      "b",
      def.blocks.map((b) => b.id),
    );
    const empty = newBlock("table", id, newTableAt(e), api.tabId);
    const r = dropOn(empty, { kind: "data" }, f, api.label);
    if (!r.ok) {
      api.notify(r.message, "error");
      return;
    }
    api.dispatch({ type: "place", block: r.block });
    api.select(id);
    api.notify(`New table with ${api.label(f.id)}`);
  };

  const pxRects = blocks.map((b) => toPixels(b.layout, mode));
  const scale = api.scale;
  return (
    // The page is drawn at its real size and scaled as a whole; the outer box takes the scaled size.
    <div style={{ width: PAGE_WIDTH * scale, height: height * scale }}>
      <div
        ref={page}
        role="application"
        aria-label="Report canvas"
        aria-roledescription="report page"
        data-testid="report-page"
        onDragOver={onDragOver}
        onDragLeave={(e) => e.target === e.currentTarget && setGhost(null)}
        onDrop={onDrop}
        onPointerDown={(e) => {
          if (e.target !== e.currentTarget) return;
          api.select(null);
          if (isTyping(document.activeElement)) (document.activeElement as HTMLElement).blur();
        }}
        className="relative bg-white shadow-sm ring-1 ring-stone-200"
        style={{
          width: PAGE_WIDTH,
          height,
          transform: scale === 1 ? undefined : `scale(${scale})`,
          transformOrigin: "0 0",
          backgroundImage:
            mode === "grid"
              ? `repeating-linear-gradient(to right, var(--color-grid-column) 0, var(--color-grid-column) ${(PAGE_WIDTH - (GRID_COLUMNS - 1) * GUTTER) / GRID_COLUMNS}px, transparent ${(PAGE_WIDTH - (GRID_COLUMNS - 1) * GUTTER) / GRID_COLUMNS}px, transparent ${GRID_PITCH}px)`
              : def.layout.snap
                ? "radial-gradient(circle, var(--color-snap-dot) 1px, transparent 1px)"
                : undefined,
          backgroundSize: mode === "free" && def.layout.snap ? "16px 16px" : undefined,
        }}
      >
        {blocks.length === 0 && (
          <p className="pointer-events-none absolute inset-x-0 top-40 text-center text-sm text-stone-500">
            Drag a field from the left onto the page to start a table.
          </p>
        )}
        {blocks.map((b, i) => (
          <BlockFrame
            key={b.id}
            api={api}
            block={b}
            rect={pxRects[i] as BlockLayout}
            others={pxRects.filter((_, j) => j !== i)}
            onGuides={setGuideLines}
          />
        ))}
        {ghost && (
          <div
            aria-hidden
            className="pointer-events-none absolute rounded-md border-2 border-dashed border-duck-500 bg-duck-50/50"
            style={{ left: ghost.x, top: ghost.y, width: ghost.w, height: ghost.h }}
          />
        )}
        {guideLines.x.map((x) => (
          <div
            key={`gx${x}`}
            aria-hidden
            className="pointer-events-none absolute inset-y-0 w-px bg-duck-500"
            style={{ left: x }}
          />
        ))}
        {guideLines.y.map((y) => (
          <div
            key={`gy${y}`}
            aria-hidden
            className="pointer-events-none absolute inset-x-0 h-px bg-duck-500"
            style={{ top: y }}
          />
        ))}
      </div>
    </div>
  );
}

type Rect = { x: number; y: number; w: number; h: number };

/** What a dragged field or header would do here, as drawn on the block. */
type Hover = {
  ok: boolean;
  message?: string;
  /** The insertion bar. */
  bar?: Rect;
  /** A part or pad the drop replaces or fills. */
  box?: Rect;
  boxLabel?: string;
  /** Whether the box is relative to the frame (over what doesn't scroll), rather than the body. */
  boxInFrame?: boolean;
  /** Pointer, relative to the frame: where a refusal is said. */
  at?: { x: number; y: number };
};

/** Where a pointer is, as a drop: the target and how to draw it. */
type Hit = { target: DropTarget; bar?: Rect; box?: Rect; boxLabel?: string; boxInFrame?: boolean };

/** Empty roles that get a pad to drop on, since a block draws nothing for them. */
const PAD_LABEL: Partial<Record<Zone, string>> = {
  rows: "Drop rows here",
  crossColumns: "Drop columns here",
};
function emptyPads(block: Block): Zone[] {
  if (block.type === "crosstab")
    return [
      ...(block.rows.length ? [] : (["rows"] as const)),
      ...(block.columns.length ? [] : (["crossColumns"] as const)),
    ];
  return [];
}

const KIND_OF_PART: Record<string, Part["kind"]> = {
  column: "column",
  axis: "axis",
  legend: "legend",
  value: "value",
  row: "row",
  crossColumn: "crossColumn",
  chartRole: "chartRole",
  kpiValue: "kpiValue",
};

/** The part an element belongs to, if it is (inside) a tagged one. */
function partOf(el: EventTarget | null): { part: Part; el: HTMLElement | SVGElement } | null {
  const hit = (el as Element | null)?.closest?.("[data-part]") as HTMLElement | null;
  const kind = hit && KIND_OF_PART[hit.dataset.part ?? ""];
  if (!hit || !kind) return null;
  if (kind === "chartRole") {
    const role = CHART_ROLE_IDS.find((id) => id === hit.dataset.chartRole);
    return role ? { part: { kind, role, slot: hit.dataset.slot }, el: hit } : null;
  }
  const field = hit.getAttribute("data-field");
  if (kind === "axis" || kind === "legend" || kind === "kpiValue")
    return { part: { kind }, el: hit };
  return field ? { part: { kind, field }, el: hit } : null;
}

/** A CSS selector matching a part's elements inside a block. */
function partSelector(blockId: string, part: Part): string {
  const q = (v: string) => `"${v.replace(/["\\]/g, "\\$&")}"`;
  const role = part.kind === "chartRole" ? `[data-chart-role=${q(part.role)}]` : "";
  const field = "field" in part ? `[data-field=${q(part.field)}]` : "";
  return `[data-block-id=${q(blockId)}] [data-part=${q(part.kind)}]${field}${role}`;
}

/** How a selected part is marked: cells tinted, role buttons too (solid, as they're over the plot), chart marks outlined. */
const partStyle = (sel: string) => {
  const tint = "color-mix(in srgb, var(--color-duck-300) 40%, transparent)";
  return `${sel}:not(rect, path, circle) { background-color: ${tint}; }
${sel}:is(button) { background-color: color-mix(in srgb, var(--color-duck-300) 40%, var(--color-white)); }
${sel}:is(ul, li) { outline: 2px solid var(--color-duck-500); outline-offset: 2px; }
${sel}:is(rect, path, circle) { stroke: var(--color-duck-600); stroke-width: 2px; }
${sel}[data-part="axis"] { fill: ${tint}; stroke: none; }`;
};

/** What a drop on a marked box would do. */
const BoxLabel = ({ children }: { children: string }) => (
  <span className="absolute top-1 left-1/2 -translate-x-1/2 rounded bg-duck-600 px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap text-white">
    {children}
  </span>
);

const NO_FIELDS = "Text and image blocks don’t take fields";

/** A block added to a sectioned tab that hasn't been queried yet. */
const notLoaded = (block: DataBlock): BlockLoad => ({
  q: { kind: "ready", block, specs: {} as BlockSpecs },
  state: pendingBlock,
  otherDay: false,
});

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

function BlockFrame({
  api,
  block,
  rect,
  others,
  onGuides,
}: {
  api: CanvasApi;
  block: Block;
  rect: BlockLayout;
  others: BlockLayout[];
  onGuides: (g: Guides) => void;
}) {
  const { def } = api;
  /** The block as a data block; null for text and images, which take no fields and have no parts. */
  const data = isDataBlock(block) ? block : null;
  const mode = def.layout.mode;
  const snap = def.layout.snap;
  const selected = api.selected === block.id;
  const part = selected ? api.part : undefined;
  const [preview, setPreview] = useState<BlockLayout | null>(null);
  const [hover, setHover] = useState<Hover | null>(null);
  const [colWidth, setColWidth] = useState<{ field: string; width: number } | null>(null);
  const frame = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const title = blockTitle(block, api.label);
  const r = preview ?? rect;
  const isMeasure = (id: string) => api.fields.get(id)?.role === "measure";
  const pads = emptyPads(block);
  const templateChart = block.type === "chart" && !isLegacyChartType(block.chart) ? block : null;
  const [pendingRole, setPendingRole] = useState<ReturnType<typeof draggedField>>(null);
  const draggingField = useSyncExternalStore(fieldDrag.subscribe, () =>
    block.type === "chart" ? fieldDrag.get() : null,
  );
  const chartWasSelectedOnPointerDown = useRef(false);
  const chartContextField = useRef<string | null>(null);
  const contextChartMeasure = (field: string) => {
    chartContextField.current = field;
  };
  const selectChartMeasure = (field: string) => {
    if (chartWasSelectedOnPointerDown.current) api.select(block.id, { kind: "value", field });
  };

  /** Snaps a pixel rect for the mode, with alignment guides in snapped free-form. */
  const adjust = (px: BlockLayout, edges?: Parameters<typeof alignGuides>[3]) => {
    if (mode === "grid") {
      const u = toUnits(px, "grid");
      const w = Math.min(GRID_COLUMNS, u.w);
      const cells = {
        ...u,
        w,
        x: Math.min(Math.max(0, u.x), GRID_COLUMNS - w),
        y: Math.max(0, u.y),
      };
      return { px: toPixels(cells, "grid"), guides: { x: [], y: [] } };
    }
    let s = {
      x: snapTo(px.x, snap),
      y: snapTo(px.y, snap),
      w: Math.max(64, snapTo(px.w, snap)),
      h: Math.max(64, snapTo(px.h, snap)),
    };
    let g: Guides = { x: [], y: [] };
    if (snap) ({ rect: s, guides: g } = alignGuides(s, others, 4, edges));
    s.x = Math.min(Math.max(0, s.x), PAGE_WIDTH - s.w);
    s.y = Math.max(0, s.y);
    return { px: s, guides: g };
  };

  const focusFrame = () => frame.current?.focus({ preventScroll: true });

  const startPointer = (e: ReactPointerEvent, kind: "move" | Edge) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    api.select(block.id);
    // Focus the frame, so keys (undo, arrows) act on the canvas rather than a field left focused.
    focusFrame();
    const start = { x: e.clientX, y: e.clientY };
    const r0 = rect;
    let last: BlockLayout | null = null;
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - start.x) / api.scale;
      const dy = (ev.clientY - start.y) / api.scale;
      let next: BlockLayout;
      let edges: Parameters<typeof alignGuides>[3];
      if (kind === "move") next = { ...r0, x: r0.x + dx, y: r0.y + dy };
      else {
        next = { ...r0 };
        if (kind.includes("e")) next.w = r0.w + dx;
        if (kind.includes("s")) next.h = r0.h + dy;
        if (kind.includes("w")) {
          next.x = r0.x + dx;
          next.w = r0.w - dx;
        }
        if (kind.includes("n")) {
          next.y = r0.y + dy;
          next.h = r0.h - dy;
        }
        edges = {
          x: kind.includes("e") ? ["end"] : kind.includes("w") ? ["start"] : [],
          y: kind.includes("s") ? ["end"] : kind.includes("n") ? ["start"] : [],
        };
      }
      const a = adjust(next, edges);
      last = a.px;
      setPreview(a.px);
      onGuides(a.guides);
    };
    const end = (commit: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", esc);
      onGuides({ x: [], y: [] });
      setPreview(null);
      if (commit && last) api.dispatch({ type: "layout", id: block.id, rect: toUnits(last, mode) });
    };
    const up = () => end(true);
    const esc = (ev: globalThis.KeyboardEvent) => ev.key === "Escape" && end(false);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", esc);
  };

  /** Removes the selected part's field, and selects the block. */
  const removePart = (p: Part) => {
    const field = data && partField(data, p);
    if (!field) return;
    api.dispatch({
      type: "block",
      id: block.id,
      block: removePartField(data, p, isMeasure(field)),
    });
    api.select(block.id);
    api.notify(`Removed ${api.label(field)} from ${title}`);
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    if (part && data) {
      const field = partField(data, part);
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        removePart(part);
      } else if (e.key === "Escape") {
        e.preventDefault();
        api.select(block.id);
      } else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && e.altKey) {
        e.preventDefault();
        if (field && canReorder(part))
          api.dispatch({
            type: "block",
            id: block.id,
            block: movePartField(data, part, e.key === "ArrowLeft" ? -1 : 1),
          });
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        const same = blockParts(data).filter((p) => p.kind === part.kind);
        const i = same.findIndex((p) => samePart(p, part));
        const next = same[i + (e.key === "ArrowLeft" ? -1 : 1)];
        if (next) api.select(block.id, next);
      } else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
        e.preventDefault();
        const b = (e.currentTarget as HTMLElement).getBoundingClientRect();
        api.openMenu(block, { x: b.left + 24, y: b.top + 24 }, field ?? undefined);
      }
      return;
    }
    const arrows: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const d = arrows[e.key];
    if (d) {
      e.preventDefault();
      const step = (mode === "grid" ? 1 : snap ? 8 : 1) * (e.shiftKey ? 10 : 1);
      const l = block.layout;
      const rectNext = e.altKey
        ? { ...l, w: l.w + d[0] * step, h: l.h + d[1] * step }
        : { ...l, x: l.x + d[0] * step, y: l.y + d[1] * step };
      api.dispatch({ type: "layout", id: block.id, rect: rectNext });
      return;
    }
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      api.dispatch({ type: "remove", id: block.id });
      api.select(null);
      api.notify(`Removed ${title}`);
    } else if (e.key === "Escape") {
      api.select(null);
      (e.currentTarget as HTMLElement).blur();
    } else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
      e.preventDefault();
      const b = (e.currentTarget as HTMLElement).getBoundingClientRect();
      api.openMenu(block, { x: b.left + 24, y: b.top + 24 });
    }
  };

  // ---- Geometry: screen rects to the body's content coordinates (unscaled, scrolled). ----
  const toBody = (b: DOMRect): Rect => {
    const host = body.current?.getBoundingClientRect();
    const el = body.current;
    return {
      x: (b.left - (host?.left ?? 0)) / api.scale + (el?.scrollLeft ?? 0),
      y: (b.top - (host?.top ?? 0)) / api.scale + (el?.scrollTop ?? 0),
      w: b.width / api.scale,
      h: b.height / api.scale,
    };
  };
  const tableRect = () => {
    const t = body.current?.querySelector("table");
    return t ? toBody(t.getBoundingClientRect()) : null;
  };
  const vbar = (x: number): Rect | undefined => {
    const t = tableRect();
    return t ? { x: x - 2, y: t.y, w: 4, h: t.h } : undefined;
  };

  /** A table's column headers on screen, in order, with their place in the block. */
  const headers = () => {
    if (block.type !== "table") return [];
    const fields = block.columns.map((c) => c.field);
    return [...(body.current?.querySelectorAll<HTMLElement>('th[data-part="column"]') ?? [])]
      .map((th) => ({ th, field: th.dataset.field ?? "", b: th.getBoundingClientRect() }))
      .map((h) => ({ ...h, index: fields.indexOf(h.field) }))
      .filter((h) => h.index >= 0);
  };

  /** Where between a table's columns a pointer x falls: an insertion index and its edge. */
  const tableGap = (clientX: number) => {
    const hs = headers();
    if (!hs.length) return null;
    const after = hs.filter((h) => clientX >= h.b.left + h.b.width / 2);
    const prev = after[after.length - 1];
    const first = hs[0] as (typeof hs)[number];
    return prev
      ? { index: prev.index + 1, x: toBody(prev.b).x + toBody(prev.b).w }
      : { index: first.index, x: toBody(first.b).x };
  };

  /** What a field dragged over the block at this point would do. */
  const hitAt = (e: { target: EventTarget | null; clientX: number; clientY: number }): Hit => {
    const pad = (e.target as Element | null)?.closest?.("[data-drop-zone]") as HTMLElement | null;
    if (pad?.dataset.dropZone) {
      const zone = pad.dataset.dropZone as Zone;
      if (block.type === "chart") {
        const prior = zone === "measures" ? undefined : zoneIds(block, zone)[0];
        return {
          target: { kind: "zone", zone },
          box: frameRel(pad.getBoundingClientRect()),
          boxInFrame: true,
          boxLabel: prior ? `Replace ${api.label(prior)}` : "Add field",
        };
      }
      return {
        target: { kind: "zone", zone },
        box: frameRel(pad.getBoundingClientRect()),
        boxInFrame: true,
      };
    }
    if (block.type === "table") {
      const hs = headers();
      if (!hs.length) return { target: { kind: "data" } };
      // Over a column (anywhere down the table): edges insert, the middle replaces.
      const over =
        hs.find((h) => e.clientX >= h.b.left && e.clientX < h.b.right) ??
        (e.clientX < (hs[0] as (typeof hs)[number]).b.left ? hs[0] : hs[hs.length - 1]);
      if (!over) return { target: { kind: "data" } };
      const t = (e.clientX - over.b.left) / over.b.width;
      const col = toBody(over.b);
      if (t >= 1 / 3 && t <= 2 / 3) {
        const tr = tableRect();
        return {
          target: {
            kind: "replace",
            zone: "columns",
            field: over.field,
            isMeasure: isMeasure(over.field),
          },
          box: { x: col.x, y: tr?.y ?? col.y, w: col.w, h: tr?.h ?? col.h },
          boxLabel: `Replace ${api.label(over.field)}`,
        };
      }
      const right = t > 2 / 3;
      return {
        target: { kind: "zone", zone: "columns", index: over.index + (right ? 1 : 0) },
        bar: vbar(right ? col.x + col.w : col.x),
      };
    }
    const hit = partOf(e.target);
    if (
      block.type === "crosstab" &&
      hit &&
      (hit.part.kind === "row" || hit.part.kind === "crossColumn")
    ) {
      const b = hit.el.getBoundingClientRect();
      const c = toBody(b);
      if (hit.part.kind === "row") {
        const right = e.clientX > b.left + b.width / 2;
        return {
          target: {
            kind: "zone",
            zone: "rows",
            index: block.rows.indexOf(hit.part.field) + (right ? 1 : 0),
          },
          bar: vbar(right ? c.x + c.w : c.x),
        };
      }
      const below = e.clientY > b.top + b.height / 2;
      const t = tableRect();
      return {
        target: {
          kind: "zone",
          zone: "crossColumns",
          index: block.columns.indexOf(hit.part.field) + (below ? 1 : 0),
        },
        bar: {
          x: c.x,
          y: (below ? c.y + c.h : c.y) - 2,
          w: (t?.x ?? 0) + (t?.w ?? c.w) - c.x,
          h: 4,
        },
      };
    }
    if (block.type === "chart" && hit && (hit.part.kind === "axis" || hit.part.kind === "legend")) {
      const zone = hit.part.kind === "axis" ? "category" : "series";
      const now = zoneIds(block, zone)[0];
      return {
        target: { kind: "zone", zone },
        box: toBody(hit.el.getBoundingClientRect()),
        boxLabel: now ? `Replace ${api.label(now)}` : undefined,
      };
    }
    return { target: { kind: "data" } };
  };

  /** A screen rect relative to the frame, inside its border (unscaled). */
  const frameRel = (b: DOMRect): Rect => {
    const f = frame.current?.getBoundingClientRect();
    return {
      x: (b.left - (f?.left ?? 0)) / api.scale - (frame.current?.clientLeft ?? 0),
      y: (b.top - (f?.top ?? 0)) / api.scale - (frame.current?.clientTop ?? 0),
      w: b.width / api.scale,
      h: b.height / api.scale,
    };
  };
  const pointer = (e: { clientX: number; clientY: number }) => {
    const f = frame.current?.getBoundingClientRect();
    return {
      x: (e.clientX - (f?.left ?? 0)) / api.scale,
      y: (e.clientY - (f?.top ?? 0)) / api.scale,
    };
  };

  const findChartRole = (target: EventTarget | null) => {
    const node = (target as Element | null)?.closest?.<HTMLElement>("[data-chart-role]");
    const role = CHART_ROLE_IDS.find((id) => id === node?.dataset.chartRole);
    return node && role ? { node, role } : null;
  };
  const chartRoleDrop = (
    role: ChartRoleId,
    field: NonNullable<ReturnType<typeof draggedField>>,
  ) => {
    if (!templateChart) return;
    const result = dropChartRole(templateChart, role, field, api.fields);
    if (!result.ok) {
      api.notify(result.message, "error");
      return;
    }
    api.dispatch({ type: "block", id: block.id, block: result.block });
    api.select(block.id, { kind: "chartRole", role, slot: result.slot.id });
    setPendingRole(null);
  };
  const compatibleRoles = (field: NonNullable<ReturnType<typeof draggedField>>) =>
    templateChart
      ? CHART_TEMPLATES[templateChart.chart].roles.filter(
          (role) => dropChartRole(templateChart, role.id, field, api.fields).ok,
        )
      : [];

  const onDataOver = (e: DragEvent) => {
    if (!isFieldDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    const f = draggedField(e, api);
    if (!data) {
      e.dataTransfer.dropEffect = "none";
      setHover({ ok: false, at: pointer(e), message: NO_FIELDS });
      return;
    }
    if (templateChart) {
      const hit = findChartRole(e.target);
      const res = f && hit && dropChartRole(templateChart, hit.role, f, api.fields);
      const ok = !!(res?.ok || (!hit && f && compatibleRoles(f).length));
      e.dataTransfer.dropEffect = ok ? "copy" : "none";
      setHover(
        res
          ? res.ok
            ? {
                ok: true,
                box: frameRel(hit?.node.getBoundingClientRect() ?? new DOMRect()),
                boxInFrame: true,
                boxLabel: res.replaced ? `Replace ${api.label(res.replaced.field)}` : "Add field",
              }
            : { ok: false, at: pointer(e), message: res.message }
          : f && !ok
            ? {
                ok: false,
                at: pointer(e),
                message: "This field does not fit an available chart role",
              }
            : null,
      );
      return;
    }
    const hit = hitAt(e);
    const res = f ? dropOn(data, hit.target, f, api.label) : null;
    e.dataTransfer.dropEffect = res?.ok ? "copy" : "none";
    setHover(
      res
        ? res.ok
          ? {
              ok: true,
              bar: hit.bar,
              box: hit.box,
              boxLabel: hit.boxLabel,
              boxInFrame: hit.boxInFrame,
            }
          : { ok: false, message: res.message, at: pointer(e) }
        : null,
    );
  };
  const onDataDrop = (e: DragEvent) => {
    setHover(null);
    if (!isFieldDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    const f = draggedField(e, api);
    fieldDrag.end();
    if (!f) return;
    if (!data) {
      api.notify(NO_FIELDS, "error");
      return;
    }
    if (templateChart) {
      const hit = findChartRole(e.target);
      if (hit) chartRoleDrop(hit.role, f);
      else {
        const choices = compatibleRoles(f);
        if (choices.length === 1 && choices[0]) chartRoleDrop(choices[0].id, f);
        else if (choices.length > 1) {
          api.select(block.id);
          setPendingRole(f);
        } else api.notify("This field does not fit an available chart role", "error");
      }
      return;
    }
    applyDrop(api, data, hitAt(e).target, f);
  };

  /** Drags a selected table's header: to a new place, or off the table to remove it. */
  const startHeaderDrag = (e: ReactPointerEvent, field: string) => {
    if (block.type !== "table") return;
    const start = { x: e.clientX, y: e.clientY };
    let active = false;
    let drop: { index: number } | "remove" | null = null;
    const outside = (ev: PointerEvent) => {
      const f = frame.current?.getBoundingClientRect();
      return (
        !f ||
        ev.clientX < f.left ||
        ev.clientX > f.right ||
        ev.clientY < f.top ||
        ev.clientY > f.bottom
      );
    };
    const move = (ev: PointerEvent) => {
      if (!active && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 4) return;
      active = true;
      if (outside(ev)) {
        drop = "remove";
        setHover({ ok: true, message: `Remove ${api.label(field)}`, at: pointer(ev) });
        return;
      }
      const gap = tableGap(ev.clientX);
      drop = gap ? { index: gap.index } : null;
      setHover(gap ? { ok: true, bar: vbar(gap.x) } : null);
    };
    const end = (commit: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", esc);
      setHover(null);
      if (!commit || !active || !drop) return;
      if (drop === "remove") removePart({ kind: "column", field });
      else {
        const next = moveToIndex(block, "columns", field, drop.index);
        if (next !== block) api.dispatch({ type: "block", id: block.id, block: next });
      }
    };
    const up = () => end(true);
    const esc = (ev: globalThis.KeyboardEvent) => ev.key === "Escape" && end(false);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", esc);
  };

  /** Clicks inside the data: the first selects the block, the next one a part. */
  const onBodyPointerDown = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    chartWasSelectedOnPointerDown.current = selected;
    if (!selected) return;
    // Selecting a part replaces its settings: a value being typed there applies first.
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
    if (
      block.type === "chart" &&
      (e.target as Element).closest("[data-drop-zone], [data-chart-role]")
    )
      return;
    const hit = partOf(e.target);
    if (!hit) {
      api.select(block.id);
      return;
    }
    api.select(block.id, hit.part);
    if (hit.part.kind === "column" && (hit.el as HTMLElement).tagName === "TH") {
      e.preventDefault();
      focusFrame();
      startHeaderDrag(e, hit.part.field);
    }
  };

  /** Drags a column's right edge to set its width; a double-click lets it fit again. */
  const startResize = (e: ReactPointerEvent, field: string) => {
    if (e.button !== 0 || block.type !== "table") return;
    e.preventDefault();
    e.stopPropagation();
    const th = (e.currentTarget as HTMLElement).closest("th");
    const w0 = (th?.getBoundingClientRect().width ?? 120) / api.scale;
    const x0 = e.clientX;
    let last: number | null = null;
    const move = (ev: PointerEvent) => {
      last = Math.round(
        clamp(w0 + (ev.clientX - x0) / api.scale, MIN_COLUMN_WIDTH, MAX_COLUMN_WIDTH),
      );
      setColWidth({ field, width: last });
    };
    const end = (commit: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", esc);
      setColWidth(null);
      if (commit && last !== null) {
        const next = setColumn(block, field, { width: last });
        if (next !== block) api.dispatch({ type: "block", id: block.id, block: next });
      }
    };
    const up = () => end(true);
    const esc = (ev: globalThis.KeyboardEvent) => ev.key === "Escape" && end(false);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", esc);
  };

  const liveColumns =
    block.type === "table"
      ? block.columns.map((c) =>
          colWidth?.field === c.field ? { ...c, width: colWidth.width } : c,
        )
      : undefined;
  const headerExtra =
    selected && block.type === "table"
      ? (field: string) => (
          <span
            aria-hidden
            data-resize={field}
            title="Drag to resize; double-click to fit"
            onPointerDown={(e) => startResize(e, field)}
            onDoubleClick={(e) => {
              e.stopPropagation();
              const next = setColumn(block, field, { width: undefined });
              if (next !== block) api.dispatch({ type: "block", id: block.id, block: next });
            }}
            className="absolute inset-y-0 right-0 w-1.5 cursor-col-resize hover:bg-duck-400"
          />
        )
      : undefined;

  /** The block as last queried: the same one until a change has settled. */
  const shownBlock = (b: DataBlock): DataBlock => {
    const x = api.shown.blocks.find((y) => y.id === b.id);
    return x && isDataBlock(x) ? x : b;
  };
  const bodyProps = {
    modelId: api.modelId,
    model: api.model,
    mode: "builder" as const,
    label: api.label,
    promptLabel: api.promptLabel,
    edit: {
      columns: liveColumns,
      measureFormats: block.type === "crosstab" ? block.measureFormats : undefined,
      headerExtra,
      selectChartMeasure,
      contextChartMeasure,
    },
  };
  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: a focusable block frame, not a form fieldset */}
      <div
        ref={frame}
        data-block-id={block.id}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: blocks are selected and moved with the keyboard
        tabIndex={0}
        role="group"
        aria-roledescription="report block"
        aria-label={`${title} (${blockTypeNoun(block.type)})`}
        onFocus={(e) => e.target === e.currentTarget && !selected && api.select(block.id)}
        onPointerDown={(e) => {
          if (e.button === 0 && !selected) api.select(block.id);
        }}
        onDoubleClick={(e) => {
          // A double-click goes straight to the part, even on an unselected block.
          const hit = body.current?.contains(e.target as Node) ? partOf(e.target) : null;
          if (hit) api.select(block.id, hit.part);
        }}
        onKeyDown={onKey}
        onContextMenu={(e) => {
          e.preventDefault();
          const hit = partOf(e.target);
          const chartPart = chartContextField.current
            ? { kind: "value" as const, field: chartContextField.current }
            : undefined;
          chartContextField.current = null;
          const contextPart = hit?.part ?? chartPart;
          const field = contextPart && data ? partField(data, contextPart) : null;
          api.select(block.id, selected ? contextPart : undefined);
          api.openMenu(block, { x: e.clientX, y: e.clientY }, field ?? undefined);
        }}
        onDragOver={(e) => {
          if (!isFieldDrag(e)) return;
          onDataOver(e);
        }}
        onDragLeave={(e) => {
          if (!(e.currentTarget as Node).contains(e.relatedTarget as Node)) setHover(null);
        }}
        onDrop={onDataDrop}
        className={cn(
          "absolute isolate flex flex-col rounded-md border bg-white shadow-sm focus:outline-none",
          selected ? "border-duck-500 ring-2 ring-duck-400" : "border-stone-200",
          hover?.ok && "ring-2 ring-duck-300",
          hover && !hover.ok && "ring-2 ring-red-300",
          preview && "opacity-90 shadow-lg",
        )}
        style={{ left: r.x, top: r.y, width: r.w, height: r.h }}
      >
        {part && <style>{partStyle(partSelector(block.id, part))}</style>}
        <div
          onPointerDown={(e) => startPointer(e, "move")}
          className="flex shrink-0 cursor-move items-center gap-1.5 border-b border-stone-100 px-2 py-1"
        >
          <GripHorizontal
            className="size-3.5 shrink-0 text-stone-300 dark:text-stone-400"
            aria-hidden
          />
          <span className="truncate text-xs font-semibold text-stone-800">{title}</span>
          <span className="ml-auto shrink-0 text-[11px] font-semibold tracking-[0.04em] text-fg-4 uppercase">
            {block.type === "chart" ? `${block.chart} chart` : BLOCK_TYPE_LABEL[block.type]}
          </span>
        </div>
        {pads.length > 0 && (
          <div className="flex shrink-0 gap-1.5 px-2 pt-1.5">
            {pads.map((z) => (
              <div
                key={z}
                data-drop-zone={z}
                className="flex h-7 flex-1 items-center justify-center rounded border border-dashed border-stone-300 text-[11px] text-stone-500"
              >
                {PAD_LABEL[z]}
              </div>
            ))}
          </div>
        )}
        <div
          onPointerDown={onBodyPointerDown}
          className="relative isolate flex min-h-0 flex-1 flex-col"
        >
          {/* Over the chart rather than in its layout, so that showing the roles never resizes it. */}
          {templateChart && (selected || draggingField) && (
            <div className={chartRoleLayerClass}>
              <div className="flex shrink-0 gap-1">
                {CHART_TEMPLATES[templateChart.chart].roles.map((role) => {
                  const slot = chartRoleSlots(templateChart, role.id)[0];
                  const pressed = part?.kind === "chartRole" && part.role === role.id;
                  return (
                    <button
                      type="button"
                      key={role.id}
                      data-chart-role={role.id}
                      data-part="chartRole"
                      data-slot={slot?.id}
                      aria-pressed={pressed}
                      title={role.label}
                      className={chartRoleClass}
                      disabled={
                        !!pendingRole &&
                        selected &&
                        !dropChartRole(templateChart, role.id, pendingRole, api.fields).ok
                      }
                      onClick={() => {
                        if (pendingRole && selected) chartRoleDrop(role.id, pendingRole);
                        else
                          api.select(block.id, {
                            kind: "chartRole",
                            role: role.id,
                            slot: slot?.id,
                          });
                      }}
                    >
                      {role.label}
                    </button>
                  );
                })}
              </div>
              {pendingRole && selected && (
                <div
                  className="pointer-events-auto flex shrink-0 items-center justify-between rounded bg-white gap-1 px-1 text-xs"
                  role="status"
                >
                  <span className="min-w-0 truncate">
                    Choose a role for {api.label(pendingRole.id)}
                  </span>
                  <button type="button" onClick={() => setPendingRole(null)} className="underline">
                    Cancel
                  </button>
                </div>
              )}
            </div>
          )}
          {block.type === "chart" && !templateChart && (selected || draggingField) && (
            <div className={chartRoleLayerClass}>
              <div className="flex shrink-0 gap-1">
                <button
                  type="button"
                  data-drop-zone="category"
                  title="Category"
                  data-part="axis"
                  aria-pressed={part?.kind === "axis"}
                  className={chartRoleClass}
                  onClick={() => api.select(block.id, { kind: "axis" })}
                >
                  Category
                </button>
                {block.chart !== "pie" && (
                  <button
                    type="button"
                    data-drop-zone="series"
                    title="Legend"
                    data-part="legend"
                    aria-pressed={part?.kind === "legend"}
                    className={chartRoleClass}
                    onClick={() => api.select(block.id, { kind: "legend" })}
                  >
                    Legend
                  </button>
                )}
                <button
                  type="button"
                  data-drop-zone="measures"
                  title="Values"
                  aria-pressed={part?.kind === "value"}
                  data-part={block.measures[0] ? "value" : undefined}
                  data-field={block.measures[0]}
                  className={chartRoleClass}
                  onClick={() => {
                    if (block.measures[0])
                      api.select(block.id, { kind: "value", field: block.measures[0] });
                  }}
                >
                  Values
                </button>
              </div>
            </div>
          )}
          <div
            ref={body}
            className={cn(
              "relative flex min-h-0 flex-1 flex-col overflow-auto [&_.block-scroll]:max-h-none",
              // A message instead of a plot starts below where the roles go, selected or not.
              block.type === "chart" && "[&:not(:has([data-chart-renderer]))]:pt-9",
            )}
          >
            {data ? (
              api.section ? (
                <BlockLoadView
                  {...bodyProps}
                  block={shownBlock(data)}
                  load={api.section.loads.get(block.id) ?? notLoaded(data)}
                  section={api.section.at}
                />
              ) : (
                <BlockBody {...bodyProps} block={shownBlock(data)} report={api.shown} />
              )
            ) : (
              <ContentView block={block as ContentBlock} />
            )}
            {hover?.ok && hover.bar && (
              <div
                aria-hidden
                data-testid="insertion-bar"
                className="pointer-events-none absolute z-10 rounded-full bg-duck-600"
                style={{
                  left: hover.bar.x,
                  top: hover.bar.y,
                  width: hover.bar.w,
                  height: hover.bar.h,
                }}
              />
            )}
            {hover?.ok && hover.box && !hover.boxInFrame && (
              <div
                aria-hidden
                className="pointer-events-none absolute z-10 rounded-sm border-2 border-duck-600 bg-duck-300/30"
                style={{
                  left: hover.box.x,
                  top: hover.box.y,
                  width: hover.box.w,
                  height: hover.box.h,
                }}
              >
                {hover.boxLabel && <BoxLabel>{hover.boxLabel}</BoxLabel>}
              </div>
            )}
          </div>
        </div>
        {hover?.ok && hover.box && hover.boxInFrame && (
          <div
            aria-hidden
            data-testid="role-marker"
            className="pointer-events-none absolute rounded border-2 border-duck-600 bg-duck-300/30"
            style={{ left: hover.box.x, top: hover.box.y, width: hover.box.w, height: hover.box.h }}
          >
            {hover.boxLabel && <BoxLabel>{hover.boxLabel}</BoxLabel>}
          </div>
        )}
        {selected &&
          EDGES.map((edge) => (
            <div
              key={edge}
              data-handle={edge}
              onPointerDown={(e) => startPointer(e, edge)}
              className={cn(
                "absolute size-2.5 rounded-sm border border-duck-600 bg-white",
                HANDLE_POS[edge],
              )}
            />
          ))}
      </div>
      {/* Beside the frame, not in it: the message floats over the blocks in front. */}
      {hover?.message && hover.at && (
        <p
          role="status"
          className={cn(
            "pointer-events-none absolute z-20 max-w-64 -translate-x-1/2 -translate-y-full rounded px-2 py-1 text-xs shadow",
            hover.ok ? "bg-stone-800 text-white" : "bg-red-50 text-red-700",
          )}
          style={{
            left: r.x + clamp(hover.at.x, 40, r.w - 40),
            top: r.y + clamp(hover.at.y - 8, 24, r.h + 200),
          }}
        >
          {hover.message}
        </p>
      )}
    </>
  );
}

/** Applies a field drop on a block, saying what happened. */
export function applyDrop(
  api: CanvasApi,
  block: DataBlock,
  target: DropTarget,
  f: { id: string; role: "dimension" | "measure" },
) {
  const res = dropOn(block, target, f, api.label);
  if (!res.ok) {
    api.notify(res.message, "error");
    return;
  }
  api.dispatch({ type: "block", id: block.id, block: res.block });
  const where = ZONE_LABEL[res.zone].toLowerCase();
  const added = zoneIds(res.block, res.zone).find((id) => !zoneIds(block, res.zone).includes(id));
  if (added) api.select(block.id, partFor(res.zone, added));
  api.notify(
    res.replaced
      ? `${api.label(added ?? f.id)} replaced ${api.label(res.replaced)} on the ${where}`
      : `${api.label(added ?? f.id)} added to ${where} of ${blockTitle(res.block, api.label)}`,
  );
}
