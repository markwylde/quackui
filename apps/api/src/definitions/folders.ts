/** Shared folders by path, for definitions export and import (models-reports-as-code D7). */
import { type FolderPath, folderPathKey } from "@quackui/shared";
import type { SQL } from "bun";

export type FolderTree = {
  /** A shared folder's path from its top-level folder; null for private or unknown folders. */
  pathOf(id: string): FolderPath | null;
  /** The shared folder at a path, ignoring case. */
  idOf(path: readonly string[]): string | undefined;
  /** Records a folder made after loading. */
  add(id: string, path: FolderPath): void;
};

export async function loadFolderTree(q: SQL): Promise<FolderTree> {
  const rows: { id: string; parent_id: string | null; name: string }[] = await q`
    SELECT id, parent_id, name::text AS name FROM folders WHERE root_owner_id IS NULL`;
  const byId = new Map(rows.map((r) => [r.id, r]));
  const paths = new Map<string, FolderPath>();
  const ids = new Map<string, string>();
  const resolve = (id: string, seen = new Set<string>()): FolderPath | null => {
    const known = paths.get(id);
    if (known) return known;
    const row = byId.get(id);
    if (!row || seen.has(id)) return null;
    seen.add(id);
    const parent = row.parent_id === null ? [] : resolve(row.parent_id, seen);
    if (!parent) return null;
    const path = [...parent, row.name];
    paths.set(id, path);
    ids.set(folderPathKey(path), id);
    return path;
  };
  for (const r of rows) resolve(r.id);
  return {
    pathOf: (id) => paths.get(id) ?? null,
    idOf: (path) => ids.get(folderPathKey(path)),
    add(id, path) {
      paths.set(id, path);
      ids.set(folderPathKey(path), id);
    },
  };
}
