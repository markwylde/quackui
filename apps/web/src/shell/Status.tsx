import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { DocSlot } from "./slots";

/**
 * Facts about the active document in the 26px status bar: block counts, layout, unsaved state,
 * problems, run status; and for pages, Fit / Actual size with the zoom percentage.
 */

export type StatusTone = "ok" | "warn" | "bad" | "busy" | "info";
export type StatusItem = {
  text: ReactNode;
  tone?: StatusTone;
  onClick?: () => void;
  title?: string;
};
export type Zoom = { actual: boolean; pct: number; onChange: (actual: boolean) => void };

const DOT: Record<StatusTone, string> = {
  ok: "bg-ok",
  warn: "bg-accent-rule",
  bad: "bg-bad",
  busy: "bg-accent-rule animate-pulse",
  info: "bg-fg-4",
};

export function Status({
  items,
  right = [],
  zoom,
}: {
  items: (StatusItem | false | null | undefined)[];
  right?: ReactNode[];
  zoom?: Zoom | null;
}) {
  return (
    <DocSlot to="status">
      <StatusContent items={items} right={right} zoom={zoom} />
    </DocSlot>
  );
}

export function StatusContent({
  items,
  right = [],
  zoom,
}: {
  items: (StatusItem | false | null | undefined)[];
  right?: ReactNode[];
  zoom?: Zoom | null;
}) {
  return (
    <>
      {items.filter(Boolean).map((s, i) => {
        const it = s as StatusItem;
        const body = (
          <>
            {it.tone && (
              <span aria-hidden className={cn("size-[7px] rounded-full", DOT[it.tone])} />
            )}
            {it.text}
          </>
        );
        return it.onClick ? (
          <button
            // biome-ignore lint/suspicious/noArrayIndexKey: status facts are positional
            key={i}
            type="button"
            title={it.title}
            onClick={it.onClick}
            className="flex items-center gap-1.5 hover:underline"
          >
            {body}
          </button>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: status facts are positional
          <span key={i} title={it.title} className="flex items-center gap-1.5 whitespace-nowrap">
            {body}
          </span>
        );
      })}
      <span className="flex-1" />
      {right.map((r, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: status facts are positional
        <span key={i} className="whitespace-nowrap">
          {r}
        </span>
      ))}
      {zoom && (
        <>
          {/* biome-ignore lint/a11y/useSemanticElements: a two-button toggle, not a form fieldset */}
          <span role="group" aria-label="Page size" className="flex border border-field">
            {(["Fit", "Actual size"] as const).map((l) => {
              const on = (l === "Actual size") === zoom.actual;
              return (
                <button
                  key={l}
                  type="button"
                  aria-pressed={on}
                  onClick={() => zoom.onChange(l === "Actual size")}
                  className={cn(
                    "h-5 px-2.5",
                    on ? "bg-ink font-semibold text-white" : "bg-surface text-fg-2 hover:bg-hover",
                  )}
                >
                  {l}
                </button>
              );
            })}
          </span>
          <span className="min-w-9 text-right tabular-nums">{zoom.pct}%</span>
        </>
      )}
    </>
  );
}
