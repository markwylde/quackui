import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { runsFinished } from "../src/metrics.ts";
import { ADMIN, hasDb, readJson, settlePasswords, startApp, type TestApp } from "./harness.ts";

/** Deleting users (delete-users): content transfer or deletion, guards and personal data. */
describe.skipIf(!hasDb)("user deletion", () => {
  let app: TestApp;
  let admin: string;
  let adminId: string;
  let modelId: string;
  let sharedId: string;

  beforeAll(async () => {
    app = await startApp();
    const s = await app.login(ADMIN.email, ADMIN.password);
    admin = s.cookie ?? "";
    adminId = (await readJson(await app.req("/api/auth/me", { cookie: admin }))).user.id;
    const [source] = await app.sql`
      INSERT INTO sources (location, relative_path, name) VALUES ('data', 'x.duckdb', 'x.duckdb')
      RETURNING id`;
    const [model] = await app.sql`
      INSERT INTO models (name, current_version) VALUES ('Retail', 1) RETURNING id`;
    await app.sql`INSERT INTO model_versions (model_id, version, definition)
                  VALUES (${model.id}, 1, '{}')`;
    await app.sql`INSERT INTO model_version_sources (model_id, version, alias, source_id, fingerprint)
                  VALUES (${model.id}, 1, 'x', ${source.id}, 'fp')`;
    modelId = model.id;
    const [shared] = await app.sql`
      SELECT id FROM folders WHERE name = 'Shared' AND parent_id IS NULL AND root_owner_id IS NULL`;
    sharedId =
      shared?.id ??
      (await app.sql`INSERT INTO folders (name) VALUES ('Shared') RETURNING id`)[0].id;
  });
  afterAll(() => app.close());

  type U = { id: string; email: string; name: string; cookie: string };
  const user = async (role = "editor", extra = ""): Promise<U> => {
    const tag = crypto.randomUUID().slice(0, 8);
    const email = `${role}-${tag}${extra}@x.io`;
    const name = `Person ${tag}`;
    const r = await app.req("/api/users", {
      json: { email, displayName: name, role, password: "password-123" },
      cookie: admin,
    });
    expect(r.status).toBe(201);
    const { user: u } = await readJson(r);
    await settlePasswords(app.sql);
    const cookie = (await app.login(email, "password-123")).cookie ?? "";
    return { id: u.id, email, name, cookie };
  };
  const root = async (userId: string): Promise<string> => {
    await app.sql`
      INSERT INTO folders (name, root_owner_id, created_by) VALUES ('My reports', ${userId}, ${userId})
      ON CONFLICT (root_owner_id) WHERE parent_id IS NULL AND root_owner_id IS NOT NULL DO NOTHING`;
    const [r] = await app.sql`
      SELECT id FROM folders WHERE root_owner_id = ${userId} AND parent_id IS NULL`;
    return r.id;
  };
  const folder = async (parent: string, owner: string, name: string): Promise<string> =>
    (
      await app.sql`INSERT INTO folders (name, parent_id, root_owner_id, created_by)
                    VALUES (${name}, ${parent}, ${owner}, ${owner}) RETURNING id`
    )[0].id;
  const report = async (folderId: string, by: string, name = `R ${crypto.randomUUID()}`) =>
    (
      await app.sql`INSERT INTO reports (name, model_id, definition, folder_id, created_by, updated_by)
                    VALUES (${name}, ${modelId}, '{}', ${folderId}, ${by}, ${by}) RETURNING id`
    )[0].id as string;
  const schedule = async (reportId: string, owner: string) =>
    (
      await app.sql`INSERT INTO report_schedules (report_id, name, cron, timezone, owner_id, created_by, updated_by)
                    VALUES (${reportId}, ${`S ${crypto.randomUUID()}`}, '0 7 * * *', 'UTC', ${owner}, ${owner}, ${owner})
                    RETURNING id`
    )[0].id as string;
  const run = async (reportId: string, by: string, status = "queued") =>
    (
      await app.sql`INSERT INTO report_runs (report_id, report_name, trigger, requested_by, run_as, status, definition, report_revision, model_id)
                    VALUES (${reportId}, 'R', 'manual', ${by}, ${by}, ${status}, '{}', 1, ${modelId}) RETURNING id`
    )[0].id as string;
  const del = (id: string, json: unknown, cookie = admin) =>
    app.req(`/api/users/${id}`, { method: "DELETE", json, cookie });
  const exists = async (id: string) =>
    (await app.sql`SELECT 1 FROM users WHERE id = ${id}`).length === 1;

  test("summary counts what the user owns", async () => {
    const u = await user();
    const mine = await root(u.id);
    const sub = await folder(mine, u.id, "Drafts");
    await report(mine, u.id);
    await report(sub, u.id);
    await schedule(await report(sharedId, u.id), u.id);
    const r = await app.req(`/api/users/${u.id}/deletion`, { cookie: admin });
    expect(r.status).toBe(200);
    expect(await readJson(r)).toEqual({
      reports: 2,
      folders: 1,
      schedules: 1,
      apiTokens: 0,
      shareLinks: 0,
    });
    expect(
      (await app.req(`/api/users/${crypto.randomUUID()}/deletion`, { cookie: admin })).status,
    ).toBe(404);
  });

  test("guards: role, self, unknown, recipient and tokens", async () => {
    const u = await user();
    const ed = await user();
    expect((await del(u.id, { content: "delete" }, ed.cookie)).status).toBe(403);
    expect((await del(adminId, { content: "delete" })).status).toBe(409);
    expect((await del(crypto.randomUUID(), { content: "delete" })).status).toBe(404);
    expect((await del(u.id, {})).status).toBe(400);
    const viewer = await user("viewer");
    const off = await user();
    await app.sql`UPDATE users SET disabled_at = now() WHERE id = ${off.id}`;
    for (const to of [u.id, u.id.toUpperCase(), viewer.id, off.id, crypto.randomUUID()])
      expect((await del(u.id, { content: "transfer", transferTo: to })).status).toBe(400);
    // Ids compare without regard to case.
    expect((await del(adminId.toUpperCase(), { content: "delete" })).status).toBe(409);
    expect(await exists(adminId)).toBe(true);
    expect(await exists(u.id)).toBe(true);

    const tok = await app.req("/api/tokens", {
      json: { name: "t", expiresInDays: 1 },
      cookie: admin,
    });
    const { secret, token } = await readJson(tok);
    const viaToken = await fetch(`${app.base}/api/users/${u.id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
      body: JSON.stringify({ content: "delete" }),
    });
    expect(viaToken.status).toBe(403);
    expect(await exists(u.id)).toBe(true);
    await app.req(`/api/tokens/${token.id}`, { method: "DELETE", cookie: admin });
  });

  test("transfer moves the tree and schedules and keeps ids", async () => {
    const u = await user();
    const to = await user();
    const mine = await root(u.id);
    const sub = await folder(mine, u.id, "Drafts");
    const deep = await folder(sub, u.id, "Old");
    const top = await report(mine, u.id);
    const inner = await report(deep, u.id);
    const own = await schedule(top, u.id);
    const sharedReport = await report(sharedId, adminId);
    const onShared = await schedule(sharedReport, u.id);
    const toRoot = await root(to.id);
    await folder(toRoot, to.id, "Transferred reports");
    const [{ config_rev: rev }] = await app.sql`
      SELECT config_rev FROM report_schedules WHERE id = ${onShared}`;

    const r = await del(u.id, { content: "transfer", transferTo: to.id });
    expect(r.status).toBe(204);
    expect(await exists(u.id)).toBe(false);

    const [moved] = await app.sql`
      SELECT id, root_owner_id FROM folders
      WHERE parent_id = ${toRoot} AND name = 'Transferred reports (2)'`;
    expect(moved.root_owner_id).toBe(to.id);
    const [r1] = await app.sql`SELECT folder_id FROM reports WHERE id = ${top}`;
    expect(r1.folder_id).toBe(moved.id);
    const owners = await app.sql`
      SELECT DISTINCT root_owner_id FROM folders WHERE id IN (${sub}, ${deep})`;
    expect(owners).toEqual([{ root_owner_id: to.id }]);
    const [r2] = await app.sql`SELECT folder_id FROM reports WHERE id = ${inner}`;
    expect(r2.folder_id).toBe(deep);
    expect((await app.sql`SELECT 1 FROM folders WHERE id = ${mine}`).length).toBe(0);
    const sch = await app.sql`
      SELECT id, owner_id, config_rev FROM report_schedules WHERE id IN (${own}, ${onShared})
      ORDER BY id`;
    expect(sch.every((s: { owner_id: string }) => s.owner_id === to.id)).toBe(true);
    expect(sch.find((s: { id: string }) => s.id === onShared).config_rev).toBe(rev + 1);

    // The recipient sees the moved report once they may use its model.
    const listed = async (cookie: string) =>
      (await readJson(await app.req("/api/reports", { cookie }))).reports.some(
        (x: { id: string }) => x.id === inner,
      );
    expect(await listed(to.cookie)).toBe(false);
    expect(await listed(admin)).toBe(true);
    await app.sql`INSERT INTO model_grants (model_id, group_id)
                  SELECT ${modelId}, id FROM groups WHERE builtin ON CONFLICT DO NOTHING`;
    expect(await listed(to.cookie)).toBe(true);
    const entries = await app.sql`
      SELECT action, target_id FROM audit_log WHERE action IN ('schedule.update', 'report.move', 'folder.update', 'user.delete')
      AND at > now() - interval '1 minute'`;
    const has = (a: string, t: string) =>
      entries.some(
        (e: { action: string; target_id: string }) => e.action === a && e.target_id === t,
      );
    expect(has("schedule.update", onShared)).toBe(true);
    expect(has("report.move", top)).toBe(true);
    expect(has("folder.update", sub)).toBe(true);
    expect(has("user.delete", u.id)).toBe(true);
  });

  test("transfer of an empty or missing tree adds no folder", async () => {
    const u = await user();
    const to = await user();
    await root(u.id);
    expect((await del(u.id, { content: "transfer", transferTo: to.id })).status).toBe(204);
    const v = await user();
    expect((await del(v.id, { content: "transfer", transferTo: to.id })).status).toBe(204);
    const under = await app.sql`
      SELECT 1 FROM folders f JOIN folders p ON p.id = f.parent_id WHERE p.root_owner_id = ${to.id}`;
    expect(under.length).toBe(0);
  });

  test("transfer refuses a tree that would be too deep", async () => {
    const u = await user();
    const to = await user();
    let parent = await root(u.id);
    for (let i = 2; i <= 10; i++) parent = await folder(parent, u.id, `L${i}`);
    await report(parent, u.id);
    const r = await del(u.id, { content: "transfer", transferTo: to.id });
    expect(r.status).toBe(400);
    expect((await readJson(r)).error.code).toBe("folder_too_deep");
    expect(await exists(u.id)).toBe(true);
  });

  test("delete removes private content and owned schedules, keeps shared reports", async () => {
    const u = await user();
    const mine = await root(u.id);
    const sub = await folder(mine, u.id, "Drafts");
    const priv = await report(sub, u.id);
    await schedule(priv, u.id);
    const sharedReport = await report(sharedId, u.id);
    const onShared = await schedule(sharedReport, u.id);
    const r = await del(u.id, { content: "delete" });
    expect(r.status).toBe(204);
    expect((await app.sql`SELECT 1 FROM reports WHERE id = ${priv}`).length).toBe(0);
    expect((await app.sql`SELECT 1 FROM folders WHERE id IN (${mine}, ${sub})`).length).toBe(0);
    expect((await app.sql`SELECT 1 FROM report_schedules WHERE id = ${onShared}`).length).toBe(0);
    const [kept] = await app.sql`SELECT created_by FROM reports WHERE id = ${sharedReport}`;
    expect(kept).toEqual({ created_by: null });
    const audited = await app.sql`
      SELECT action FROM audit_log WHERE target_id IN (${priv}, ${onShared})`;
    expect(audited.map((a: { action: string }) => a.action).sort()).toEqual([
      "report.delete",
      "schedule.delete",
    ]);
  });

  test("their queued runs are cancelled under either choice", async () => {
    for (const content of ["delete", "transfer"] as const) {
      const u = await user();
      const to = await user();
      const sharedReport = await report(sharedId, adminId);
      const queued = await run(sharedReport, u.id);
      const sid = await schedule(sharedReport, u.id);
      const [scheduled] = await app.sql`
        INSERT INTO report_runs (report_id, report_name, trigger, schedule_id, schedule_name, run_as,
          status, definition, report_revision, model_id)
        VALUES (${sharedReport}, 'R', 'schedule', ${sid}, 'S', ${u.id}, 'queued', '{}', 1, ${modelId})
        RETURNING id`;
      const body = content === "delete" ? { content } : { content, transferTo: to.id };
      const cancelled = (trigger: string) => runsFinished.get({ trigger, status: "cancelled" });
      const before = [cancelled("manual"), cancelled("schedule")];
      expect((await del(u.id, body)).status).toBe(204);
      // Each run is counted once, after the deletion commits.
      expect([cancelled("manual"), cancelled("schedule")]).toEqual([
        (before[0] ?? 0) + 1,
        (before[1] ?? 0) + 1,
      ]);
      for (const id of [queued, scheduled.id]) {
        const [r] = await app.sql`
          SELECT status, cancel_requested_at FROM report_runs WHERE id = ${id}`;
        expect(r.status).toBe("cancelled");
        expect(r.cancel_requested_at).not.toBeNull();
      }
    }
  });

  test("sessions end; email can be reused", async () => {
    const u = await user();
    expect((await del(u.id, { content: "delete" })).status).toBe(204);
    expect((await app.req("/api/auth/me", { cookie: u.cookie })).status).toBe(401);
    const again = await app.req("/api/users", {
      json: { email: u.email, displayName: "Again", role: "viewer", password: "password-123" },
      cookie: admin,
    });
    expect(again.status).toBe(201);
  });

  test("personal data leaves history; history remains", async () => {
    const u = await user("editor", "-pii");
    // Audit: a refused sign-in, a token creation, a group membership.
    expect((await app.login(u.email, "wrong-password")).res.status).toBe(401);
    const tok = await app.req("/api/tokens", {
      json: { name: "mine", expiresInDays: 1 },
      cookie: u.cookie,
    });
    expect(tok.status).toBe(201);
    const g = await readJson(
      await app.req("/api/groups", { json: { name: `G ${u.id}` }, cookie: admin }),
    );
    await app.req(`/api/groups/${g.group.id}/members`, {
      json: { userId: u.id },
      cookie: admin,
    });
    // A delivery sent by them and one to their address, a recipient list naming them, a run log.
    const rid = await report(sharedId, adminId);
    const done = await run(rid, u.id, "succeeded");
    await app.sql`INSERT INTO run_logs (run_id, level, message) VALUES (${done}, 'warn', ${`Cancelled by ${u.name}`})`;
    const [dest] = await app.sql`
      INSERT INTO delivery_destinations (type, name) VALUES ('email', ${`D ${u.id}`}) RETURNING id`;
    await app.sql`
      INSERT INTO deliveries (run_id, trigger, destination_id, destination_revision, destination_name,
        destination_type, target, content, sender_id, sender_name, status)
      VALUES (${done}, 'manual', ${dest.id}, 1, 'D', 'email', ${u.email.toUpperCase()}, '{}', ${u.id}, ${u.name}, 'delivered'),
             (${done}, 'manual', ${dest.id}, 1, 'D', 'email', ${u.email}, '{}', ${adminId}, 'Admin', 'pending')`;
    const sid = await schedule(rid, adminId);
    const [sd] = await app.sql`
      INSERT INTO schedule_deliveries (schedule_id, destination_id, position, recipients)
      VALUES (${sid}, ${dest.id}, 0, ${JSON.stringify(["keep@x.io", u.email])}::jsonb) RETURNING id, revision`;

    expect((await del(u.id, { content: "delete" })).status).toBe(204);

    const leaks = (rows: unknown[]) =>
      rows.filter((r) => {
        const t = JSON.stringify(r).toLowerCase();
        return t.includes(u.email.toLowerCase()) || t.includes(u.name.toLowerCase());
      });
    const audit = await app.sql`SELECT * FROM audit_log`;
    expect(leaks(audit)).toEqual([]);
    const linked = audit.filter(
      (a: { actor_id: string | null; target_id: string | null }) =>
        a.actor_id === u.id || a.target_id === u.id,
    );
    expect(linked.length).toBeGreaterThan(2);
    expect(leaks(await app.sql`SELECT * FROM deliveries`)).toEqual([]);
    expect(leaks(await app.sql`SELECT * FROM run_logs`)).toEqual([]);
    expect(leaks(await app.sql`SELECT * FROM schedule_deliveries`)).toEqual([]);
    expect(leaks(await app.sql`SELECT * FROM login_attempts`)).toEqual([]);
    const [after] =
      await app.sql`SELECT recipients, revision FROM schedule_deliveries WHERE id = ${sd.id}`;
    const list =
      typeof after.recipients === "string" ? JSON.parse(after.recipients) : after.recipients;
    expect(list).toEqual(["keep@x.io"]);
    expect(after.revision).toBe(sd.revision + 1);
    const sent =
      await app.sql`SELECT status, sender_name FROM deliveries WHERE run_id = ${done} ORDER BY status`;
    expect(sent).toEqual([
      { status: "cancelled", sender_name: "Admin" },
      { status: "delivered", sender_name: "Deleted user" },
    ]);
    expect((await app.sql`SELECT 1 FROM api_tokens WHERE user_id = ${u.id}`).length).toBe(0);
    expect((await app.sql`SELECT 1 FROM report_runs WHERE id = ${done}`).length).toBe(1);
  });

  test("scrubbing touches only what is theirs; their recipient can be scrubbed later", async () => {
    const u = await user("editor", "-near");
    const near = u.email.replace("@x.io", "@x.iox");
    const longer = `${u.name}ia`;
    const [kept] = await app.sql`
      INSERT INTO audit_log (actor_kind, actor_name, actor_email, action, target_type, target_name, details)
      VALUES ('user', 'Someone', ${near}, 'auth.login', 'user', ${near},
              ${JSON.stringify({ other: near })}::text::jsonb) RETURNING id`;
    const rid = await report(sharedId, adminId);
    const done = await run(rid, adminId, "succeeded");
    await app.sql`INSERT INTO run_logs (run_id, level, message)
                  VALUES (${done}, 'warn', ${`Cancelled by ${longer} before it started`}),
                         (${done}, 'warn', ${`Cancelled by ${u.name} before it started`})`;
    await app.sql`INSERT INTO login_attempts (key) VALUES (${`reset-email:${u.email}`})`;
    const [dest] = await app.sql`
      INSERT INTO delivery_destinations (type, name) VALUES ('email', ${`D ${u.id}`}) RETURNING id`;
    const sid = await schedule(rid, adminId);
    const [only] = await app.sql`
      INSERT INTO schedule_deliveries (schedule_id, destination_id, position, recipients)
      VALUES (${sid}, ${dest.id}, 0, ${JSON.stringify([u.email])}::jsonb) RETURNING id`;

    // Their schedule goes to a recipient, who is deleted in turn.
    const to = await user("editor", "-heir");
    await schedule(rid, u.id);
    expect((await del(u.id, { content: "transfer", transferTo: to.id })).status).toBe(204);

    const [after] =
      await app.sql`SELECT actor_email, target_name, details FROM audit_log WHERE id = ${kept.id}`;
    expect(after.actor_email).toBe(near);
    expect(after.target_name).toBe(near);
    expect(after.details).toEqual({ other: near });
    const logs = (
      await app.sql`SELECT message FROM run_logs WHERE run_id = ${done} ORDER BY message`
    ).map((r: { message: string }) => r.message);
    expect(logs).toContain(`Cancelled by ${longer} before it started`);
    expect(logs).toContain("Cancelled by Deleted user before it started");
    expect(
      await app.sql`SELECT 1 FROM login_attempts WHERE key LIKE ${`%${u.email}`}`,
    ).toHaveLength(0);
    expect(await app.sql`SELECT 1 FROM schedule_deliveries WHERE id = ${only.id}`).toHaveLength(0);

    expect((await del(to.id, { content: "delete" })).status).toBe(204);
    const rows = await app.sql`SELECT row_to_json(a)::text AS t FROM audit_log a`;
    const named = rows.filter((r: { t: string }) => {
      const t = r.t.toLowerCase();
      return t.includes(to.email.toLowerCase()) || t.includes(to.name.toLowerCase());
    });
    expect(named).toEqual([]);
  });

  test("last admin: two admins deleting each other concurrently", async () => {
    const a = await user("admin");
    const b = await user("admin");
    // Leave only a and b (and the bootstrap admin, whom neither deletes) — disable the bootstrap.
    await app.sql`UPDATE users SET disabled_at = now() WHERE id = ${adminId}`;
    try {
      const [ra, rb] = await Promise.all([
        del(b.id, { content: "delete" }, a.cookie),
        del(a.id, { content: "delete" }, b.cookie),
      ]);
      expect([ra.status, rb.status].sort()).toEqual([204, 409]);
    } finally {
      await app.sql`UPDATE users SET disabled_at = NULL WHERE id = ${adminId}`;
    }
  });

  test("password-admin rule refuses deleting the last admin with a password", async () => {
    const sso = await user("admin");
    await app.sql`UPDATE users SET password_hash = NULL WHERE id = ${sso.id}`;
    await app.sql`UPDATE users SET disabled_at = now()
                  WHERE role = 'admin' AND id NOT IN (${adminId}, ${sso.id})`;
    const before = app.config.passwordLogin;
    // The bootstrap admin is then the only active admin with a password.
    (app.config as { passwordLogin: string }).passwordLogin = "admins";
    try {
      const res = await del(adminId, { content: "delete" }, sso.cookie);
      expect(res.status).toBe(409);
      expect(await exists(adminId)).toBe(true);
    } finally {
      (app.config as { passwordLogin: string }).passwordLogin = before;
      await app.sql`UPDATE users SET disabled_at = now() WHERE id = ${sso.id}`;
    }
  });
});
