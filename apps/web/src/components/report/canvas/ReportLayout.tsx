import { readingOrder, toPixels } from "@quackui/report";
import {
  type Block,
  GRID_COLUMNS,
  GRID_ROW,
  GUTTER,
  type ReportLayout as Layout,
  PAGE_WIDTH,
} from "@quackui/shared";
import { type ReactNode, useEffect, useRef, useState } from "react";

/** The smallest a free-form page is drawn before it scrolls instead. */
export const MIN_FIT = 0.5;

/** A free-form page's scale for an available width: fit, between half and actual size. */
export function fitScale(width: number): number {
  if (!width) return 1;
  return Math.min(1, Math.max(MIN_FIT, width / PAGE_WIDTH));
}

/** The width of an element, kept up to date as it resizes. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return { ref, width };
}

/** True below 768px wide: grid blocks stack in reading order. */
export function useNarrow(): boolean {
  const query = "(max-width: 767px)";
  const get = () => typeof window !== "undefined" && !!window.matchMedia?.(query).matches;
  const [narrow, setNarrow] = useState(get);
  useEffect(() => {
    const m = window.matchMedia?.(query);
    if (!m) return;
    const on = () => setNarrow(m.matches);
    m.addEventListener?.("change", on);
    return () => m.removeEventListener?.("change", on);
  }, []);
  return narrow;
}

/** The page height (px) a set of blocks needs. */
export function pageHeight(blocks: Block[], layout: Layout): number {
  return blocks.reduce((m, b) => {
    const r = toPixels(b.layout, layout.mode);
    return Math.max(m, r.y + r.h);
  }, 0);
}

/**
 * Lays out a report's blocks as saved (read-only). Free-form keeps its page at every width,
 * scaled down to fit (to half size, then scrolling). Grid is a 12-column CSS grid that stacks in
 * reading order on narrow screens. Each block is isolated, so nothing in it (a fixed header, say)
 * is drawn over a block in front of it.
 */
export function ReportLayoutView({
  blocks,
  layout,
  render,
  actual,
  onFit,
  pageOf = blocks,
}: {
  blocks: Block[];
  layout: Layout;
  render: (b: Block) => ReactNode;
  /** The blocks that size a free-form page, when not all of them are drawn. */
  pageOf?: Block[];
  /** When given, the page size is controlled from outside (the status bar) and no toggle shows. */
  actual?: boolean;
  /** Reports the fit scale of a free-form page as the available width changes. */
  onFit?: (fit: number) => void;
}) {
  const narrow = useNarrow();
  if (layout.mode === "free")
    return (
      <FreeFormView
        blocks={blocks}
        pageOf={pageOf}
        layout={layout}
        render={render}
        actual={actual}
        onFit={onFit}
      />
    );
  if (narrow) {
    const order = readingOrder(blocks.map((b) => b.layout));
    return (
      <div className="flex flex-col gap-4" data-layout="stack">
        {order.map((i) => {
          const b = blocks[i] as Block;
          return (
            <div key={b.id} className="isolate min-h-60">
              {render(b)}
            </div>
          );
        })}
      </div>
    );
  }
  if (layout.mode === "grid")
    return (
      <div
        data-layout="grid"
        className="grid [&_.block-scroll]:max-h-none"
        style={{
          gridTemplateColumns: `repeat(${GRID_COLUMNS}, minmax(0, 1fr))`,
          gridAutoRows: `${GRID_ROW}px`,
          columnGap: GUTTER,
        }}
      >
        {blocks.map((b) => (
          <div
            key={b.id}
            data-block-id={b.id}
            className="isolate min-h-0 pb-4"
            style={{
              gridColumn: `${b.layout.x + 1} / span ${b.layout.w}`,
              gridRow: `${b.layout.y + 1} / span ${b.layout.h}`,
            }}
          >
            {render(b)}
          </div>
        ))}
      </div>
    );
  return null;
}

function FreeFormView({
  blocks,
  layout,
  render,
  actual: controlled,
  onFit,
  pageOf,
}: {
  blocks: Block[];
  pageOf: Block[];
  layout: Layout;
  render: (b: Block) => ReactNode;
  actual?: boolean;
  onFit?: (fit: number) => void;
}) {
  const { ref, width } = useWidth();
  const [own, setActual] = useState(false);
  const actual = controlled ?? own;
  const fit = fitScale(width);
  const scale = actual ? 1 : fit;
  useEffect(() => {
    if (width) onFit?.(fit);
  }, [fit, width, onFit]);
  const height = pageHeight(pageOf, layout);
  return (
    <div ref={ref} className="min-w-0">
      {controlled === undefined && fit < 1 && (
        // biome-ignore lint/a11y/useSemanticElements: a two-button toggle, not a form fieldset
        <div role="group" aria-label="Page size" className="mb-2 flex items-center gap-2 text-xs">
          <span className="text-stone-500">{Math.round(scale * 100)}%</span>
          {(["Fit", "Actual size"] as const).map((l) => {
            const on = (l === "Actual size") === actual;
            return (
              <button
                key={l}
                type="button"
                aria-pressed={on}
                onClick={() => setActual(l === "Actual size")}
                className={
                  on
                    ? "rounded-md bg-stone-200 px-2 py-0.5 font-medium text-stone-900"
                    : "rounded-md px-2 py-0.5 text-stone-600 hover:bg-stone-100"
                }
              >
                {l}
              </button>
            );
          })}
        </div>
      )}
      <div className="overflow-x-auto pb-2" data-testid="page-scroll">
        {/* Sized to the scaled page and clipped, so the transform adds no scroll area. */}
        <div
          className="relative overflow-hidden"
          style={{ width: PAGE_WIDTH * scale, height: height * scale }}
        >
          <div
            data-layout="free"
            data-scale={scale}
            className="absolute top-0 left-0 origin-top-left [&_.block-scroll]:max-h-none"
            style={{
              width: PAGE_WIDTH,
              height,
              transform: scale === 1 ? undefined : `scale(${scale})`,
            }}
          >
            {blocks.map((b) => (
              <div
                key={b.id}
                data-block-id={b.id}
                className="absolute isolate"
                style={{ left: b.layout.x, top: b.layout.y, width: b.layout.w, height: b.layout.h }}
              >
                {render(b)}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
