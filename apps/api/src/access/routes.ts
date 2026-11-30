import {
  CreateFolderRequestSchema,
  FOLDER_MAX_DEPTH,
  type Folder,
  type FolderGrantsResponse,
  type Group,
  type GroupDetailResponse,
  GroupMemberRequestSchema,
  GroupRequestSchema,
  type ModelGrantsResponse,
  type PrivateFolder,
  PutFolderGrantsRequestSchema,
  PutModelGrantsRequestSchema,
  type Role,
  UpdateFolderRequestSchema,
} from "@quackui/shared";
import type { SQL } from "bun";
import { changesOf, listChanges } from "../audit/record.ts";
import { LOCKS } from "../db.ts";
import { type Ctx, errors, type Handler, HttpError, json } from "../http.ts";
import { UUID_RE } from "../sources/repo.ts";
import { bumpColumnPoliciesOf } from "./columns.ts";
import {
  type Actor,
  EDIT,
  ensurePrivateRoots,
  folderDepth,
  folderLevel,
  folderLevels,
  isAdmin,
  type Level,
  NONE,
  permissionOf,
  privateRoot,
  reportLevels,
  requireFolder,
  subtree,
  tooDeep,
} from "./index.ts";
import { bumpRevision, guardOverlaps, lockRowSecurity, overlapDetails } from "./rowsecurity.ts";

const pgCode = (err: unknown) => {
  const e = err as { errno?: string; code?: string };
  return e?.errno ?? e?.code;
};

const actor = (ctx: Ctx): Actor => ctx.user as Actor;

function uuidParam(params: Record<string, string>, key: string, what: string): string {
  const id = params[key] ?? "";
  if (!UUID_RE.test(id)) throw errors.notFound(`${what} not found`);
  return id.toLowerCase();
}

// Groups

type GroupRow = {
  id: string;
  name: string;
  builtin: boolean;
  member_count: number;
  rule_count: number;
  created_at: Date;
};

/** Lower-case names of the groups the SSO group map names (Everyone is never mapped). */
const mappedNames = (ctx: Ctx) =>
  new Set(
    Object.values(ctx.deps.config.oidc?.groupMap ?? {})
      .flat()
      .map((n) => n.toLowerCase()),
  );

const groupDto = (mapped: Set<string>, g: GroupRow): Group => ({
  id: g.id,
  name: g.name,
  builtin: g.builtin,
  ssoMapped: !g.builtin && mapped.has(g.name.toLowerCase()),
  memberCount: g.member_count,
  rowRuleCount: g.rule_count,
  createdAt: g.created_at.toISOString(),
});

const GROUP_SELECT = (sql: SQL) => sql`
  SELECT g.id, g.name::text AS name, g.builtin, g.created_at,
    (SELECT count(*)::int FROM group_members m WHERE m.group_id = g.id) AS member_count,
    (SELECT count(*)::int FROM model_row_rules r WHERE r.group_id = g.id) AS rule_count
  FROM groups g`;

const groupNameTaken = () =>
  new HttpError(409, "name_taken", "A group with that name already exists");
const builtinGroup = () =>
  new HttpError(409, "group_builtin", "Everyone includes every user and can't be changed");

async function loadGroup(sql: SQL, id: string): Promise<GroupRow> {
  const [g]: GroupRow[] = await sql`${GROUP_SELECT(sql)} WHERE g.id = ${id}`;
  if (!g) throw errors.notFound("Group not found");
  return g;
}

async function groupDetail(
  sql: SQL,
  id: string,
  mapped: Set<string>,
): Promise<GroupDetailResponse> {
  const g = await loadGroup(sql, id);
  const members: {
    id: string;
    email: string;
    display_name: string;
    role: Role;
    disabled_at: Date | null;
    sso_managed: boolean;
  }[] = await sql`
    SELECT u.id, u.email::text AS email, u.display_name, u.role::text AS role, u.disabled_at,
      m.sso_managed
    FROM group_members m JOIN users u ON u.id = m.user_id
    WHERE m.group_id = ${id} ORDER BY u.display_name, u.email`;
  return {
    group: groupDto(mapped, g),
    members: members.map((u) => ({
      id: u.id,
      email: u.email,
      displayName: u.display_name,
      role: u.role,
      disabled: !!u.disabled_at,
      ssoManaged: u.sso_managed,
    })),
  };
}

// Folders

type FolderListRow = {
  id: string;
  name: string;
  parent_id: string | null;
  root_owner_id: string | null;
  lvl: number;
  owner_name: string | null;
  owner_disabled: boolean | null;
};

/** Every folder the actor can see, as DTOs (hidden parents show as null). */
export async function listFolders(sql: SQL, a: Actor): Promise<Folder[]> {
  const rows: FolderListRow[] = await sql`
    SELECT f.id, f.name::text AS name, f.parent_id, f.root_owner_id, fa.lvl,
      u.display_name AS owner_name, (u.disabled_at IS NOT NULL) AS owner_disabled
    FROM folders f JOIN ${folderLevels(sql, a)} fa ON fa.id = f.id
    LEFT JOIN users u ON u.id = f.root_owner_id`;
  const counts: { folder_id: string; n: number }[] = await sql`
    SELECT r.folder_id, count(*)::int AS n FROM reports r
    JOIN ${reportLevels(sql, a)} ra ON ra.id = r.id GROUP BY r.folder_id`;
  const count = new Map(counts.map((c) => [c.folder_id, c.n]));
  const level = new Map(rows.map((r) => [r.id, r.lvl as Level]));
  const editor = a.role !== "viewer";
  const rank = (r: FolderListRow) =>
    r.root_owner_id === a.id ? 0 : r.root_owner_id === null ? 1 : 2;
  return rows
    .sort(
      (x, y) =>
        rank(x) - rank(y) ||
        (x.owner_name ?? "").localeCompare(y.owner_name ?? "") ||
        x.name.localeCompare(y.name, undefined, { sensitivity: "base" }),
    )
    .map((r) => {
      const parentLvl = r.parent_id ? (level.get(r.parent_id) ?? NONE) : NONE;
      const canManage =
        r.parent_id === null
          ? r.root_owner_id === null && isAdmin(a)
          : isAdmin(a) || (editor && parentLvl >= EDIT);
      return {
        id: r.id,
        name: r.name,
        parentId: r.parent_id && level.has(r.parent_id) ? r.parent_id : null,
        kind: r.root_owner_id ? ("private" as const) : ("shared" as const),
        owner: r.root_owner_id
          ? {
              id: r.root_owner_id,
              displayName: r.owner_name ?? "",
              disabled: !!r.owner_disabled,
            }
          : null,
        permission: permissionOf(r.lvl),
        canManage,
        canCreate: isAdmin(a) || (editor && r.lvl >= EDIT),
        reportCount: count.get(r.id) ?? 0,
      };
    });
}

async function folderDto(sql: SQL, a: Actor, id: string): Promise<{ folder: Folder }> {
  const folder = (await listFolders(sql, a)).find((f) => f.id === id);
  if (!folder) throw errors.notFound("Folder not found");
  return { folder };
}

const folderNameTaken = () =>
  new HttpError(409, "name_taken", "A folder with that name already exists here");

async function lockFolders(tx: SQL) {
  await tx`SELECT pg_advisory_xact_lock(${LOCKS.folders})`;
}

/** Whether the actor may rename or delete the folder, given their level on its parent. */
async function checkManage(
  sql: SQL,
  a: Actor,
  f: { parent_id: string | null; root_owner_id: string | null },
) {
  if (f.parent_id === null) {
    if (f.root_owner_id !== null)
      throw errors.forbidden("My reports can't be renamed, moved or deleted");
    if (!isAdmin(a)) throw errors.forbidden("Only admins can change top-level folders");
    return;
  }
  if (isAdmin(a)) return;
  const [p]: { lvl: number }[] = await sql`
    SELECT lvl FROM ${folderLevels(sql, a)} fa WHERE fa.id = ${f.parent_id}`;
  if ((p?.lvl ?? NONE) < EDIT)
    throw errors.forbidden("You need edit on the parent folder to change this folder");
}

async function grantsOf(sql: SQL, folderId: string): Promise<FolderGrantsResponse> {
  const rows: {
    folder_id: string;
    folder_name: string;
    depth: number;
    group_id: string;
    group_name: string;
    builtin: boolean;
    level: "view" | "edit";
  }[] = await sql`
    WITH RECURSIVE up AS (
      SELECT id, parent_id, name, 0 AS depth FROM folders WHERE id = ${folderId}
      UNION ALL
      SELECT f.id, f.parent_id, f.name, up.depth + 1 FROM folders f JOIN up ON f.id = up.parent_id
      WHERE up.depth < ${FOLDER_MAX_DEPTH}
    )
    SELECT up.id AS folder_id, up.name::text AS folder_name, up.depth, g.id AS group_id,
      g.name::text AS group_name, g.builtin, fg.level
    FROM up JOIN folder_grants fg ON fg.folder_id = up.id JOIN groups g ON g.id = fg.group_id
    ORDER BY up.depth, g.builtin DESC, g.name`;
  const grant = (r: (typeof rows)[number]) => ({
    groupId: r.group_id,
    groupName: r.group_name,
    builtin: r.builtin,
    level: r.level,
  });
  return {
    grants: rows.filter((r) => r.depth === 0).map(grant),
    inherited: rows
      .filter((r) => r.depth > 0)
      .map((r) => ({ ...grant(r), from: { id: r.folder_id, name: r.folder_name } })),
  };
}

async function modelGrantsOf(sql: SQL, modelId: string): Promise<ModelGrantsResponse> {
  const rows: { id: string; name: string; builtin: boolean }[] = await sql`
    SELECT g.id, g.name::text AS name, g.builtin FROM model_grants mg
    JOIN groups g ON g.id = mg.group_id WHERE mg.model_id = ${modelId}
    ORDER BY g.builtin DESC, g.name`;
  return { grants: rows.map((g) => ({ groupId: g.id, groupName: g.name, builtin: g.builtin })) };
}

/** A folder's name, for audit details. */
async function folderName(sql: SQL, id: string | null): Promise<string | null> {
  if (id === null) return null;
  const [f]: { name: string }[] =
    await sql`SELECT name::text AS name FROM folders WHERE id = ${id}`;
  return f?.name ?? null;
}

const grantText = (g: { groupName: string; level: string }) => `${g.groupName}: ${g.level}`;

async function requireGroups(tx: SQL, ids: string[]) {
  if (!ids.length) return;
  const found: { id: string }[] = await tx`SELECT id FROM groups WHERE id IN ${tx(ids)}`;
  if (found.length !== ids.length) throw errors.badRequest("Some of those groups don't exist");
}

export function accessRoutes(handler: Handler) {
  return {
    "/api/groups": {
      GET: handler({ access: "admin" }, async (ctx) => {
        const { sql } = ctx.deps;
        const rows: GroupRow[] = await sql`${GROUP_SELECT(sql)} ORDER BY g.builtin DESC, g.name`;
        return { groups: rows.map((g) => groupDto(mappedNames(ctx), g)) };
      }),
      POST: handler({ access: "admin", body: GroupRequestSchema }, async (ctx, body) => {
        const { sql } = ctx.deps;
        try {
          const id = await sql.begin(async (tx) => {
            const [g]: { id: string }[] = await tx`
              INSERT INTO groups (name) VALUES (${body.name}) RETURNING id`;
            const created = (g as { id: string }).id;
            await ctx.audit(tx, {
              action: "group.create",
              target: { type: "group", id: created, name: body.name },
            });
            return created;
          });
          return json(
            { group: groupDto(mappedNames(ctx), await loadGroup(sql, id)) },
            { status: 201 },
          );
        } catch (err) {
          if (pgCode(err) === "23505") throw groupNameTaken();
          throw err;
        }
      }),
    },

    "/api/groups/:id": {
      GET: handler({ access: "admin" }, async (ctx) =>
        groupDetail(ctx.deps.sql, uuidParam(ctx.params, "id", "Group"), mappedNames(ctx)),
      ),
      PATCH: handler({ access: "admin", body: GroupRequestSchema }, async (ctx, body) => {
        const id = uuidParam(ctx.params, "id", "Group");
        const { sql } = ctx.deps;
        const g = await loadGroup(sql, id);
        if (g.builtin) throw builtinGroup();
        try {
          await sql.begin(async (tx) => {
            const [cur]: { name: string }[] = await tx`
              SELECT name::text AS name FROM groups WHERE id = ${id} FOR UPDATE`;
            if (!cur) throw errors.notFound("Group not found");
            await tx`UPDATE groups SET name = ${body.name}, updated_at = now() WHERE id = ${id}`;
            const changes = changesOf({ name: cur.name }, { name: body.name });
            if (changes)
              await ctx.audit(tx, {
                action: "group.rename",
                target: { type: "group", id, name: body.name },
                details: { changes },
              });
          });
        } catch (err) {
          if (pgCode(err) === "23505") throw groupNameTaken();
          throw err;
        }
        return { group: groupDto(mappedNames(ctx), await loadGroup(sql, id)) };
      }),
      DELETE: handler({ access: "admin" }, async (ctx) => {
        const id = uuidParam(ctx.params, "id", "Group");
        const { sql } = ctx.deps;
        const g = await loadGroup(sql, id);
        if (g.builtin) throw builtinGroup();
        // Memberships, grants, row rules and column grants go with it. Losing a rule only
        // narrows a union, so no one gains rows; the revision still changes for each model.
        await sql.begin(async (tx) => {
          await lockRowSecurity(tx);
          // Locked first, so nothing new can refer to it.
          const [cur]: { name: string }[] = await tx`
            SELECT name::text AS name FROM groups WHERE id = ${id} FOR UPDATE`;
          // Deleted here rather than by the cascade, so the counts are what this really removed.
          const rules: { model_id: string }[] = await tx`
            DELETE FROM model_row_rules WHERE group_id = ${id} RETURNING model_id`;
          await bumpColumnPoliciesOf(tx, id);
          const columnGrants = await tx`
            DELETE FROM column_grants WHERE group_id = ${id} RETURNING 1`;
          const modelGrants = await tx`
            DELETE FROM model_grants WHERE group_id = ${id} RETURNING 1`;
          const folderGrants = await tx`
            DELETE FROM folder_grants WHERE group_id = ${id} RETURNING 1`;
          const members = await tx`DELETE FROM group_members WHERE group_id = ${id} RETURNING 1`;
          const shareLinks = await tx`DELETE FROM share_links WHERE group_id = ${id} RETURNING 1`;
          const gone = await tx`DELETE FROM groups WHERE id = ${id} AND NOT builtin RETURNING 1`;
          if (gone.length)
            await ctx.audit(tx, {
              action: "group.delete",
              target: { type: "group", id, name: cur?.name ?? g.name },
              details: {
                members: members.length,
                folderGrants: folderGrants.length,
                modelGrants: modelGrants.length,
                rowRules: rules.length,
                columnGrants: columnGrants.length,
                shareLinks: shareLinks.length,
              },
            });
          for (const m of rules) await bumpRevision(tx, m.model_id, ctx.user?.id ?? null);
        });
      }),
    },

    "/api/groups/:id/members": {
      POST: handler({ access: "admin", body: GroupMemberRequestSchema }, async (ctx, body) => {
        const id = uuidParam(ctx.params, "id", "Group");
        const { sql } = ctx.deps;
        const g = await loadGroup(sql, id);
        if (g.builtin) throw builtinGroup();
        const userId = body.userId.toLowerCase();
        const [u]: { email: string }[] = await sql`
          SELECT email::text AS email FROM users WHERE id = ${userId}`;
        if (!u) throw errors.notFound("User not found");
        await sql.begin(async (tx) => {
          const added = await tx`
            INSERT INTO group_members (group_id, user_id) VALUES (${id}, ${userId})
            ON CONFLICT DO NOTHING RETURNING 1`;
          if (added.length)
            await ctx.audit(tx, {
              action: "group.member_add",
              target: { type: "group", id, name: g.name },
              details: { userId, user: u.email },
            });
        });
        return groupDetail(sql, id, mappedNames(ctx));
      }),
    },

    "/api/groups/:id/members/:userId": {
      DELETE: handler({ access: "admin" }, async (ctx) => {
        const id = uuidParam(ctx.params, "id", "Group");
        const userId = uuidParam(ctx.params, "userId", "User");
        const { sql } = ctx.deps;
        const g = await loadGroup(sql, id);
        if (g.builtin) throw builtinGroup();
        await sql.begin(async (tx) => {
          const gone = await tx`
            DELETE FROM group_members WHERE group_id = ${id} AND user_id = ${userId} RETURNING 1`;
          if (!gone.length) return;
          const [u]: { email: string }[] = await tx`
            SELECT email::text AS email FROM users WHERE id = ${userId}`;
          await ctx.audit(tx, {
            action: "group.member_remove",
            target: { type: "group", id, name: g.name },
            details: { userId, user: u?.email ?? null },
          });
        });
        return groupDetail(sql, id, mappedNames(ctx));
      }),
    },

    "/api/folders": {
      GET: handler({ access: "viewer" }, async (ctx) => {
        const a = actor(ctx);
        await privateRoot(ctx.deps.sql, a.id);
        return { folders: await listFolders(ctx.deps.sql, a) };
      }),
      POST: handler({ access: "editor", body: CreateFolderRequestSchema }, async (ctx, body) => {
        const a = actor(ctx);
        const { sql } = ctx.deps;
        const parentId = body.parentId ? body.parentId.toLowerCase() : null;
        try {
          const id = await sql.begin(async (tx) => {
            await lockFolders(tx);
            let owner: string | null = null;
            if (parentId === null) {
              if (!isAdmin(a)) throw errors.forbidden("Only admins can create top-level folders");
            } else {
              const parent = await requireFolder(
                tx,
                a,
                parentId,
                "edit",
                "You need edit on a folder to create folders in it",
              );
              if ((await folderDepth(tx, parentId)) + 1 > FOLDER_MAX_DEPTH) throw tooDeep();
              owner = parent.root_owner_id;
            }
            const [f]: { id: string }[] = await tx`
              INSERT INTO folders (parent_id, root_owner_id, name, created_by)
              VALUES (${parentId}, ${owner}, ${body.name}, ${a.id}) RETURNING id`;
            const created = (f as { id: string }).id;
            await ctx.audit(tx, {
              action: "folder.create",
              target: { type: "folder", id: created, name: body.name },
              details: { parent: await folderName(tx, parentId) },
            });
            return created;
          });
          return json(await folderDto(sql, a, id), { status: 201 });
        } catch (err) {
          if (pgCode(err) === "23505") throw folderNameTaken();
          throw err;
        }
      }),
    },

    "/api/folders/private": {
      GET: handler({ access: "admin" }, async ({ deps: { sql }, user }) => {
        await ensurePrivateRoots(sql);
        const a = user as Actor;
        const folders = new Map(
          (await listFolders(sql, a)).filter((f) => f.kind === "private").map((f) => [f.id, f]),
        );
        const roots: {
          id: string;
          user_id: string;
          email: string;
          display_name: string;
          disabled_at: Date | null;
          n: number;
        }[] = await sql`
          SELECT f.id, u.id AS user_id, u.email::text AS email, u.display_name, u.disabled_at,
            (SELECT count(*)::int FROM reports r JOIN folders rf ON rf.id = r.folder_id
             WHERE rf.root_owner_id = u.id) AS n
          FROM folders f JOIN users u ON u.id = f.root_owner_id
          WHERE f.parent_id IS NULL ORDER BY u.display_name, u.email`;
        const out: PrivateFolder[] = [];
        for (const r of roots) {
          const folder = folders.get(r.id);
          if (!folder) continue;
          out.push({
            folder,
            owner: {
              id: r.user_id,
              email: r.email,
              displayName: r.display_name,
              disabled: !!r.disabled_at,
            },
            reportCount: r.n,
          });
        }
        return { folders: out };
      }),
    },

    "/api/folders/:id": {
      GET: handler({ access: "viewer" }, async (ctx) => {
        const id = uuidParam(ctx.params, "id", "Folder");
        await requireFolder(ctx.deps.sql, actor(ctx), id);
        return folderDto(ctx.deps.sql, actor(ctx), id);
      }),
      PATCH: handler({ access: "editor", body: UpdateFolderRequestSchema }, async (ctx, body) => {
        const id = uuidParam(ctx.params, "id", "Folder");
        const a = actor(ctx);
        const { sql } = ctx.deps;
        try {
          await sql.begin(async (tx) => {
            await lockFolders(tx);
            const f = await requireFolder(tx, a, id);
            if (f.parent_id === null && f.root_owner_id !== null)
              throw errors.forbidden("My reports can't be renamed, moved or deleted");
            const target =
              body.parentId === undefined ? undefined : (body.parentId?.toLowerCase() ?? null);
            // Compare with the parent as the caller sees it (null when hidden), so sending a hidden
            // parent's id answers like any other folder the caller can't move into.
            const shownParent =
              f.parent_id !== null && (await folderLevel(tx, a, f.parent_id)) === NONE
                ? null
                : f.parent_id;
            const moving = target !== undefined && target !== shownParent;
            if (body.name !== undefined) await checkManage(tx, a, f);
            if (moving) {
              if (f.root_owner_id === null) {
                if (!isAdmin(a)) throw errors.forbidden("Only admins can move shared folders");
              } else if (!isAdmin(a) && f.lvl < EDIT) {
                throw errors.forbidden("You can't move this folder");
              }
              let targetOwner: string | null = null;
              let targetDepth = 0;
              if (target !== null) {
                const t = await requireFolder(
                  tx,
                  a,
                  target,
                  "edit",
                  "You need edit on the target folder",
                );
                targetOwner = t.root_owner_id;
                targetDepth = await folderDepth(tx, target);
              }
              if (target === null && f.root_owner_id !== null)
                throw errors.badRequest("A folder in My reports can't become a top-level folder");
              if (targetOwner !== f.root_owner_id)
                throw errors.badRequest("A folder can only move within its own tree");
              const below = await subtree(tx, id);
              if (target !== null && below.some((x) => x.id === target))
                throw new HttpError(
                  400,
                  "folder_cycle",
                  "A folder can't move into itself or its subfolders",
                );
              const height = Math.max(...below.map((x) => x.depth));
              if (targetDepth + height > FOLDER_MAX_DEPTH) throw tooDeep();
            }
            await tx`
              UPDATE folders SET
                name = ${body.name ?? f.name},
                parent_id = ${moving ? target : f.parent_id},
                updated_at = now()
              WHERE id = ${id}`;
            const name = await folderName(tx, id);
            const nextParent = moving ? (target ?? null) : f.parent_id;
            const changes = {
              ...changesOf({ name: f.name }, { name: name ?? f.name }),
              ...(nextParent !== f.parent_id && {
                parent: {
                  from: await folderName(tx, f.parent_id),
                  to: await folderName(tx, nextParent),
                },
              }),
            };
            if (Object.keys(changes).length)
              await ctx.audit(tx, {
                action: "folder.update",
                target: { type: "folder", id, name },
                details: { changes },
              });
          });
        } catch (err) {
          if (pgCode(err) === "23505") throw folderNameTaken();
          throw err;
        }
        return folderDto(sql, a, id);
      }),
      DELETE: handler({ access: "editor" }, async (ctx) => {
        const id = uuidParam(ctx.params, "id", "Folder");
        const a = actor(ctx);
        await ctx.deps.sql.begin(async (tx) => {
          await lockFolders(tx);
          const f = await requireFolder(tx, a, id);
          await checkManage(tx, a, f);
          // Counts everything, visible or not, and names none of it.
          const [busy] = await tx`
            SELECT 1 WHERE EXISTS (SELECT 1 FROM folders WHERE parent_id = ${id})
              OR EXISTS (SELECT 1 FROM reports WHERE folder_id = ${id})`;
          if (busy)
            throw new HttpError(409, "folder_not_empty", "Only an empty folder can be deleted");
          try {
            await tx`DELETE FROM folders WHERE id = ${id}`;
            await ctx.audit(tx, {
              action: "folder.delete",
              target: { type: "folder", id, name: f.name },
            });
          } catch (err) {
            // A report or subfolder landed meanwhile.
            if (pgCode(err) === "23503")
              throw new HttpError(409, "folder_not_empty", "Only an empty folder can be deleted");
            throw err;
          }
        });
      }),
    },

    "/api/folders/:id/grants": {
      GET: handler({ access: "admin" }, async (ctx) => {
        const id = uuidParam(ctx.params, "id", "Folder");
        await requireFolder(ctx.deps.sql, actor(ctx), id);
        return grantsOf(ctx.deps.sql, id);
      }),
      PUT: handler({ access: "admin", body: PutFolderGrantsRequestSchema }, async (ctx, body) => {
        const id = uuidParam(ctx.params, "id", "Folder");
        const { sql } = ctx.deps;
        await sql.begin(async (tx) => {
          const [f]: { root_owner_id: string | null; name: string }[] = await tx`
            SELECT root_owner_id, name::text AS name FROM folders WHERE id = ${id} FOR UPDATE`;
          if (!f) throw errors.notFound("Folder not found");
          if (f.root_owner_id)
            throw new HttpError(400, "private_folder", "Folders in My reports can't be shared");
          const grants = body.grants.map((g) => ({ ...g, groupId: g.groupId.toLowerCase() }));
          await requireGroups(
            tx,
            grants.map((g) => g.groupId),
          );
          const before = (await grantsOf(tx, id)).grants.map(grantText);
          await tx`DELETE FROM folder_grants WHERE folder_id = ${id}`;
          for (const g of grants)
            await tx`INSERT INTO folder_grants (folder_id, group_id, level)
                     VALUES (${id}, ${g.groupId}, ${g.level})`;
          const changes = listChanges(
            "grants",
            before,
            (await grantsOf(tx, id)).grants.map(grantText),
          );
          if (changes)
            await ctx.audit(tx, {
              action: "folder.grants",
              target: { type: "folder", id, name: f.name },
              details: { changes },
            });
        });
        return grantsOf(sql, id);
      }),
    },

    "/api/models/:id/grants": {
      GET: handler({ access: "admin" }, async (ctx) => {
        const id = uuidParam(ctx.params, "id", "Model");
        const [m] = await ctx.deps.sql`SELECT 1 FROM models WHERE id = ${id}`;
        if (!m) throw errors.notFound("Model not found");
        return modelGrantsOf(ctx.deps.sql, id);
      }),
      PUT: handler({ access: "admin", body: PutModelGrantsRequestSchema }, async (ctx, body) => {
        const id = uuidParam(ctx.params, "id", "Model");
        const { sql } = ctx.deps;
        await sql.begin(async (tx) => {
          await lockRowSecurity(tx);
          const [m]: { name: string }[] = await tx`
            SELECT name::text AS name FROM models WHERE id = ${id} FOR UPDATE`;
          if (!m) throw errors.notFound("Model not found");
          const ids = body.groupIds.map((g) => g.toLowerCase());
          await requireGroups(tx, ids);
          const before = (await modelGrantsOf(tx, id)).grants.map((g) => g.groupName);
          await tx`DELETE FROM model_grants WHERE model_id = ${id}`;
          for (const g of ids)
            await tx`INSERT INTO model_grants (model_id, group_id) VALUES (${id}, ${g})`;
          // A grant can make an unsecured model share tables with a secured one (D11).
          const acked = await guardOverlaps(tx, id, body.acknowledgeOverlap, ctx.user?.id ?? null);
          const changes = listChanges(
            "groups",
            before,
            (await modelGrantsOf(tx, id)).grants.map((g) => g.groupName),
          );
          if (changes || acked.length)
            await ctx.audit(tx, {
              action: "model.grants",
              target: { type: "model", id, name: m.name },
              details: { ...(changes && { changes }), ...overlapDetails(id, acked) },
            });
        });
        return modelGrantsOf(sql, id);
      }),
    },
  };
}
