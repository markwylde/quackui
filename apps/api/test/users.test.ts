import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { ADMIN, hasDb, readJson, settlePasswords, startApp, type TestApp } from "./harness.ts";

describe.skipIf(!hasDb)("admin user management", () => {
  let app: TestApp;
  let admin: string;
  beforeAll(async () => {
    app = await startApp();
    admin = (await app.login(ADMIN.email, ADMIN.password)).cookie ?? "";
  });
  afterAll(() => app.close());

  const create = (email: string, role = "viewer", password = "password-123") =>
    app.req("/api/users", {
      json: { email, displayName: `User ${email}`, role, password },
      cookie: admin,
    });

  test("create, list and log in", async () => {
    const r = await create("New@X.io", "editor");
    expect(r.status).toBe(201);
    const { user } = await readJson(r);
    expect(user).toMatchObject({ email: "new@x.io", role: "editor", disabled: false });
    const list = await readJson(await app.req("/api/users", { cookie: admin }));
    expect(list.users.map((u: { email: string }) => u.email)).toContain("new@x.io");
    expect((await app.login("new@x.io", "password-123")).res.status).toBe(200);
  });

  test("duplicate email (case-insensitive) is 409", async () => {
    await create("dup@x.io");
    const r = await create("DUP@x.io");
    expect(r.status).toBe(409);
  });

  test("validation errors are 400", async () => {
    expect((await create("bad-email")).status).toBe(400);
    expect((await create("short@x.io", "viewer", "short")).status).toBe(400);
    expect((await create("role@x.io", "superuser")).status).toBe(400);
  });

  test("change role", async () => {
    const { user } = await readJson(await create("promote@x.io"));
    const r = await app.req(`/api/users/${user.id}`, {
      method: "PATCH",
      json: { role: "editor" },
      cookie: admin,
    });
    expect(r.status).toBe(200);
    expect((await readJson(r)).user.role).toBe("editor");
  });

  test("disable ends sessions; enable restores login", async () => {
    const { user } = await readJson(await create("off@x.io"));
    const s = await app.login("off@x.io", "password-123");
    const d = await app.req(`/api/users/${user.id}`, {
      method: "PATCH",
      json: { disabled: true },
      cookie: admin,
    });
    expect(d.status).toBe(200);
    expect((await readJson(d)).user.disabled).toBe(true);
    expect((await app.req("/api/auth/me", { cookie: s.cookie ?? "" })).status).toBe(401);
    expect((await app.login("off@x.io", "password-123")).res.status).toBe(401);
    await app.req(`/api/users/${user.id}`, {
      method: "PATCH",
      json: { disabled: false },
      cookie: admin,
    });
    expect((await app.login("off@x.io", "password-123")).res.status).toBe(200);
  });

  test("reset password ends sessions and changes the password", async () => {
    const { user } = await readJson(await create("reset@x.io"));
    const s = await app.login("reset@x.io", "password-123");
    const r = await app.req(`/api/users/${user.id}/password`, {
      json: { password: "fresh-password" },
      cookie: admin,
    });
    expect(r.status).toBe(200);
    expect((await app.req("/api/auth/me", { cookie: s.cookie ?? "" })).status).toBe(401);
    expect((await app.login("reset@x.io", "password-123")).res.status).toBe(401);
    expect((await app.login("reset@x.io", "fresh-password")).res.status).toBe(200);
  });

  test("unknown user ids are 404", async () => {
    const id = crypto.randomUUID();
    expect(
      (
        await app.req(`/api/users/${id}`, {
          method: "PATCH",
          json: { role: "viewer" },
          cookie: admin,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await app.req("/api/users/not-a-uuid", {
          method: "PATCH",
          json: { role: "viewer" },
          cookie: admin,
        })
      ).status,
    ).toBe(404);
  });
});

describe.skipIf(!hasDb)("last admin protection", () => {
  let app: TestApp;
  let admin: string;
  let adminId: string;
  beforeAll(async () => {
    app = await startApp();
    const { res, cookie } = await app.login(ADMIN.email, ADMIN.password);
    admin = cookie ?? "";
    adminId = (await readJson(res)).user.id;
  });
  afterAll(() => app.close());

  test("the only admin cannot demote or disable themselves", async () => {
    const demote = await app.req(`/api/users/${adminId}`, {
      method: "PATCH",
      json: { role: "editor" },
      cookie: admin,
    });
    expect(demote.status).toBe(409);
    const disable = await app.req(`/api/users/${adminId}`, {
      method: "PATCH",
      json: { disabled: true },
      cookie: admin,
    });
    expect(disable.status).toBe(409);
    const [u] = await app.sql`SELECT role, disabled_at FROM users WHERE id = ${adminId}`;
    expect(u).toEqual({ role: "admin", disabled_at: null });
  });

  test("two admins disabling each other concurrently: exactly one succeeds", async () => {
    const r = await app.req("/api/users", {
      json: {
        email: "second@x.io",
        displayName: "Second",
        role: "admin",
        password: "password-123",
      },
      cookie: admin,
    });
    const second = (await readJson(r)).user;
    await settlePasswords(app.sql);
    let secondCookie = (await app.login("second@x.io", "password-123")).cookie ?? "";
    for (let round = 0; round < 3; round++) {
      const [a, b] = await Promise.all([
        app.req(`/api/users/${second.id}`, {
          method: "PATCH",
          json: { disabled: true },
          cookie: admin,
        }),
        app.req(`/api/users/${adminId}`, {
          method: "PATCH",
          json: { disabled: true },
          cookie: secondCookie,
        }),
      ]);
      const statuses = [a.status, b.status].sort();
      // One wins (200). The loser is 409 (last admin) or 401 (its own session was just ended).
      expect(statuses.filter((s) => s === 200).length).toBe(1);
      const [{ n }] =
        await app.sql`SELECT count(*)::int AS n FROM users WHERE role = 'admin' AND disabled_at IS NULL`;
      expect(n).toBe(1);
      // Reset for the next round.
      await app.sql`UPDATE users SET disabled_at = NULL WHERE role = 'admin'`;
      admin = (await app.login(ADMIN.email, ADMIN.password)).cookie ?? "";
      secondCookie = (await app.login("second@x.io", "password-123")).cookie ?? "";
    }
  });
});
