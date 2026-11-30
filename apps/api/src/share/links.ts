/**
 * Share links (expiring-share-links): creating, listing, revoking, and deciding whether one works.
 */
import { visibleModel } from "@quackui/query";
import {
  type CreateShareLinkRequestSchema,
  MAX_SHARE_LINKS_PER_REPORT,
  type ModelDefinition,
  type ReportDefinition,
  ReportDefinitionReadSchema,
  type RunAnswers,
  SHARE_LINKS_DISABLED,
  type ShareGroup,
  type ShareLink,
  type ShareStopped,
} from "@quackui/shared";
import type { SQL } from "bun";
import type { z } from "zod";
import {
  type Actor,
  actorGroups,
  canEditSchedules,
  canUseModel,
  isAdmin,
  linkViewer,
  loadActor,
} from "../access/index.ts";
import { modelSnapshot, rowAccessFor } from "../access/rows.ts";
import type { AuditFn } from "../audit/record.ts";
import { hashPassword } from "../auth/password.ts";
import { hashToken, newToken } from "../auth/session.ts";
import { errors, HttpError, type SessionUser } from "../http.ts";
import { answerProblem } from "../runs/service.ts";
import { parseJson } from "../sources/repo.ts";

const KEEP_EXPIRED_DAYS = 30;

export type LinkRow = {
  id: string;
  name: string;
  report_id: string;
  report_name: string;
  model_id: string;
  definition: unknown;
  group_id: string;
  group_name: string;
  created_by: string;
  creator_name: string;
  password_hash: string | null;
  answers: unknown;
  created_at: Date;
  expires_at: Date;
  last_viewed_at: Date | null;
  expired: boolean;
  enabled: boolean;
};

const selectLinks = (sql: SQL) => sql`
  SELECT l.id, l.name, l.report_id, r.name::text AS report_name, r.model_id, r.definition,
    l.group_id, g.name::text AS group_name, l.created_by, u.display_name AS creator_name,
    l.password_hash, l.answers, l.created_at, l.expires_at, l.last_viewed_at,
    l.expires_at <= now() AS expired, (SELECT enabled FROM share_settings) AS enabled
  FROM share_links l JOIN reports r ON r.id = l.report_id JOIN groups g ON g.id = l.group_id
  JOIN users u ON u.id = l.created_by`;

export const linkAnswers = (row: Pick<LinkRow, "answers">) =>
  (parseJson<RunAnswers>(row.answers) ?? {}) as RunAnswers;

export const linkDefinition = (row: Pick<LinkRow, "definition">): ReportDefinition =>
  ReportDefinitionReadSchema.parse(parseJson(row.definition));

/** The setting as it is now. */
export async function shareEnabled(sql: SQL): Promise<boolean> {
  const [s]: { enabled: boolean }[] = await sql`SELECT enabled FROM share_settings`;
  return s?.enabled ?? false;
}

/** Whether an actor may share as a group: admins as any, others as their own and Everyone. */
async function mayShareAs(sql: SQL, a: Actor, groupId: string): Promise<boolean> {
  const [g] = isAdmin(a)
    ? await sql`SELECT 1 FROM groups WHERE id = ${groupId}`
    : await sql`SELECT 1 FROM groups WHERE id = ${groupId} AND id IN (${actorGroups(sql, a)})`;
  return !!g;
}

/** The report's answers problem under the fields a link's viewers have. */
async function answersProblem(
  sql: SQL,
  groupId: string,
  modelId: string,
  def: ReportDefinition,
  answers: RunAnswers,
) {
  const snapshot = await modelSnapshot(sql, modelId);
  if (!snapshot) return { code: "invalid_answer" as const, message: "The model is missing" };
  const access = await rowAccessFor(sql, linkViewer(groupId), modelId, snapshot);
  const model: ModelDefinition = visibleModel(snapshot.definition, access.columns).definition;
  return answerProblem(def, model, answers);
}

/**
 * Why a link doesn't work, or null when it does (expiry is the caller's). Evaluated on every view
 * and again before one is released: nothing of the creator's access is copied into the link.
 */
export async function stoppedBecause(sql: SQL, row: LinkRow): Promise<ShareStopped | null> {
  if (!row.enabled) return "disabled";
  if (!(await canEditSchedules(sql, row.created_by, row.report_id))) return "creator";
  const creator = await loadActor(sql, row.created_by);
  if (!creator || !(await mayShareAs(sql, creator, row.group_id))) return "group";
  if (!(await canUseModel(sql, linkViewer(row.group_id), row.model_id))) return "model";
  const problem = await answersProblem(
    sql,
    row.group_id,
    row.model_id,
    linkDefinition(row),
    linkAnswers(row),
  );
  return problem ? "answers" : null;
}

/** A link by its secret, locked when `lock`; null when unknown. */
export async function linkBySecret(sql: SQL, secret: string): Promise<LinkRow | null> {
  const [row]: LinkRow[] =
    await sql`${selectLinks(sql)} WHERE l.secret_hash = ${hashToken(secret)}`;
  return row ?? null;
}

/** A link by id with its row locked, so revoking it waits. Null when it is gone. */
export async function lockLink(tx: SQL, id: string): Promise<LinkRow | null> {
  const [held] = await tx`SELECT 1 FROM share_links WHERE id = ${id} FOR UPDATE`;
  if (!held) return null;
  const [row]: LinkRow[] = await tx`${selectLinks(tx)} WHERE l.id = ${id}`;
  return row ?? null;
}

/** The viewers' access key now: it changes with the rows or columns they may read. */
export async function viewerKey(sql: SQL, row: LinkRow): Promise<string | null> {
  const snapshot = await modelSnapshot(sql, row.model_id);
  if (!snapshot) return null;
  return (await rowAccessFor(sql, linkViewer(row.group_id), row.model_id, snapshot)).accessKey;
}

const iso = (d: Date) => new Date(d).toISOString();

async function toLink(sql: SQL, row: LinkRow, a: Actor): Promise<ShareLink> {
  const stopped = row.expired ? null : await stoppedBecause(sql, row);
  const admin = isAdmin(a);
  const named = admin || (await mayShareAs(sql, a, row.group_id));
  return {
    id: row.id,
    name: row.name,
    report: { id: row.report_id, name: row.report_name },
    group: named ? { id: row.group_id, name: row.group_name } : null,
    createdBy: { id: row.created_by, displayName: row.creator_name },
    createdAt: iso(row.created_at),
    expiresAt: iso(row.expires_at),
    lastViewedAt: row.last_viewed_at ? iso(row.last_viewed_at) : null,
    hasPassword: row.password_hash !== null,
    working: !row.expired && stopped === null,
    stopped: admin || row.created_by === a.id ? stopped : null,
  };
}

/** Links of one report, or (for admins) all, newest first. */
export async function listLinks(sql: SQL, a: Actor, reportId?: string): Promise<ShareLink[]> {
  const rows: LinkRow[] = await sql`${selectLinks(sql)}
    WHERE ${reportId ? sql`l.report_id = ${reportId}` : sql`true`}
      AND l.expires_at > now() - make_interval(days => ${KEEP_EXPIRED_DAYS})
    ORDER BY l.created_at DESC, l.id`;
  const out: ShareLink[] = [];
  for (const row of rows) out.push(await toLink(sql, row, a));
  return out;
}

/** The groups a caller may share a model's data as, and what each would show. */
export async function shareGroups(sql: SQL, a: Actor, modelId: string): Promise<ShareGroup[]> {
  const snapshot = await modelSnapshot(sql, modelId);
  if (!snapshot) return [];
  const groups: { id: string; name: string }[] = await sql`
    SELECT id, name::text AS name FROM groups
    WHERE ${isAdmin(a) ? sql`true` : sql`id IN (${actorGroups(sql, a)})`}
      AND EXISTS (SELECT 1 FROM model_grants m JOIN groups mg ON mg.id = m.group_id
                  WHERE m.model_id = ${modelId} AND (mg.builtin OR mg.id = groups.id))
    ORDER BY builtin DESC, name`;
  const out: ShareGroup[] = [];
  for (const g of groups) {
    const access = await rowAccessFor(sql, linkViewer(g.id), modelId, snapshot);
    out.push({
      ...g,
      ...(access.restricted ? { rowScope: access.scope } : {}),
      columnsLimited: access.columns.hidden.length + access.columns.masked.length > 0,
    });
  }
  return out;
}

const notAllowed = () =>
  new HttpError(
    400,
    "share_group_not_allowed",
    "Choose a group you are in that can use the report's model",
  );

/** Creates a link to a report the caller was already checked to be able to edit. */
export async function createLink(
  sql: SQL,
  me: SessionUser,
  report: { id: string; modelId: string },
  req: z.output<typeof CreateShareLinkRequestSchema>,
  audit: AuditFn,
): Promise<{ link: ShareLink; secret: string }> {
  const groupId = req.groupId.toLowerCase();
  const secret = newToken();
  const password = req.password ? await hashPassword(req.password) : null;
  const link = await sql.begin(async (tx) => {
    // Held, so the report can't change or go while its answers are checked and links counted.
    const [held]: { definition: unknown; name: string }[] = await tx`
      SELECT definition, name::text AS name FROM reports WHERE id = ${report.id} FOR UPDATE`;
    if (!held) throw errors.notFound("Report not found");
    if (!(await shareEnabled(tx)))
      throw new HttpError(403, SHARE_LINKS_DISABLED, "Share links are turned off");
    if (
      !(await mayShareAs(tx, me, groupId)) ||
      !(await canUseModel(tx, linkViewer(groupId), report.modelId))
    )
      throw notAllowed();
    const problem = await answersProblem(
      tx,
      groupId,
      report.modelId,
      linkDefinition(held),
      req.answers,
    );
    if (problem) throw new HttpError(400, problem.code, problem.message);
    const [{ n }] = await tx`
      SELECT count(*)::int AS n FROM share_links
      WHERE report_id = ${report.id} AND expires_at > now()`;
    if (n >= MAX_SHARE_LINKS_PER_REPORT)
      throw new HttpError(
        409,
        "share_link_limit",
        `A report can have at most ${MAX_SHARE_LINKS_PER_REPORT} share links; revoke one first`,
      );
    const [made]: { id: string }[] = await tx`
      INSERT INTO share_links (secret_hash, report_id, group_id, created_by, name, password_hash,
        answers, expires_at)
      VALUES (${hashToken(secret)}, ${report.id}, ${groupId}, ${me.id}, ${req.name}, ${password},
        ${JSON.stringify(req.answers)}::jsonb, now() + make_interval(days => ${req.expiresInDays}))
      RETURNING id`;
    const row = await lockLink(tx, made?.id ?? "");
    if (!row) throw new Error("share link not stored");
    await audit(tx, {
      action: "share.create",
      target: { type: "share_link", id: row.id, name: row.name },
      details: {
        report: row.report_name,
        reportId: row.report_id,
        group: row.group_name,
        expiresAt: iso(row.expires_at),
        password: password !== null,
      },
    });
    return toLink(tx, row, me);
  });
  return { link, secret };
}

/** A link's report, for checking the caller may manage it. */
export async function linkReport(sql: SQL, id: string): Promise<string | null> {
  const [l]: { report_id: string }[] =
    await sql`SELECT report_id FROM share_links WHERE id = ${id}`;
  return l?.report_id ?? null;
}

export async function revokeLink(sql: SQL, id: string, audit: AuditFn): Promise<boolean> {
  return sql.begin(async (tx) => {
    const row = await lockLink(tx, id);
    if (!row) return false;
    await tx`DELETE FROM share_links WHERE id = ${id}`;
    await audit(tx, {
      action: "share.revoke",
      target: { type: "share_link", id, name: row.name },
      details: { report: row.report_name, reportId: row.report_id, group: row.group_name },
    });
    return true;
  });
}

/** Turns share links on or off for everyone. */
export async function setShareEnabled(sql: SQL, enabled: boolean, audit: AuditFn) {
  await sql.begin(async (tx) => {
    const [was]: { enabled: boolean }[] = await tx`SELECT enabled FROM share_settings FOR UPDATE`;
    if (was?.enabled === enabled) return;
    await tx`UPDATE share_settings SET enabled = ${enabled}`;
    await audit(tx, {
      action: "share.settings",
      target: { type: "settings", name: "Share links" },
      details: { changes: { enabled: { from: was?.enabled ?? false, to: enabled } } },
    });
  });
}

/** Drop links that expired long ago. */
export async function cleanupShareLinks(sql: SQL) {
  await sql`DELETE FROM share_links
            WHERE expires_at <= now() - make_interval(days => ${KEEP_EXPIRED_DAYS})`;
}
