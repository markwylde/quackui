import { Minus } from "lucide-react";
import { type ReactNode, useId, useLayoutEffect } from "react";
import { createPortal } from "react-dom";
import { useNarrow } from "@/components/report/canvas/ReportLayout";
import { cn } from "@/lib/utils";
import { useDoc, useHost, useHostRef, useSlotsApi, useSlotsVersion } from "./slots";
import { type PaneSide, useWorkspace, useWorkspaceState } from "./workspace";

/**
 * A docked pane's content, declared by the active document: Fields and Outline on the left,
 * Properties on the right, History, Schedules and Log at the bottom. Every pane shares one
 * 30px tab header, the same one document tabs use.
 */

export type PaneTab = {
  id: string;
  label: string;
  count?: number;
  /** Counts that need attention (failures, things to check) show in the accent. */
  alert?: boolean;
  content: ReactNode;
};

export function PaneSlot({
  side,
  tabs,
  tab,
  onTab,
}: {
  side: PaneSide;
  tabs: PaneTab[];
  tab?: string;
  onTab?: (id: string) => void;
}) {
  const doc = useDoc();
  const owner = useId();
  const slots = useSlotsApi();
  const narrow = useNarrow();
  const positions = useWorkspaceState((s) => s.tabPositions);
  const home = useWorkspaceState((s) => s.placement[side]);
  const hidden = useWorkspaceState((s) => s.panes[side].hidden);
  const prefix = `${doc.kind}:${side}:`;
  const visible = doc.active && !hidden;
  useLayoutEffect(() => {
    if (!visible) return;
    return slots.register(
      owner,
      tabs.map(({ id, label, count, alert }) => ({
        id,
        label,
        count,
        alert,
        key: prefix + id,
        side,
        position: narrow ? side : (positions[prefix + id] ?? home),
        choose: () => onTab?.(id),
      })),
    );
  }, [visible, slots, owner, tabs, prefix, side, home, positions, narrow, onTab]);
  useLayoutEffect(() => {
    if (visible && tab) {
      const tool = slots.tools().find((t) => t.key === prefix + tab);
      if (tool) slots.selectTool(tool.position, tool.key);
    }
  }, [visible, slots, tab, prefix]);
  return (
    visible &&
    tabs.map((t) => (
      <ToolContent key={t.id} name={prefix + t.id}>
        {t.content}
      </ToolContent>
    ))
  );
}

function ToolContent({ name, children }: { name: string; children: ReactNode }) {
  const host = useHost(`tool:${name}`);
  return host && createPortal(children, host);
}

export function PaneFrame({ side: position }: { side: PaneSide }) {
  const slots = useSlotsApi();
  useSlotsVersion();
  const ws = useWorkspace();
  const ids = useId();
  const tabs = slots
    .tools()
    .filter((t) => t.position === position)
    .sort(
      (a, b) =>
        Number(b.side === position) - Number(a.side === position) || a.side.localeCompare(b.side),
    );
  const current = tabs.find((t) => t.key === slots.activeTool(position)) ?? tabs[0];
  const body = useHostRef(`tool:${current?.key ?? position}`);
  if (!current) return null;
  const name =
    position === "left" ? "Left pane" : position === "right" ? "Right pane" : "Bottom pane";
  return (
    <section
      aria-label={tabs.map((t) => t.label).join(", ")}
      className="flex h-full min-h-0 flex-col bg-surface"
    >
      <div className="flex h-[30px] shrink-0 items-stretch border-b border-line-strip bg-strip text-xs">
        <div
          role="tablist"
          aria-label={name}
          className="flex min-w-0 items-stretch overflow-x-auto [scrollbar-width:none]"
        >
          {tabs.map((t) => {
            const on = t.key === current.key;
            return (
              <button
                key={t.key}
                type="button"
                role="tab"
                id={`${ids}-${t.id}`}
                aria-selected={on}
                aria-controls={`${ids}-body`}
                onClick={() => {
                  t.choose?.();
                  slots.selectTool(position, t.key);
                }}
                className={cn(
                  "flex items-center gap-[7px] border-r border-line-strip pr-2 pl-3 whitespace-nowrap",
                  on
                    ? "bg-surface font-semibold text-fg shadow-[inset_0_2px_0_var(--color-accent-rule)]"
                    : "text-fg-3 hover:bg-hover",
                )}
              >
                {t.label}
                {t.count !== undefined && (
                  <span
                    className={cn(
                      "min-w-4 px-[5px] text-center text-[11px] font-normal",
                      t.alert ? "bg-tint text-accent-deep" : "bg-chrome text-fg-3",
                    )}
                  >
                    {t.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <span className="flex-1" />

        <button
          type="button"
          title={`Hide ${current?.label ?? "pane"} (View tab brings it back)`}
          aria-label={`Hide ${name.toLowerCase()}`}
          onClick={() => ws.setPane(current.side, { hidden: true })}
          className="flex w-7 items-center justify-center text-fg-4 hover:bg-hover hover:text-fg"
        >
          <Minus className="size-3.5" strokeWidth={2} />
        </button>
      </div>
      <div
        id={`${ids}-body`}
        ref={body}
        role="tabpanel"
        aria-labelledby={current ? `${ids}-${current.id}` : undefined}
        className="min-h-0 flex-1 overflow-auto"
      ></div>
    </section>
  );
}

/** A small titled block inside a pane, ruled off from the one above. */
export function PaneSection({
  title,
  children,
  action,
  className,
}: {
  title?: string;
  children: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("border-b border-line-soft px-3 py-2.5 last:border-b-0", className)}>
      {(title || action) && (
        <div className="mb-1.5 flex items-center gap-2">
          {title && (
            <h3 className="flex-1 text-[11px] font-semibold tracking-[0.04em] text-fg-4 uppercase">
              {title}
            </h3>
          )}
          {action}
        </div>
      )}
      {children}
    </div>
  );
}

/** Quiet centred text for a pane or region with nothing to show yet. */
export function PaneEmpty({ children }: { children: ReactNode }) {
  return <p className="px-4 py-6 text-center text-xs leading-relaxed text-fg-4">{children}</p>;
}

/** A selectable row in a pane list: 28px tall, inset 12px like pane sections. */
export function PaneItem({
  selected,
  onClick,
  icon,
  label,
  trail,
  title,
  depth = 0,
}: {
  selected?: boolean;
  onClick?: () => void;
  icon?: ReactNode;
  label: ReactNode;
  trail?: ReactNode;
  title?: string;
  depth?: number;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-current={selected || undefined}
      onClick={onClick}
      style={depth ? { paddingLeft: 12 + depth * 16 } : undefined}
      className={cn(
        "flex h-7 w-full items-center gap-2 px-3 text-left text-xs",
        selected
          ? "bg-selected font-semibold text-fg shadow-[inset_2px_0_0_var(--color-accent-rule)]"
          : "text-fg-2 hover:bg-hover",
      )}
    >
      {icon && <span className="flex shrink-0 text-fg-4 [&_svg]:size-3.5">{icon}</span>}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {trail && <span className="shrink-0 text-[11px] font-normal text-fg-4">{trail}</span>}
    </button>
  );
}
