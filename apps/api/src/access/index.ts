/**
 * The one place that answers "what can this user do with this item" (design D2, D3, D6).
 *
 * Levels are numbers so SQL can compare them: 0 none, 1 view, 2 edit. Every level returned here
 * is already capped by the user's global role (viewers never get more than view) and admins get
 * edit on everything. Hidden items throw the same 404 as unknown ids; visible items the caller
 * may not change throw 403.
 */
import {
  type AttributeKind,
  type FilterValue,
  FOLDER_MAX_DEPTH,
  MY_REPORTS,
  type Permission,
  type Role,
} from "@quackui/shared";
import type { SQL } from "bun";
import { errors, HttpError } from "../http.ts";

/** Attribute values an actor holds instead of those stored for its id (an embedded viewer's). */
export type ActorAttribute = { id: string; kind: AttributeKind; vals: FilterValue[] };

/**
 * Who reads or changes something. `group` marks a share link's or embedded viewer, who is in that
 * group and Everyone and nothing else, whatever `id` is: see `linkViewer`. `attributes`, when
 * present, are the actor's only attribute values: see `embedViewer`.
 */
export type Actor = { id: string; role: Role; group?: string; attributes?: ActorAttribute[] };

/** The nil id belongs to no user, so it matches no membership, attribute value or private folder. */
const NO_USER = "00000000-0000-0000-0000-000000000000";

/** The principal of a share link's viewers (expiring-share-links D1). */
export const linkViewer = (groupId: string): Actor => ({
  id: NO_USER,
  role: "viewer",
  group: groupId,
});

/** The principal of an embedded view (embed-reports D1): a group, Everyone and the token's attribute values. */
export const embedViewer = (groupId: string, attributes: ActorAttribute[]): Actor => ({
  id: NO_USER,
  role: "viewer",
  group: groupId,
  attributes,
});

export const NONE = 0;
export const VIEW = 1;
export const EDIT = 2;
export type Level = typeof NONE | typeof VIEW | typeof EDIT;

export const isAdmin = (a: Actor) => a.role === "admin";
const roleCap = (a: Actor): Level => (a.role === "viewer" ? VIEW : EDIT);

export const permissionOf = (lvl: number): Permission => (lvl >= EDIT ? "edit" : "view");

/** The ids of the groups an actor is in: their memberships (a link's one group) plus Everyone. */
export function actorGroups(sql: SQL, a: Actor) {
  return a.group === undefined
    ? sql`SELECT id FROM groups WHERE builtin
          UNION SELECT group_id FROM group_members WHERE user_id = ${a.id}`
    : sql`SELECT id FROM groups WHERE builtin OR id = ${a.group}`;
}

/**
 * A derived table `(id uuid, lvl int)` of every folder the actor can see, with their effective
 * level. Shared grants are inherited down the tree and only add access; a private tree is its
 * owner's (and admins').
 */
export function folderLevels(sql: SQL, a: Actor) {
  if (isAdmin(a)) return sql`(SELECT id, 2 AS lvl FROM folders)`;
  const cap = roleCap(a);
  return sql`(
    WITH RECURSIVE direct AS (
      SELECT folder_id, max(CASE level WHEN 'edit' THEN 2 ELSE 1 END) AS lvl FROM folder_grants
      WHERE group_id IN (${actorGroups(sql, a)}) GROUP BY folder_id
    ), tree AS (
      SELECT f.id, coalesce(d.lvl, 0) AS lvl, 1 AS depth FROM folders f
      LEFT JOIN direct d ON d.folder_id = f.id
      WHERE f.parent_id IS NULL AND f.root_owner_id IS NULL
      UNION ALL
      SELECT c.id, greatest(t.lvl, coalesce(d.lvl, 0)), t.depth + 1 FROM folders c
      JOIN tree t ON c.parent_id = t.id LEFT JOIN direct d ON d.folder_id = c.id
      WHERE t.depth < ${FOLDER_MAX_DEPTH + 1}
    )
    SELECT id, least(lvl, ${cap}::int) AS lvl FROM tree WHERE lvl > 0
    UNION ALL
    SELECT id, ${cap}::int AS lvl FROM folders WHERE root_owner_id = ${a.id}
  )`;
}

/** Ids of the models the actor may use. */
export function usableModels(sql: SQL, a: Actor) {
  if (isAdmin(a)) return sql`SELECT id FROM models`;
  return sql`SELECT model_id FROM model_grants WHERE group_id IN (${actorGroups(sql, a)})`;
}

/**
 * A derived table `(id uuid, lvl int)` of the reports the actor can view: view or edit on the
 * folder and use of the model. Edit on the report is edit on the folder (role-capped already).
 */
export function reportLevels(sql: SQL, a: Actor) {
  return sql`(
    SELECT r.id, fa.lvl FROM reports r JOIN ${folderLevels(sql, a)} fa ON fa.id = r.folder_id
    WHERE r.model_id IN (${usableModels(sql, a)})
  )`;
}

/** Ids of the sources attached to the current version of a model the actor may use. */
export function usableSources(sql: SQL, a: Actor) {
  if (isAdmin(a)) return sql`SELECT id FROM sources`;
  return sql`SELECT v.source_id FROM models m
    JOIN model_version_sources v ON v.model_id = m.id AND v.version = m.current_version
    WHERE m.id IN (${usableModels(sql, a)})`;
}

export async function folderLevel(sql: SQL, a: Actor, folderId: string): Promise<Level> {
  const [r]: { lvl: number }[] = await sql`
    SELECT lvl FROM ${folderLevels(sql, a)} fa WHERE fa.id = ${folderId}`;
  return (r?.lvl ?? NONE) as Level;
}

export async function reportLevel(sql: SQL, a: Actor, reportId: string): Promise<Level> {
  const [r]: { lvl: number }[] = await sql`
    SELECT lvl FROM ${reportLevels(sql, a)} ra WHERE ra.id = ${reportId}`;
  return (r?.lvl ?? NONE) as Level;
}

export async function canUseModel(sql: SQL, a: Actor, modelId: string): Promise<boolean> {
  const [r] = await sql`
    SELECT 1 FROM models WHERE id = ${modelId} AND id IN (${usableModels(sql, a)})`;
  return !!r;
}

const need = (lvl: Level, want: "view" | "edit", what: string, action?: string) => {
  if (lvl === NONE) throw errors.notFound(`${what} not found`);
  if (want === "edit" && lvl < EDIT)
    throw errors.forbidden(action ?? `You can't change this ${what.toLowerCase()}`);
};

export type FolderRow = {
  id: string;
  name: string;
  parent_id: string | null;
  root_owner_id: string | null;
};

/** A folder the actor can see (404 otherwise), and their level on it. */
export async function requireFolder(
  sql: SQL,
  a: Actor,
  id: string,
  want: "view" | "edit" = "view",
  action?: string,
): Promise<FolderRow & { lvl: Level }> {
  const [f]: (FolderRow & { lvl: number })[] = await sql`
    SELECT f.id, f.name::text AS name, f.parent_id, f.root_owner_id, fa.lvl
    FROM folders f JOIN ${folderLevels(sql, a)} fa ON fa.id = f.id WHERE f.id = ${id}`;
  const lvl = (f?.lvl ?? NONE) as Level;
  need(lvl, want, "Folder", action);
  return { ...(f as FolderRow), lvl };
}

export type ReportAccessRow = { id: string; folder_id: string; model_id: string; lvl: Level };

/** A report the actor can view (404 otherwise); `edit` also needs edit (403 otherwise). */
export async function requireReport(
  sql: SQL,
  a: Actor,
  id: string,
  want: "view" | "edit" = "view",
  action?: string,
): Promise<ReportAccessRow> {
  const [r]: ReportAccessRow[] = await sql`
    SELECT r.id, r.folder_id, r.model_id, ra.lvl FROM reports r
    JOIN ${reportLevels(sql, a)} ra ON ra.id = r.id WHERE r.id = ${id}`;
  need((r?.lvl ?? NONE) as Level, want, "Report", action);
  return r as ReportAccessRow;
}

/** A model the actor may use; 404 otherwise. */
export async function requireModel(sql: SQL, a: Actor, id: string): Promise<void> {
  if (!(await canUseModel(sql, a, id))) throw errors.notFound("Model not found");
}

/** A source behind a model the actor may use; 404 otherwise. */
export async function requireSource(sql: SQL, a: Actor, id: string): Promise<void> {
  const [r] =
    await sql`SELECT 1 FROM sources WHERE id = ${id} AND id IN (${usableSources(sql, a)})`;
  if (!r) throw errors.notFound("Source not found");
}

/** The user's My reports root, created on first need (D6). */
export async function privateRoot(sql: SQL, userId: string): Promise<string> {
  await sql`
    INSERT INTO folders (name, root_owner_id, created_by) VALUES (${MY_REPORTS}, ${userId}, ${userId})
    ON CONFLICT (root_owner_id) WHERE parent_id IS NULL AND root_owner_id IS NOT NULL DO NOTHING`;
  const [r]: { id: string }[] = await sql`
    SELECT id FROM folders WHERE root_owner_id = ${userId} AND parent_id IS NULL`;
  if (!r) throw new Error(`no private root for ${userId}`);
  return r.id;
}

/** Makes sure every user has a My reports root (the admin listing). */
export async function ensurePrivateRoots(sql: SQL): Promise<void> {
  await sql`
    INSERT INTO folders (name, root_owner_id, created_by)
    SELECT ${MY_REPORTS}, u.id, u.id FROM users u
    WHERE NOT EXISTS (SELECT 1 FROM folders f WHERE f.root_owner_id = u.id AND f.parent_id IS NULL)
    ON CONFLICT (root_owner_id) WHERE parent_id IS NULL AND root_owner_id IS NOT NULL DO NOTHING`;
}

/** A user by id for workers, which act with no session: null when unknown. */
export async function loadActor(
  sql: SQL,
  userId: string | null,
): Promise<(Actor & { active: boolean }) | null> {
  if (!userId) return null;
  const [u]: { id: string; role: Role; disabled_at: Date | null }[] = await sql`
    SELECT id, role::text AS role, disabled_at FROM users WHERE id = ${userId}`;
  return u ? { id: u.id, role: u.role, active: !u.disabled_at } : null;
}

/**
 * The predicate a schedule's owner must meet when its turn fires and when the run executes:
 * active, editor role or higher, edit on the folder and use of the model.
 */
export async function canEditSchedules(
  sql: SQL,
  userId: string | null,
  reportId: string,
): Promise<boolean> {
  const a = await loadActor(sql, userId);
  if (!a?.active || a.role === "viewer") return false;
  return (await reportLevel(sql, a, reportId)) >= EDIT;
}

/** A manual run's requester must still be active and able to view the report. */
export async function canViewReport(
  sql: SQL,
  userId: string | null,
  reportId: string,
): Promise<boolean> {
  const a = await loadActor(sql, userId);
  if (!a?.active) return false;
  return (await reportLevel(sql, a, reportId)) >= VIEW;
}

/** The depth of a folder, counting its root as 1. */
export async function folderDepth(sql: SQL, id: string): Promise<number> {
  const [r]: { depth: number }[] = await sql`
    WITH RECURSIVE up AS (
      SELECT id, parent_id, 1 AS depth FROM folders WHERE id = ${id}
      UNION ALL
      SELECT f.id, f.parent_id, up.depth + 1 FROM folders f JOIN up ON f.id = up.parent_id
      WHERE up.depth <= ${FOLDER_MAX_DEPTH + 1}
    ) SELECT max(depth)::int AS depth FROM up`;
  return r?.depth ?? 0;
}

/** The folder and its descendants, with each one's depth below it (the folder itself is 1). */
export async function subtree(sql: SQL, id: string): Promise<{ id: string; depth: number }[]> {
  return sql`
    WITH RECURSIVE down AS (
      SELECT id, 1 AS depth FROM folders WHERE id = ${id}
      UNION ALL
      SELECT f.id, down.depth + 1 FROM folders f JOIN down ON f.parent_id = down.id
      WHERE down.depth <= ${FOLDER_MAX_DEPTH + 1}
    ) SELECT id, depth FROM down`;
}

export const tooDeep = () =>
  new HttpError(
    400,
    "folder_too_deep",
    `Folders can be at most ${FOLDER_MAX_DEPTH} levels deep, counting the top folder`,
  );
