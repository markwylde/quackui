import { ArrowDown, ArrowUp } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useMemo, useRef } from "react";
import { useSearchParams } from "react-router";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

/**
 * Every File page shares one frame: a page padded 24px top and bottom, 36px left and 28px right;
 * a 24px title with a sub line and actions aligned right; filters; a bordered list; and for lists,
 * a 400px preview of the selected row with that item's main actions.
 */

export function FilePage({
  title,
  sub,
  actions,
  filters,
  children,
  preview,
  narrow,
}: {
  title: string;
  sub?: ReactNode;
  actions?: ReactNode;
  filters?: ReactNode;
  children: ReactNode;
  preview?: ReactNode;
  /** Forms and settings read better in a measured column. */
  narrow?: boolean;
}) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 max-xl:flex-col max-xl:overflow-y-auto">
      <main className="flex min-w-0 flex-1 flex-col gap-3.5 overflow-y-auto pt-6 pr-7 pb-6 pl-9 max-xl:flex-none max-xl:overflow-visible max-md:px-4 max-md:pt-5">
        <div className={cn(narrow && "max-w-3xl")}>
          <div className="flex min-h-8 flex-wrap items-center gap-x-6 gap-y-2">
            <h1 className="min-w-0 flex-1 text-2xl leading-tight font-semibold text-fg">{title}</h1>
            {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
          </div>
          {sub && <p className="mt-1 max-w-3xl text-[13px] text-fg-3">{sub}</p>}
        </div>
        {filters && <div className="flex flex-wrap items-center gap-2.5">{filters}</div>}
        <div className={cn("flex min-w-0 flex-col gap-3.5", narrow && "max-w-3xl")}>{children}</div>
      </main>
      {preview !== undefined && (
        <aside
          aria-label="Preview"
          className="flex w-[400px] shrink-0 flex-col gap-3.5 overflow-y-auto border-l border-line bg-surface px-[22px] pt-6 pb-6 max-xl:w-full max-xl:overflow-visible max-xl:border-t max-xl:border-l-0 max-md:px-4"
        >
          {preview}
        </aside>
      )}
    </div>
  );
}

/** The row the File page has selected, kept in `?selected=` so it survives reloads and links. */
export function useSelected(ids: string[]): [string | null, (id: string) => void] {
  const [params, setParams] = useSearchParams();
  const wanted = params.get("selected");
  const selected = wanted && ids.includes(wanted) ? wanted : (ids[0] ?? null);
  const select = useCallback(
    (id: string) => {
      setParams(
        (p) => {
          const n = new URLSearchParams(p);
          n.set("selected", id);
          return n;
        },
        { replace: true },
      );
    },
    [setParams],
  );
  return [selected, select];
}

export type Column<T> = {
  key: string;
  label: string;
  /** A CSS grid track, such as `minmax(0,2fr)` or `96px`. */
  width: string;
  render: (row: T) => ReactNode;
  align?: "right";
  /** Offers sorting by this column when the grid is given `sort` and `onSort`. */
  sortable?: boolean;
};

/** The column a grid is sorted by, and which way. */
export type GridSort = { key: string; dir: "asc" | "desc" };

/**
 * A selectable list. Arrow keys move the selection, Enter or double-click opens the row. Rows are
 * 9px by 14px; the selected row is tinted and outlined in the accent rule.
 */
export function DataGrid<T>({
  label,
  columns,
  rows,
  rowKey,
  rowLabel,
  selected,
  onSelect,
  onOpen,
  loading,
  empty,
  footer,
  rowAttrs,
  onRowKey,
  sort,
  onSort,
}: {
  label: string;
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  rowLabel?: (row: T) => string;
  selected: string | null;
  onSelect: (id: string) => void;
  onOpen?: (row: T) => void;
  loading?: boolean;
  empty?: ReactNode;
  footer?: ReactNode;
  /** Makes the grid a tree: each row's nesting level and, for a folder, whether it is open. */
  rowAttrs?: (row: T) => { level: number; expanded?: boolean };
  /** Handles a key on a row first; return true to skip the default Up/Down/Enter handling. */
  onRowKey?: (e: KeyboardEvent, row: T, focus: (id: string) => void) => boolean;
  /** The current order, shown on sortable column headers; the page sorts the rows. */
  sort?: GridSort;
  /** Called with a sortable column's key when its header is chosen. */
  onSort?: (key: string) => void;
}) {
  const template = columns.map((c) => c.width).join(" ");
  const refs = useRef(new Map<string, HTMLTableRowElement>());
  const keys = useMemo(() => rows.map(rowKey), [rows, rowKey]);
  const focusRow = (id: string) => refs.current.get(id)?.focus();

  // Keep the selected row in view as the selection moves, including once a row it names appears
  // (a tree folder opening to show it).
  const scrolledTo = useRef<string | null>(null);
  useEffect(() => {
    if (!keys.length) return;
    if (!selected) {
      scrolledTo.current = null;
      return;
    }
    if (scrolledTo.current === selected) return;
    const el = refs.current.get(selected);
    if (!el) return;
    scrolledTo.current = selected;
    el.scrollIntoView?.({ block: "nearest" });
  }, [selected, keys]);

  const onKey = (e: KeyboardEvent, row: T, i: number) => {
    if (onRowKey?.(e, row, focusRow)) return;
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (step) {
      e.preventDefault();
      const next = keys[Math.max(0, Math.min(keys.length - 1, i + step))];
      if (next) {
        onSelect(next);
        focusRow(next);
      }
    } else if (e.key === "Enter" && onOpen) {
      e.preventDefault();
      onOpen(row);
    }
  };

  const span = { gridColumn: "1 / -1" };
  return (
    <div className="border border-line bg-surface">
      {/* A real table laid out with CSS grid: rows keep table semantics, columns share one template. */}
      <table
        aria-label={label}
        aria-busy={loading || undefined}
        role={rowAttrs ? "treegrid" : undefined}
        className="block w-full"
      >
        <thead className="block">
          <tr
            className="grid gap-x-4 bg-chrome px-3.5 py-2 text-left text-xs font-semibold text-fg-2"
            style={{ gridTemplateColumns: template }}
          >
            {columns.map((c) => {
              const sorted = sort?.key === c.key ? sort.dir : null;
              return (
                <th
                  key={c.key}
                  scope="col"
                  aria-sort={
                    c.sortable && onSort
                      ? sorted === "asc"
                        ? "ascending"
                        : sorted === "desc"
                          ? "descending"
                          : "none"
                      : undefined
                  }
                  className={cn(
                    "block truncate font-semibold",
                    c.align === "right" && "text-right",
                  )}
                >
                  {c.sortable && onSort ? (
                    <button
                      type="button"
                      onClick={() => onSort(c.key)}
                      className={cn(
                        "inline-flex max-w-full items-center gap-1 truncate font-semibold hover:text-fg focus-visible:outline-2 focus-visible:outline-accent",
                        sorted && "text-fg",
                      )}
                    >
                      <span className="truncate">{c.label}</span>
                      {sorted === "asc" ? (
                        <ArrowUp aria-hidden className="size-3 shrink-0" />
                      ) : sorted === "desc" ? (
                        <ArrowDown aria-hidden className="size-3 shrink-0" />
                      ) : null}
                    </button>
                  ) : (
                    c.label
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className="block">
          {loading && (
            <tr className="grid border-t border-line-soft px-3.5 py-8 text-center text-fg-4">
              <td style={span}>Loading…</td>
            </tr>
          )}
          {!loading && rows.length === 0 && (
            <tr className="grid border-t border-line-soft px-6 py-10 text-center text-fg-3">
              <td style={span}>
                <div className="mx-auto flex max-w-md flex-col items-center gap-2">{empty}</div>
              </td>
            </tr>
          )}
          {rows.map((row, i) => {
            const id = keys[i] as string;
            const on = id === selected;
            const tree = rowAttrs?.(row);
            return (
              <tr
                key={id}
                ref={(el) => {
                  if (el) refs.current.set(id, el);
                  else refs.current.delete(id);
                }}
                aria-selected={on}
                aria-level={tree?.level}
                aria-expanded={tree?.expanded}
                aria-label={rowLabel?.(row)}
                tabIndex={on || (!selected && i === 0) ? 0 : -1}
                onClick={() => onSelect(id)}
                onDoubleClick={() => onOpen?.(row)}
                onKeyDown={(e) => onKey(e, row, i)}
                className={cn(
                  "grid cursor-default items-center gap-x-4 border-t border-line-soft px-3.5 py-[9px] outline-none",
                  on
                    ? "bg-selected shadow-[inset_0_0_0_1px_var(--color-accent-rule)]"
                    : "hover:bg-hover/60",
                  "focus-visible:shadow-[inset_0_0_0_2px_var(--color-accent-rule)]",
                )}
                style={{ gridTemplateColumns: template }}
              >
                {columns.map((c) => (
                  <td
                    key={c.key}
                    className={cn(
                      "flex min-w-0 flex-col gap-px",
                      c.align === "right" && "items-end text-right",
                    )}
                  >
                    {c.render(row)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      {footer}
    </div>
  );
}

/** A cell's main line and an optional quieter second line. */
export function Cell({
  main,
  sub,
  strong,
  mono,
}: {
  main: ReactNode;
  sub?: ReactNode;
  strong?: boolean;
  mono?: boolean;
}) {
  return (
    <>
      <span
        className={cn("truncate", strong && "font-medium text-fg", mono && "font-mono text-xs")}
      >
        {main}
      </span>
      {sub && <span className="truncate text-xs text-fg-3">{sub}</span>}
    </>
  );
}

/** A search box for a list, 30px tall like its filters. */
export function FilterInput({
  label,
  value,
  onChange,
  placeholder = "Filter by name",
  maxLength,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  maxLength?: number;
}) {
  return (
    <input
      type="search"
      aria-label={label}
      placeholder={placeholder}
      maxLength={maxLength}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="h-[30px] w-60 border border-field bg-surface px-2.5 text-[13px] text-fg placeholder:text-fg-muted focus:border-fg-4 focus:outline-2 focus:outline-offset-0 focus:outline-accent/60"
    />
  );
}

/** A labelled native select for list filters. */
export function FilterSelect({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  children: ReactNode;
}) {
  return (
    <label className="flex items-center gap-1.5 text-fg-2">
      {label}
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-[30px] max-w-56 border border-field bg-surface pr-6 pl-1.5 text-[13px] text-fg focus:border-fg-4 focus:outline-2 focus:outline-offset-0 focus:outline-accent/60"
      >
        {children}
      </select>
    </label>
  );
}

/* Preview pane parts. */

export function PreviewHeader({
  title,
  badge,
  meta,
}: {
  title: string;
  /** A label and tone, or a ready-made badge (such as a run status with its icon). */
  badge?: { label: string; tone: BadgeTone } | ReactNode;
  meta?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex min-h-8 flex-wrap items-center gap-2.5">
        <h2 className="text-lg leading-snug font-semibold text-fg">{title}</h2>
        {badge && typeof badge === "object" && "label" in badge && "tone" in badge ? (
          <Badge tone={badge.tone as BadgeTone}>{badge.label as ReactNode}</Badge>
        ) : (
          badge
        )}
      </div>
      {meta && <p className="text-[13px] text-fg-3">{meta}</p>}
    </div>
  );
}

export function PreviewActions({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap gap-2">{children}</div>;
}

export function PreviewSection({
  title,
  children,
  empty,
}: {
  title: string;
  children?: ReactNode;
  empty?: string;
}) {
  return (
    <section className="flex flex-col gap-[5px] border-t border-line-soft pt-3">
      <h3 className="text-[11px] font-semibold tracking-[0.04em] text-fg-4 uppercase">{title}</h3>
      {children ?? <p className="text-[12.5px] text-fg-4">{empty}</p>}
    </section>
  );
}

export function PreviewRow({
  k,
  v,
  mono,
  onClick,
}: {
  k: ReactNode;
  v?: ReactNode;
  mono?: boolean;
  onClick?: () => void;
}) {
  const key = <span className={cn("truncate text-fg", mono && "font-mono text-xs")}>{k}</span>;
  return (
    <div className="flex items-baseline justify-between gap-3 text-[12.5px]">
      {onClick ? (
        <button
          type="button"
          onClick={onClick}
          className="min-w-0 truncate text-left hover:underline"
        >
          {key}
        </button>
      ) : (
        key
      )}
      {v !== undefined && (
        <span className="shrink-0 text-right whitespace-nowrap text-fg-3">{v}</span>
      )}
    </div>
  );
}

/** Nothing selected yet, or an empty list: the preview says what would show here. */
export function PreviewEmpty({ children }: { children: ReactNode }) {
  return <p className="pt-10 text-center text-[13px] leading-relaxed text-fg-4">{children}</p>;
}
