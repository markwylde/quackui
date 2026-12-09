import type { Source } from "@quackui/shared";
import { matches } from "@/shell/Palette";

/** One directory of the data folder, the uploads folder or the Postgres folder. */
export type SourceFolderRow = {
  kind: "folder";
  id: string;
  /** The last path segment, e.g. `country=BE`. */
  name: string;
  /** Where it lives, e.g. `data/silver/dnb/`, `uploads/` or `postgres/`. */
  path: string;
  depth: number;
  parentId: string | null;
  /** Sources below this folder, nested folders included. */
  count: number;
  /** Their total size, or null when none of them has a size. */
  sizeBytes: number | null;
  expanded: boolean;
};

export type SourceFileRow = {
  kind: "source";
  id: string;
  source: Source;
  depth: number;
  parentId: string | null;
};

export type SourceTreeRow = SourceFolderRow | SourceFileRow;

export type SourceTree = {
  /** The visible rows, in display order. */
  rows: SourceTreeRow[];
  /** Every source that matches the filter, in display order, including those in collapsed folders. */
  sourceIds: string[];
  /** The folder holding each source or folder (null at the top level), visible or not. */
  parents: Map<string, string | null>;
  /** Every folder, visible or not, by ID. */
  folders: Map<string, SourceFolderRow>;
};

export const UPLOADS_FOLDER = "folder:uploads";
export const POSTGRES_FOLDER = "folder:postgres";
const dataFolderId = (path: string) => `folder:data/${path}`;

type Node = {
  id: string;
  name: string;
  path: string;
  folders: Map<string, Node>;
  files: Source[];
};

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const byName = (a: { name: string }, b: { name: string }) =>
  collator.compare(a.name, b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

const node = (id: string, name: string, path: string): Node => ({
  id,
  name,
  path,
  folders: new Map(),
  files: [],
});

/**
 * Groups sources into folders: the directories of each data source's relative path, plus one
 * top-level `uploads/` folder for every upload and, after it, `postgres/` for Postgres sources. With a query, only matching sources (by name and
 * relative path) and their folders are kept, every folder shows expanded and totals cover matches.
 */
export function buildSourceTree(
  sources: Source[],
  { collapsed, query = "" }: { collapsed: ReadonlySet<string>; query?: string },
): SourceTree {
  const filtering = query.trim() !== "";
  const root = node("", "", "");
  const uploads = node(UPLOADS_FOLDER, "uploads", "uploads/");
  const postgres = node(POSTGRES_FOLDER, "postgres", "postgres/");
  for (const s of sources) {
    if (filtering && !matches(query, `${s.name} ${s.relativePath}`)) continue;
    if (s.location === "uploads") {
      uploads.files.push(s);
      continue;
    }
    if (s.location === "postgres") {
      postgres.files.push(s);
      continue;
    }
    const dirs = s.relativePath.split("/").filter(Boolean).slice(0, -1);
    let at = root;
    let path = "";
    for (const dir of dirs) {
      path = path ? `${path}/${dir}` : dir;
      let next = at.folders.get(dir);
      if (!next) {
        next = node(dataFolderId(path), dir, `data/${path}/`);
        at.folders.set(dir, next);
      }
      at = next;
    }
    at.files.push(s);
  }

  const rows: SourceTreeRow[] = [];
  const sourceIds: string[] = [];
  const parents = new Map<string, string | null>();
  const folders = new Map<string, SourceFolderRow>();

  // Returns [count, size, any size known] for the folder's subtree.
  const totals = (n: Node): [number, number, boolean] => {
    let count = n.files.length;
    let size = 0;
    let known = false;
    for (const f of n.files) {
      if (f.sizeBytes !== null) {
        size += f.sizeBytes;
        known = true;
      }
    }
    for (const child of n.folders.values()) {
      const [c, s, k] = totals(child);
      count += c;
      size += s;
      known ||= k;
    }
    return [count, size, known];
  };

  const walk = (n: Node, depth: number, parentId: string | null, visible: boolean) => {
    for (const child of [...n.folders.values()].sort(byName)) {
      const [count, size, known] = totals(child);
      const expanded = filtering || !collapsed.has(child.id);
      const row: SourceFolderRow = {
        kind: "folder",
        id: child.id,
        name: child.name,
        path: child.path,
        depth,
        parentId,
        count,
        sizeBytes: known ? size : null,
        expanded,
      };
      folders.set(row.id, row);
      parents.set(row.id, parentId);
      if (visible) rows.push(row);
      walk(child, depth + 1, child.id, visible && expanded);
    }
    for (const s of [...n.files].sort(byName)) {
      parents.set(s.id, parentId);
      sourceIds.push(s.id);
      if (visible) rows.push({ kind: "source", id: s.id, source: s, depth, parentId });
    }
  };

  walk(root, 0, null, true);
  for (const special of [uploads, postgres]) {
    if (!special.files.length) continue;
    const top = node("", "", "");
    top.folders.set(special.name, special);
    walk(top, 0, null, true);
  }
  return { rows, sourceIds, parents, folders };
}

/** The folders holding a source or folder, outermost first. */
export function ancestorsOf(tree: Pick<SourceTree, "parents">, id: string): string[] {
  const out: string[] = [];
  let at = tree.parents.get(id) ?? null;
  while (at) {
    out.unshift(at);
    at = tree.parents.get(at) ?? null;
  }
  return out;
}

const storageKey = (userId: string) => `quackui.sources.collapsed.${userId}`;

/** The folders this user collapsed, as saved in this browser. */
export function readCollapsed(userId: string | undefined): Set<string> {
  if (!userId) return new Set();
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey(userId)) ?? "[]");
    return new Set(
      Array.isArray(saved) ? saved.filter((k): k is string => typeof k === "string") : [],
    );
  } catch {
    return new Set();
  }
}

export function writeCollapsed(userId: string | undefined, collapsed: ReadonlySet<string>) {
  if (!userId) return;
  try {
    if (collapsed.size) localStorage.setItem(storageKey(userId), JSON.stringify([...collapsed]));
    else localStorage.removeItem(storageKey(userId));
  } catch {
    // Storage may be full or blocked; the tree still works for this visit.
  }
}

/**
 * Sources grouped by the directory that holds them, in File › Sources order: one group per
 * folder labelled with its path (`data/silver/dnb/`), `data/` for top-level files, `uploads/`
 * for uploads and `postgres/` for Postgres sources. For flat lists such as a native select's option groups.
 */
export function sourceGroups(sources: Source[]): { label: string; sources: Source[] }[] {
  const tree = buildSourceTree(sources, { collapsed: new Set() });
  const groups: { label: string; sources: Source[] }[] = [];
  for (const row of tree.rows) {
    if (row.kind !== "source") continue;
    const label = row.parentId ? (tree.folders.get(row.parentId)?.path ?? "data/") : "data/";
    const last = groups.at(-1);
    if (last?.label === label) last.sources.push(row.source);
    else groups.push({ label, sources: [row.source] });
  }
  return groups;
}
