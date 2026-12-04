/**
 * Embedding apps (embed-reports D5, D6, D10): hosts that frame reports with tokens they sign.
 * Only admins manage them, and only with a session: creating and rotating return a secret.
 */
import {
  type CreateEmbedAppRequestSchema,
  type EmbedApp,
  MAX_EMBED_APPS,
  type UpdateEmbedAppRequestSchema,
} from "@quackui/shared";
import type { SQL } from "bun";
import type { z } from "zod";
import type { AuditFn } from "../audit/record.ts";
import { newToken } from "../auth/session.ts";
import type { SecretBox } from "../delivery/secrets.ts";
import { errors, HttpError } from "../http.ts";
import { pgCode } from "../reports/routes.ts";
import { parseJson } from "../sources/repo.ts";

/** The field a secret is sealed under: the app id is the other half of its associated data. */
export const SECRET_FIELD = "secret";

export const embedSecretKeyMissing = () =>
  new HttpError(
    409,
    "secret_key_missing",
    "QUACKUI_SECRET_KEY isn't configured, so embedding apps can't be created or rotated",
  );

const nameTaken = () => new HttpError(409, "embed_app_name_taken", "An app has that name already");
const groupNotAllowed = () =>
  new HttpError(400, "embed_group_not_allowed", "Choose groups other than Everyone that exist");
export const appNotFound = () => errors.notFound("Embedding app not found");

type AppRow = {
  id: string;
  name: string;
  origins: unknown;
  groups: unknown;
  created_at: Date;
  updated_at: Date;
  last_used_at: Date | null;
};

const selectApps = (sql: SQL) => sql`
  SELECT a.id, a.name::text AS name, a.origins, a.created_at, a.updated_at, a.last_used_at,
    (SELECT coalesce(json_agg(json_build_object('id', g.id, 'name', g.name::text)
       ORDER BY lower(g.name::text)), '[]'::json)
     FROM embed_app_groups ag JOIN groups g ON g.id = ag.group_id WHERE ag.app_id = a.id) AS groups
  FROM embed_apps a`;

const iso = (d: Date) => new Date(d).toISOString();

const toApp = (r: AppRow): EmbedApp => ({
  id: r.id,
  name: r.name,
  origins: (parseJson<string[]>(r.origins) ?? []) as string[],
  groups: (parseJson<EmbedApp["groups"]>(r.groups) ?? []) as EmbedApp["groups"],
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
  lastUsedAt: r.last_used_at ? iso(r.last_used_at) : null,
});

export async function listApps(sql: SQL): Promise<EmbedApp[]> {
  const rows: AppRow[] = await sql`${selectApps(sql)} ORDER BY lower(a.name::text)`;
  return rows.map(toApp);
}

async function loadApp(sql: SQL, id: string): Promise<EmbedApp | null> {
  const [row]: AppRow[] = await sql`${selectApps(sql)} WHERE a.id = ${id}`;
  return row ? toApp(row) : null;
}

/** The groups exist and none is Everyone. */
async function checkGroups(tx: SQL, ids: string[]) {
  const rows: { id: string }[] = await tx`
    SELECT id FROM groups WHERE id IN ${tx(ids)} AND NOT builtin FOR SHARE`;
  if (rows.length !== ids.length) throw groupNotAllowed();
}

async function setGroups(tx: SQL, appId: string, ids: string[]) {
  await tx`DELETE FROM embed_app_groups WHERE app_id = ${appId}`;
  for (const g of ids)
    await tx`INSERT INTO embed_app_groups (app_id, group_id) VALUES (${appId}, ${g})`;
}

const summary = (app: EmbedApp) => ({
  origins: app.origins,
  groups: app.groups.map((g) => g.name),
});

export async function createApp(
  sql: SQL,
  box: SecretBox,
  me: { id: string },
  req: z.output<typeof CreateEmbedAppRequestSchema>,
  audit: AuditFn,
): Promise<{ app: EmbedApp; secret: string }> {
  if (!box.available) throw embedSecretKeyMissing();
  const id = crypto.randomUUID();
  const secret = newToken();
  const sealed = await box.seal(id, SECRET_FIELD, secret);
  try {
    const app = await sql.begin(async (tx) => {
      // One creation at a time, so the limit holds.
      await tx`LOCK TABLE embed_apps IN SHARE ROW EXCLUSIVE MODE`;
      const [{ n }] = await tx`SELECT count(*)::int AS n FROM embed_apps`;
      if (n >= MAX_EMBED_APPS)
        throw new HttpError(
          409,
          "embed_app_limit",
          `There can be at most ${MAX_EMBED_APPS} embedding apps; delete one first`,
        );
      await checkGroups(tx, req.groupIds);
      await tx`
        INSERT INTO embed_apps (id, name, origins, secret_sealed, created_by)
        VALUES (${id}, ${req.name}, ${JSON.stringify(req.origins)}::jsonb, ${sealed}, ${me.id})`;
      await setGroups(tx, id, req.groupIds);
      const made = await loadApp(tx, id);
      if (!made) throw new Error("embedding app not stored");
      await audit(tx, {
        action: "embed.create",
        target: { type: "embed_app", id, name: made.name },
        details: summary(made),
      });
      return made;
    });
    return { app, secret };
  } catch (err) {
    if (pgCode(err) === "23505") throw nameTaken();
    throw err;
  }
}

export async function updateApp(
  sql: SQL,
  id: string,
  req: z.output<typeof UpdateEmbedAppRequestSchema>,
  audit: AuditFn,
): Promise<EmbedApp> {
  try {
    return await sql.begin(async (tx) => {
      const [held] = await tx`SELECT 1 FROM embed_apps WHERE id = ${id} FOR UPDATE`;
      if (!held) throw appNotFound();
      const before = await loadApp(tx, id);
      if (!before) throw appNotFound();
      if (req.groupIds) await checkGroups(tx, req.groupIds);
      await tx`UPDATE embed_apps SET
        name = ${req.name ?? before.name},
        origins = ${JSON.stringify(req.origins ?? before.origins)}::jsonb,
        updated_at = now()
        WHERE id = ${id}`;
      if (req.groupIds) await setGroups(tx, id, req.groupIds);
      const after = await loadApp(tx, id);
      if (!after) throw appNotFound();
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      if (after.name !== before.name) changes.name = { from: before.name, to: after.name };
      const was = summary(before);
      const now = summary(after);
      if (JSON.stringify(was.origins) !== JSON.stringify(now.origins))
        changes.origins = { from: was.origins, to: now.origins };
      if (JSON.stringify(was.groups) !== JSON.stringify(now.groups))
        changes.groups = { from: was.groups, to: now.groups };
      if (Object.keys(changes).length)
        await audit(tx, {
          action: "embed.update",
          target: { type: "embed_app", id, name: after.name },
          details: { changes },
        });
      return after;
    });
  } catch (err) {
    if (pgCode(err) === "23505") throw nameTaken();
    throw err;
  }
}

/** A new secret; the old one stops at once, views under way included (their release checks the version). */
export async function rotateApp(
  sql: SQL,
  box: SecretBox,
  id: string,
  audit: AuditFn,
): Promise<{ app: EmbedApp; secret: string }> {
  if (!box.available) throw embedSecretKeyMissing();
  const secret = newToken();
  const sealed = await box.seal(id, SECRET_FIELD, secret);
  const app = await sql.begin(async (tx) => {
    const [held] = await tx`SELECT 1 FROM embed_apps WHERE id = ${id} FOR UPDATE`;
    if (!held) throw appNotFound();
    await tx`UPDATE embed_apps SET secret_sealed = ${sealed},
      secret_version = secret_version + 1, updated_at = now() WHERE id = ${id}`;
    const app = await loadApp(tx, id);
    if (!app) throw appNotFound();
    await audit(tx, {
      action: "embed.rotate",
      target: { type: "embed_app", id, name: app.name },
    });
    return app;
  });
  return { app, secret };
}

export async function deleteApp(sql: SQL, id: string, audit: AuditFn): Promise<void> {
  await sql.begin(async (tx) => {
    const [held] = await tx`SELECT 1 FROM embed_apps WHERE id = ${id} FOR UPDATE`;
    if (!held) throw appNotFound();
    const app = await loadApp(tx, id);
    await tx`DELETE FROM embed_apps WHERE id = ${id}`;
    await audit(tx, {
      action: "embed.delete",
      target: { type: "embed_app", id, name: app?.name ?? null },
      ...(app ? { details: summary(app) } : {}),
    });
  });
}

/** What a view needs of an app; null when unknown. `lock` holds it against rotation and deletion. */
export type TokenApp = {
  id: string;
  name: string;
  secret_sealed: string;
  secret_version: number;
  groups: string[];
};

export async function appForToken(sql: SQL, id: string, lock = false): Promise<TokenApp | null> {
  // Lock first, then read in a new statement: a statement that waited on the lock would still read
  // the groups as they were before the change it waited for.
  if (lock) {
    const [held] = await sql`SELECT 1 FROM embed_apps WHERE id = ${id} FOR SHARE`;
    if (!held) return null;
  }
  const [row]: (Omit<TokenApp, "groups"> & { groups: unknown })[] =
    await sql`SELECT a.id, a.name::text AS name, a.secret_sealed, a.secret_version,
        (SELECT coalesce(json_agg(group_id), '[]'::json) FROM embed_app_groups
         WHERE app_id = a.id) AS groups
        FROM embed_apps a WHERE a.id = ${id}`;
  if (!row) return null;
  const groups = ((parseJson<string[]>(row.groups) ?? []) as string[]).map((g) =>
    String(g).toLowerCase(),
  );
  return { ...row, groups };
}

/** The origins that may frame an app's page; null when the app is unknown. */
export async function appOrigins(sql: SQL, id: string): Promise<string[] | null> {
  const [row]: { origins: unknown }[] = await sql`SELECT origins FROM embed_apps WHERE id = ${id}`;
  return row ? ((parseJson<string[]>(row.origins) ?? []) as string[]) : null;
}
