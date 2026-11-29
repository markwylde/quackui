import type { ReportTab } from "@quackui/shared";
import { AlertTriangle, Plus, Rows3 } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/** What an editor can do to tabs; without it the bar only switches. */
export type TabEditing = {
  add: () => void;
  /** Why no tab can be added now. */
  addProblem: string | null;
  /** Renames a tab; a message says why it was refused. */
  rename: (tab: ReportTab, name: string) => string | null;
  move: (tab: ReportTab, by: -1 | 1) => void;
  remove: (tab: ReportTab) => void;
  menu: (tab: ReportTab, at: { x: number; y: number }, rename: () => void) => void;
};

/** The report's tabs: arrows, Home and End move between them, as one tab stop. */
export function TabBar({
  tabs,
  active,
  onSelect,
  errors,
  panelId,
  edit,
  className,
}: {
  tabs: ReportTab[];
  active: string;
  onSelect: (id: string) => void;
  /** Tabs with a block in error. */
  errors?: ReadonlySet<string>;
  /** The id of the element that shows the tab's page. */
  panelId: string;
  edit?: TabEditing;
  className?: string;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const focus = (id: string) =>
    requestAnimationFrame(() =>
      list.current?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(id)}"]`)?.focus(),
    );
  const pick = (id: string) => {
    onSelect(id);
    focus(id);
  };
  const onKey = (e: KeyboardEvent, tab: ReportTab) => {
    const i = tabs.indexOf(tab);
    const to =
      e.key === "ArrowRight"
        ? tabs[(i + 1) % tabs.length]
        : e.key === "ArrowLeft"
          ? tabs[(i - 1 + tabs.length) % tabs.length]
          : e.key === "Home"
            ? tabs[0]
            : e.key === "End"
              ? tabs.at(-1)
              : undefined;
    if (edit && e.altKey && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
      e.preventDefault();
      edit.move(tab, e.key === "ArrowRight" ? 1 : -1);
      focus(tab.id);
    } else if (to) {
      e.preventDefault();
      pick(to.id);
    } else if (edit && e.key === "F2") {
      e.preventDefault();
      setRenaming(tab.id);
    } else if (edit && e.key === "Delete") {
      e.preventDefault();
      edit.remove(tab);
    } else if (edit && (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))) {
      e.preventDefault();
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      edit.menu(tab, { x: r.left + 8, y: r.bottom }, () => setRenaming(tab.id));
    }
  };
  return (
    <div className={cn("flex min-w-0 items-end border-b border-line", className)}>
      <div
        ref={list}
        role="tablist"
        aria-label="Report tabs"
        className="flex min-w-0 items-end overflow-x-auto"
      >
        {tabs.map((tab) => {
          const on = tab.id === active;
          const bad = errors?.has(tab.id) ?? false;
          if (edit && renaming === tab.id)
            return (
              <RenameTab
                key={tab.id}
                tab={tab}
                rename={edit.rename}
                onClose={(refocus) => {
                  setRenaming(null);
                  if (refocus) focus(tab.id);
                }}
              />
            );
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`${panelId}-${tab.id}`}
              data-tab={tab.id}
              aria-selected={on}
              aria-controls={on ? panelId : undefined}
              tabIndex={on ? 0 : -1}
              title={edit ? `${tab.name} (F2 renames, Alt+arrows move, Delete removes)` : undefined}
              onClick={() => onSelect(tab.id)}
              onDoubleClick={() => edit && setRenaming(tab.id)}
              onKeyDown={(e) => onKey(e, tab)}
              onContextMenu={(e) => {
                if (!edit) return;
                e.preventDefault();
                onSelect(tab.id);
                edit.menu(tab, { x: e.clientX, y: e.clientY }, () => setRenaming(tab.id));
              }}
              className={cn(
                "flex h-8 max-w-56 shrink-0 items-center gap-1.5 px-3 text-[13px] whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-accent-rule focus-visible:ring-inset",
                on
                  ? "font-semibold text-fg shadow-[inset_0_-2px_0_var(--color-accent-rule)]"
                  : "text-fg-2 hover:bg-hover",
              )}
            >
              {tab.section && <Rows3 aria-hidden className="size-3.5 shrink-0 text-fg-4" />}
              <span className="truncate">{tab.name}</span>
              {bad && (
                <>
                  <AlertTriangle aria-hidden className="size-3.5 shrink-0 text-bad" />
                  <span className="sr-only">(has errors)</span>
                </>
              )}
            </button>
          );
        })}
      </div>
      {edit && (
        <button
          type="button"
          aria-label="Add tab"
          title={edit.addProblem ?? "Add tab"}
          disabled={!!edit.addProblem}
          onClick={edit.add}
          className="flex size-8 shrink-0 items-center justify-center text-fg-3 hover:bg-hover disabled:opacity-40"
        >
          <Plus aria-hidden className="size-4" />
        </button>
      )}
    </div>
  );
}

function RenameTab({
  tab,
  rename,
  onClose,
}: {
  tab: ReportTab;
  rename: TabEditing["rename"];
  /** `refocus` unless focus has already gone elsewhere. */
  onClose: (refocus: boolean) => void;
}) {
  const [name, setName] = useState(tab.name);
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const closed = useRef(false);
  useEffect(() => input.current?.select(), []);
  const close = (refocus: boolean) => {
    if (closed.current) return;
    closed.current = true;
    onClose(refocus);
  };
  const commit = (leaving: boolean) => {
    if (closed.current) return;
    const why = name.trim() === tab.name ? null : rename(tab, name);
    if (!why || leaving) close(!leaving);
    else setProblem(why);
  };
  return (
    <span className="relative flex h-8 items-center px-1">
      <input
        ref={input}
        // biome-ignore lint/a11y/noAutofocus: the person just asked to rename this tab
        autoFocus
        aria-label="Tab name"
        aria-invalid={!!problem}
        value={name}
        maxLength={100}
        onChange={(e) => {
          setName(e.target.value);
          setProblem(null);
        }}
        onBlur={() => commit(true)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") commit(false);
          else if (e.key === "Escape") close(true);
        }}
        className="h-6 w-36 border border-line bg-surface dark:border-field px-1.5 text-[13px]"
      />
      {problem && (
        <span role="alert" className="ml-1.5 text-xs whitespace-nowrap text-bad">
          {problem}
        </span>
      )}
    </span>
  );
}
