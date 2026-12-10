import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { createRoutes } from "../src/app.ts";
import { boundedDetails, changesOf, listChanges, recordAudit } from "../src/audit/record.ts";
import { purgeAudit } from "../src/audit/routes.ts";
import { ensureBootstrapAdmin } from "../src/auth/bootstrap.ts";
import { reconcileManagedMemberships } from "../src/auth/sso.ts";
import type { AppDeps } from "../src/http.ts";
import {
  type Any,
  country,
  type DeliveryApp,
  definition,
  startDeliveryApp,
  type U,
  WRITE,
} from "./delivery-fixture.ts";
import { fakeProvider } from "./fake-oidc.ts";
import { ADMIN, freshDatabase, hasDb, readJson, startApp, type TestApp } from "./harness.ts";

type Entry = {
  id: string;
  actor_kind: string;
  actor_id: string | null;
  actor_name: string | null;
  actor_email: string | null;
  action: string;
  outcome: string;
  target_type: string | null;
  target_id: string | null;
  target_name: string | null;
  ip: string | null;
  details: Any;
};

const entriesOf = async (app: TestApp, like = "%"): Promise<Entry[]> =>
  (await app.sql`SELECT * FROM audit_log WHERE action LIKE ${like} ORDER BY id`).map((e: Any) => ({
    ...e,
    details: typeof e.details === "string" ? JSON.parse(e.details) : e.details,
  }));

const clear = (app: TestApp) => app.sql`DELETE FROM audit_log`;

/** Makes every entry of an action fail to store while `fn` runs. */
async function broken<T>(app: TestApp, action: string, fn: () => Promise<T>): Promise<T> {
  await app.sql.unsafe(
    `ALTER TABLE audit_log ADD CONSTRAINT broken CHECK (action <> '${action}') NOT VALID`,
  );
  try {
    return await fn();
  } finally {
    await app.sql.unsafe("ALTER TABLE audit_log DROP CONSTRAINT broken");
  }
}

describe("entry details", () => {
  test("text, lists, depth and size are bounded", () => {
    const d = boundedDetails({
      text: "x".repeat(2000),
      list: Array.from({ length: 60 }, (_, i) => i),
      nul: "a\0b",
      lone: "a\ud800b",
      gone: undefined,
    }) as Any;
    expect(d.text).toHaveLength(500);
    expect(d.list).toHaveLength(51);
    expect(d.list.at(-1)).toBe("… and 10 more");
    expect(d.nul).toBe("ab");
    expect(d.lone).toBe("a�b");
    expect("gone" in d).toBe(false);
    // Too large: cut in steps until it fits, keeping what names the change.
    const wide = Array.from({ length: 50 }, () => "y".repeat(490));
    const cut = boundedDetails({ wide, other: wide, owner: { from: "a", to: "b" } }) as Any;
    expect(cut).toMatchObject({ truncated: true, owner: { from: "a", to: "b" } });
    expect(cut.wide).toHaveLength(50);
    expect(JSON.stringify(cut).length).toBeLessThan(33_000);
    const many = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`k${i}`, "v"]));
    expect(boundedDetails(many)).toEqual({ truncated: true });
    // The largest rule of ten conditions keeps its first 20 values each, before and after.
    const rule = {
      conditions: Array.from({ length: 10 }, (_, i) => ({
        dimension: `d${i}`,
        values: Array.from({ length: 20 }, () => "z".repeat(40)),
        valueCount: 1000,
      })),
    };
    const kept = boundedDetails({ changes: { rule: { from: rule, to: rule } } });
    expect(kept).toEqual({ changes: { rule: { from: rule, to: rule } } });
    // Cutting between the halves of a pair leaves nothing jsonb refuses.
    expect(boundedDetails({ e: `${"x".repeat(498)}😀😀` }).e).not.toMatch(/\p{Surrogate}/u);
  });

  test("a change past the cut of a long list still shows", () => {
    const before = Array.from({ length: 60 }, (_, i) => `g${i}: view`);
    const after = before.map((g, i) => (i === 54 ? "g54: edit" : g));
    expect(listChanges("grants", before, after)).toEqual({
      grants: { from: ["g54: view"], to: ["g54: edit"], unchanged: 59 },
    });
    expect(listChanges("grants", before, before)).toBeNull();
    expect(listChanges("grants", ["a"], ["b"])).toEqual({ grants: { from: ["a"], to: ["b"] } });
  });

  test("only differences are changes", () => {
    expect(changesOf({ a: 1, b: [1] }, { a: 1, b: [1] })).toBeNull();
    expect(changesOf({ a: 1, b: null }, { a: 2, b: null })).toEqual({ a: { from: 1, to: 2 } });
  });
});

/** Mutating routes, and the sign-in callback, that record. Their entries are asserted below. */
const RECORDED = [
  "POST /api/models/:id/ask",
  "POST /api/auth/forgot-password",
  "POST /api/auth/reset-password",
  "POST /api/auth/login",
  "POST /api/auth/logout",
  "POST /api/auth/password",
  "GET /api/auth/oidc/callback",
  "POST /api/users",
  "PATCH /api/users/:id",
  "POST /api/users/:id/password",
  "DELETE /api/users/:id",
  "POST /api/tokens",
  "DELETE /api/tokens/:id",
  "DELETE /api/users/:id/tokens/:tokenId",
  "POST /api/groups",
  "PATCH /api/groups/:id",
  "DELETE /api/groups/:id",
  "POST /api/groups/:id/members",
  "DELETE /api/groups/:id/members/:userId",
  "POST /api/attributes",
  "PATCH /api/attributes/:id",
  "DELETE /api/attributes/:id",
  "PUT /api/users/:id/attributes/:attributeId",
  "POST /api/folders",
  "PATCH /api/folders/:id",
  "DELETE /api/folders/:id",
  "PUT /api/folders/:id/grants",
  "PUT /api/models/:id/grants",
  "PUT /api/models/:id/row-security",
  "PUT /api/models/:id/row-rules/:groupId",
  "DELETE /api/models/:id/row-rules/:groupId",
  "PUT /api/sources/:id/column-security",
  "POST /api/models",
  "PUT /api/models/:id",
  "DELETE /api/models/:id",
  "POST /api/sources/upload",
  "DELETE /api/sources/:id",
  "PUT /api/sources/:id/csv-settings",
  "POST /api/sources/postgres",
  "PUT /api/sources/:id/postgres",
  "POST /api/sources/postgres/test",
  "POST /api/reports",
  "PUT /api/reports/:id",
  "DELETE /api/reports/:id",
  "POST /api/reports/:id/duplicate",
  "POST /api/reports/:id/move",
  "PUT /api/reports/:id/tags",
  "POST /api/reports/:id/revisions/:revision/restore",
  "POST /api/reports/:id/export",
  "POST /api/definitions/export",
  "POST /api/definitions/import",
  "POST /api/runs/:id/export",
  "POST /api/reports/:id/schedules",
  "PUT /api/schedules/:id",
  "DELETE /api/schedules/:id",
  "POST /api/destinations",
  "PUT /api/destinations/:id",
  "DELETE /api/destinations/:id",
  "POST /api/destinations/:id/test",
  "PUT /api/destinations/:id/account-email",
  "POST /api/runs/:id/deliveries",
  "POST /api/deliveries/:id/retry",
  "POST /api/audit/export",
  "PUT /api/audit/settings",
  "POST /api/share/view",
  "POST /api/reports/:id/share-links",
  "DELETE /api/share-links/:id",
  "PUT /api/share-settings",
  "POST /api/embed/view",
  "POST /api/embed/apps",
  "PATCH /api/embed/apps/:id",
  "DELETE /api/embed/apps/:id",
  "POST /api/embed/apps/:id/rotate",
  "POST /api/queries/:id/cancel",
  "POST /api/models/:id/aggregates",
  "PUT /api/models/:id/aggregates/:aid",
  "DELETE /api/models/:id/aggregates/:aid",
  "POST /api/models/:id/aggregates/:aid/refresh",
];

/** Those that don't, and why. */
const EXEMPT: Record<string, string> = {
  "POST /api/auth/oidc/link": "only starts a flow; the callback records its end",
  "POST /api/sources/scan": "re-reads files already there",
  "POST /api/models/draft": "computes a draft, stores nothing",
  "POST /api/definitions/import/preview": "checks an import and rolls it back, stores nothing",
  "POST /api/models/refresh": "computes a draft, stores nothing",
  "POST /api/models/:id/query": "reads; the run and query history covers it",
  "POST /api/models/:id/query/sql": "reads",
  "POST /api/models/:id/query/batch": "reads",
  "POST /api/mcp": "tools call REST routes, which record as they do over REST",
  "DELETE /api/mcp": "answers 405; there are no sessions to end",
  "POST /api/reports/:id/images": "an image counts once the report is saved, which records",
  "POST /api/reports/:id/runs": "File › Runs lists who asked for each run",
  "POST /api/runs/:id/cancel": "File › Runs shows the run's end",
  "POST /api/schedules/preview": "computes times, stores nothing",
  "POST /api/reports/:id/views": "an anonymous usage count, not a change",
  "PUT /api/reports/:id/favourite": "a personal shortlist, not a change to the report",
  "DELETE /api/reports/:id/favourite": "a personal shortlist, not a change to the report",
};

test("every mutating route records or says why not", () => {
  const mutating = Object.entries(createRoutes({} as AppDeps)).flatMap(([path, methods]) =>
    Object.keys(methods as object)
      .filter((m) => m !== "GET" || path === "/api/auth/oidc/callback")
      .map((m) => `${m} ${path}`),
  );
  const known = [...RECORDED, ...Object.keys(EXEMPT)];
  expect(mutating.filter((r) => !known.includes(r))).toEqual([]);
  expect(known.filter((r) => !mutating.includes(r))).toEqual([]);
  expect(new Set(known).size).toBe(known.length);
});

describe.skipIf(!hasDb)("audit log", () => {
  let x: DeliveryApp;
  let app: TestApp;
  let adminId: string;
  let editor: U;
  let editor2: U;
  let viewer: U;
  let report: string;

  beforeAll(async () => {
    x = await startDeliveryApp();
    app = x.app;
    editor = await x.user("editor");
    editor2 = await x.user("editor");
    viewer = await x.user("viewer");
    report = await x.createReport(editor.cookie, { name: "Returns" });
    [{ id: adminId }] = await app.sql`SELECT id FROM users WHERE email = ${ADMIN.email}`;
  }, 60_000);
  afterAll(() => x?.close());
  beforeEach(async () => {
    x.quiet();
    await app.sql`DELETE FROM login_attempts`;
    await clear(app);
  });

  const admin = () => x.admin();
  const send = (method: string, path: string, json?: object, cookie = admin()) =>
    x.req(path, { method, ...(json !== undefined && { json }), cookie });
  const uid = () => crypto.randomUUID().slice(0, 8);
  const only = async (like = "%") => {
    const all = await entriesOf(app, like);
    expect(all.map((e) => e.action)).toHaveLength(1);
    return all[0] as Entry;
  };
  const ok = async (r: Promise<Response>, status = 200) => {
    const res = await r;
    if (res.status !== status) throw new Error(`${res.status}: ${await res.text()}`);
    return res;
  };

  describe("writing", () => {
    test("a rolled-back change leaves no entry", async () => {
      await app.sql
        .begin(async (tx) => {
          await recordAudit(tx, { kind: "anonymous" }, { action: "group.create" });
          throw new Error("no");
        })
        .catch(() => {});
      expect(await entriesOf(app)).toEqual([]);
    });

    test("an entry that can't be stored blocks its change", async () => {
      const name = `G ${uid()}`;
      const r = await broken(app, "group.create", () => send("POST", "/api/groups", { name }));
      expect(r.status).toBe(500);
      expect(await app.sql`SELECT 1 FROM groups WHERE name = ${name}`).toEqual([]);
    });

    test("refused requests record nothing", async () => {
      expect((await send("POST", "/api/groups", { name: "x" }, editor.cookie)).status).toBe(403);
      expect((await send("POST", "/api/groups", { name: "" })).status).toBe(400);
      expect(
        (await send("PATCH", `/api/users/${crypto.randomUUID()}`, { role: "editor" })).status,
      ).toBe(404);
      const r = await x.req("/api/groups", {
        json: { name: "cross" },
        cookie: admin(),
        headers: { origin: "https://evil.test" },
      });
      expect(r.status).toBe(403);
      expect(await entriesOf(app)).toEqual([]);
    });

    test("entries keep the names they had", async () => {
      const u = await x.user("editor");
      await clear(app);
      const r = await x.createReport(u.cookie, { name: "Short lived" });
      await ok(send("DELETE", `/api/reports/${r}`, undefined, u.cookie), 204);
      await app.sql`UPDATE users SET display_name = 'New name' WHERE id = ${u.id}`;
      const [made, gone] = await entriesOf(app);
      expect(made).toMatchObject({
        action: "report.create",
        actor_name: u.name,
        actor_email: u.email,
        target_name: "Short lived",
        target_id: r,
      });
      expect(gone).toMatchObject({ action: "report.delete", target_name: "Short lived" });
    });
  });

  describe("sign-ins", () => {
    const login = (email: string, password: string, headers: Record<string, string> = {}) =>
      x.req("/api/auth/login", { json: { email, password }, headers });

    test("success names the user, method and address; sign-out records", async () => {
      const r = await login(viewer.email, "password-123");
      expect(await only()).toMatchObject({
        action: "auth.sign_in",
        outcome: "success",
        actor_kind: "user",
        actor_id: viewer.id,
        actor_email: viewer.email,
        target_id: viewer.id,
        ip: "127.0.0.1",
        details: { method: "password" },
      });
      await clear(app);
      const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
      await x.req("/api/auth/logout", { method: "POST", cookie });
      expect(await only()).toMatchObject({ action: "auth.sign_out", actor_id: viewer.id });
      // A second sign-out at the same moment ends nothing more.
      const again = await login(viewer.email, "password-123");
      const live = (again.headers.get("set-cookie") ?? "").split(";")[0];
      await clear(app);
      await Promise.all(
        [1, 2, 3, 4].map(() => x.req("/api/auth/logout", { method: "POST", cookie: live })),
      );
      expect(await entriesOf(app)).toHaveLength(1);
      // Without a session there is nothing to end.
      await clear(app);
      await x.req("/api/auth/logout", { method: "POST" });
      expect(await entriesOf(app)).toEqual([]);
    });

    test("refusals record the email and reason, look alike, and stand if unrecorded", async () => {
      const off = await x.user("viewer");
      await ok(send("PATCH", `/api/users/${off.id}`, { disabled: true }));
      await clear(app);
      const cases = [
        [viewer.email, "wrong-password", "wrong_password", viewer.id],
        ["nobody@x.io", "password-123", "unknown_email", null],
        [off.email, "password-123", "disabled", off.id],
      ] as const;
      const bodies = new Set<string>();
      for (const [email, password, reason, id] of cases) {
        // A signed-in browser's mistake is still nobody's action.
        const r = await x.req("/api/auth/login", {
          json: { email, password },
          cookie: editor.cookie,
        });
        expect(r.status).toBe(401);
        bodies.add(await r.text());
        expect(await only()).toMatchObject({
          action: "auth.sign_in",
          outcome: "failure",
          actor_kind: "anonymous",
          actor_id: null,
          target_name: email,
          target_id: id,
          details: { method: "password", reason },
        });
        await clear(app);
      }
      const r = await broken(app, "auth.sign_in", () => login(viewer.email, "wrong-password"));
      expect(r.status).toBe(401);
      bodies.add(await r.text());
      expect(bodies.size).toBe(1);
      expect(await entriesOf(app)).toEqual([]);
    });

    test("429 records nothing", async () => {
      const email = `limited-${uid()}@x.io`;
      for (let i = 0; i < 11; i++) {
        const r = await login(email, "password-123");
        if (r.status === 429) break;
      }
      const n = (await entriesOf(app)).length;
      expect((await login(email, "password-123")).status).toBe(429);
      expect(await entriesOf(app)).toHaveLength(n);
    });

    test("an unrecorded success keeps the old session and makes no new one", async () => {
      const u = await x.user("viewer");
      const sessions = async () =>
        (await app.sql`SELECT id FROM sessions WHERE user_id = ${u.id}`).map((s: Any) => s.id);
      const before = await sessions();
      const r = await broken(app, "auth.sign_in", () =>
        x.req("/api/auth/login", {
          json: { email: u.email, password: "password-123" },
          cookie: u.cookie,
        }),
      );
      expect(r.status).toBe(500);
      expect(await sessions()).toEqual(before);
      expect((await x.req("/api/auth/me", { cookie: u.cookie })).status).toBe(200);
    });

    test("a password change records, holding no password", async () => {
      const u = await x.user("viewer");
      await clear(app);
      const json = { currentPassword: "password-123", newPassword: "another-pass-456" };
      await x.req("/api/auth/password", { json, cookie: u.cookie });
      const e = await only();
      expect(e).toMatchObject({ action: "auth.password_change", actor_id: u.id });
      expect(JSON.stringify(e)).not.toContain("another-pass");
    });
  });

  describe("access", () => {
    test("users: created, changed from and to, reset; unchanged records nothing", async () => {
      const email = `new-${uid()}@x.io`;
      const made = await readJson(
        await send("POST", "/api/users", {
          email,
          displayName: "New",
          role: "viewer",
          password: "password-123",
        }),
      );
      const id = made.user.id;
      expect(await only()).toMatchObject({
        action: "user.create",
        actor_id: adminId,
        target_id: id,
        target_name: email,
        details: { role: "viewer" },
      });
      await clear(app);
      await ok(send("PATCH", `/api/users/${id}`, { role: "editor" }));
      expect(await only()).toMatchObject({
        action: "user.update",
        details: { changes: { role: { from: "viewer", to: "editor" } } },
      });
      await clear(app);
      await ok(send("PATCH", `/api/users/${id}`, { role: "editor", disabled: false }));
      expect(await entriesOf(app)).toEqual([]);
      await ok(send("PATCH", `/api/users/${id}`, { disabled: true }));
      expect((await only()).details.changes).toEqual({ disabled: { from: false, to: true } });
      await clear(app);
      await send("POST", `/api/users/${id}/password`, { password: "reset-pass-789" });
      const e = await only();
      expect(e).toMatchObject({ action: "user.password_reset", target_name: email });
      expect(JSON.stringify(e)).not.toContain("reset-pass");
    });

    test("API tokens: created, used, revoked, holding no secret; closed to the log", async () => {
      const u = await x.user("admin");
      await clear(app);
      const make = async (name: string) =>
        readJson(await ok(send("POST", "/api/tokens", { name, expiresInDays: 30 }, u.cookie), 201));
      const one = await make("CI");
      expect(await only()).toMatchObject({
        action: "token.create",
        actor_id: u.id,
        target_id: one.token.id,
        target_name: "CI",
        details: { user: u.email, scopes: "all" },
      });
      expect(JSON.stringify(await entriesOf(app))).not.toContain(one.secret);
      await clear(app);
      const auth = { authorization: `Bearer ${one.secret}` };
      await ok(x.req("/api/groups", { json: { name: `G ${uid()}` }, headers: auth }), 201);
      expect(await only()).toMatchObject({
        action: "group.create",
        actor_id: u.id,
        details: { apiToken: { id: one.token.id, name: "CI" } },
      });
      expect((await x.req("/api/audit", { headers: auth })).status).toBe(403);
      await clear(app);
      await ok(send("DELETE", `/api/tokens/${one.token.id}`, undefined, u.cookie), 204);
      expect(
        (await send("DELETE", `/api/tokens/${one.token.id}`, undefined, u.cookie)).status,
      ).toBe(404);
      expect(await only()).toMatchObject({ action: "token.revoke", actor_id: u.id });
      const two = await make("Two");
      await clear(app);
      await ok(send("DELETE", `/api/users/${u.id}/tokens/${two.token.id}`), 204);
      expect(await only()).toMatchObject({
        action: "token.revoke",
        actor_id: adminId,
        details: { user: u.email },
      });
      await make("Three");
      await clear(app);
      await ok(send("PATCH", `/api/users/${u.id}`, { disabled: true }));
      expect((await only()).details.tokensRevoked).toBe(1);
    });

    test("groups and members; deleting says what went with it", async () => {
      const name = `G ${uid()}`;
      const { group } = await readJson(await send("POST", "/api/groups", { name }));
      expect(await only()).toMatchObject({ action: "group.create", target_name: name });
      await clear(app);
      await ok(send("PATCH", `/api/groups/${group.id}`, { name }));
      expect(await entriesOf(app)).toEqual([]);
      await ok(send("PATCH", `/api/groups/${group.id}`, { name: `${name} 2` }));
      expect((await only()).details.changes).toEqual({ name: { from: name, to: `${name} 2` } });
      await clear(app);
      const member = { userId: viewer.id };
      await ok(send("POST", `/api/groups/${group.id}/members`, member));
      await ok(send("POST", `/api/groups/${group.id}/members`, member));
      expect(await only()).toMatchObject({
        action: "group.member_add",
        details: { user: viewer.email },
      });
      await clear(app);
      await send("DELETE", `/api/groups/${group.id}/members/${viewer.id}`);
      await send("DELETE", `/api/groups/${group.id}/members/${viewer.id}`);
      expect(await only()).toMatchObject({
        action: "group.member_remove",
        details: { user: viewer.email },
      });
      const model = await x.createModel(`M ${uid()}`);
      await ok(send("POST", `/api/groups/${group.id}/members`, member));
      const rule = { conditions: [{ dimension: country, values: ["UK"] }] };
      await ok(send("PUT", `/api/models/${model}/row-rules/${group.id}`, rule));
      await clear(app);
      await send("DELETE", `/api/groups/${group.id}`);
      expect(await only()).toMatchObject({
        action: "group.delete",
        target_name: `${name} 2`,
        details: { members: 1, folderGrants: 0, modelGrants: 0, rowRules: 1, columnGrants: 0 },
      });
    });

    test("attributes created, changed, set and deleted; saving the same records nothing", async () => {
      const name = `A ${uid()}`;
      await clear(app);
      const { attribute } = await readJson(
        await send("POST", "/api/attributes", { name, kind: "text" }),
      );
      expect(await only()).toMatchObject({
        action: "attribute.create",
        target_name: name,
        details: { kind: "text", claim: null },
      });
      await clear(app);
      const path = `/api/attributes/${attribute.id}`;
      await ok(send("PATCH", path, { name, claim: null }));
      expect(await entriesOf(app)).toEqual([]);
      await ok(send("PATCH", path, { name: `${name} 2` }));
      expect(await only()).toMatchObject({
        action: "attribute.update",
        details: { changes: { name: { from: name, to: `${name} 2` } } },
      });
      await clear(app);
      await ok(
        send("PUT", `/api/users/${viewer.id}/attributes/${attribute.id}`, { values: ["UK"] }),
      );
      await ok(
        send("PUT", `/api/users/${viewer.id}/attributes/${attribute.id}`, { values: ["UK"] }),
      );
      expect(await only()).toMatchObject({
        action: "user.attributes",
        target_name: viewer.email,
        details: { attribute: `${name} 2`, attributeId: attribute.id },
      });
      await clear(app);
      await send("DELETE", path);
      expect(await only()).toMatchObject({
        action: "attribute.delete",
        target_name: `${name} 2`,
        details: { kind: "text", usersCleared: 1 },
      });
    });

    test("folder grants before and after; the same grants record nothing", async () => {
      const f = await readJson(await send("POST", "/api/folders", { name: `F ${uid()}` }));
      const id = f.folder?.id ?? f.id;
      const g = await x.group(`G ${uid()}`, []);
      const [{ name }] = await app.sql`SELECT name::text AS name FROM groups WHERE id = ${g}`;
      await clear(app);
      const put = (level: string) =>
        ok(send("PUT", `/api/folders/${id}/grants`, { grants: [{ groupId: g, level }] }));
      await put("view");
      await put("view");
      expect(await only()).toMatchObject({
        action: "folder.grants",
        target_id: id,
        details: { changes: { grants: { from: [], to: [`${name}: view`] } } },
      });
      await clear(app);
      await put("edit");
      expect((await only()).details.changes.grants).toEqual({
        from: [`${name}: view`],
        to: [`${name}: edit`],
      });
    });

    test("model grants, row security, rules and acknowledged overlaps", async () => {
      const g = await x.group(`G ${uid()}`, []);
      const [{ name }] = await app.sql`SELECT name::text AS name FROM groups WHERE id = ${g}`;
      const model = await x.createModel(`Plain ${uid()}`);
      const everyone = (await readJson(await send("GET", `/api/models/${model}/grants`))).grants[0];
      await clear(app);
      const grants = { groupIds: [everyone.groupId, g] };
      await ok(send("PUT", `/api/models/${model}/grants`, grants));
      await ok(send("PUT", `/api/models/${model}/grants`, grants));
      expect((await only()).details).toEqual({
        changes: { groups: { from: ["Everyone"], to: ["Everyone", name] } },
      });
      await clear(app);

      const values = Array.from({ length: 1000 }, (_, i) => `v${i}`);
      const rules = `/api/models/${model}/row-rules/${g}`;
      await ok(send("PUT", rules, { conditions: [{ dimension: country, values }] }));
      const saved = await only();
      expect(saved).toMatchObject({ action: "model.row_rule_save", details: { group: name } });
      expect(saved.details.changes.rule.from).toBeNull();
      expect(saved.details.changes.rule.to).toEqual({
        conditions: [{ dimension: country, values: values.slice(0, 20), valueCount: 1000 }],
      });
      await clear(app);
      await ok(send("PUT", rules, { unrestricted: true }));
      expect((await only()).details.changes.rule).toMatchObject({
        from: { conditions: [{ valueCount: 1000 }] },
        to: { unrestricted: true },
      });
      await clear(app);
      await ok(send("DELETE", rules));
      await ok(send("DELETE", rules));
      expect((await only()).details).toMatchObject({
        group: name,
        changes: { rule: { from: { unrestricted: true }, to: null } },
      });
      await clear(app);

      // Another model reads the same table, so switching on must acknowledge it.
      const security = `/api/models/${model}/row-security`;
      const asked = await send("PUT", security, { enabled: true });
      expect(asked.status).toBe(409);
      expect(await entriesOf(app)).toEqual([]);
      const acknowledgeOverlap = (await readJson(asked)).error.details.overlaps;
      await ok(send("PUT", security, { enabled: true, acknowledgeOverlap }));
      const on = await only();
      expect(on).toMatchObject({
        action: "model.row_security",
        details: { changes: { enabled: { from: false, to: true } } },
      });
      expect(on.details.acknowledgedOverlaps[0]).toMatchObject({ table: "shop.duckdb.main.sales" });
      await clear(app);

      // Saving another model's own grants, acknowledging this one, records just that.
      const other = await x.createModel(`Other ${uid()}`);
      await app.sql`DELETE FROM model_overlap_acks`;
      await clear(app);
      const same = { groupIds: [everyone.groupId] };
      const again = await send("PUT", `/api/models/${other}/grants`, same);
      expect(again.status).toBe(409);
      const overlaps = (await readJson(again)).error.details.overlaps;
      await ok(
        send("PUT", `/api/models/${other}/grants`, { ...same, acknowledgeOverlap: overlaps }),
      );
      const e = await only();
      expect(e.details.changes).toBeUndefined();
      expect(e.details.acknowledgedOverlaps.length).toBeGreaterThan(0);
      await ok(send("PUT", security, { enabled: false }));
    });
  });

  describe("edits", () => {
    test("reports: saved, moved, duplicated and deleted, holding no definition", async () => {
      const id = await x.createReport(editor.cookie, { name: `R ${uid()}` });
      await clear(app);
      const { report: r } = await readJson(await send("GET", `/api/reports/${id}`));
      const marker = `title-${uid()}`;
      const def = definition();
      def.blocks[0] = { ...(def.blocks[0] as Any), title: marker };
      await ok(
        send(
          "PUT",
          `/api/reports/${id}`,
          { name: r.name, definition: def, revision: r.revision, ...WRITE },
          editor.cookie,
        ),
      );
      const saved = await only();
      expect(saved).toMatchObject({
        action: "report.update",
        actor_id: editor.id,
        target_id: id,
        details: { revision: r.revision + 1, contentChanged: true, descriptionChanged: false },
      });
      expect(JSON.stringify(saved)).not.toContain(marker);
      // A stale save is refused and records nothing.
      const stale = await send(
        "PUT",
        `/api/reports/${id}`,
        { name: r.name, definition: def, revision: r.revision, ...WRITE },
        editor.cookie,
      );
      expect(stale.status).toBe(409);
      expect(await entriesOf(app)).toHaveLength(1);

      const f = await readJson(await send("POST", "/api/folders", { name: `To ${uid()}` }));
      const folderId = f.folder?.id ?? f.id;
      await clear(app);
      await ok(send("POST", `/api/reports/${id}/move`, { folderId }));
      await ok(send("POST", `/api/reports/${id}/move`, { folderId }));
      const moved = await only();
      expect(moved.action).toBe("report.move");
      expect(moved.details.changes.folder).toMatchObject({ from: "Team" });
      expect(moved.details.changes.folder.to).toStartWith("To ");
      await clear(app);
      const copy = await readJson(await send("POST", `/api/reports/${id}/duplicate`, {}));
      expect(await only()).toMatchObject({
        action: "report.duplicate",
        target_id: copy.report.id,
        details: { fromId: id },
      });
      await clear(app);
      await send("DELETE", `/api/reports/${id}`);
      expect(await only()).toMatchObject({
        action: "report.delete",
        target_id: id,
        target_name: r.name,
      });
    });

    test("folders: created, renamed and moved, deleted", async () => {
      const made = async (name: string) => {
        const f = await readJson(await send("POST", "/api/folders", { name }));
        return (f.folder?.id ?? f.id) as string;
      };
      const a = await made(`A ${uid()}`);
      expect(await only()).toMatchObject({ action: "folder.create", target_id: a });
      const b = await made(`B ${uid()}`);
      await clear(app);
      await ok(send("PATCH", `/api/folders/${a}`, { name: "Renamed", parentId: b }));
      const e = await only();
      expect(e).toMatchObject({ action: "folder.update", target_name: "Renamed" });
      expect(e.details.changes).toMatchObject({ name: { to: "Renamed" }, parent: { from: null } });
      expect(e.details.changes.parent.to).toStartWith("B ");
      await clear(app);
      await ok(send("PATCH", `/api/folders/${a}`, { name: "Renamed" }));
      expect(await entriesOf(app)).toEqual([]);
      await send("DELETE", `/api/folders/${a}`);
      expect(await only()).toMatchObject({ action: "folder.delete", target_name: "Renamed" });
    });

    test("models: created, saved, deleted, holding no definition", async () => {
      const name = `Model ${uid()}`;
      const id = await x.createModel(name);
      expect((await entriesOf(app, "model.create"))[0]).toMatchObject({ target_name: name });
      await clear(app);
      const { model, version } = await readJson(await send("GET", `/api/models/${id}`));
      const bindings: Any[] = await app.sql`
        SELECT alias, source_id, fingerprint FROM model_version_sources WHERE model_id = ${id}`;
      const save = (json: object) =>
        send("PUT", `/api/models/${id}`, {
          name: `${name}!`,
          expectedVersion: model.currentVersion,
          sources: bindings.map((b) => ({
            alias: b.alias,
            sourceId: b.source_id,
            fingerprint: b.fingerprint,
          })),
          definition: version.definition,
          ...json,
        });
      const asked = await save({});
      if (asked.status === 409)
        await ok(save({ acknowledgeOverlap: (await readJson(asked)).error.details.overlaps }));
      else await ok(Promise.resolve(asked));
      const e = await only();
      expect(e).toMatchObject({
        action: "model.update",
        details: {
          version: model.currentVersion + 1,
          changes: { name: { from: name, to: `${name}!` } },
        },
      });
      expect(JSON.stringify(e)).not.toContain("main.sales");
      await clear(app);
      await send("DELETE", `/api/models/${id}`);
      expect(await only()).toMatchObject({ action: "model.delete", target_name: `${name}!` });
    });

    test("sources: uploaded and deleted; an unrecorded upload leaves nothing", async () => {
      const bytes = new Uint8Array(await Bun.file(`${x.app.dataDir}/shop.duckdb`).arrayBuffer());
      const put = (name: string) =>
        x.req(`/api/sources/upload?name=${name}`, {
          method: "POST",
          body: bytes,
          cookie: admin(),
          headers: { "content-type": "application/octet-stream" },
        });
      const files = () =>
        existsSync(x.app.uploadsDir)
          ? readdirSync(x.app.uploadsDir, { recursive: true }).filter((f) =>
              String(f).endsWith(".duckdb"),
            )
          : [];
      const refused = await broken(app, "source.upload", () => put("lost.duckdb"));
      expect(refused.status).toBe(500);
      expect(files()).toEqual([]);
      expect(await app.sql`SELECT 1 FROM sources WHERE name = 'lost.duckdb'`).toEqual([]);
      const r = await put("kept.duckdb");
      expect(r.status).toBe(201);
      const { source } = await readJson(r);
      expect(await only()).toMatchObject({
        action: "source.upload",
        target_id: source.id,
        details: { bytes: bytes.length },
      });
      await clear(app);
      await send("DELETE", `/api/sources/${source.id}`);
      expect(await only()).toMatchObject({ action: "source.delete", target_name: source.name });
    });

    test("schedules: created, changed with a new owner, deleted, holding no answers", async () => {
      const s = await x.schedule(report, editor.cookie, {
        deliveries: [{ destinationId: x.mail, recipients: ["a@out.io"], note: "secret note" }],
      });
      const made = await only();
      expect(made).toMatchObject({
        action: "schedule.create",
        target_id: s.id,
        details: {
          report: "Returns",
          owner: editor.email,
          deliveries: [{ destination: "Mail", to: ["a@out.io"] }],
        },
      });
      await clear(app);
      // Sending more to the same people is a change too.
      const [d] = s.deliveries;
      const wider = { id: d.id, destinationId: x.mail, recipients: ["a@out.io"], note: "new note" };
      await ok(x.save(s, editor.cookie, { deliveries: [{ ...wider, content: { xlsx: true } }] }));
      const widened = (await only()).details;
      expect(widened.notesChanged).toBe(true);
      expect(widened.changes.deliveries.from[0].content.xlsx).toBeFalsy();
      expect(widened.changes.deliveries.to[0].content.xlsx).toBe(true);
      expect(JSON.stringify(widened)).not.toContain("new note");
      await clear(app);
      await ok(x.save(s, editor2.cookie, { cron: "0 8 * * *" }));
      const e = await only();
      expect(e.details.changes).toEqual({
        cron: { from: "0 7 * * *", to: "0 8 * * *" },
        owner: { from: editor.email, to: editor2.email },
      });
      expect(JSON.stringify([made, e])).not.toContain("secret note");
      await clear(app);
      await send("DELETE", `/api/schedules/${s.id}`);
      expect(await only()).toMatchObject({ action: "schedule.delete", target_name: s.name });
    });

    test("destinations: no secret or address in any entry", async () => {
      const id = await x.destination({
        type: "webhook",
        name: `Hook ${uid()}`,
        address: "https://hooks.test/in/very-secret",
        signingSecret: "signing-secret-9876543210",
      });
      const { destinations } = await readJson(await send("GET", "/api/destinations"));
      const destination = destinations.find((d: Any) => d.id === id);
      await ok(
        send("PUT", `/api/destinations/${id}`, {
          type: "webhook",
          name: destination.name,
          enabled: false,
          signingSecret: "signing-secret-replaced-1",
        }),
      );
      await send("DELETE", `/api/destinations/${id}`);
      const all = await entriesOf(app);
      expect(all.map((e) => e.action)).toEqual([
        "destination.create",
        "destination.update",
        "destination.delete",
      ]);
      expect(all[1]?.details).toEqual({
        type: "webhook",
        changes: { enabled: { from: true, to: false } },
        settingsChanged: false,
        secretsReplaced: ["signingSecret"],
      });
      expect(JSON.stringify(all)).not.toMatch(/very-secret|signing-secret/);
    });
  });

  describe("exports and deliveries", () => {
    test("a report and a run export record; one that fails doesn't", async () => {
      const { report: r } = await readJson(await send("GET", `/api/reports/${report}`));
      const body = {
        format: "csv",
        blockId: "t",
        definition: r.definition,
        modelVersion: r.modelVersion,
        answers: {},
      };
      const made = await send("POST", `/api/reports/${report}/export`, body, viewer.cookie);
      if (made.status !== 200) throw new Error(await made.text());
      const size = (await made.arrayBuffer()).byteLength;
      expect(await only()).toMatchObject({
        action: "report.export",
        actor_id: viewer.id,
        target_id: report,
        target_name: "Returns",
        details: { format: "csv", blockId: "t", bytes: size, unsavedChanges: false },
      });
      expect((await entriesOf(app))[0]?.details.fileName).toBeUndefined();
      await clear(app);
      const bad = await send("POST", `/api/reports/${report}/export`, { ...body, blockId: "nope" });
      expect(bad.status).toBeGreaterThanOrEqual(400);
      expect(await entriesOf(app)).toEqual([]);
      const lost = await broken(app, "report.export", () =>
        send("POST", `/api/reports/${report}/export`, body),
      );
      expect(lost.status).toBe(500);

      const run = await x.manual(report, editor.cookie);
      await clear(app);
      const exported = await send(
        "POST",
        `/api/runs/${run}/export`,
        { format: "xlsx" },
        editor.cookie,
      );
      if (exported.status !== 200) throw new Error(await exported.text());
      expect(await only()).toMatchObject({
        action: "run.export",
        target_id: run,
        target_name: "Returns",
        details: { format: "xlsx", reportId: report },
      });
    });

    test("a scheduled delivery is the system's; its files aren't exports", async () => {
      const s = await x.schedule(report, editor.cookie, {
        deliveries: [{ destinationId: x.mail, recipients: ["a@out.io"], content: { xlsx: true } }],
      });
      await clear(app);
      const run = await x.run(s.id);
      await x.attempt(run);
      expect(await only()).toMatchObject({
        action: "delivery.result",
        outcome: "success",
        actor_kind: "system",
        actor_name: "Scheduler",
        target_id: run,
        target_name: "Returns",
        ip: null,
        details: {
          schedule: s.name,
          destination: "Mail",
          destinationType: "email",
          to: "a@out.io",
          trigger: "schedule",
        },
      });
    });

    test("only the last attempt records; a retry by a person does too", async () => {
      const s = await x.schedule(report, editor.cookie, {
        deliveries: [{ destinationId: x.hook }],
      });
      const run = await x.run(s.id);
      await clear(app);
      x.net.handle(() => new Response("", { status: 500 }));
      const [first] = await x.attempt(run);
      expect(first.status).toBe("pending");
      expect(await entriesOf(app)).toEqual([]);
      for (let i = 0; i < 4; i++) await x.attempt(run);
      const failed = await only();
      expect(failed).toMatchObject({ action: "delivery.result", outcome: "failure" });
      expect(failed.details.reason).toBeString();
      await clear(app);
      x.quiet();
      await ok(send("POST", `/api/deliveries/${first.id}/retry`, undefined, editor2.cookie));
      await x.attempt(run);
      const [retry, result] = await entriesOf(app);
      expect(retry).toMatchObject({
        action: "delivery.retry",
        actor_id: editor2.id,
        details: { deliveryId: first.id },
      });
      expect(result).toMatchObject({ action: "delivery.result", outcome: "success" });
    });

    test("a cancelled delivery records nothing", async () => {
      const s = await x.schedule(report, editor.cookie, {
        deliveries: [{ destinationId: x.hook }],
      });
      const run = await x.run(s.id);
      await ok(x.save(s, editor.cookie, { deliveries: [] }));
      await clear(app);
      const [d] = await x.attempt(run);
      expect(d.status).toBe("cancelled");
      expect(await entriesOf(app)).toEqual([]);
    });

    test("an entry that fails after sending neither resends nor changes the outcome", async () => {
      const s = await x.schedule(report, editor.cookie, {
        deliveries: [{ destinationId: x.hook }],
      });
      const run = await x.run(s.id);
      await broken(app, "delivery.result", async () => {
        const [d] = await x.attempt(run);
        expect(d.status).toBe("delivered");
        await app.deliveries.process(d.id, d.job_id);
      });
      expect(x.hooks()).toHaveLength(1);
      expect(await entriesOf(app, "delivery.%")).toEqual([]);
    });

    test("a message sent while its report is deleted still records", async () => {
      const mine = await x.createReport(editor.cookie, { name: "Vanishing" });
      const s = await x.schedule(mine, editor.cookie, {
        deliveries: [{ destinationId: x.hook }],
      });
      const run = await x.run(s.id);
      await clear(app);
      x.net.handle(async () => {
        await app.sql`DELETE FROM reports WHERE id = ${mine}`;
        return new Response(null, { status: 204 });
      });
      expect(await x.attempt(run)).toEqual([]);
      expect(await only()).toMatchObject({
        action: "delivery.result",
        outcome: "success",
        target_id: run,
        target_name: "Vanishing",
        details: { destination: "Hook", schedule: s.name },
      });
    });

    test("a final failure that can't be recorded stays failed", async () => {
      const s = await x.schedule(report, editor.cookie, {
        deliveries: [{ destinationId: x.hook }],
      });
      const run = await x.run(s.id);
      x.net.handle(() => new Response("", { status: 400 }));
      const [d] = await broken(app, "delivery.result", () => x.attempt(run));
      expect(d.status).toBe("failed");
    });

    test("a delivery lost on its last attempt is recorded by reconciliation", async () => {
      const s = await x.schedule(report, editor.cookie, {
        deliveries: [{ destinationId: x.hook }],
      });
      const run = await x.run(s.id);
      await app.sql`UPDATE deliveries SET tries = 5 WHERE run_id = ${run}`;
      await clear(app);
      await app.deliveries.reconcile(true);
      const [d] = await x.rows(run);
      expect([d.status, d.reason]).toEqual(["failed", "interrupted"]);
      expect(await only()).toMatchObject({
        action: "delivery.result",
        outcome: "failure",
        target_id: run,
        details: { reason: "interrupted" },
      });
    });

    test("a manual send is the sender's, and a test records its result", async () => {
      const run = await x.manual(report, editor.cookie);
      await clear(app);
      await ok(
        send(
          "POST",
          `/api/runs/${run}/deliveries`,
          { destinationId: x.chat, channel: "#sales", note: "private note" },
          editor.cookie,
        ),
        202,
      );
      await x.attempt(run);
      const [asked, result] = await entriesOf(app);
      expect(asked).toMatchObject({
        action: "delivery.send",
        actor_id: editor.id,
        details: { destination: "Chat", to: "#sales" },
      });
      expect(result).toMatchObject({
        action: "delivery.result",
        actor_kind: "user",
        actor_id: editor.id,
        actor_email: editor.email,
      });
      expect(JSON.stringify([asked, result])).not.toContain("private note");
      await clear(app);

      const body = { recipient: "me@corp.example" };
      await ok(send("POST", `/api/destinations/${x.mail}/test`, body));
      expect(await only()).toMatchObject({
        action: "destination.test",
        outcome: "success",
        actor_id: adminId,
      });
      await clear(app);
      x.smtp.script((c) => (c.startsWith("EHLO") ? "421 down" : null));
      await ok(send("POST", `/api/destinations/${x.mail}/test`, body));
      expect(await only()).toMatchObject({ action: "destination.test", outcome: "failure" });
      x.quiet();
      const r = await broken(app, "destination.test", () =>
        send("POST", `/api/destinations/${x.mail}/test`, body),
      );
      expect((await readJson(r)).ok).toBe(true);
    });
  });

  describe("reading", () => {
    const list = async (query = "", cookie = admin()) =>
      readJson(await ok(x.req(`/api/audit${query}`, { cookie })));
    const add = (rows: object[]) =>
      Promise.all(rows.map((r) => app.sql`INSERT INTO audit_log ${app.sql(r)}`));
    const entry = (extra: object = {}) => ({
      actor_kind: "user",
      actor_id: adminId,
      actor_name: "Admin",
      actor_email: ADMIN.email,
      action: "report.create",
      target_type: "report",
      target_name: "Sales",
      ...extra,
    });

    test("admins only, and nothing offers to change an entry", async () => {
      for (const [method, path, json] of [
        ["GET", "/api/audit", undefined],
        ["POST", "/api/audit/export", {}],
        ["GET", "/api/audit/settings", undefined],
        ["PUT", "/api/audit/settings", { retentionDays: 90, expected: 365 }],
      ] as const) {
        for (const u of [viewer, editor])
          expect((await send(method, path, json, u.cookie)).status).toBe(403);
        expect((await x.req(path, { method, ...(json && { json }) })).status).toBe(401);
        if (method !== "GET")
          expect(
            (
              await x.req(path, {
                method,
                json,
                cookie: admin(),
                headers: { origin: "https://evil.test" },
              })
            ).status,
          ).toBe(403);
      }
      expect(await entriesOf(app)).toEqual([]);
      const paths = Object.entries(createRoutes({} as AppDeps)).filter(([p]) =>
        p.startsWith("/api/audit"),
      );
      expect(paths.flatMap(([p, m]) => Object.keys(m as object).map((k) => `${k} ${p}`))).toEqual([
        "GET /api/audit",
        "POST /api/audit/export",
        "GET /api/audit/settings",
        "PUT /api/audit/settings",
      ]);
    });

    test("filters combine; text is literal and ignores case", async () => {
      await add([
        entry({ action: "user.update", target_name: "a@x.io" }),
        entry({ action: "user.update", actor_id: editor.id, actor_name: "Ed" }),
        entry({ action: "report.delete", target_name: "Grew 100%" }),
        entry({ action: "report.delete", target_name: "Grew 1000" }),
        entry({ action: "future.action", target_name: "under_score" }),
        {
          actor_kind: "anonymous",
          action: "auth.sign_in",
          outcome: "failure",
          target_name: "Mallory@evil.test",
        },
      ]);
      const n = async (q: string) => (await list(q)).entries.length;
      expect(await n("")).toBe(6);
      expect(await n("?kind=access")).toBe(2);
      expect(await n(`?kind=access&actorId=${adminId}`)).toBe(1);
      expect(await n("?action=future.action")).toBe(1);
      expect(await n("?outcome=failure")).toBe(1);
      expect(await n(`?q=${encodeURIComponent("100%")}`)).toBe(1);
      expect(await n(`?q=${encodeURIComponent("r_s")}`)).toBe(1);
      expect(await n(`?q=${encodeURIComponent("\\")}`)).toBe(0);
      expect(await n("?q=mallory@EVIL")).toBe(1);
      expect(await n("?kind=sign_in&outcome=success")).toBe(0);
      expect((await list("?action=future.action")).entries[0].action).toBe("future.action");
      // An offset Postgres itself wouldn't take.
      expect(await n(`?from=${encodeURIComponent("2026-01-01T00:00:00+20:00")}`)).toBe(6);
      for (const bad of [
        "from=0000-01-01T00:00:00Z",
        "kind=x",
        "from=x",
        "actorId=x",
        "limit=0",
        "before=x",
      ])
        expect((await x.req(`/api/audit?${bad}`, { cookie: admin() })).status).toBe(400);
    });

    test("from is included and to is not", async () => {
      await add([
        entry({ at: new Date("2026-05-01T00:00:00Z") }),
        entry({ at: new Date("2026-05-01T23:59:59.999Z") }),
        entry({ at: new Date("2026-05-02T00:00:00Z") }),
      ]);
      const r = await list("?from=2026-05-01T00:00:00Z&to=2026-05-02T00:00:00Z");
      expect(r.entries).toHaveLength(2);
    });

    test("pages continue past entries of one time while more arrive; bad cursors are refused", async () => {
      const at = new Date("2026-05-01T00:00:00Z");
      await add(Array.from({ length: 5 }, (_, i) => entry({ at, target_name: `n${i}` })));
      const seen: string[] = [];
      let before: string | null = "";
      while (before !== null) {
        const r: Any = await list(
          `?limit=2${before ? `&before=${encodeURIComponent(before)}` : ""}`,
        );
        seen.push(...r.entries.map((e: Any) => e.id));
        before = r.next;
        await add([entry({ target_name: "newer" })]);
      }
      expect(seen).toHaveLength(5);
      expect(new Set(seen).size).toBe(5);
      for (const bad of [
        "nope",
        "2026-05-01T00:00:00.000000Z",
        "2026-02-31T00:00:00.000000Z|1",
        "2026-13-01T00:00:00.000000Z|1",
        "0000-01-01T00:00:00.000000Z|1",
        "2026-05-01T00:00:00.000000Z|x",
      ])
        expect(
          (await x.req(`/api/audit?before=${encodeURIComponent(bad)}`, { cookie: admin() })).status,
        ).toBe(400);
    });

    test("export: the matching entries, guarded, recorded and without its own entry", async () => {
      await add([
        entry({ action: "report.export", target_name: "=SUM(A1)" }),
        entry({ action: "report.delete", target_name: "Not me" }),
        entry({ action: "run.export", target_name: 'Quote " and, comma' }),
      ]);
      const r = await ok(send("POST", "/api/audit/export", { kind: "export" }));
      expect(r.headers.get("content-type")).toStartWith("text/csv");
      const text = await r.text();
      const lines = text.trim().split("\r\n");
      expect(lines).toHaveLength(3);
      expect(text).toContain("'=SUM(A1)");
      expect(text).not.toContain("Not me");
      expect(text).toContain('"Quote "" and, comma"');
      expect(text).not.toContain("audit.export");
      const [e] = await entriesOf(app, "audit.export");
      expect(e).toMatchObject({
        actor_id: adminId,
        details: { format: "csv", entries: 2, filters: { kind: "export" } },
      });
      const lost = await broken(app, "audit.export", () => send("POST", "/api/audit/export", {}));
      expect(lost.status).toBe(500);
      expect(lost.headers.get("content-type")).toContain("json");
    });

    test("export: more than a batch is read once each, newest first", async () => {
      await app.sql`
        INSERT INTO audit_log (at, actor_kind, action, target_name)
        SELECT '2026-05-01T00:00:00Z'::timestamptz + make_interval(secs => n / 3), 'system',
          'report.create', 'n' || n FROM generate_series(1, 4500) n`;
      const text = await (await ok(send("POST", "/api/audit/export", {}))).text();
      const times = text
        .trim()
        .split("\r\n")
        .slice(1)
        .map((l) => l.slice(0, 24));
      expect(times).toHaveLength(4500);
      expect(times).toEqual([...times].sort().reverse());
      expect(new Set(text.match(/,n\d+,/g)).size).toBe(4500);
    });

    test("export: too many entries or bytes is refused, not cut", async () => {
      await app.sql`
        INSERT INTO audit_log (actor_kind, action)
        SELECT 'system', 'report.create' FROM generate_series(1, 50001)`;
      const many = await send("POST", "/api/audit/export", {});
      expect(many.status).toBe(413);
      expect((await readJson(many)).error.message).toContain("narrow the filters");
      await clear(app);
      await app.sql`
        INSERT INTO audit_log (actor_kind, action) SELECT 'system', 'report.create'
        FROM generate_series(1, 100)`;
      const limits = app.config.exports as Any;
      const before = limits.maxBytes;
      limits.maxBytes = 1000;
      try {
        expect((await send("POST", "/api/audit/export", {})).status).toBe(413);
      } finally {
        limits.maxBytes = before;
      }
      expect(await entriesOf(app, "audit.%")).toEqual([]);
    }, 30_000);

    test("export stops at its time limit, recording nothing", async () => {
      const limits = app.config.exports as Any;
      const before = limits.timeoutMs;
      limits.timeoutMs = 300;
      try {
        await app.sql.begin(async (tx) => {
          // Holds the read inside its query.
          await tx`LOCK TABLE audit_log IN ACCESS EXCLUSIVE MODE`;
          const r = await send("POST", "/api/audit/export", {});
          expect(r.status).toBe(504);
        });
      } finally {
        limits.timeoutMs = before;
      }
      expect(await entriesOf(app, "audit.%")).toEqual([]);
    });

    test("export waits for an export slot", async () => {
      const limiter = app.exports.limiter;
      const held = await Promise.all(
        Array.from({ length: app.config.exports.concurrency }, () =>
          limiter.acquire(new AbortController().signal, 1000),
        ),
      );
      let done = false;
      const waiting = send("POST", "/api/audit/export", {}).then((r) => {
        done = true;
        return r;
      });
      await Bun.sleep(200);
      expect(done).toBe(false);
      for (const release of held) release();
      expect((await waiting).status).toBe(200);
    });
  });

  describe("retention", () => {
    const get = async () =>
      (await readJson(await send("GET", "/api/audit/settings"))).retentionDays as number | null;
    const put = (retentionDays: unknown, expected: unknown) =>
      send("PUT", "/api/audit/settings", { retentionDays, expected });

    test("365 at first; changed and recorded; unchanged, stale and out of range aren't", async () => {
      expect(await get()).toBe(365);
      await ok(put(365, 365));
      expect((await put(7, 365)).status).toBe(400);
      expect((await put(3651, 365)).status).toBe(400);
      const stale = await put(90, 180);
      expect(stale.status).toBe(409);
      expect((await readJson(stale)).error.details).toEqual({ retentionDays: 365 });
      expect(await get()).toBe(365);
      expect(await entriesOf(app)).toEqual([]);
      await ok(put(90, 365));
      expect(await only()).toMatchObject({
        action: "audit.retention",
        details: { changes: { retentionDays: { from: 365, to: 90 } }, shortened: true },
      });
      await ok(put(null, 90));
      expect(await get()).toBeNull();
    });

    test("the clean-up removes only what is older, and nothing when kept forever", async () => {
      await app.sql`
        INSERT INTO audit_log (at, actor_kind, action) VALUES
          (now() - interval '91 days', 'system', 'old'), (now() - interval '89 days', 'system', 'new')`;
      await app.sql`UPDATE audit_settings SET retention_days = NULL`;
      expect(await purgeAudit(app.sql)).toBe(0);
      await app.sql`UPDATE audit_settings SET retention_days = 90`;
      expect(await purgeAudit(app.sql)).toBe(1);
      expect((await entriesOf(app)).map((e) => e.action)).toEqual(["new"]);
      await app.sql`UPDATE audit_settings SET retention_days = 365`;
    });

    test("a clean-up holds off a change, then sees the new value", async () => {
      await app.sql`UPDATE audit_settings SET retention_days = 90`;
      let saved = false;
      let save: Promise<unknown> = Promise.resolve();
      await app.sql.begin(async (tx) => {
        await tx`SELECT 1 FROM audit_settings FOR SHARE`;
        save = put(3650, 90).then(() => {
          saved = true;
        });
        await Bun.sleep(200);
        expect(saved).toBe(false);
      });
      await save;
      await app.sql`INSERT INTO audit_log (at, actor_kind, action)
        VALUES (now() - interval '100 days', 'system', 'kept')`;
      expect(await purgeAudit(app.sql)).toBe(0);
      await app.sql`UPDATE audit_settings SET retention_days = 365`;
    });
  });
});

describe.skipIf(!hasDb)("audit log of start-up and single sign-on", () => {
  test("bootstrap records the first admin once", async () => {
    const db = await freshDatabase();
    const app = await startApp({}, { db });
    try {
      const made = await entriesOf(app, "user.create");
      expect(made).toHaveLength(1);
      expect(made[0]).toMatchObject({
        actor_kind: "system",
        actor_name: "Startup",
        target_name: ADMIN.email,
        details: { role: "admin" },
      });
      await ensureBootstrapAdmin(app.sql, app.config);
      expect(await entriesOf(app, "user.create")).toHaveLength(1);
    } finally {
      await app.close();
      await db.drop();
    }
  });

  test("the recorded address is the one the proxy resolved", async () => {
    const app = await startApp();
    try {
      await app.login(ADMIN.email, ADMIN.password, "203.0.113.9");
      const [e] = (await entriesOf(app, "auth.sign_in")) as [Entry];
      expect(e.ip).toBe("203.0.113.9");
    } finally {
      await app.close();
    }
  });

  test("a password refused by QUACKUI_PASSWORD_LOGIN has its own reason", async () => {
    const fake = await fakeProvider();
    const app = await startApp(
      { ...fake.env, QUACKUI_PASSWORD_LOGIN: "admins" },
      { oidcFetch: fake.fetch },
    );
    try {
      const { cookie } = await app.login(ADMIN.email, ADMIN.password);
      await app.req("/api/users", {
        cookie: cookie ?? "",
        json: { email: "v@x.io", displayName: "V", role: "viewer", password: "password-123" },
      });
      await clear(app);
      expect((await app.login("v@x.io", "password-123")).res.status).toBe(401);
      expect((await entriesOf(app))[0]?.details.reason).toBe("password_not_allowed");
    } finally {
      await app.close();
    }
  });

  test("created, synced, linked, refused and failed sign-ins, and reconciliation", async () => {
    const fake = await fakeProvider();
    const app = await startApp(
      { ...fake.env, QUACKUI_OIDC_GROUP_MAP: JSON.stringify({ sales: "Sales", ops: "Ops" }) },
      { oidcFetch: fake.fetch },
    );
    try {
      const { cookie } = await app.login(ADMIN.email, ADMIN.password);
      const admin = cookie ?? "";
      for (const name of ["Sales", "Ops"])
        await app.req("/api/groups", { json: { name }, cookie: admin });
      await app.req("/api/users", {
        cookie: admin,
        json: { email: "old@x.io", displayName: "Old", role: "editor", password: "password-123" },
      });
      await clear(app);

      const cookieOf = (res: Response, name: string) =>
        res.headers
          .getSetCookie()
          .map((c) => c.split(";")[0] ?? "")
          .find((c) => c.startsWith(`${name}=`));
      const begin = async (sub: string, email: string, groups: string[], verified = true) => {
        const start = await app.req("/api/auth/oidc/start", { redirect: "manual" });
        const path = fake.authorize(start.headers.get("location") ?? "", {
          sub,
          id: { email, email_verified: verified, name: `P ${sub}`, groups },
        });
        return { path, cookie: cookieOf(start, "quackui_oidc") ?? "" };
      };
      const back = (f: { path: string; cookie: string }) =>
        app.req(f.path, { redirect: "manual", cookie: f.cookie });

      await back(await begin("s1", "new@x.io", ["sales"]));
      const first = await entriesOf(app);
      expect(first.map((e) => [e.action, e.actor_kind, e.actor_name])).toEqual([
        ["user.create", "system", "Single sign-on"],
        ["group.member_add", "system", "Single sign-on"],
        ["auth.sign_in", "user", "P s1"],
      ]);
      expect(first[1]).toMatchObject({ target_name: "Sales", details: { user: "new@x.io" } });
      await clear(app);

      await back(await begin("s1", "new@x.io", ["ops"]));
      expect((await entriesOf(app)).map((e) => [e.action, e.target_name])).toEqual([
        ["group.member_add", "Ops"],
        ["group.member_remove", "Sales"],
        ["auth.sign_in", "new@x.io"],
      ]);
      await clear(app);

      await back(await begin("s2", "old@x.io", []));
      expect((await entriesOf(app)).map((e) => e.action)).toEqual([
        "auth.sso_link",
        "auth.sign_in",
      ]);
      await clear(app);

      await back(await begin("s3", "unverified@x.io", [], false));
      expect(await entriesOf(app)).toMatchObject([
        {
          action: "auth.sign_in",
          outcome: "failure",
          actor_kind: "anonymous",
          target_name: "unverified@x.io",
          details: { method: "sso", reason: "unverified" },
        },
      ]);
      await clear(app);

      // A claimed email proves nothing: it is kept, and picks no account.
      await back(await begin("s3", "old@x.io", [], false));
      expect(await entriesOf(app)).toMatchObject([
        { outcome: "failure", target_id: null, target_name: "old@x.io" },
      ]);
      await clear(app);
      // A known identity is its own account, whatever email it claims now.
      const [known] = await app.sql`
        UPDATE users SET disabled_at = now() WHERE email = 'new@x.io' RETURNING id`;
      await back(await begin("s1", "old@x.io", []));
      expect(await entriesOf(app)).toMatchObject([
        {
          outcome: "failure",
          target_id: known.id,
          target_name: "new@x.io",
          details: { reason: "refused", email: "old@x.io" },
        },
      ]);
      await app.sql`UPDATE users SET disabled_at = NULL WHERE id = ${known.id}`;
      await clear(app);

      // Fails before there are claims; the same callback again matches nothing pending.
      const f = await begin("s4", "late@x.io", []);
      fake.state.down = true;
      const plain = await back(f);
      fake.state.down = false;
      expect(plain.status).toBe(302);
      expect(await entriesOf(app)).toMatchObject([
        { action: "auth.sign_in", outcome: "failure", target_name: null },
      ]);
      await clear(app);
      await back(f);
      expect(await entriesOf(app)).toEqual([]);

      // An entry that can't be stored leaves no account, and the refusal as it was.
      const g = await begin("s5", "blocked@x.io", []);
      await broken(app, "auth.sign_in", () => back(g));
      expect(await app.sql`SELECT 1 FROM users WHERE email = 'blocked@x.io'`).toEqual([]);
      const h = await begin("s6", "un2@x.io", [], false);
      const r = await broken(app, "auth.sign_in", () => back(h));
      expect(r.headers.get("location")).toContain("error=unverified");
      await clear(app);

      await app.sql`UPDATE group_members SET sso_managed = true`;
      const oidc = app.config.oidc;
      if (!oidc) throw new Error("no oidc");
      await reconcileManagedMemberships(app.sql, { ...oidc, groupMap: new Map() } as Any);
      expect(await entriesOf(app)).toMatchObject([
        {
          action: "group.member_remove",
          actor_kind: "system",
          actor_name: "Startup",
          target_name: "Ops",
          details: { user: "new@x.io" },
        },
      ]);
    } finally {
      await app.close();
    }
  });
});
