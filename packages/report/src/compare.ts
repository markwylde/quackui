/** What differs between two report revisions (report-version-history D6). Pure; API and web. */
import { blockTypeName, type ReportDefinition } from "@quackui/shared";

export type RevisionContent = {
  name: string;
  description: string | null;
  definition: ReportDefinition;
};

export type RevisionChangeArea =
  | "name"
  | "description"
  | "layout"
  | "tab"
  | "block"
  | "filter"
  | "prompt"
  | "calculation"
  | "settings";

export type RevisionChange = {
  kind: "added" | "removed" | "changed";
  area: RevisionChangeArea;
  /** What changed, in words: a block's title or type, a tab's name, a prompt's label. */
  label: string;
  /** More about a change: the tab a block is on, or what about it changed. */
  detail?: string;
};

/** Deep equality that ignores key order and treats a missing key like `undefined`. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((x, i) => sameValue(x, b[i]));
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ra = a as Record<string, unknown>;
    const rb = b as Record<string, unknown>;
    const keys = new Set([...Object.keys(ra), ...Object.keys(rb)]);
    for (const k of keys) if (!sameValue(ra[k], rb[k])) return false;
    return true;
  }
  return false;
}

/** Items matched by id: added, removed, or changed (per `same`). */
function byId<T extends { id: string }>(
  before: readonly T[],
  after: readonly T[],
  emit: (kind: RevisionChange["kind"], item: T, previous?: T) => void,
) {
  const old = new Map(before.map((x) => [x.id, x]));
  const now = new Map(after.map((x) => [x.id, x]));
  for (const x of after) {
    const was = old.get(x.id);
    if (!was) emit("added", x);
    else if (!sameValue(was, x)) emit("changed", x, was);
  }
  for (const x of before) if (!now.has(x.id)) emit("removed", x);
}

const KNOWN = new Set(["filters", "layout", "tabs", "blocks", "calculations"]);

/**
 * The changes that turn `before` into `after`, in a stable order: name, description, layout,
 * tabs, blocks, filters and prompts, calculations, then other settings. Empty when they match.
 */
export function compareRevisions(
  before: RevisionContent,
  after: RevisionContent,
  fieldLabel: (field: string) => string = (field) => field,
): RevisionChange[] {
  const out: RevisionChange[] = [];
  const a = before.definition;
  const b = after.definition;
  if (before.name !== after.name)
    out.push({ kind: "changed", area: "name", label: after.name, detail: `was “${before.name}”` });
  if ((before.description ?? "") !== (after.description ?? ""))
    out.push({ kind: "changed", area: "description", label: "Description" });
  if (!sameValue(a.layout, b.layout))
    out.push({
      kind: "changed",
      area: "layout",
      label: "Layout",
      detail: b.layout.mode === a.layout.mode ? "snapping" : `now ${b.layout.mode}`,
    });

  const tabName = (id: string) =>
    b.tabs.find((t) => t.id === id)?.name ?? a.tabs.find((t) => t.id === id)?.name ?? id;
  byId(a.tabs, b.tabs, (kind, tab, was) =>
    out.push({
      kind,
      area: "tab",
      label: tab.name,
      ...(was && was.name !== tab.name ? { detail: `renamed from “${was.name}”` } : {}),
    }),
  );

  const blockLabel = (block: ReportDefinition["blocks"][number]) =>
    block.title?.trim() || blockTypeName(block.type);
  byId(a.blocks, b.blocks, (kind, block, was) => {
    let detail = `on ${tabName(block.tabId)}`;
    if (was) {
      const { layout: l1, tabId: t1, ...rest1 } = was;
      const { layout: l2, tabId: t2, ...rest2 } = block;
      if (t1 !== t2) detail = `moved to ${tabName(t2)}`;
      else if (sameValue(rest1, rest2) && !sameValue(l1, l2))
        detail = `moved or resized on ${tabName(t2)}`;
      else detail = `settings changed on ${tabName(t2)}`;
    }
    out.push({ kind, area: "block", label: blockLabel(block), detail });
  });

  byId(a.filters, b.filters, (kind, filter) =>
    out.push({
      kind,
      area: filter.prompt ? "prompt" : "filter",
      label: filter.prompt?.label ?? fieldLabel(filter.field),
    }),
  );
  byId(a.calculations ?? [], b.calculations ?? [], (kind, calc) =>
    out.push({ kind, area: "calculation", label: calc.label }),
  );

  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  const others = [...new Set([...Object.keys(ra), ...Object.keys(rb)])]
    .filter((k) => !KNOWN.has(k) && !sameValue(ra[k], rb[k]))
    .sort();
  for (const key of others)
    out.push({ kind: "changed", area: "settings", label: SETTING_LABEL[key] ?? key });
  return out;
}

const SETTING_LABEL: Record<string, string> = { timeZone: "Time zone" };
