import {
  type Calculation,
  type Dimension,
  type Hierarchy,
  type Measure,
  type ModelDefinition,
  type ModelTable,
  refKey,
} from "@quackui/shared";
import {
  Calendar,
  ChevronDown,
  ChevronRight,
  Hash,
  Layers,
  Sigma,
  SquareFunction,
  ToggleLeft,
  Type,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { fieldDrag } from "@/lib/fieldDrag";
import { cn } from "@/lib/utils";

/** Drag payload type for fields dropped onto report blocks. */
export const FIELD_DRAG_MIME = "application/x-quackui-field";

export type FieldItem =
  | { kind: "dimension"; item: Dimension }
  | { kind: "measure"; item: Measure }
  | { kind: "hierarchy"; item: Hierarchy }
  | { kind: "calculation"; item: Calculation };

const AGG_LABEL: Record<Measure["aggregation"], string> = {
  sum: "Sum",
  avg: "Avg",
  min: "Min",
  max: "Max",
  count: "Count",
  count_distinct: "Distinct",
};

const KIND_ICON = { text: Type, number: Hash, date: Calendar, boolean: ToggleLeft } as const;

/** One folder per table (or explicit folder), with hierarchies nested and measures marked. */
export type Folder = {
  key: string;
  label: string;
  role: ModelTable["role"];
  hierarchies: { hierarchy: Hierarchy; levels: Dimension[] }[];
  dimensions: Dimension[];
  measures: Measure[];
};

export function buildFolders(def: ModelDefinition): Folder[] {
  const tables = def.tables.filter((t) => t.role !== "ignored");
  const byKey = new Map<string, Folder>();
  const folderFor = (table: ModelTable["ref"], explicit?: string): Folder | undefined => {
    const t = tables.find((x) => refKey(x.ref) === refKey(table));
    if (!t) return undefined;
    const key = explicit && explicit !== t.label ? `folder:${explicit}` : refKey(t.ref);
    let f = byKey.get(key);
    if (!f) {
      f = {
        key,
        label: explicit ?? t.label,
        role: t.role,
        hierarchies: [],
        dimensions: [],
        measures: [],
      };
      byKey.set(key, f);
    }
    return f;
  };
  for (const t of tables) folderFor(t.ref);
  const dims = new Map(def.dimensions.map((d) => [d.id, d]));
  const inHierarchy = new Set<string>();
  for (const h of def.hierarchies) {
    const levels = h.levels.map((id) => dims.get(id)).filter((d): d is Dimension => !!d);
    const finest = levels[levels.length - 1];
    if (!finest) continue;
    const f = folderFor(finest.table, finest.folder);
    if (!f) continue;
    f.hierarchies.push({ hierarchy: h, levels });
    for (const l of levels) if (refKey(l.table) === refKey(finest.table)) inHierarchy.add(l.id);
  }
  for (const d of def.dimensions) {
    if (inHierarchy.has(d.id)) continue;
    folderFor(d.table, d.folder)?.dimensions.push(d);
  }
  for (const m of def.measures) folderFor(m.table, m.folder)?.measures.push(m);
  const rank = { fact: 0, dimension: 1, ignored: 2 };
  return [...byKey.values()]
    .filter((f) => f.dimensions.length || f.measures.length || f.hierarchies.length)
    .sort((a, b) => rank[a.role] - rank[b.role] || a.label.localeCompare(b.label));
}

function Row({
  icon,
  label,
  extra,
  onClick,
  problem,
  depth = 0,
  drag,
}: {
  /** When set, the row can be dragged onto report drop zones. */
  drag?: { kind: "dimension" | "measure" | "hierarchy"; id: string };
  icon: ReactNode;
  label: string;
  extra?: ReactNode;
  onClick?: () => void;
  problem?: string;
  depth?: number;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        disabled={!onClick && !drag}
        draggable={!!drag}
        onDragEnd={drag ? () => fieldDrag.end() : undefined}
        onDragStart={
          drag
            ? (e) => {
                e.dataTransfer.setData(FIELD_DRAG_MIME, JSON.stringify(drag));
                fieldDrag.start(drag);
                e.dataTransfer.effectAllowed = "copy";
              }
            : undefined
        }
        title={problem}
        style={{ paddingLeft: 12 + depth * 16 }}
        className={cn(
          "flex h-7 w-full items-center gap-2 pr-3 text-left text-xs text-fg-2 disabled:cursor-default",
          (onClick || drag) && "hover:bg-hover hover:text-fg",
          drag && "cursor-grab",
          problem && "text-bad",
        )}
      >
        <span className="flex shrink-0 text-fg-4 [&_svg]:size-3.5">{icon}</span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {extra}
      </button>
    </li>
  );
}

const closedKey = (stateKey: string) => `quackui.fields.closed.${stateKey}`;

function readClosed(stateKey: string | undefined): Set<string> {
  if (!stateKey) return new Set();
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(closedKey(stateKey)) ?? "[]");
    return new Set(
      Array.isArray(saved) ? saved.filter((k): k is string => typeof k === "string") : [],
    );
  } catch {
    return new Set();
  }
}

export function FieldTree({
  definition,
  problems,
  onSelect,
  className,
  draggable,
  stateKey,
  calculations,
  onCalculation,
  addCalculation,
}: {
  /** The report's own calculations, listed after the model's. */
  calculations?: readonly Calculation[];
  /** Opens a calculation (to edit, or to read its formula). */
  onCalculation?: (c: Calculation) => void;
  /** Offers "New calculation" at the top of the Calculations folder. */
  addCalculation?: () => void;
  /** Remembers which folders are collapsed on this device, under this key (the model's id). */
  stateKey?: string;
  /** Rows can be dragged onto report drop zones. */
  draggable?: boolean;
  definition: ModelDefinition;
  /** itemId -> problem message; those items are highlighted. */
  problems?: Map<string, string>;
  onSelect?: (field: FieldItem) => void;
  className?: string;
}) {
  const folders = buildFolders(definition);
  const [closed, setClosed] = useState<Set<string>>(() => readClosed(stateKey));
  const toggle = (k: string) => {
    const n = new Set(closed);
    if (n.has(k)) n.delete(k);
    else n.add(k);
    setClosed(n);
    if (!stateKey) return;
    try {
      if (n.size) localStorage.setItem(closedKey(stateKey), JSON.stringify([...n]));
      else localStorage.removeItem(closedKey(stateKey));
    } catch {
      /* Storage is optional. */
    }
  };
  const select = (f: FieldItem) => (onSelect ? () => onSelect(f) : undefined);
  const calcs = [
    ...(definition.calculations ?? []).map((c) => ({ c, scope: "Model" })),
    ...(calculations ?? []).map((c) => ({ c, scope: "Report" })),
  ];
  const calcOpen = !closed.has("calculations");
  return (
    <ul aria-label="Fields" className={cn("py-1", className)}>
      {(calcs.length > 0 || addCalculation) && (
        <li>
          <button
            type="button"
            onClick={() => toggle("calculations")}
            aria-expanded={calcOpen}
            className="flex h-7 w-full items-center gap-1.5 px-2 text-left text-xs font-semibold text-fg hover:bg-hover"
          >
            {calcOpen ? (
              <ChevronDown className="size-3.5 text-fg-4" />
            ) : (
              <ChevronRight className="size-3.5 text-fg-4" />
            )}
            Calculations
          </button>
          {calcOpen && (
            <ul className="ml-[15px] border-l border-line-soft">
              {addCalculation && (
                <Row icon={<SquareFunction />} label="New calculation…" onClick={addCalculation} />
              )}
              {calcs.map(({ c, scope }) => (
                <Row
                  key={c.id}
                  icon={
                    <SquareFunction
                      aria-label="Calculated"
                      className={c.role === "measure" ? "text-accent-deep" : undefined}
                    />
                  }
                  label={c.label}
                  problem={problems?.get(c.id)}
                  onClick={
                    onCalculation
                      ? () => onCalculation(c)
                      : select({ kind: "calculation", item: c })
                  }
                  drag={draggable ? { kind: c.role, id: c.id } : undefined}
                  extra={
                    <span className="text-[11px] text-fg-4">
                      {scope} {c.role === "measure" ? "measure" : "dimension"}
                    </span>
                  }
                />
              ))}
            </ul>
          )}
        </li>
      )}
      {folders.map((f) => {
        const open = !closed.has(f.key);
        return (
          <li key={f.key}>
            <button
              type="button"
              onClick={() => toggle(f.key)}
              aria-expanded={open}
              className="flex h-7 w-full items-center gap-1.5 px-2 text-left text-xs font-semibold text-fg hover:bg-hover"
            >
              {open ? (
                <ChevronDown className="size-3.5 text-fg-4" />
              ) : (
                <ChevronRight className="size-3.5 text-fg-4" />
              )}
              {f.label}
              <span className="text-[11px] font-normal text-fg-4">
                {f.role === "fact" ? "fact" : ""}
              </span>
            </button>
            {open && (
              <ul className="ml-[15px] border-l border-line-soft">
                {f.measures.map((m) => (
                  <Row
                    key={m.id}
                    icon={<Sigma className="text-accent-deep" />}
                    label={m.label}
                    problem={problems?.get(m.id)}
                    onClick={select({ kind: "measure", item: m })}
                    drag={draggable ? { kind: "measure", id: m.id } : undefined}
                    extra={
                      <span className="text-[11px] text-fg-4">{AGG_LABEL[m.aggregation]}</span>
                    }
                  />
                ))}
                {f.hierarchies.map(({ hierarchy, levels }) => (
                  <li key={hierarchy.id}>
                    <ul>
                      <Row
                        icon={<Layers />}
                        label={hierarchy.label}
                        problem={problems?.get(hierarchy.id)}
                        onClick={select({ kind: "hierarchy", item: hierarchy })}
                        drag={draggable ? { kind: "hierarchy", id: hierarchy.id } : undefined}
                      />
                      {levels.map((d, i) => {
                        const Icon = KIND_ICON[d.kind];
                        return (
                          <Row
                            key={d.id}
                            depth={i + 1}
                            icon={<Icon />}
                            label={d.label}
                            problem={problems?.get(d.id)}
                            onClick={select({ kind: "dimension", item: d })}
                            drag={draggable ? { kind: "dimension", id: d.id } : undefined}
                          />
                        );
                      })}
                    </ul>
                  </li>
                ))}
                {f.dimensions.map((d) => {
                  const Icon = KIND_ICON[d.kind];
                  return (
                    <Row
                      key={d.id}
                      icon={<Icon />}
                      label={d.label}
                      problem={problems?.get(d.id)}
                      onClick={select({ kind: "dimension", item: d })}
                      drag={draggable ? { kind: "dimension", id: d.id } : undefined}
                    />
                  );
                })}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}
