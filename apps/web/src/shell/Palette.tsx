import * as D from "@radix-ui/react-dialog";
import { useQuery } from "@tanstack/react-query";
import {
  Boxes,
  CornerDownLeft,
  Database,
  FileBarChart2,
  type LucideIcon,
  Search,
} from "lucide-react";
import { type KeyboardEvent, type RefObject, useEffect, useMemo, useState } from "react";
import { REPORTS_KEY } from "@/components/report/hooks";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useShell } from "./context";
import type { Command } from "./Ribbon";

/**
 * Search and commands (Ctrl/Cmd+K): reports, models and sources by name, and the commands of
 * the active document's ribbon (which include its model's fields while editing). Enter opens or
 * runs the highlighted result.
 */

type Result = {
  key: string;
  group: string;
  label: string;
  hint?: string;
  icon: LucideIcon;
  run: () => void;
};

/** Every word typed appears somewhere in the text, in any order. */
export function matches(query: string, text: string): boolean {
  const t = text.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => t.includes(w));
}

const GROUP_ORDER = ["Commands", "Reports", "Models", "Sources"];
const LIMIT = 8;

export function Palette({
  open,
  onClose,
  commands,
}: {
  open: boolean;
  onClose: () => void;
  commands: RefObject<Command[]>;
}) {
  const shell = useShell();
  const [q, setQ] = useState("");
  const [index, setIndex] = useState(0);
  const reports = useQuery({ queryKey: REPORTS_KEY, queryFn: api.listReports, enabled: open });
  const models = useQuery({ queryKey: ["models"], queryFn: api.listModels, enabled: open });
  const sources = useQuery({ queryKey: ["sources"], queryFn: api.listSources, enabled: open });

  useEffect(() => {
    if (open) {
      setQ("");
      setIndex(0);
    }
  }, [open]);

  const results = useMemo(() => {
    if (!open) return [];
    const done = (fn: () => void) => () => {
      onClose();
      fn();
    };
    const out: Result[] = [];
    const cmds = (commands.current ?? []).filter(
      (c) => !c.disabled && (c.run || c.href) && matches(q, `${c.label} ${c.keywords ?? ""}`),
    );
    for (const c of q ? cmds.slice(0, LIMIT) : [])
      out.push({
        key: `cmd:${c.id}`,
        group: "Commands",
        label: c.label,
        hint: c.shortcut,
        icon: c.icon,
        run: done(() => c.run?.()),
      });
    const take = <T,>(xs: T[] | undefined, name: (x: T) => string) =>
      (xs ?? []).filter((x) => matches(q, name(x))).slice(0, q ? LIMIT : 4);
    for (const r of take(reports.data, (x) => x.name))
      out.push({
        key: `report:${r.id}`,
        group: "Reports",
        label: r.name,
        hint: r.model.name,
        icon: FileBarChart2,
        run: done(() => shell.openDoc({ kind: "report", ref: r.id }, "read")),
      });
    for (const m of take(models.data, (x) => x.name))
      out.push({
        key: `model:${m.id}`,
        group: "Models",
        label: m.name,
        hint: m.status === "needs_review" ? "Needs review" : `v${m.currentVersion}`,
        icon: Boxes,
        run: done(() => shell.openDoc({ kind: "model", ref: m.id }, "read")),
      });
    for (const s of take(sources.data?.sources, (x) => x.name))
      out.push({
        key: `source:${s.id}`,
        group: "Sources",
        label: s.name,
        hint:
          s.location === "data"
            ? (s.relativePath ?? "")
            : s.location === "postgres"
              ? "Postgres"
              : "Uploaded",
        icon: Database,
        run: done(() => shell.openDoc({ kind: "source", ref: s.id }, "read")),
      });
    return out.sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group));
  }, [open, q, commands, reports.data, models.data, sources.data, shell, onClose]);

  const clamped = Math.min(index, Math.max(0, results.length - 1));
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setIndex((clamped + step + results.length) % Math.max(1, results.length));
    } else if (e.key === "Enter") {
      e.preventDefault();
      results[clamped]?.run();
    }
  };

  let lastGroup = "";
  return (
    <D.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-40 bg-[#1c1b18]/25" />
        <D.Content
          aria-label="Search"
          className="fixed top-14 left-1/2 z-50 flex w-[min(560px,calc(100vw-2rem))] -translate-x-1/2 flex-col border border-fg-faint bg-surface text-[13px] text-fg shadow-[0_18px_48px_rgb(0_0_0/0.25)] focus:outline-none"
          onKeyDown={onKey}
        >
          <D.Title className="sr-only">Search</D.Title>
          <D.Description className="sr-only">
            Find reports, models, sources and commands
          </D.Description>
          <div className="flex h-10 items-center gap-2 border-b border-line px-3 focus-within:shadow-[inset_0_0_0_2px_var(--color-accent-rule)]">
            <Search aria-hidden className="size-4 text-fg-4" strokeWidth={2} />
            <input
              // biome-ignore lint/a11y/noAutofocus: the palette exists to be typed into
              autoFocus
              role="combobox"
              aria-expanded
              aria-controls="palette-results"
              aria-activedescendant={results[clamped] ? `palette-${clamped}` : undefined}
              aria-label="Search reports, models, sources and commands"
              placeholder="Search reports, models, fields and commands"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setIndex(0);
              }}
              className="h-full flex-1 bg-transparent text-[13px] outline-none! placeholder:text-fg-muted"
            />
          </div>
          <div
            id="palette-results"
            role="listbox"
            aria-label="Results"
            className="max-h-[360px] overflow-y-auto py-1"
          >
            {results.length === 0 && (
              <p className="px-4 py-6 text-center text-fg-4">
                {q ? `Nothing matches “${q}”.` : "Type to search."}
              </p>
            )}
            {results.map((r, i) => {
              const heading = r.group !== lastGroup ? r.group : null;
              lastGroup = r.group;
              return (
                <div key={r.key}>
                  {heading && (
                    <div className="px-3 pt-2 pb-1 text-[11px] font-semibold text-fg-4">
                      {heading}
                    </div>
                  )}
                  <div
                    id={`palette-${i}`}
                    role="option"
                    aria-selected={i === clamped}
                    tabIndex={-1}
                    onMouseMove={() => setIndex(i)}
                    onClick={r.run}
                    onKeyDown={() => {}}
                    className={cn(
                      "mx-1 flex h-8 cursor-default items-center gap-2.5 px-2.5",
                      i === clamped &&
                        "bg-selected shadow-[inset_0_0_0_1px_var(--color-accent-rule)]",
                    )}
                  >
                    <r.icon aria-hidden className="size-3.5 shrink-0 text-fg-3" strokeWidth={1.8} />
                    <span className="truncate">{r.label}</span>
                    <span className="flex-1" />
                    {r.hint && <span className="truncate text-xs text-fg-4">{r.hint}</span>}
                    {i === clamped && (
                      <CornerDownLeft aria-hidden className="size-3 shrink-0 text-fg-4" />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
