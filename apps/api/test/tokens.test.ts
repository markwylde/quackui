import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { CreateTokenRequestSchema, scopeAllows, type TokenScope } from "@quackui/shared";
import { createRoutes } from "../src/app.ts";
import { hashPassword } from "../src/auth/password.ts";
import { applyTokenScopes, TOKEN_ROUTES } from "../src/auth/token-scopes.ts";
import { cleanupTokens, readApiToken } from "../src/auth/tokens.ts";
import type { AppDeps, RouteHandler } from "../src/http.ts";
import { CLEANUP_QUEUE } from "../src/jobs.ts";
import { ADMIN, hasDb, readJson, startApp, type TestApp } from "./harness.ts";

const authorized = (value: string) =>
  new Request("http://x/", { headers: { authorization: value } });

describe("token parsing and scopes", () => {
  test("only bearer values with the QuackUI prefix are tokens", () => {
    expect(readApiToken(authorized("Bearer quackui_pat_abc"))).toBe("quackui_pat_abc");
    expect(readApiToken(authorized("bearer  quackui_pat_abc"))).toBe("quackui_pat_abc");
    expect(readApiToken(authorized("Bearer eyJhbGciOi.x.y"))).toBeNull();
    expect(readApiToken(authorized("Basic dTpw"))).toBeNull();
    expect(readApiToken(authorized("Bearer quackui_pat_a b"))).toBe("quackui_pat_a b");
    expect(readApiToken(new Request("http://x/"))).toBeNull();
  });

  test("a write scope includes its own read scope and nothing else", () => {
    expect(scopeAllows(null, "admin:write")).toBe(true);
    expect(scopeAllows(["runs:write"], "runs:read")).toBe(true);
    expect(scopeAllows(["runs:read"], "runs:write")).toBe(false);
    expect(scopeAllows(["runs:write"], "models:read")).toBe(false);
  });

  test("a request needs an expiry in range and known, non-empty scopes", () => {
    const ok = (v: unknown) => CreateTokenRequestSchema.safeParse(v).success;
    expect(ok({ name: "a", expiresInDays: 1 })).toBe(true);
    expect(ok({ name: "a", expiresInDays: 365, scopes: ["data:read"] })).toBe(true);
    expect(ok({ name: "a" })).toBe(false);
    for (const expiresInDays of [0, 366, 1.5]) expect(ok({ name: "a", expiresInDays })).toBe(false);
    expect(ok({ name: "a", expiresInDays: 1, scopes: [] })).toBe(false);
    expect(ok({ name: "a", expiresInDays: 1, scopes: ["everything"] })).toBe(false);
    expect(ok({ name: "  ", expiresInDays: 1 })).toBe(false);
  });
});

describe("token routes table", () => {
  const routes = createRoutes({ config: {} } as AppDeps) as unknown as Record<
    string,
    Record<string, RouteHandler>
  >;

  test("exactly these endpoints refuse tokens", () => {
    const refusing = Object.entries(routes).flatMap(([path, methods]) =>
      Object.entries(methods).flatMap(([method, route]) =>
        route.access !== "public" && !route.tokenScope ? [`${method} ${path}`] : [],
      ),
    );
    expect(refusing.sort()).toEqual([
      "DELETE /api/embed/apps/:id",
      "DELETE /api/models/:id/aggregates/:aid",
      "DELETE /api/share-links/:id",
      "DELETE /api/tokens/:id",
      "DELETE /api/users/:id",
      "DELETE /api/users/:id/tokens/:tokenId",
      "GET /api/audit",
      "GET /api/audit/settings",
      "GET /api/embed/apps",
      "GET /api/models/:id/aggregates",
      "GET /api/models/:id/aggregates/:aid",
      "GET /api/queries/active",
      "GET /api/queries/failing",
      "GET /api/queries/models",
      "GET /api/queries/reports",
      "GET /api/queries/slowest",
      "GET /api/queries/status",
      "GET /api/reports/:id/share-links",
      "GET /api/share-links",
      "GET /api/share-settings",
      "GET /api/tokens",
      "GET /api/usage/models",
      "GET /api/usage/reports",
      "GET /api/users/:id/deletion",
      "GET /api/users/:id/tokens",
      "PATCH /api/embed/apps/:id",
      "PATCH /api/users/:id",
      "POST /api/audit/export",
      "POST /api/auth/logout",
      "POST /api/auth/oidc/link",
      "POST /api/auth/password",
      "POST /api/embed/apps",
      "POST /api/embed/apps/:id/rotate",
      "POST /api/models/:id/aggregates",
      "POST /api/models/:id/aggregates/:aid/refresh",
      "POST /api/queries/:id/cancel",
      "POST /api/reports/:id/share-links",
      "POST /api/reports/:id/views",
      "POST /api/tokens",
      "POST /api/users",
      "POST /api/users/:id/password",
      "PUT /api/audit/settings",
      "PUT /api/destinations/:id/account-email",
      "PUT /api/models/:id/aggregates/:aid",
      "PUT /api/share-settings",
    ]);
  });

  test("no public endpoint is listed, and a listed endpoint must exist", () => {
    for (const key of Object.keys(TOKEN_ROUTES)) {
      const [method = "", path = ""] = key.split(" ");
      expect(routes[path]?.[method]?.access).not.toBe("public");
    }
    expect(() => applyTokenScopes({})).toThrow("No such route");
  });
});

describe.skipIf(!hasDb)("API tokens", () => {
  let app: TestApp;
  let admin: string;
  type U = { id: string; email: string; cookie: string };
  let me: U;

  async function user(role: "admin" | "editor" | "viewer" = "editor"): Promise<U> {
    const email = `${role}-${crypto.randomUUID().slice(0, 8)}@x.io`;
    const [u] = await app.sql`
      INSERT INTO users (email, display_name, role, password_hash)
      VALUES (${email}, 'Some One', ${role}, ${await hashPassword("password-123")}) RETURNING id`;
    const { cookie } = await app.login(email, "password-123");
    return { id: u.id, email, cookie: cookie ?? "" };
  }
  const create = (cookie: string, body: object = {}) =>
    app.req("/api/tokens", { json: { name: "script", expiresInDays: 30, ...body }, cookie });
  async function token(u: U, scopes?: TokenScope[]) {
    const res = await create(u.cookie, { scopes });
    expect(res.status).toBe(201);
    const { token: t, secret } = await readJson(res);
    return { id: t.id as string, secret: secret as string };
  }
  /** A request as a script sends it: no cookie, no Origin. */
  const call = (secret: string, path: string, init: RequestInit & { json?: unknown } = {}) =>
    fetch(`${app.base}${path}`, {
      method: init.method ?? (init.json === undefined ? "GET" : "POST"),
      headers: {
        authorization: `Bearer ${secret}`,
        ...(init.json === undefined ? {} : { "content-type": "application/json" }),
        ...(init.headers as Record<string, string>),
      },
      body: init.json === undefined ? undefined : JSON.stringify(init.json),
    });
  const meStatus = async (secret: string) => (await call(secret, "/api/auth/me")).status;
  const list = async (cookie: string) =>
    (await readJson(await app.req("/api/tokens", { cookie }))).tokens;

  beforeAll(async () => {
    app = await startApp({}, {});
    admin = (await app.login(ADMIN.email, ADMIN.password)).cookie ?? "";
  });
  afterAll(() => app?.close());
  beforeEach(async () => {
    me = await user();
  });

  test("the token is returned once and only its hash is stored", async () => {
    const res = await create(me.cookie, { scopes: ["data:read", "data:read"] });
    expect(res.headers.get("cache-control")).toBe("no-store");
    const { token: t, secret } = await readJson(res);
    expect(secret).toMatch(/^quackui_pat_[\w-]{43}$/);
    expect(t).toMatchObject({ name: "script", scopes: ["data:read"], lastUsedAt: null });
    expect(new Date(t.expiresAt).getTime() - new Date(t.createdAt).getTime()).toBe(30 * 86_400_000);
    expect(await list(me.cookie)).toEqual([t]);
    const [stored] = await app.sql`SELECT t::text AS row FROM api_tokens t WHERE id = ${t.id}`;
    expect(stored.row).not.toContain(secret.slice("quackui_pat_".length, 24));
  });

  test("works without cookie or Origin, and records its use at most every 5 minutes", async () => {
    const t = await token(me);
    const res = await call(t.secret, "/api/auth/me");
    expect(res.status).toBe(200);
    expect((await readJson(res)).user.id).toBe(me.id);
    expect(res.headers.get("set-cookie")).toBeNull();
    const [{ lastUsedAt }] = await list(me.cookie);
    expect(lastUsedAt).not.toBeNull();
    await meStatus(t.secret);
    expect((await list(me.cookie))[0].lastUsedAt).toBe(lastUsedAt);
    await app.sql`UPDATE api_tokens SET last_used_at = now() - interval '6 minutes' WHERE id = ${t.id}`;
    await meStatus(t.secret);
    expect((await list(me.cookie))[0].lastUsedAt).not.toBe(lastUsedAt);
    expect((await call(t.secret, "/api/folders", { json: { name: "X" } })).status).not.toBe(401);
  });

  test("a bad token is refused even beside a live cookie, wherever sign-in is needed", async () => {
    for (const [path, method] of [
      ["/api/reports", "GET"],
      ["/api/tokens", "GET"],
      ["/api/auth/me", "GET"],
      ["/api/auth/logout", "POST"],
    ] as const) {
      for (const bad of ["quackui_pat_nope", "quackui_pat_nope junk", "quackui_pat_"]) {
        const headers = { authorization: `Bearer ${bad}` };
        const res = await app.req(path, { method, cookie: me.cookie, headers });
        expect([path, bad, res.status]).toEqual([path, bad, 401]);
      }
    }
    expect((await app.req("/api/auth/me", { cookie: me.cookie })).status).toBe(200);
  });

  test("a valid token beside another user's cookie acts as the token's owner", async () => {
    const t = await token(me);
    const res = await call(t.secret, "/api/auth/me", { headers: { cookie: admin } });
    expect((await readJson(res)).user.id).toBe(me.id);
  });

  test("a proxy's own Authorization header leaves cookie sign-in and the origin check alone", async () => {
    for (const authorization of ["Bearer eyJhbGciOiJub25lIn0.e30.", "Basic dTpw"]) {
      const headers = { authorization };
      expect((await app.req("/api/tokens", { cookie: me.cookie, headers })).status).toBe(200);
      const post = await fetch(`${app.base}/api/auth/logout`, {
        method: "POST",
        headers: { ...headers, cookie: me.cookie },
      });
      expect(post.status).toBe(403);
    }
  });

  test("public endpoints ignore tokens and keep the origin check", async () => {
    const t = await token(me);
    for (const secret of [t.secret, "quackui_pat_nope"]) {
      expect((await call(secret, "/api/health")).status).toBe(200);
      const login = { json: { email: me.email, password: "password-123" } };
      expect((await call(secret, "/api/auth/login", login)).status).toBe(403);
      const headers = { origin: app.base };
      expect((await call(secret, "/api/auth/login", { ...login, headers })).status).toBe(200);
    }
  });

  test("expiry, revocation and a disabled owner all answer the same 401", async () => {
    const expired = await token(me);
    const revoked = await token(me);
    const orphan = await token(await user());
    await app.sql`UPDATE api_tokens SET expires_at = now() WHERE id = ${expired.id}`;
    const del = await app.req(`/api/tokens/${revoked.id}`, { method: "DELETE", cookie: me.cookie });
    expect(del.status).toBe(204);
    await app.sql`UPDATE users SET disabled_at = now() WHERE id =
      (SELECT user_id FROM api_tokens WHERE id = ${orphan.id})`;
    const bodies = [];
    for (const secret of [expired.secret, revoked.secret, orphan.secret, "quackui_pat_nope"]) {
      const res = await call(secret, "/api/auth/me");
      expect(res.status).toBe(401);
      bodies.push(await res.text());
    }
    expect(new Set(bodies).size).toBe(1);
  });

  test("scopes narrow, write includes read, and reading yourself needs none", async () => {
    const read = await token(me, ["reports:read"]);
    expect((await call(read.secret, "/api/reports")).status).toBe(200);
    expect((await call(read.secret, "/api/folders", { json: { name: "F" } })).status).toBe(403);
    expect((await call(read.secret, "/api/models")).status).toBe(403);
    expect(await meStatus(read.secret)).toBe(200);

    const write = await token(me, ["runs:write"]);
    expect((await call(write.secret, "/api/runs")).status).toBe(200);
    expect((await call(write.secret, "/api/models")).status).toBe(403);

    const viewer = await token(await user("viewer"), ["admin:read"]);
    expect((await call(viewer.secret, "/api/users")).status).toBe(403);
  });

  test("row security decisions in a model save need the admin scope", async () => {
    const u = await user("admin");
    const save = async (scopes: TokenScope[], extra: object) => {
      const { secret } = await token(u, scopes);
      const definition = { tables: [], dimensions: [], measures: [], joins: [], hierarchies: [] };
      const sources = [{ alias: "a", sourceId: crypto.randomUUID() }];
      const json = { name: "M", sources, definition, expectedVersion: 1, ...extra };
      const path = `/api/models/${crypto.randomUUID()}`;
      return (await call(secret, path, { method: "PUT", json })).status;
    };
    const confirm = { confirmRowRules: ["d:x"] };
    expect(await save(["models:write"], {})).toBe(404);
    expect(await save(["models:write"], confirm)).toBe(403);
    expect(await save(["models:write", "admin:write"], confirm)).toBe(404);
  });

  test("the owner's role is read on every request", async () => {
    const u = await user("admin");
    const t = await token(u);
    expect((await call(t.secret, "/api/users")).status).toBe(200);
    await app.req(`/api/users/${u.id}`, {
      method: "PATCH",
      json: { role: "viewer" },
      cookie: admin,
    });
    expect((await call(t.secret, "/api/users")).status).toBe(403);
    expect((await call(t.secret, "/api/reports")).status).toBe(200);
  });

  test("an admin token can't touch credentials or accounts", async () => {
    const u = await user("admin");
    const t = await token(u);
    const attempts: [string, string, unknown][] = [
      ["POST", "/api/tokens", { name: "more", expiresInDays: 365 }],
      ["GET", "/api/tokens", undefined],
      ["DELETE", `/api/tokens/${t.id}`, undefined],
      ["GET", `/api/users/${me.id}/tokens`, undefined],
      [
        "POST",
        "/api/auth/password",
        { currentPassword: "password-123", newPassword: "other-pass" },
      ],
      ["POST", "/api/auth/logout", undefined],
      [
        "POST",
        "/api/users",
        { email: "n@x.io", displayName: "N", role: "admin", password: "password-123" },
      ],
      ["PATCH", `/api/users/${me.id}`, { role: "admin" }],
      ["POST", `/api/users/${me.id}/password`, { password: "taken-over" }],
    ];
    for (const [method, path, json] of attempts) {
      // With a good Origin too, so the refusal is about the token.
      const res = await call(t.secret, path, { method, json, headers: { origin: app.base } });
      expect([method, path, res.status]).toEqual([method, path, 403]);
    }
    expect(await list(u.cookie)).toHaveLength(1);
    expect((await app.login(me.email, "password-123")).res.status).toBe(200);
  });

  test("users manage their own tokens and admins anyone's", async () => {
    const other = await user();
    const t = await token(me);
    const revoke = (path: string, cookie: string) => app.req(path, { method: "DELETE", cookie });
    expect((await revoke(`/api/tokens/${t.id}`, other.cookie)).status).toBe(404);
    expect((await revoke("/api/tokens/not-a-uuid", me.cookie)).status).toBe(404);
    expect((await revoke(`/api/users/${me.id}/tokens/${t.id}`, other.cookie)).status).toBe(403);
    expect((await revoke(`/api/users/${other.id}/tokens/${t.id}`, admin)).status).toBe(404);
    expect((await app.req(`/api/users/${me.id}/tokens`, { cookie: me.cookie })).status).toBe(403);
    expect(await list(other.cookie)).toEqual([]);
    expect(await meStatus(t.secret)).toBe(200);
    const seen = await app.req(`/api/users/${me.id}/tokens`, { cookie: admin });
    expect((await readJson(seen)).tokens.map((x: { id: string }) => x.id)).toEqual([t.id]);
    const missing = `/api/users/${crypto.randomUUID()}/tokens`;
    expect((await app.req(missing, { cookie: admin })).status).toBe(404);
    expect((await revoke(`/api/users/${me.id}/tokens/${t.id}`, admin)).status).toBe(204);
    expect(await meStatus(t.secret)).toBe(401);
  });

  test("cookie requests to create a token still need the origin", async () => {
    const res = await fetch(`${app.base}/api/tokens`, {
      method: "POST",
      headers: { cookie: me.cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "x", expiresInDays: 1 }),
    });
    expect(res.status).toBe(403);
  });

  test("at most 50 unexpired tokens, also when created at once", async () => {
    await app.sql`
      INSERT INTO api_tokens (token_hash, user_id, auth_epoch, name, expires_at)
      SELECT ${me.id} || n, ${me.id}, 0, 'bulk', now() + (n || ' days')::interval
      FROM generate_series(-1, 48) n`;
    // 48 of those are live: -1 and 0 days are already over.
    const results = await Promise.all(Array.from({ length: 5 }, () => create(me.cookie)));
    expect(results.map((r) => r.status).sort()).toEqual([201, 201, 409, 409, 409]);
  });

  test("no token while the password must be changed", async () => {
    await app.sql`UPDATE users SET must_change_password = true WHERE id = ${me.id}`;
    const res = await create(me.cookie);
    expect(res.status).toBe(403);
    expect((await readJson(res)).error.code).toBe("password_change_required");
    expect(await app.sql`SELECT 1 FROM api_tokens WHERE user_id = ${me.id}`).toHaveLength(0);
  });

  test("disabling or resetting ends tokens for good", async () => {
    const disabled = await token(me);
    for (const json of [{ disabled: true }, { disabled: false }])
      await app.req(`/api/users/${me.id}`, { method: "PATCH", json, cookie: admin });
    expect(await meStatus(disabled.secret)).toBe(401);

    const u = await user();
    const reset = await token(u);
    await app.req(`/api/users/${u.id}/password`, {
      json: { password: "reset-password" },
      cookie: admin,
    });
    expect(await meStatus(reset.secret)).toBe(401);
    expect(await app.sql`SELECT 1 FROM api_tokens WHERE user_id IN (${me.id}, ${u.id})`).toEqual(
      [],
    );
  });

  test("an epoch bumped by a version without tokens ends them, and an own change doesn't revive them", async () => {
    const t = await token(me);
    await app.sql`UPDATE users SET auth_epoch = auth_epoch + 1 WHERE id = ${me.id}`;
    expect(await meStatus(t.secret)).toBe(401);
    const { cookie } = await app.login(me.email, "password-123");
    expect(await list(cookie ?? "")).toEqual([]);
    const changed = await app.req("/api/auth/password", {
      json: { currentPassword: "password-123", newPassword: "password-456" },
      cookie: cookie ?? "",
    });
    expect(changed.status).toBe(200);
    expect(await meStatus(t.secret)).toBe(401);
  });

  test("an own password change keeps tokens", async () => {
    const t = await token(me);
    const res = await app.req("/api/auth/password", {
      json: { currentPassword: "password-123", newPassword: "password-456" },
      cookie: me.cookie,
    });
    expect(res.status).toBe(200);
    expect(await meStatus(t.secret)).toBe(200);
  });

  for (const what of ["disable", "reset"] as const) {
    test(`creation waiting behind a ${what} fails`, async () => {
      let creating: Promise<Response> | undefined;
      await app.sql.begin(async (tx) => {
        await tx`SELECT 1 FROM users WHERE id = ${me.id} FOR UPDATE`;
        creating = create(me.cookie);
        await Bun.sleep(300);
        await tx`UPDATE users SET auth_epoch = auth_epoch + 1,
          disabled_at = ${what === "disable" ? new Date() : null} WHERE id = ${me.id}`;
        await tx`DELETE FROM sessions WHERE user_id = ${me.id}`;
        await tx`DELETE FROM api_tokens WHERE user_id = ${me.id}`;
      });
      expect((await creating)?.status).toBe(401);
      expect(await app.sql`SELECT 1 FROM api_tokens WHERE user_id = ${me.id}`).toHaveLength(0);
    });
  }

  test("the hourly auth job removes them", async () => {
    const jobs = await startApp({}, { jobs: true });
    try {
      const [u] = await jobs.sql`SELECT id, auth_epoch FROM users`;
      await jobs.sql`INSERT INTO api_tokens (token_hash, user_id, auth_epoch, name, expires_at)
        VALUES ('old', ${u.id}, ${u.auth_epoch}, 'old', now() - interval '31 days')`;
      await jobs.boss?.send(CLEANUP_QUEUE, {});
      for (let i = 0; i < 100 && (await jobs.sql`SELECT 1 FROM api_tokens`).length; i++)
        await Bun.sleep(100);
      expect(await jobs.sql`SELECT 1 FROM api_tokens`).toHaveLength(0);
    } finally {
      await jobs.close();
    }
  }, 20_000);

  test("cleanup drops long-expired and ended tokens only", async () => {
    const live = await token(me);
    const recent = await token(me);
    const old = await token(me);
    const ended = await token(me);
    await app.sql`UPDATE api_tokens SET expires_at = now() - interval '29 days' WHERE id = ${recent.id}`;
    await app.sql`UPDATE api_tokens SET expires_at = now() - interval '31 days' WHERE id = ${old.id}`;
    await app.sql`UPDATE api_tokens SET auth_epoch = auth_epoch - 1 WHERE id = ${ended.id}`;
    await cleanupTokens(app.sql);
    const left = await app.sql`SELECT id FROM api_tokens WHERE user_id = ${me.id}`;
    expect(left.map((r: { id: string }) => r.id).sort()).toEqual([live.id, recent.id].sort());
  });
});
