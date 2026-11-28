import { type Folder, MY_REPORTS, type ReportSummary, type User } from "@quackui/shared";
import { hasRole } from "@/auth";

/** Whether the user may change this report: the editor role (the ceiling) and edit on it. */
export const canEditReport = (user: User, r: Pick<ReportSummary, "permission">) =>
  hasRole(user, "editor") && r.permission === "edit";

export type FolderNode = { folder: Folder; children: FolderNode[] };

/** A private folder at the top of a user's tree: their My reports. */
export const isPrivateRoot = (f: Folder) => f.kind === "private" && f.parentId === null;

/** Whether a private folder belongs to this user (the API may leave the owner off their own). */
export const isMine = (f: Folder, user: User) =>
  f.kind === "private" && (!f.owner || f.owner.id === user.id);

/** The caller's own My reports root, once folders have loaded. */
export const myRoot = (folders: Folder[] | undefined, user: User) =>
  folders?.find((f) => isPrivateRoot(f) && isMine(f, user)) ?? null;

/** How a folder is named in lists: private roots by owner, everything else by name. */
export function folderLabel(f: Folder, user: User): string {
  if (!isPrivateRoot(f)) return f.name;
  if (isMine(f, user)) return MY_REPORTS;
  return `${f.owner?.displayName ?? "Someone"}’s reports${f.owner?.disabled ? " (disabled)" : ""}`;
}

const byName = (user: User) => (a: FolderNode, b: FolderNode) =>
  folderLabel(a.folder, user).localeCompare(folderLabel(b.folder, user));

/**
 * Folders as trees. A folder whose parent the caller can't see (the API sends its parentId as
 * null, or a parent that isn't listed) is a top entry of its own; nothing about the hidden
 * ancestors shows.
 */
export function folderTree(folders: Folder[], user: User): FolderNode[] {
  const nodes = new Map(folders.map((f) => [f.id, { folder: f, children: [] } as FolderNode]));
  const roots: FolderNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.folder.parentId ? nodes.get(node.folder.parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  const sort = (list: FolderNode[]) => {
    list.sort(byName(user));
    for (const n of list) sort(n.children);
  };
  sort(roots);
  return roots;
}

/** A folder's path from its highest visible ancestor, such as "Sales / EMEA". */
export function folderPath(id: string, folders: Folder[], user: User): string | null {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const parts: string[] = [];
  const seen = new Set<string>();
  let f = byId.get(id);
  if (!f) return null;
  while (f && !seen.has(f.id)) {
    seen.add(f.id);
    parts.unshift(folderLabel(f, user));
    f = f.parentId ? byId.get(f.parentId) : undefined;
  }
  return parts.join(" / ");
}

/** The folders a user can put reports in: shared folders they edit and their own My reports tree. */
export function targetFolders(folders: Folder[], user: User): { id: string; label: string }[] {
  return folders
    .filter((f) => f.permission === "edit" && (f.kind === "shared" || isMine(f, user)))
    .map((f) => ({
      id: f.id,
      label: folderPath(f.id, folders, user) ?? f.name,
      mine: isMine(f, user),
    }))
    .sort((a, b) => Number(b.mine) - Number(a.mine) || a.label.localeCompare(b.label))
    .map(({ id, label }) => ({ id, label }));
}
