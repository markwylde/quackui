import {
  type Calculation,
  type Dimension,
  type Hierarchy,
  type Measure,
  type ModelDefinition,
  type ModelTable,
  refKey,
  type VersionSource,
} from "@quackui/shared";
import {
  Calendar,
  ChevronDown,
  ChevronRight,
  Folder as FolderIcon,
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
  /** The table the folder's fields come from (its first table, for an explicit folder). */
  table: ModelTable["ref"];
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
        table: t.ref,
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

/** A directory of the data folder holding some of the model's source files. */
export type DirNode = {
  key: string;
  name: string;
  dirs: DirNode[];
  folders: Folder[];
};

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Where a source lives: its data-folder directories, `uploads` or `postgres`. */
function dirsOf(source: VersionSource | undefined): string[] | null {
  if (!source?.sourceLocation || source.sourcePath === undefined) return null;
  if (source.sourceLocation === "uploads") return ["uploads"];
  if (source.sourceLocation === "postgres") return ["postgres"];
  return source.sourcePath.split("/").filter(Boolean).slice(0, -1);
}

/**
 * Nests field folders under the directories of their tables' source files. Directories every
 * placed folder shares are left out; with nothing left to tell them apart, the root holds all
 * folders as before.
 */
export function nestBySourceDir(
  folders: Folder[],
  sources: readonly VersionSource[] = [],
): DirNode {
  const byAlias = new Map(sources.map((s) => [s.alias, s]));
  const placed = folders.map((f) => ({ f, dirs: dirsOf(byAlias.get(f.table.alias)) }));
  const known = placed.flatMap((p) => (p.dirs ? [p.dirs] : []));
  let shared = known.length ? Math.min(...known.map((d) => d.length)) : 0;
  for (let i = 0; i < shared; i++)
    if (known.some((d) => d[i] !== (known[0] as string[])[i])) shared = i;
  const root: DirNode = { key: "dir:", name: "", dirs: [], folders: [] };
  for (const { f, dirs } of placed) {
    let at = root;
    const path: string[] = [];
    for (const name of (dirs ?? []).slice(shared)) {
      path.push(name);
      let next = at.dirs.find((d) => d.name === name);
      if (!next) {
        next = { key: `dir:${path.join("/")}`, name, dirs: [], folders: [] };
        at.dirs.push(next);
      }
      at = next;
    }
    at.folders.push(f);
  }
  const sort = (n: DirNode) => {
    n.dirs.sort((a, b) => collator.compare(a.name, b.name));
    n.dirs.forEach(sort);
  };
  sort(root);
  return root;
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
  sources,
}: {
  /** The model's sources: table folders are nested under their files' directories. */
  sources?: readonly VersionSource[];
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
  const tree = nestBySourceDir(buildFolders(definition), sources);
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
  const renderFolder = (f: Folder) => {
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
                extra={<span className="text-[11px] text-fg-4">{AGG_LABEL[m.aggregation]}</span>}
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
  };
  const renderDir = (d: DirNode): ReactNode => {
    const open = !closed.has(d.key);
    return (
      <li key={d.key}>
        <button
          type="button"
          onClick={() => toggle(d.key)}
          aria-expanded={open}
          className="flex h-7 w-full items-center gap-1.5 px-2 text-left text-xs font-semibold text-fg hover:bg-hover"
        >
          {open ? (
            <ChevronDown className="size-3.5 text-fg-4" />
          ) : (
            <ChevronRight className="size-3.5 text-fg-4" />
          )}
          <FolderIcon aria-hidden className="size-3.5 text-fg-4" strokeWidth={1.75} />
          {d.name}/
        </button>
        {open && (
          <ul className="ml-[15px] border-l border-line-soft">
            {d.dirs.map(renderDir)}
            {d.folders.map(renderFolder)}
          </ul>
        )}
      </li>
    );
  };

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
      {tree.dirs.map(renderDir)}
      {tree.folders.map(renderFolder)}
    </ul>
  );
}
