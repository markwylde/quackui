/**
 * Deleting a user (delete-users). One transaction moves or deletes their content, cancels their
 * runs, removes their address and personal data from history, and deletes the account; schedules
 * and runs in other processes are told after commit.
 */

import {
  type DeleteUserRequest,
  FOLDER_MAX_DEPTH,
  MY_REPORTS,
  type UserDeletionSummary,
} from "@quackui/shared";
import type { SQL } from "bun";
import { privateRoot, subtree, tooDeep } from "../access/index.ts";
import { emailKey } from "../auth/ratelimit.ts";
import type { UserRow } from "../auth/users-repo.ts";
import { LOCKS } from "../db.ts";
import { cancelPending } from "../delivery/destinations.ts";
import { type Ctx, errors } from "../http.ts";
import { recordRunEnd } from "../metrics.ts";
import { requireOtherAdmin } from "./admin-guard.ts";

export const DELETED_USER = "Deleted user";
const TRANSFERRED = "Transferred reports";

/** What a user owns, for the confirmation before deleting them. */
export async function deletionSummary(sql: SQL, id: string): Promise<UserDeletionSummary> {
  const [u] = await sql`SELECT 1 FROM users WHERE id = ${id}`;
  if (!u) throw errors.notFound("User not found");
  const [r]: UserDeletionSummary[] = await sql`
    SELECT
      (SELECT count(*)::int FROM reports WHERE folder_id IN
        (SELECT id FROM folders WHERE root_owner_id = ${id})) AS reports,
      (SELECT count(*)::int FROM folders
        WHERE root_owner_id = ${id} AND parent_id IS NOT NULL) AS folders,
      (SELECT count(*)::int FROM report_schedules WHERE owner_id = ${id}) AS schedules,
      (SELECT count(*)::int FROM api_tokens WHERE user_id = ${id}) AS "apiTokens",
      (SELECT count(*)::int FROM share_links WHERE created_by = ${id}) AS "shareLinks"`;
  return r as UserDeletionSummary;
}

type Named = { id: string; name: string };
type Recipient = Named & { email: string };

export async function deleteUser(ctx: Ctx, rawId: string, body: DeleteUserRequest): Promise<void> {
  const { sql, runs, schedules, config } = ctx.deps;
  const me = ctx.user;
  if (!me) throw errors.unauthorized();
  // Ids arrive in any case; compare them as Postgres does.
  const id = rawId.toLowerCase();
  const transferTo = body.content === "transfer" ? body.transferTo.toLowerCase() : null;
  if (me.id.toLowerCase() === id) throw errors.conflict("You can't delete your own account");

  const after = await sql.begin(async (tx) => {
    // Lock order: admin guard, folder tree, users, reports, folders, schedules, runs. Reports
    // come before folders, as a report move locks its report and then the target folder.
    await tx`SELECT pg_advisory_xact_lock(${LOCKS.adminGuard})`;
    await tx`SELECT pg_advisory_xact_lock(${LOCKS.folders})`;
    const [cur]: UserRow[] = await tx`SELECT * FROM users WHERE id = ${id} FOR UPDATE`;
    if (!cur) throw errors.notFound("User not found");
    const [caller]: { role: string; disabled_at: Date | null }[] = await tx`
      SELECT role::text AS role, disabled_at FROM users WHERE id = ${me.id} FOR SHARE`;
    if (caller?.role !== "admin" || caller.disabled_at)
      throw errors.conflict("Your account can no longer delete users");
    if (cur.role === "admin" && cur.disabled_at === null)
      await requireOtherAdmin(tx, config.passwordLogin, cur);

    let recipient: Recipient | null = null;
    if (transferTo !== null) {
      const [r]: (Recipient & { role: string; disabled_at: Date | null })[] =
        transferTo === id
          ? []
          : await tx`SELECT id, display_name AS name, email::text AS email, role::text AS role,
                       disabled_at
                     FROM users WHERE id = ${transferTo} FOR SHARE`;
      if (!r || r.disabled_at || r.role === "viewer")
        throw errors.badRequest("Their content can only go to another active editor or admin");
      recipient = { id: r.id, name: r.name, email: r.email };
    }

    // Their My reports tree: every folder carries the root's owner. Folder changes wait on the
    // advisory lock; a report created in the tree meanwhile is picked up once folders are locked.
    const treeIds = async (): Promise<string[]> =>
      (await tx`SELECT id FROM folders WHERE root_owner_id = ${id}`).map(
        (f: { id: string }) => f.id,
      );
    const reportsIn = async (ids: string[]): Promise<(Named & { folder_id: string })[]> =>
      ids.length
        ? tx`SELECT id, name::text AS name, folder_id FROM reports WHERE folder_id IN ${tx(ids)}`
        : [];
    const locked = new Set<string>();
    const lockReports = async (ids: string[]) => {
      const fresh = [...new Set(ids)].filter((r) => !locked.has(r)).sort();
      if (!fresh.length) return;
      await tx`SELECT 1 FROM reports WHERE id IN ${tx(fresh)} ORDER BY id FOR UPDATE`;
      for (const r of fresh) locked.add(r);
    };
    const ownedReports: { id: string }[] = await tx`
      SELECT DISTINCT report_id AS id FROM report_schedules WHERE owner_id = ${id}`;
    await lockReports([
      ...(await reportsIn(await treeIds())).map((r) => r.id),
      ...ownedReports.map((r) => r.id),
    ]);
    const folders: { id: string; parent_id: string | null; name: string }[] = await tx`
      SELECT id, parent_id, name::text AS name FROM folders
      WHERE root_owner_id = ${id} ORDER BY id FOR UPDATE`;
    const root = folders.find((f) => f.parent_id === null) ?? null;
    const treeReports = await reportsIn(folders.map((f) => f.id));
    await lockReports(treeReports.map((r) => r.id));
    const owned: (Named & { report_id: string; report: string })[] = await tx`
      SELECT s.id, s.name::text AS name, s.report_id, r.name::text AS report
      FROM report_schedules s JOIN reports r ON r.id = s.report_id
      WHERE s.owner_id = ${id} ORDER BY s.id FOR UPDATE OF s`;

    const treeReportIds = new Set(treeReports.map((r) => r.id));
    const counts = { reports: treeReports.length, folders: folders.length - (root ? 1 : 0) };
    const unregister: string[] = [];
    const abort: string[] = [];

    if (recipient) {
      await transferTree(ctx, tx, root, folders, treeReports, recipient);
      // A new owner starts the alert state afresh; runs queued before keep their hands off it.
      if (owned.length)
        await tx`
          UPDATE report_schedules SET owner_id = ${recipient.id},
            config_rev = config_rev + 1, updated_at = now()
          WHERE id IN ${tx(owned.map((s) => s.id))}`;
      for (const s of owned)
        await ctx.audit(tx, {
          action: "schedule.update",
          target: { type: "schedule", id: s.id, name: s.name },
          details: {
            report: s.report,
            reportId: s.report_id,
            // By email, as schedule saves record owners, so a later deletion can scrub it.
            changes: { owner: { from: DELETED_USER, to: recipient.email } },
          },
        });
    } else {
      // Schedules on reports outside the tree; the tree's own go with their reports.
      const shared = owned.filter((s) => !treeReportIds.has(s.report_id));
      if (shared.length) {
        const ids = shared.map((s) => s.id);
        await cancelPending(
          tx,
          tx`schedule_delivery_id IN (SELECT id FROM schedule_deliveries WHERE schedule_id IN ${tx(ids)})`,
          "schedule_removed",
        );
        await tx`DELETE FROM report_schedules WHERE id IN ${tx(ids)}`;
        for (const s of shared)
          await ctx.audit(tx, {
            action: "schedule.delete",
            target: { type: "schedule", id: s.id, name: s.name },
            details: { report: s.report },
          });
        unregister.push(...ids);
      }
      if (treeReports.length) {
        const ids = treeReports.map((r) => r.id);
        const gone: { id: string; report_id: string }[] = await tx`
          SELECT id, report_id FROM report_schedules WHERE report_id IN ${tx(ids)}`;
        const active: { id: string }[] = await tx`
          SELECT id FROM report_runs WHERE report_id IN ${tx(ids)}
            AND status IN ('queued', 'running')`;
        await tx`DELETE FROM reports WHERE id IN ${tx(ids)}`;
        for (const r of treeReports)
          await ctx.audit(tx, {
            action: "report.delete",
            target: { type: "report", id: r.id, name: r.name },
            details: { schedules: gone.filter((s) => s.report_id === r.id).length },
          });
        unregister.push(...gone.map((s) => s.id));
        abort.push(...active.map((r) => r.id));
      }
      await deleteTree(ctx, tx, root, folders);
    }

    // Their runs, whichever way their content went (those of deleted reports are gone).
    const theirRuns: { id: string }[] = await tx`
      SELECT id FROM report_runs
      WHERE (run_as = ${id} OR requested_by = ${id}) AND status IN ('queued', 'running')`;
    const cancelled = await runs.cancelIn(
      tx,
      theirRuns.map((r) => r.id),
      "Cancelled: the user it ran for was deleted",
    );
    abort.push(...theirRuns.map((r) => r.id));

    await forgetPerson(tx, cur);

    await ctx.audit(tx, {
      action: "user.delete",
      target: { type: "user", id, name: DELETED_USER },
      details: {
        content: recipient ? "transferred" : "deleted",
        ...(recipient && { recipient: recipient.email, recipientId: recipient.id }),
        reports: counts.reports,
        folders: counts.folders,
        schedules: owned.length,
      },
    });
    await tx`DELETE FROM users WHERE id = ${id}`;
    return { unregister, abort, cancelled };
  });

  // After commit: stop runs here and drop the cron entries (reconcile repairs failures).
  for (const trigger of after.cancelled) recordRunEnd(trigger, "cancelled");
  runs.abortRuns(after.abort);
  if (after.unregister.length) await schedules.unregister(after.unregister);
}

/** Moves a non-empty tree under a new subfolder of the recipient's My reports (D4). */
async function transferTree(
  ctx: Ctx,
  tx: SQL,
  root: { id: string } | null,
  folders: { id: string; parent_id: string | null }[],
  reports: { folder_id: string }[],
  recipient: Recipient,
): Promise<void> {
  if (!root) return;
  if (folders.length > 1 || reports.length > 0) {
    // The tree's root becomes the new subfolder's level: everything below moves down one.
    const height = Math.max(...(await subtree(tx, root.id)).map((x) => x.depth));
    if (height + 1 > FOLDER_MAX_DEPTH) throw tooDeep();
    const target = await privateRoot(tx, recipient.id);
    const taken: { name: string }[] = await tx`
      SELECT lower(name::text) AS name FROM folders WHERE parent_id = ${target}`;
    const names = new Set(taken.map((t) => t.name));
    let name = TRANSFERRED;
    for (let n = 2; names.has(name.toLowerCase()); n++) name = `${TRANSFERRED} (${n})`;
    const [created]: { id: string }[] = await tx`
      INSERT INTO folders (name, parent_id, root_owner_id, created_by)
      VALUES (${name}, ${target}, ${recipient.id}, ${ctx.user?.id ?? null}) RETURNING id`;
    const into = (created as { id: string }).id;
    await ctx.audit(tx, {
      action: "folder.create",
      target: { type: "folder", id: into, name },
      details: { parent: MY_REPORTS },
    });
    const movedFolders: Named[] = await tx`
      UPDATE folders SET parent_id = ${into}, updated_at = now()
      WHERE parent_id = ${root.id} RETURNING id, name::text AS name`;
    for (const f of movedFolders)
      await ctx.audit(tx, {
        action: "folder.update",
        target: { type: "folder", id: f.id, name: f.name },
        details: { changes: { parent: { from: MY_REPORTS, to: name } } },
      });
    const below = folders.filter((f) => f.id !== root.id).map((f) => f.id);
    if (below.length)
      await tx`UPDATE folders SET root_owner_id = ${recipient.id} WHERE id IN ${tx(below)}`;
    const movedReports: Named[] = await tx`
      UPDATE reports SET folder_id = ${into}
      WHERE folder_id = ${root.id} RETURNING id, name::text AS name`;
    for (const r of movedReports)
      await ctx.audit(tx, {
        action: "report.move",
        target: { type: "report", id: r.id, name: r.name },
        details: { changes: { folder: { from: MY_REPORTS, to: name } } },
      });
  }
  await tx`DELETE FROM folders WHERE id = ${root.id}`;
}

/** Deletes an emptied tree deepest first (`parent_id` is RESTRICT). */
async function deleteTree(
  ctx: Ctx,
  tx: SQL,
  root: { id: string } | null,
  folders: { id: string; name: string }[],
): Promise<void> {
  if (!root) return;
  const depths = await subtree(tx, root.id);
  const byDepth = new Map<number, string[]>();
  for (const d of depths) byDepth.set(d.depth, [...(byDepth.get(d.depth) ?? []), d.id]);
  const name = new Map(folders.map((f) => [f.id, f.name]));
  for (const depth of [...byDepth.keys()].sort((a, b) => b - a)) {
    const ids = byDepth.get(depth) ?? [];
    await tx`DELETE FROM folders WHERE id IN ${tx(ids)}`;
    if (depth > 1)
      for (const fid of ids)
        await ctx.audit(tx, {
          action: "folder.delete",
          target: { type: "folder", id: fid, name: name.get(fid) ?? null },
        });
  }
}

/** Replaces whole values equal to the email (ignoring case) and, where `linked`, to the name. */
function scrub(v: unknown, email: string, name: string, linked: boolean): unknown {
  if (typeof v === "string")
    return v.toLowerCase() === email || (linked && v === name) ? DELETED_USER : v;
  if (Array.isArray(v)) return v.map((x) => scrub(x, email, name, linked));
  if (v && typeof v === "object")
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [k, scrub(x, email, name, linked)]),
    );
  return v;
}

/** Removes the person's address and name from deliveries, logs and the audit log (D7). */
async function forgetPerson(tx: SQL, u: UserRow): Promise<void> {
  const id = u.id;
  const email = u.email.toLowerCase();
  const name = u.display_name;

  // Deliveries they sent, and sends to their address.
  await cancelPending(tx, tx`sender_id = ${id} AND trigger = 'manual'`, "sender_not_allowed");
  await tx`UPDATE deliveries SET sender_name = ${DELETED_USER} WHERE sender_id = ${id}`;
  await cancelPending(tx, tx`lower(target) = ${email}`, "target_removed");
  await tx`UPDATE deliveries SET target = ${DELETED_USER} WHERE lower(target) = ${email}`;

  // Their address leaves every recipient list, so it can't become an outside address.
  // Recipients may be stored as an array or as a JSON string holding one.
  const list = tx`(CASE jsonb_typeof(recipients)
    WHEN 'array' THEN recipients
    WHEN 'string' THEN (recipients #>> '{}')::jsonb
    ELSE '[]'::jsonb END)`;
  const changed: { id: string }[] = await tx`
    UPDATE schedule_deliveries SET
      recipients = (SELECT coalesce(jsonb_agg(r), '[]'::jsonb)
                    FROM jsonb_array_elements_text(${list}) r WHERE lower(r) <> ${email}),
      revision = revision + 1
    WHERE EXISTS (SELECT 1 FROM jsonb_array_elements_text(${list}) r WHERE lower(r) = ${email})
    RETURNING id`;
  if (changed.length) {
    await cancelPending(
      tx,
      tx`schedule_delivery_id IN ${tx(changed.map((c) => c.id))}`,
      "delivery_changed",
    );
    // An email delivery left with nobody to send to goes, rather than send to no one.
    await tx`DELETE FROM schedule_deliveries
             WHERE id IN ${tx(changed.map((c) => c.id))} AND recipients = '[]'::jsonb`;
  }

  // Failed sign-ins and reset requests counted against the address.
  await tx`DELETE FROM login_attempts
           WHERE key IN (${emailKey(email)}, ${`reset-${emailKey(email)}`})`;

  // The two lines RunService.cancel writes.
  for (const suffix of ["", " before it started"])
    await tx`UPDATE run_logs SET message = ${`Cancelled by ${DELETED_USER}${suffix}`}
             WHERE message = ${`Cancelled by ${name}${suffix}`}`;

  // Audit entries keep the user's id; their name and email go.
  const rows: {
    id: string;
    actor_id: string | null;
    actor_name: string | null;
    actor_email: string | null;
    target_type: string | null;
    target_id: string | null;
    target_name: string | null;
    details: Record<string, unknown>;
  }[] = await tx`
    SELECT id::text AS id, actor_id, actor_name, actor_email, target_type, target_id, target_name,
           details
    FROM audit_log
    WHERE actor_id = ${id} OR target_id = ${id} OR details->>'userId' = ${id}
       OR details->>'recipientId' = ${id}
       OR lower(target_name) = ${email} OR lower(actor_email) = ${email}
       OR strpos(lower(details::text), ${JSON.stringify(email)}) > 0`;
  for (const r of rows) {
    const d = r.details as { userId?: string; recipientId?: string };
    const linked = r.actor_id === id || r.target_id === id || d.userId === id;
    const isActor = r.actor_id === id;
    const actorName = isActor ? DELETED_USER : r.actor_name;
    const actorEmail = isActor ? null : (scrub(r.actor_email, email, name, false) as string | null);
    const targetName =
      r.target_type === "user" && (r.target_id === id || r.target_name?.toLowerCase() === email)
        ? DELETED_USER
        : (scrub(r.target_name, email, name, linked && r.target_id === id) as string | null);
    let details = scrub(r.details, email, name, linked) as Record<string, unknown>;
    if (r.target_type === "user" && r.target_id === id) {
      const { displayName: _d, email: _e, ...rest } = details;
      details = rest;
    }
    await tx`
      UPDATE audit_log SET actor_name = ${actorName}, actor_email = ${actorEmail},
        target_name = ${targetName}, details = ${JSON.stringify(details)}::jsonb
      WHERE id = ${r.id}::bigint`;
  }
}
