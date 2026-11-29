import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { hashPassword } from "../src/auth/password.ts";
import { EMAIL_LIMIT, IP_LIMIT } from "../src/auth/ratelimit.ts";
import { loadSession } from "../src/auth/session.ts";
import { ADMIN, hasDb, readJson, startApp, type TestApp } from "./harness.ts";

describe.skipIf(!hasDb)("auth API", () => {
  let app: TestApp;
  beforeAll(async () => {
    app = await startApp();
  });
  afterAll(() => app.close());

  async function createUser(email: string, role = "viewer", password = "password-123") {
    const { cookie } = await app.login(ADMIN.email, ADMIN.password, "10.9.9.9");
    const r = await app.req("/api/users", {
      json: { email, displayName: email, role, password },
      cookie: cookie ?? "",
    });
    expect(r.status).toBe(201);
    return (await readJson(r)).user;
  }

  test("successful login sets a session cookie and /me works", async () => {
    const { res, cookie } = await app.login(ADMIN.email, ADMIN.password);
    expect(res.status).toBe(200);
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).not.toContain("Secure");
    const body = await readJson(res);
    expect(body.user).toMatchObject({
      email: ADMIN.email,
      role: "admin",
      mustChangePassword: true,
    });
    const me = await app.req("/api/auth/me", { cookie: cookie ?? "" });
    expect(me.status).toBe(200);
    expect((await readJson(me)).user.email).toBe(ADMIN.email);
  });

  test("email is case-insensitive", async () => {
    const { res } = await app.login("  ADMIN@QuackUI.local ", ADMIN.password);
    expect(res.status).toBe(200);
  });

  test("wrong password and unknown email give the same generic 401", async () => {
    const a = await app.login(ADMIN.email, "wrong-password", "10.1.1.1");
    const b = await app.login("nobody@x.io", "wrong-password", "10.1.1.1");
    expect(a.res.status).toBe(401);
    expect(b.res.status).toBe(401);
    expect((await readJson(a.res)).error.message).toBe("Invalid email or password");
    expect((await readJson(b.res)).error.message).toBe("Invalid email or password");
  });

  test("disabled users cannot log in", async () => {
    const u = await createUser("disabled@x.io");
    await app.sql`UPDATE users SET disabled_at = now() WHERE id = ${u.id}`;
    const { res } = await app.login("disabled@x.io", "password-123");
    expect(res.status).toBe(401);
    expect((await readJson(res)).error.message).toBe("Invalid email or password");
  });

  test("anonymous requests to protected endpoints get 401; /me too", async () => {
    expect((await app.req("/api/users")).status).toBe(401);
    expect((await app.req("/api/auth/me")).status).toBe(401);
  });

  test("health is public", async () => {
    expect((await app.req("/api/health")).status).toBe(200);
  });

  test("logout deletes the session", async () => {
    const { cookie } = await app.login(ADMIN.email, ADMIN.password);
    const out = await app.req("/api/auth/logout", { method: "POST", cookie: cookie ?? "" });
    expect(out.status).toBe(204);
    expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await app.req("/api/auth/me", { cookie: cookie ?? "" })).status).toBe(401);
  });

  test("sessions idle for more than 14 days expire", async () => {
    const { cookie } = await app.login(ADMIN.email, ADMIN.password);
    await app.sql`UPDATE sessions SET last_seen_at = now() - interval '15 days'`;
    expect((await app.req("/api/auth/me", { cookie: cookie ?? "" })).status).toBe(401);
  });

  test("last_seen_at is touched at most every 5 minutes", async () => {
    const { cookie } = await app.login(ADMIN.email, ADMIN.password);
    const token = (cookie ?? "").split("=").slice(1).join("=");
    const before = new Date();
    await loadSession(app.sql, token, new Date(before.getTime() + 60_000));
    const [a] = await app.sql`SELECT max(last_seen_at) AS t FROM sessions`;
    expect(new Date(a.t).getTime()).toBeLessThan(before.getTime() + 60_000);
    await loadSession(app.sql, token, new Date(before.getTime() + 6 * 60_000));
    const [b] = await app.sql`SELECT max(last_seen_at) AS t FROM sessions`;
    expect(new Date(b.t).getTime()).toBeGreaterThanOrEqual(before.getTime() + 6 * 60_000 - 1000);
  });

  test("stale-epoch sessions are rejected (login racing a reset)", async () => {
    const u = await createUser("race@x.io");
    // Simulate: login verified the password with epoch 0, then an admin reset committed.
    const { cookie } = await app.login("race@x.io", "password-123");
    await app.sql`UPDATE users SET auth_epoch = auth_epoch + 1 WHERE id = ${u.id}`;
    expect((await app.req("/api/auth/me", { cookie: cookie ?? "" })).status).toBe(401);
  });

  test("concurrent login and admin reset never leaves a usable old-password session", async () => {
    const u = await createUser("race2@x.io");
    const { cookie: adminCookie } = await app.login(ADMIN.email, ADMIN.password);
    const [login, reset] = await Promise.all([
      app.login("race2@x.io", "password-123"),
      app.req(`/api/users/${u.id}/password`, {
        json: { password: "brand-new-pass" },
        cookie: adminCookie ?? "",
      }),
    ]);
    expect(reset.status).toBe(200);
    if (login.res.status === 200) {
      expect((await app.req("/api/auth/me", { cookie: login.cookie ?? "" })).status).toBe(401);
    }
    expect((await app.login("race2@x.io", "brand-new-pass")).res.status).toBe(200);
  });

  test("a password change blocked behind an admin reset fails instead of overwriting it", async () => {
    const u = await createUser("chg@x.io", "editor", "first-password");
    const s = await app.login("chg@x.io", "first-password");
    const adminHash = await hashPassword("admin-set-pass");
    let change: Promise<Response> | undefined;
    await app.sql.begin(async (tx) => {
      // Hold the row lock (as an admin reset would) while the change request arrives.
      await tx`SELECT 1 FROM users WHERE id = ${u.id} FOR UPDATE`;
      change = app.req("/api/auth/password", {
        json: { currentPassword: "first-password", newPassword: "second-password" },
        cookie: s.cookie ?? "",
      });
      await Bun.sleep(300);
      await tx`UPDATE users SET password_hash = ${adminHash}, auth_epoch = auth_epoch + 1
               WHERE id = ${u.id}`;
    });
    expect((await (change as Promise<Response>)).status).toBe(401);
    expect((await app.login("chg@x.io", "admin-set-pass")).res.status).toBe(200);
    expect((await app.login("chg@x.io", "second-password")).res.status).toBe(401);
  });

  test("concurrent self-service changes: exactly one wins", async () => {
    await createUser("dual@x.io", "editor", "first-password");
    const s = await app.login("dual@x.io", "first-password");
    const change = (pw: string) =>
      app.req("/api/auth/password", {
        json: { currentPassword: "first-password", newPassword: pw },
        cookie: s.cookie ?? "",
      });
    const [a, b] = await Promise.all([change("password-aaa"), change("password-bbb")]);
    expect([a.status, b.status].sort()).toEqual([200, 400]);
    const winner = a.status === 200 ? "password-aaa" : "password-bbb";
    expect((await app.login("dual@x.io", winner)).res.status).toBe(200);
  });

  test("activity re-issues the cookie so the browser expiry slides too", async () => {
    const { cookie } = await app.login(ADMIN.email, ADMIN.password);
    const fresh = await app.req("/api/auth/me", { cookie: cookie ?? "" });
    expect(fresh.headers.get("set-cookie")).toBeNull();
    await app.sql`UPDATE sessions SET last_seen_at = now() - interval '6 minutes'`;
    const later = await app.req("/api/auth/me", { cookie: cookie ?? "" });
    expect(later.status).toBe(200);
    expect(later.headers.get("set-cookie")).toContain(`${cookie}; Path=/; HttpOnly`);
    expect(later.headers.get("set-cookie")).toContain(`Max-Age=${14 * 24 * 3600}`);
  });

  test("self-service password change", async () => {
    await createUser("self@x.io", "editor", "first-password");
    const a = await app.login("self@x.io", "first-password");
    const b = await app.login("self@x.io", "first-password");
    const wrong = await app.req("/api/auth/password", {
      json: { currentPassword: "nope-nope", newPassword: "second-password" },
      cookie: a.cookie ?? "",
    });
    expect(wrong.status).toBe(400);
    const short = await app.req("/api/auth/password", {
      json: { currentPassword: "first-password", newPassword: "short" },
      cookie: a.cookie ?? "",
    });
    expect(short.status).toBe(400);
    const ok = await app.req("/api/auth/password", {
      json: { currentPassword: "first-password", newPassword: "second-password" },
      cookie: a.cookie ?? "",
    });
    expect(ok.status).toBe(200);
    expect((await app.req("/api/auth/me", { cookie: a.cookie ?? "" })).status).toBe(200);
    expect((await app.req("/api/auth/me", { cookie: b.cookie ?? "" })).status).toBe(401);
    expect((await app.login("self@x.io", "first-password")).res.status).toBe(401);
    expect((await app.login("self@x.io", "second-password")).res.status).toBe(200);
  });

  test("changing the bootstrap password clears the banner flag", async () => {
    const other = await startApp();
    try {
      const { cookie } = await other.login(ADMIN.email, ADMIN.password);
      const r = await other.req("/api/auth/password", {
        json: { currentPassword: ADMIN.password, newPassword: "much-better-pass" },
        cookie: cookie ?? "",
      });
      expect((await readJson(r)).user.mustChangePassword).toBe(false);
    } finally {
      await other.close();
    }
  });
});

describe.skipIf(!hasDb)("CSRF and roles", () => {
  let app: TestApp;
  beforeAll(async () => {
    app = await startApp();
  });
  afterAll(() => app.close());

  test("mutating requests need a matching Origin", async () => {
    const { cookie } = await app.login(ADMIN.email, ADMIN.password);
    const body = { email: "c@x.io", displayName: "C", role: "viewer", password: "password-123" };
    const foreign = await app.req("/api/users", {
      json: body,
      cookie: cookie ?? "",
      headers: { origin: "https://evil.example" },
    });
    expect(foreign.status).toBe(403);
    const missing = await fetch(`${app.base}/api/users`, {
      method: "POST",
      headers: { cookie: cookie ?? "", "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(missing.status).toBe(403);
    const nul = await app.req("/api/users", {
      json: body,
      cookie: cookie ?? "",
      headers: { origin: "null" },
    });
    expect(nul.status).toBe(403);
    expect((await app.sql`SELECT count(*)::int AS n FROM users WHERE email = 'c@x.io'`)[0].n).toBe(
      0,
    );
  });

  test("forwarded proto/host define the public origin", async () => {
    const r = await fetch(`${app.base}/api/auth/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://bi.example.com",
        "x-forwarded-proto": "https",
        "x-forwarded-host": "bi.example.com",
      },
      body: JSON.stringify(ADMIN),
    });
    expect(r.status).toBe(200);
    expect(r.headers.get("set-cookie")).toContain("Secure");
  });

  test("scheme mismatch against QUACKUI_PUBLIC_URL is rejected", async () => {
    const pinned = await startApp({ QUACKUI_PUBLIC_URL: "https://bi.example.com" });
    try {
      const r = await pinned.req("/api/auth/login", {
        json: ADMIN,
        headers: { origin: "http://bi.example.com" },
      });
      expect(r.status).toBe(403);
      const ok = await pinned.req("/api/auth/login", {
        json: ADMIN,
        headers: { origin: "https://bi.example.com" },
      });
      expect(ok.status).toBe(200);
      expect(ok.headers.get("set-cookie")).toContain("Secure");
    } finally {
      await pinned.close();
    }
  });

  test("viewers and editors cannot use admin endpoints", async () => {
    const { cookie } = await app.login(ADMIN.email, ADMIN.password);
    for (const role of ["viewer", "editor"]) {
      const email = `${role}@roles.io`;
      await app.req("/api/users", {
        json: { email, displayName: role, role, password: "password-123" },
        cookie: cookie ?? "",
      });
      const u = await app.login(email, "password-123");
      expect((await app.req("/api/users", { cookie: u.cookie ?? "" })).status).toBe(403);
    }
  });
});

describe.skipIf(!hasDb)("login rate limiting", () => {
  let app: TestApp;
  beforeAll(async () => {
    app = await startApp();
  });
  afterAll(() => app.close());

  const attempts = async (key: string): Promise<number> =>
    (await app.sql`SELECT count(*)::int AS n FROM login_attempts WHERE key = ${key}`)[0].n;
  /** Move a key's recorded attempts (its oldest `limit` ones) out of the window. */
  const expire = (key: string, limit = 1000) => app.sql`
    UPDATE login_attempts SET attempted_at = attempted_at - interval '16 minutes'
    WHERE id IN (SELECT id FROM login_attempts WHERE key = ${key} ORDER BY id LIMIT ${limit})`;

  test("retrying while limited does not extend the limit", async () => {
    const key = `email:${ADMIN.email}`;
    for (let i = 0; i < EMAIL_LIMIT; i++) {
      expect((await app.login(ADMIN.email, "bad-password", "10.7.0.1")).res.status).toBe(401);
    }
    for (let i = 0; i < 5; i++) {
      expect((await app.login(ADMIN.email, ADMIN.password, "10.7.0.2")).res.status).toBe(429);
    }
    expect(await attempts(key)).toBe(EMAIL_LIMIT);
    // Refused for the email, so not counted against the IP either.
    expect(await attempts("ip:10.7.0.2")).toBe(0);

    // The oldest failure expires: one more attempt is checked, then the email is limited again.
    await expire(key, 1);
    expect((await app.login(ADMIN.email, "bad-password", "10.7.0.1")).res.status).toBe(401);
    expect((await app.login(ADMIN.email, "bad-password", "10.7.0.1")).res.status).toBe(429);

    await expire(key);
    expect((await app.login(ADMIN.email, ADMIN.password, "10.7.0.2")).res.status).toBe(200);
  });

  test("an attempt refused for its IP does not count against the email", async () => {
    await app.sql`INSERT INTO login_attempts (key)
                  SELECT 'ip:10.8.0.1' FROM generate_series(1, ${IP_LIMIT}::int)`;
    expect((await app.login("bystander@x.io", "bad-password", "10.8.0.1")).res.status).toBe(429);
    expect(await attempts("email:bystander@x.io")).toBe(0);
    expect(await attempts("ip:10.8.0.1")).toBe(IP_LIMIT);
  });

  test(`${EMAIL_LIMIT} failures for one email lock that email`, async () => {
    for (let i = 0; i < EMAIL_LIMIT; i++) {
      expect((await app.login("victim@x.io", "bad-password", `10.2.0.${i}`)).res.status).toBe(401);
    }
    expect((await app.login("victim@x.io", "bad-password", "10.2.1.1")).res.status).toBe(429);
    // Other emails from the same IPs are unaffected.
    expect((await app.login(ADMIN.email, ADMIN.password, "10.2.0.1")).res.status).toBe(200);
  });

  test("email normalisation shares the limit", async () => {
    expect((await app.login("  VICTIM@x.io ", "bad-password", "10.3.0.1")).res.status).toBe(429);
  });

  test(`${IP_LIMIT} failures from one IP lock that IP across emails`, async () => {
    for (let i = 0; i < IP_LIMIT; i++) {
      await app.login(`spray${i}@x.io`, "bad-password", "10.4.4.4");
    }
    expect((await app.login(ADMIN.email, ADMIN.password, "10.4.4.4")).res.status).toBe(429);
    expect((await app.login(ADMIN.email, ADMIN.password, "10.4.4.5")).res.status).toBe(200);
  }, 30_000);

  test("concurrent failures are all counted", async () => {
    const burst = await Promise.all(
      Array.from({ length: 25 }, () => app.login("burst@x.io", "bad-password", "10.5.5.5")),
    );
    const count = (status: number) => burst.filter((x) => x.res.status === status).length;
    expect([count(401), count(429)]).toEqual([EMAIL_LIMIT, 25 - EMAIL_LIMIT]);
    expect(await attempts("ip:10.5.5.5")).toBe(EMAIL_LIMIT);
    const [r] =
      await app.sql`SELECT count(*)::int AS n FROM login_attempts WHERE key = 'email:burst@x.io'`;
    expect(r.n).toBe(EMAIL_LIMIT);
    const statuses = (
      await Promise.all(
        Array.from({ length: 3 }, () => app.login("burst@x.io", "bad-password", "10.5.5.6")),
      )
    ).map((x) => x.res.status);
    expect(statuses).toEqual([429, 429, 429]);
  });

  test("successful logins do not count as failures", async () => {
    for (let i = 0; i < EMAIL_LIMIT + 2; i++) {
      expect((await app.login(ADMIN.email, ADMIN.password, "10.6.6.6")).res.status).toBe(200);
    }
  });
});
