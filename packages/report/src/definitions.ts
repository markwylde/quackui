/**
 * Models and reports as code (models-reports-as-code D1–D3, D10): canonical text, source keys,
 * folder mapping and the rewriting of report references between ids and names. Pure.
 */
import {
  type FolderMapEntry,
  type FolderPath,
  folderPathKey,
  type ReportRef,
  type SourceKind,
} from "@quackui/shared";

type Json = Record<string, unknown>;
const record = (v: unknown): Json | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : undefined;

/** Code-point order, never locale order: the same everywhere. */
export const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Names compared ignoring case first, then exactly, so the order is total and stable. */
export const compareNames = (a: string, b: string) =>
  byCodePoint(a.toLowerCase(), b.toLowerCase()) || byCodePoint(a, b);

/** Compares two folder paths name by name. */
export function compareFolderPaths(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const c = compareNames(a[i] as string, b[i] as string);
    if (c) return c;
  }
  return a.length - b.length;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  const obj = record(value);
  if (!obj) return value;
  const out: Json = {};
  for (const key of Object.keys(obj).sort(byCodePoint)) {
    const v = obj[key];
    if (v !== undefined) out[key] = sortKeys(v);
  }
  return out;
}

/** JSON with keys sorted at every depth, two-space indent and a trailing newline. */
export function canonicalJson(value: unknown): string {
  return `${JSON.stringify(sortKeys(value), null, 2)}\n`;
}

/** The name a source is known by in a bundle: data path, upload file name or Postgres name. */
export function sourceKeyName(location: SourceKind, relativePath: string, name: string): string {
  if (location === "data") return relativePath;
  return name;
}

/**
 * Gives each source a key, `kind:name`, in the order they are met; a key already given to
 * another source gets `#2`, `#3`, ...
 */
export function assignSourceKeys(
  sources: { id: string; kind: SourceKind; path: string }[],
): Map<string, string> {
  const keys = new Map<string, string>();
  const taken = new Set<string>();
  for (const s of sources) {
    if (keys.has(s.id)) continue;
    const base = `${s.kind}:${s.path}`;
    let key = base;
    for (let n = 2; taken.has(key); n++) key = `${base}#${n}`;
    taken.add(key);
    keys.set(s.id, key);
  }
  return keys;
}

const startsWith = (path: readonly string[], prefix: readonly string[]) =>
  prefix.length <= path.length &&
  prefix.every((p, i) => p.toLowerCase() === (path[i] as string).toLowerCase());

/** Rewrites the longest matching prefix, whole names at a time and ignoring case. */
export function applyFolderMap(path: FolderPath, map: readonly FolderMapEntry[]): FolderPath {
  let best: FolderMapEntry | undefined;
  for (const entry of map)
    if (startsWith(path, entry.from) && (!best || entry.from.length > best.from.length))
      best = entry;
  return best ? [...best.to, ...path.slice(best.from.length)] : [...path];
}

/** The key a report is matched on: folder, model and name, ignoring case. */
export const reportKey = (folder: readonly string[], model: string, name: string) =>
  `${folderPathKey(folder)}|${model.toLowerCase()}|${name.toLowerCase()}`;

/**
 * A stored report definition as bundled: drill-throughs to reports name them (or are dropped when
 * the target can't be named), and image blocks lose their image.
 */
export function exportReportDefinition(
  definition: Json,
  refOf: (reportId: string) => ReportRef | null,
): Json {
  const blocks = Array.isArray(definition.blocks) ? definition.blocks : [];
  return {
    ...definition,
    blocks: blocks.map((value) => {
      const block = record(value);
      if (!block) return value;
      if (block.type === "image") {
        const { imageId: _, ...rest } = block;
        return rest;
      }
      const through = record(block.drillThrough);
      if (!through || typeof through.report !== "string") return block;
      const ref = refOf(through.report);
      if (ref) return { ...block, drillThrough: { report: ref } };
      const { drillThrough: _, ...rest } = block;
      return rest;
    }),
  };
}

export type ImportedDefinition = {
  definition: Json;
  /** Block ids whose drill-through target couldn't be found. */
  unresolved: { blockId: string; ref: ReportRef }[];
  /** Image blocks left without a picture. */
  emptyImages: string[];
};

/**
 * A bundled report definition with names turned back into ids: drill-through targets through
 * `resolve`, and image blocks keep the picture of the target's image block with the same id.
 */
export function importReportDefinition(
  definition: Json,
  resolve: (ref: ReportRef) => string | null,
  targetImages: ReadonlyMap<string, string>,
): ImportedDefinition {
  const unresolved: ImportedDefinition["unresolved"] = [];
  const emptyImages: string[] = [];
  const blocks = Array.isArray(definition.blocks) ? definition.blocks : [];
  return {
    definition: {
      ...definition,
      blocks: blocks.map((value) => {
        const block = record(value);
        if (!block) return value;
        const id = typeof block.id === "string" ? block.id : "";
        if (block.type === "image") {
          const kept = targetImages.get(id);
          if (!kept) emptyImages.push(id);
          return { ...block, imageId: kept ?? null };
        }
        const through = record(block.drillThrough);
        const ref = record(through?.report) as ReportRef | undefined;
        if (!ref) return block;
        const target = resolve(ref);
        if (!target) {
          unresolved.push({ blockId: id, ref });
          const { drillThrough: _, ...rest } = block;
          return rest;
        }
        return { ...block, drillThrough: { report: target } };
      }),
    },
    unresolved,
    emptyImages,
  };
}

/** Image block ids and their pictures in a stored definition. */
export function imagesOf(definition: unknown): Map<string, string> {
  const out = new Map<string, string>();
  const blocks = record(definition)?.blocks;
  if (!Array.isArray(blocks)) return out;
  for (const value of blocks) {
    const b = record(value);
    if (b?.type === "image" && typeof b.id === "string" && typeof b.imageId === "string")
      out.set(b.id, b.imageId);
  }
  return out;
}

/** A definition for comparison: an empty calculations list reads as none. */
export function normaliseDefinition<T>(definition: T): T {
  const def = record(definition);
  if (!def) return definition;
  if (Array.isArray(def.calculations) && def.calculations.length === 0) {
    const { calculations: _, ...rest } = def;
    return rest as T;
  }
  return definition;
}

/** An empty or missing description reads as none. */
export const normaliseDescription = (d: string | null | undefined) => (d?.trim() ? d : null);

/** Whether two values are the same once written canonically. */
export const sameCanonical = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);
