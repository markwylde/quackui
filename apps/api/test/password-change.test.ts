import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createRoutes } from "../src/app.ts";
import type { AppDeps } from "../src/http.ts";
import { ADMIN, hasDb, readJson, startApp, type TestApp } from "./harness.ts";

const NEW_PASSWORD = "a-password-of-my-own";

/** Token-only routes (the MCP endpoint): a session, pending change or not, gets 401. */
const TOKEN_ONLY = new Set(["POST /api/mcp", "GET /api/mcp", "DELETE /api/mcp"]);

/** Routes that need no session, or that a session with a pending change may use. */
const ALLOWED = new Set([
  "GET /api/health",
  "GET /metrics",
  "POST /api/auth/login",
  "POST /api/auth/forgot-password",
  "POST /api/auth/reset-password",
  "POST /api/auth/logout",
  "GET /api/auth/me",
  "POST /api/auth/password",
  "GET /api/auth/options",
  "GET /api/auth/oidc/start",
  "GET /api/auth/oidc/callback",
  "POST /api/share/view",
  "POST /api/embed/view",
  "GET /api/embed/apps/:id/frame",
]);

describe.skipIf(!hasDb)("required password change", () => {
  let app: TestApp;
  let admin: string;
  beforeAll(async () => {
    app = await startApp({}, { keepPasswordChange: true });
  });
  afterAll(() => app.close());

  const signIn = async (email: string, password: string) => {
    const { res, cookie } = await app.login(email, password);
    expect(res.status).toBe(200);
    return { cookie: cookie ?? "", user: (await readJson(res)).user };
  };
  const change = (cookie: string, currentPassword: string, newPassword: string) =>
    app.req("/api/auth/password", { json: { currentPassword, newPassword }, cookie });
  const get = (path: string, cookie: string) => app.req(path, { cookie });
  const create = async (email: string, role = "viewer") => {
    const r = await app.req("/api/users", {
      json: { email, displayName: email, role, password: "password-123" },
      cookie: admin,
    });
    expect(r.status).toBe(201);
    return (await readJson(r)).user;
  };
  async function expectRestricted(cookie: string) {
    const r = await get("/api/reports", cookie);
    expect(r.status).toBe(403);
    expect((await readJson(r)).error.code).toBe("password_change_required");
    expect((await readJson(await get("/api/auth/me", cookie))).user.mustChangePassword).toBe(true);
  }

  test("the default bootstrap password gives no access until it is changed", async () => {
    const { cookie, user } = await signIn(ADMIN.email, ADMIN.password);
    expect(user.mustChangePassword).toBe(true);
    await expectRestricted(cookie);

    // Every registered route that reads the session, whatever its role.
    const routes = Object.entries(createRoutes({} as AppDeps)).flatMap(([path, methods]) =>
      Object.keys(methods as object).map((method) => ({ method, path })),
    );
    for (const { method, path } of routes) {
      const key = `${method} ${path}`;
      if (ALLOWED.has(key)) continue;
      // The MCP endpoint never reads a session: without a token it is 401 (mcp-server).
      if (TOKEN_ONLY.has(key)) {
        const r = await app.req(path, {
          method,
          cookie,
          ...(method === "GET" ? {} : { json: {} }),
        });
        expect({ key, status: r.status }).toEqual({ key, status: 401 });
        continue;
      }
      const url = path.replace(/:\w+/g, () => crypto.randomUUID());
      const r = await app.req(url, { method, cookie, ...(method === "GET" ? {} : { json: {} }) });
      expect({ key, status: r.status, code: (await readJson(r)).error?.code }).toEqual({
        key,
        status: 403,
        code: "password_change_required",
      });
    }
    const refused = await app.req("/api/users", {
      json: { email: "no@x.io", displayName: "No", role: "admin", password: "password-123" },
      cookie,
    });
    expect(refused.status).toBe(403);
    const [{ n }] = await app.sql`SELECT count(*)::int AS n FROM users`;
    expect(n).toBe(1);

    // Failed changes leave it restricted; the same password is not a change.
    expect((await change(cookie, "not-the-password", NEW_PASSWORD)).status).toBe(400);
    expect((await change(cookie, ADMIN.password, "short")).status).toBe(400);
    const same = await change(cookie, ADMIN.password, ADMIN.password);
    expect(same.status).toBe(400);
    expect((await readJson(same)).error.message).toContain("must be different");
    expect((await change(cookie, "wrong-but-equal", "wrong-but-equal")).status).toBe(400);
    await expectRestricted(cookie);

    const ok = await change(cookie, ADMIN.password, NEW_PASSWORD);
    expect(ok.status).toBe(200);
    expect((await readJson(ok)).user.mustChangePassword).toBe(false);
    expect((await get("/api/users", cookie)).status).toBe(200);
    admin = (await signIn(ADMIN.email, NEW_PASSWORD)).cookie;
    expect((await get("/api/users", admin)).status).toBe(200);
  });

  test("a restricted session can sign out", async () => {
    await create("leaver@x.io");
    const { cookie } = await signIn("leaver@x.io", "password-123");
    const out = await app.req("/api/auth/logout", { method: "POST", cookie });
    expect(out.status).toBe(204);
    expect((await get("/api/auth/me", cookie)).status).toBe(401);
  });

  test("new accounts must change the initial password, and admins see which still must", async () => {
    const listed = async () =>
      (await readJson(await get("/api/users", admin))).users.find(
        (u: { email: string }) => u.email === "new@x.io",
      ).mustChangePassword;
    expect((await create("new@x.io", "editor")).mustChangePassword).toBe(true);
    expect(await listed()).toBe(true);
    const { cookie } = await signIn("new@x.io", "password-123");
    await expectRestricted(cookie);
    expect((await change(cookie, "password-123", NEW_PASSWORD)).status).toBe(200);
    expect((await get("/api/reports", cookie)).status).toBe(200);
    expect(await listed()).toBe(false);
  });

  test("every reset requires a change, even after an earlier one", async () => {
    const u = await create("reset@x.io");
    for (const password of ["temporary-one", "temporary-two"]) {
      const r = await app.req(`/api/users/${u.id}/password`, { json: { password }, cookie: admin });
      expect((await readJson(r)).user.mustChangePassword).toBe(true);
      const { cookie } = await signIn("reset@x.io", password);
      await expectRestricted(cookie);
      expect((await change(cookie, password, NEW_PASSWORD)).status).toBe(200);
      expect((await get("/api/reports", cookie)).status).toBe(200);
    }
  });

  test("an admin who resets their own password is signed out and must change it", async () => {
    const u = await create("self-admin@x.io", "admin");
    const { cookie } = await signIn("self-admin@x.io", "password-123");
    expect((await change(cookie, "password-123", NEW_PASSWORD)).status).toBe(200);
    const r = await app.req(`/api/users/${u.id}/password`, {
      json: { password: "temporary-one" },
      cookie,
    });
    expect(r.status).toBe(200);
    expect((await get("/api/auth/me", cookie)).status).toBe(401);
    await expectRestricted((await signIn("self-admin@x.io", "temporary-one")).cookie);
  });

  test("an upgrade restricts live sessions of flagged accounts only", async () => {
    const old = await startApp();
    try {
      const { cookie } = await old.login(ADMIN.email, ADMIN.password);
      await old.req("/api/users", {
        json: { email: "o@x.io", displayName: "O", role: "viewer", password: "password-123" },
        cookie: cookie ?? "",
      });
      await old.sql`UPDATE users SET must_change_password = (email = ${ADMIN.email})`;
      const other = await old.login("o@x.io", "password-123");
      const r = await old.req("/api/reports", { cookie: cookie ?? "" });
      expect(r.status).toBe(403);
      expect((await readJson(r)).error.code).toBe("password_change_required");
      expect((await old.req("/api/reports", { cookie: other.cookie ?? "" })).status).toBe(200);
    } finally {
      await old.close();
    }
  });

  test("a configured bootstrap password need not be changed", async () => {
    const other = await startApp(
      { QUACKUI_ADMIN_PASSWORD: "a-strong-secret" },
      { keepPasswordChange: true },
    );
    try {
      const { cookie } = await other.login(ADMIN.email, "a-strong-secret");
      expect((await other.req("/api/users", { cookie: cookie ?? "" })).status).toBe(200);
    } finally {
      await other.close();
    }
  });
});
