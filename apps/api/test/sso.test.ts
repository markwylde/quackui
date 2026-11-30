import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { SSO_ERROR_MESSAGES } from "@quackui/shared";
import { cleanupSessions, hashToken } from "../src/auth/session.ts";
import { reconcileManagedMemberships, warnIfNoPasswordAdmin } from "../src/auth/sso.ts";
import { FLOW_TTL_MINUTES, START_LIMIT } from "../src/auth/sso-routes.ts";
import { loadMigrations, migrate } from "../src/migrate.ts";
import { type FakeIdentity, type FakeProvider, fakeProvider } from "./fake-oidc.ts";
import { ADMIN, freshDatabase, hasDb, readJson, settlePasswords, startApp } from "./harness.ts";

type App = Awaited<ReturnType<typeof startApp>>;

const cookieValue = (res: Response, name: string) => {
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(";");
    const [k, ...v] = (pair ?? "").split("=");
    if (k === name) return v.join("=");
  }
  return null;
};

/** Run the browser's side of a sign-in: start, the provider's authorization, the callback. */
async function sso(
  app: App,
  fake: FakeProvider,
  identity: FakeIdentity,
  opts: { next?: string; cookie?: string; ip?: string; start?: Response } = {},
) {
  const start =
    opts.start ??
    (await app.req(
      `/api/auth/oidc/start${opts.next ? `?next=${encodeURIComponent(opts.next)}` : ""}`,
      {
        redirect: "manual",
        cookie: opts.cookie,
        headers: opts.ip ? { "x-forwarded-for": opts.ip } : {},
      },
    ));
  expect(start.status).toBe(302);
  const state = cookieValue(start, "quackui_oidc");
  const callbackPath = fake.authorize(start.headers.get("location") ?? "", identity);
  const cookies = [state ? `quackui_oidc=${state}` : "", opts.cookie ?? ""].filter(Boolean);
  const res = await app.req(callbackPath, {
    redirect: "manual",
    cookie: cookies.join("; "),
  });
  const session = cookieValue(res, "quackui_session");
  return {
    res,
    callbackPath,
    state,
    location: res.headers.get("location") ?? "",
    cookie: session ? `quackui_session=${session}` : null,
  };
}

const person = (sub: string, email: string, extra: Record<string, unknown> = {}): FakeIdentity => ({
  sub,
  id: { email, email_verified: true, name: `Person ${sub}`, groups: [], ...extra },
});

const me = async (app: App, cookie: string | null) =>
  app.req("/api/auth/me", { cookie: cookie ?? undefined });

async function adminCookie(app: App) {
  const { cookie } = await app.login(ADMIN.email, ADMIN.password);
  if (!cookie) throw new Error("admin login failed");
  return cookie;
}

async function createUser(app: App, email: string, role: "viewer" | "editor" | "admin") {
  const cookie = await adminCookie(app);
  const res = await app.req("/api/users", {
    cookie,
    json: { email, displayName: email, role, password: "password-123" },
  });
  expect(res.status).toBe(201);
  await settlePasswords(app.sql);
  return (await readJson(res)).user.id as string;
}

describe.skipIf(!hasDb)("single sign-on", () => {
  let fake: FakeProvider;
  let app: App;

  beforeAll(async () => {
    fake = await fakeProvider();
    app = await startApp(fake.env, { oidcFetch: fake.fetch });
  });
  afterAll(() => app.close());
  afterEach(async () => {
    fake.state.down = false;
    fake.state.tamper = null;
    fake.state.metadata = {};
    fake.state.basicOnly = false;
    fake.state.userInfoForbidden = false;
    // Keep the start limit out of the way of other tests.
    await app.sql`DELETE FROM login_attempts`;
  });

  test("options name the offered methods and the button label", async () => {
    const res = await app.req("/api/auth/options");
    expect(await readJson(res)).toEqual({
      password: "all",
      sso: { label: "Sign in with SSO" },
      passwordReset: false,
    });
  });

  test("first sign-in creates a viewer and returns to the deep link; the next reuses it", async () => {
    const id = person("first-1", "First.User@Example.com", { name: "First User" });
    const one = await sso(app, fake, id, { next: "/reports/abc?tab=2" });
    expect(one.res.status).toBe(302);
    expect(one.location).toBe(`${app.base}/reports/abc?tab=2`);
    const user = (await readJson(await me(app, one.cookie))).user;
    expect(user).toMatchObject({
      email: "first.user@example.com",
      displayName: "First User",
      role: "viewer",
      hasPassword: false,
      ssoLinked: true,
    });
    const two = await sso(app, fake, id);
    expect(two.location).toBe(`${app.base}/home`);
    expect((await readJson(await me(app, two.cookie))).user.id).toBe(user.id);
    const [{ n }] =
      await app.sql`SELECT count(*)::int AS n FROM users WHERE email = 'first.user@example.com'`;
    expect(n).toBe(1);
    const [session] = await app.sql`SELECT auth_method, oidc_issuer FROM sessions
                                     WHERE id = ${hashToken((two.cookie ?? "").split("=")[1] ?? "")}`;
    expect(session).toEqual({ auth_method: "sso", oidc_issuer: fake.issuer });
  });

  test("the name falls back to the email", async () => {
    const r = await sso(app, fake, {
      sub: "noname",
      id: { email: "nn@example.com", email_verified: true, groups: [] },
    });
    expect((await readJson(await me(app, r.cookie))).user.displayName).toBe("nn@example.com");
  });

  test("an external return address lands on File › Home", async () => {
    for (const next of ["https://evil.test/x", "//evil.test/x", "/\\evil.test", "/login?next=/x"]) {
      const r = await sso(app, fake, person("ext", "ext@example.com"), { next });
      expect(r.location).toBe(`${app.base}/home`);
    }
  });

  test("forged, replayed, expired and other-browser callbacks create no session", async () => {
    const id = person("forge", "forge@example.com");
    const ok = await sso(app, fake, id);
    expect(ok.cookie).not.toBeNull();
    // Replay of the same callback with its state cookie.
    const replay = await app.req(ok.callbackPath, {
      redirect: "manual",
      cookie: `quackui_oidc=${ok.state}`,
    });
    expect(replay.headers.get("location")).toBe(`${app.base}/login?error=failed`);
    expect(cookieValue(replay, "quackui_session")).toBeNull();

    // Another browser: right state in the URL, no (or another) state cookie.
    const start = await app.req("/api/auth/oidc/start", { redirect: "manual" });
    const path = fake.authorize(start.headers.get("location") ?? "", id);
    for (const cookie of [undefined, "quackui_oidc=someone-elses-state"]) {
      const r = await app.req(path, { redirect: "manual", cookie });
      expect(r.headers.get("location")).toBe(`${app.base}/login?error=failed`);
      expect(cookieValue(r, "quackui_session")).toBeNull();
    }

    // Unknown state with matching cookie.
    const unknown = await app.req("/api/auth/oidc/callback?code=x&state=nope", {
      redirect: "manual",
      cookie: "quackui_oidc=nope",
    });
    expect(unknown.headers.get("location")).toBe(`${app.base}/login?error=failed`);

    // Expired.
    const late = await app.req("/api/auth/oidc/start", { redirect: "manual" });
    await app.sql`UPDATE oidc_flows SET expires_at = now() - interval '1 second'`;
    const expired = await sso(app, fake, id, { start: late });
    expect(expired.location).toBe(`${app.base}/login?error=failed`);
    expect(expired.cookie).toBeNull();
  });

  test("invalid ID tokens are rejected", async () => {
    for (const tamper of ["signature", "audience", "expired", "nonce", "issuer"] as const) {
      fake.state.tamper = tamper;
      const r = await sso(app, fake, person(`tamper-${tamper}`, `t-${tamper}@example.com`));
      expect({ tamper, location: r.location }).toEqual({
        tamper,
        location: `${app.base}/login?error=failed`,
      });
      expect(r.cookie).toBeNull();
    }
    const [{ n }] = await app.sql`SELECT count(*)::int AS n FROM users WHERE email LIKE 't-%'`;
    expect(n).toBe(0);
  });

  test("a provider that goes down after discovery is reported unavailable", async () => {
    const flaky = await fakeProvider({ issuer: "https://flaky.test" });
    const other = await startApp(flaky.env, { oidcFetch: flaky.fetch });
    try {
      const ok = await other.req("/api/auth/oidc/start", { redirect: "manual" });
      expect(ok.headers.get("location")).toStartWith("https://flaky.test/authorize?");
      flaky.state.down = true;
      const res = await other.req("/api/auth/oidc/start", { redirect: "manual" });
      expect(res.headers.get("location")).toBe(`${other.base}/login?error=unavailable`);
    } finally {
      await other.close();
    }
  });

  test("an expired link flow reports on Account for a signed-in browser", async () => {
    const cookie = await adminCookie(app);
    const r = await app.req("/api/auth/oidc/callback?code=x&state=gone", {
      redirect: "manual",
      cookie: `quackui_oidc=gone; ${cookie}`,
    });
    expect(r.headers.get("location")).toBe(`${app.base}/account?sso=failed`);
  });

  test("a provider that is down sends users back to the login page; passwords still work", async () => {
    const down = await fakeProvider({ issuer: "https://down.test" });
    down.state.down = true;
    const other = await startApp(down.env, { oidcFetch: down.fetch });
    try {
      const res = await other.req("/api/auth/oidc/start", { redirect: "manual" });
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe(`${other.base}/login?error=unavailable`);
      expect((await other.login(ADMIN.email, ADMIN.password)).res.status).toBe(200);
      // Discovery is retried once the provider is back.
      down.state.down = false;
      const again = await other.req("/api/auth/oidc/start", { redirect: "manual" });
      expect(again.headers.get("location")).toStartWith("https://down.test/authorize?");
    } finally {
      await other.close();
    }
  });

  test("a discovered plain-HTTP endpoint is refused and never contacted", async () => {
    const bad = await fakeProvider({ issuer: "https://insecure.test" });
    bad.state.metadata = { token_endpoint: "http://insecure.test/token" };
    const other = await startApp(bad.env, { oidcFetch: bad.fetch });
    try {
      const res = await other.req("/api/auth/oidc/start", { redirect: "manual" });
      expect(res.headers.get("location")).toBe(`${other.base}/login?error=unavailable`);
      expect(bad.state.requests.filter((r) => r.includes("/token"))).toEqual([]);
      const [{ n }] = await other.sql`SELECT count(*)::int AS n FROM oidc_flows`;
      expect(n).toBe(0);
    } finally {
      await other.close();
    }
  });

  test("a successful sign-in replaces the browser's previous session", async () => {
    const admin = await adminCookie(app);
    const r = await sso(app, fake, person("shared", "shared@example.com"), { cookie: admin });
    expect(r.cookie).not.toBeNull();
    expect((await me(app, admin)).status).toBe(401);
    expect((await me(app, r.cookie)).status).toBe(200);
  });

  test("the 31st start from one IP within 15 minutes is 429 and stores nothing", async () => {
    await app.sql`DELETE FROM oidc_flows`;
    const ip = "203.0.113.31";
    for (let i = 0; i < START_LIMIT; i++) {
      const r = await app.req("/api/auth/oidc/start", {
        redirect: "manual",
        headers: { "x-forwarded-for": ip },
      });
      expect(r.status).toBe(302);
    }
    const over = await app.req("/api/auth/oidc/start", {
      redirect: "manual",
      headers: { "x-forwarded-for": ip },
    });
    expect(over.status).toBe(429);
    const [{ n }] = await app.sql`SELECT count(*)::int AS n FROM oidc_flows`;
    expect(n).toBe(START_LIMIT);
    // The refused start is not counted, so one is accepted once the others leave the window.
    const key = `oidc-start:${ip}`;
    const [{ kept }] =
      await app.sql`SELECT count(*)::int AS kept FROM login_attempts WHERE key = ${key}`;
    expect(kept).toBe(START_LIMIT);
    await app.sql`UPDATE login_attempts SET attempted_at = now() - interval '16 minutes'
                  WHERE key = ${key}`;
    const later = await app.req("/api/auth/oidc/start", {
      redirect: "manual",
      headers: { "x-forwarded-for": ip },
    });
    expect(later.status).toBe(302);
    // Another IP is unaffected.
    const other = await app.req("/api/auth/oidc/start", {
      redirect: "manual",
      headers: { "x-forwarded-for": "203.0.113.32" },
    });
    expect(other.status).toBe(302);
  });

  test("session cleanup purges expired pending sign-ins", async () => {
    await app.req("/api/auth/oidc/start", { redirect: "manual" });
    await app.sql`UPDATE oidc_flows SET expires_at = now() - interval '1 minute'`;
    await app.req("/api/auth/oidc/start", { redirect: "manual" });
    await cleanupSessions(app.sql);
    const rows = await app.sql`SELECT expires_at FROM oidc_flows`;
    expect(rows.length).toBe(1);
    expect(new Date(rows[0].expires_at).getTime()).toBeGreaterThan(Date.now());
    expect(FLOW_TTL_MINUTES).toBe(10);
  });

  test("a provider that only accepts client_secret_basic works", async () => {
    const basic = await fakeProvider({ issuer: "https://basic.test" });
    basic.state.basicOnly = true;
    basic.state.metadata = { token_endpoint_auth_methods_supported: ["client_secret_basic"] };
    const other = await startApp(basic.env, { oidcFetch: basic.fetch });
    try {
      const r = await sso(other, basic, person("basic", "basic@example.com"));
      expect(r.cookie).not.toBeNull();
    } finally {
      await other.close();
    }
  });

  test("an unreadable UserInfo counts its claims as missing", async () => {
    fake.state.userInfoForbidden = true;
    // Linked user whose ID token lacks a name: sign-in still works.
    const first = await sso(app, fake, person("uinf", "uinf@example.com"));
    expect(first.cookie).not.toBeNull();
    const again = await sso(app, fake, {
      sub: "uinf",
      id: { email: "uinf@example.com", email_verified: true },
    });
    expect(again.cookie).not.toBeNull();
  });

  test("on HTTPS the state cookie is a __Host- cookie", async () => {
    const https = await fakeProvider({ issuer: "https://hostcookie.test" });
    const other = await startApp(
      { ...https.env, QUACKUI_PUBLIC_URL: "https://bi.example.com" },
      { oidcFetch: https.fetch },
    );
    try {
      const res = await other.req("/api/auth/oidc/start", { redirect: "manual" });
      const set = res.headers.getSetCookie().find((c) => c.startsWith("__Host-quackui_oidc="));
      expect(set).toContain("Path=/;");
      expect(set).toContain("Secure");
      expect(res.headers.getSetCookie().some((c) => c.startsWith("quackui_oidc="))).toBe(false);
    } finally {
      await other.close();
    }
  });

  describe("identity requirements", () => {
    test("a new identity without a verified email gets no account", async () => {
      for (const id of [
        { sub: "unv-1", id: { email: "unv1@example.com", email_verified: false, groups: [] } },
        { sub: "unv-2", id: { groups: [] }, userInfo: { email: "unv2@example.com" } },
      ]) {
        const r = await sso(app, fake, id);
        expect(r.location).toBe(`${app.base}/login?error=unverified`);
      }
      const [{ n }] = await app.sql`SELECT count(*)::int AS n FROM users WHERE email LIKE 'unv%'`;
      expect(n).toBe(0);
    });

    test("email and its verified mark are one pair from one source", async () => {
      // ID token email without a verified mark; UserInfo a different, verified email.
      const r = await sso(app, fake, {
        sub: "split",
        id: { email: "token@example.com", groups: [] },
        userInfo: { email: "userinfo@example.com", email_verified: true },
      });
      const user = (await readJson(await me(app, r.cookie))).user;
      expect(user.email).toBe("userinfo@example.com");
      const [{ n }] =
        await app.sql`SELECT count(*)::int AS n FROM users WHERE email = 'token@example.com'`;
      expect(n).toBe(0);
    });

    test("UserInfo for another subject is rejected", async () => {
      const r = await sso(app, fake, {
        sub: "mismatch",
        id: { groups: [] },
        userInfo: { sub: "somebody-else", email: "mm@example.com", email_verified: true },
      });
      expect(r.location).toBe(`${app.base}/login?error=failed`);
    });

    test("allowed domains match exactly, ignoring case", async () => {
      const domains = await fakeProvider({ issuer: "https://domains.test" });
      const other = await startApp(
        { ...domains.env, QUACKUI_OIDC_ALLOWED_DOMAINS: "Example.com" },
        { oidcFetch: domains.fetch },
      );
      try {
        const sub = await sso(other, domains, person("d1", "a@sub.example.com"));
        expect(sub.location).toBe(`${other.base}/login?error=domain`);
        const ok = await sso(other, domains, person("d2", "b@EXAMPLE.com"));
        expect(ok.cookie).not.toBeNull();
        // Linked identities still need a verified, allowed email.
        const later = await sso(other, domains, {
          sub: "d2",
          id: { email: "b@example.com", email_verified: false, groups: [] },
        });
        expect(later.location).toBe(`${other.base}/login?error=domain`);
      } finally {
        await other.close();
      }
    });

    test("disabled, unlinked admin and other-subject refusals look the same", async () => {
      // Unlinked admin, including the bootstrap admin.
      const admin = await sso(app, fake, person("adm", ADMIN.email));
      await createUser(app, "admin2@example.com", "admin");
      const admin2 = await sso(app, fake, person("adm2", "admin2@example.com"));
      // Disabled.
      const disabledId = await createUser(app, "disabled@example.com", "editor");
      const cookie = await adminCookie(app);
      await app.req(`/api/users/${disabledId}`, {
        method: "PATCH",
        cookie,
        json: { disabled: true },
      });
      const disabled = await sso(app, fake, person("dis", "disabled@example.com"));
      // Linked to another subject.
      await sso(app, fake, person("owner", "owned@example.com"));
      const reassigned = await sso(app, fake, person("intruder", "owned@example.com"));

      for (const r of [admin, admin2, disabled, reassigned]) {
        expect(r.location).toBe(`${app.base}/login?error=refused`);
        expect(r.cookie).toBeNull();
      }
      expect(SSO_ERROR_MESSAGES.refused).toContain("link single sign-on from Account");
      const [{ n }] = await app.sql`
        SELECT count(*)::int AS n FROM user_identities WHERE subject IN ('adm', 'adm2', 'dis', 'intruder')`;
      expect(n).toBe(0);
      const owner = await app.sql`
        SELECT i.subject FROM user_identities i JOIN users u ON u.id = i.user_id
        WHERE u.email = 'owned@example.com'`;
      expect(owner.map((o: { subject: string }) => o.subject)).toEqual(["owner"]);
    });

    test("a disabled linked user gets no session", async () => {
      const r = await sso(app, fake, person("dl", "dl@example.com"));
      const id = (await readJson(await me(app, r.cookie))).user.id;
      const cookie = await adminCookie(app);
      await app.req(`/api/users/${id}`, { method: "PATCH", cookie, json: { disabled: true } });
      const again = await sso(app, fake, person("dl", "dl@example.com"));
      expect(again.location).toBe(`${app.base}/login?error=refused`);
      expect(again.cookie).toBeNull();
    });
  });

  describe("linking and provisioning", () => {
    test("an existing editor links by verified email and keeps role and content", async () => {
      const id = await createUser(app, "Ed.Itor@example.com", "editor");
      const r = await sso(app, fake, person("editor-sub", "ed.itor@EXAMPLE.com"));
      const user = (await readJson(await me(app, r.cookie))).user;
      expect(user).toMatchObject({ id, role: "editor", hasPassword: true, ssoLinked: true });
    });

    test("a linked identity signs in after the email changes; the last verified email is kept apart", async () => {
      const r = await sso(app, fake, person("mover", "mover@example.com"));
      const id = (await readJson(await me(app, r.cookie))).user.id;
      const moved = await sso(app, fake, person("mover", "moved@example.com"));
      expect((await readJson(await me(app, moved.cookie))).user).toMatchObject({
        id,
        email: "mover@example.com",
      });
      const [row] = await app.sql`SELECT verified_email::text AS e, verified_at FROM user_identities
                                  WHERE subject = 'mover'`;
      expect(row.e).toBe("moved@example.com");
      expect(row.verified_at).not.toBeNull();
      // No verified email: cleared.
      await sso(app, fake, {
        sub: "mover",
        id: { email: "moved@example.com", email_verified: false, groups: [] },
      });
      const [cleared] = await app.sql`SELECT verified_email, verified_at FROM user_identities
                                      WHERE subject = 'mover'`;
      expect(cleared).toEqual({ verified_email: null, verified_at: null });
    });

    test("concurrent first sign-ins make one account", async () => {
      const id = person("race", "race@example.com");
      const starts = await Promise.all(
        [1, 2, 3].map(() => app.req("/api/auth/oidc/start", { redirect: "manual" })),
      );
      const results = await Promise.all(starts.map((start) => sso(app, fake, id, { start })));
      for (const r of results) expect(r.cookie).not.toBeNull();
      const [{ n }] =
        await app.sql`SELECT count(*)::int AS n FROM users WHERE email = 'race@example.com'`;
      expect(n).toBe(1);
    });
  });

  describe("linking from Account", () => {
    async function link(cookie: string, password: string, headers: Record<string, string> = {}) {
      return app.req("/api/auth/oidc/link", {
        cookie,
        json: { currentPassword: password },
        headers,
      });
    }
    async function completeLink(
      cookie: string,
      url: string,
      identity: FakeIdentity,
      sessionCookie = cookie,
    ) {
      // The state cookie was set on the link response.
      const path = fake.authorize(url, identity);
      return { path, sessionCookie };
    }

    test("an admin links after re-entering their password and later signs in with SSO", async () => {
      const cookie = await adminCookie(app);
      expect((await link(cookie, "wrong-password")).status).toBe(400);
      // CSRF: a cross-origin link request is refused.
      expect((await link(cookie, ADMIN.password, { origin: "https://evil.test" })).status).toBe(
        403,
      );
      const res = await link(cookie, ADMIN.password);
      expect(res.status).toBe(200);
      const state = cookieValue(res, "quackui_oidc");
      const { url } = await readJson(res);
      const { path } = await completeLink(
        cookie,
        url,
        person("admin-sub", "someone-else@corp.test"),
      );
      const cb = await app.req(path, {
        redirect: "manual",
        cookie: `quackui_oidc=${state}; ${cookie}`,
      });
      expect(cb.headers.get("location")).toBe(`${app.base}/account?sso=linked`);
      const linkedCookie = `quackui_session=${cookieValue(cb, "quackui_session")}`;
      expect((await readJson(await me(app, linkedCookie))).user).toMatchObject({
        email: ADMIN.email,
        role: "admin",
        ssoLinked: true,
      });
      // The link session was replaced.
      expect((await me(app, cookie)).status).toBe(401);
      const later = await sso(app, fake, person("admin-sub", "someone-else@corp.test"));
      expect((await readJson(await me(app, later.cookie))).user.email).toBe(ADMIN.email);
    });

    test("wrong link passwords count towards the start limit", async () => {
      await createUser(app, "limit-link@example.com", "viewer");
      const { cookie } = await app.login("limit-link@example.com", "password-123");
      const headers = { "x-forwarded-for": "203.0.113.77" };
      for (let i = 0; i < START_LIMIT; i++) {
        expect((await link(cookie ?? "", "wrong-password", headers)).status).toBe(400);
      }
      expect((await link(cookie ?? "", "wrong-password", headers)).status).toBe(429);
      // Starts share the limit, and refused links and starts are not counted.
      const start = () => app.req("/api/auth/oidc/start", { redirect: "manual", headers });
      expect((await start()).status).toBe(429);
      const key = "oidc-start:203.0.113.77";
      const [{ kept }] =
        await app.sql`SELECT count(*)::int AS kept FROM login_attempts WHERE key = ${key}`;
      expect(kept).toBe(START_LIMIT);
      await app.sql`UPDATE login_attempts SET attempted_at = now() - interval '16 minutes'
                    WHERE key = ${key}`;
      expect((await link(cookie ?? "", "wrong-password", headers)).status).toBe(400);
      expect((await start()).status).toBe(302);
    });

    test("a link whose session ended before the callback links nothing", async () => {
      const id = await createUser(app, "ended-link@example.com", "viewer");
      const { cookie } = await app.login("ended-link@example.com", "password-123");
      const res = await link(cookie ?? "", "password-123");
      const state = cookieValue(res, "quackui_oidc");
      const path = fake.authorize((await readJson(res)).url, person("ended-sub", "e@corp.test"));
      const admin = await adminCookie(app);
      await app.req(`/api/users/${id}/password`, {
        cookie: admin,
        json: { password: "reset-password" },
      });
      const cb = await app.req(path, {
        redirect: "manual",
        cookie: `quackui_oidc=${state}; ${cookie}`,
      });
      expect(cookieValue(cb, "quackui_session")).toBeNull();
      const [{ n }] =
        await app.sql`SELECT count(*)::int AS n FROM user_identities WHERE subject = 'ended-sub'`;
      expect(n).toBe(0);
    });

    test("a link completed by a session that must change its password links nothing", async () => {
      const id = await createUser(app, "pending-link@example.com", "viewer");
      const { cookie } = await app.login("pending-link@example.com", "password-123");
      const res = await link(cookie ?? "", "password-123");
      const state = cookieValue(res, "quackui_oidc");
      const path = fake.authorize((await readJson(res)).url, person("pending-sub", "p@corp.test"));
      await app.sql`UPDATE users SET must_change_password = true WHERE id = ${id}`;
      expect((await link(cookie ?? "", "password-123")).status).toBe(403);
      const cb = await app.req(path, {
        redirect: "manual",
        cookie: `quackui_oidc=${state}; ${cookie}`,
      });
      expect(cb.headers.get("location")).toContain("sso=failed");
      const [{ n }] =
        await app.sql`SELECT count(*)::int AS n FROM user_identities WHERE subject = 'pending-sub'`;
      expect(n).toBe(0);

      // Changed, the same session can link.
      const change = await app.req("/api/auth/password", {
        cookie: cookie ?? "",
        json: { currentPassword: "password-123", newPassword: "my-own-password" },
      });
      expect(change.status).toBe(200);
      const again = await link(cookie ?? "", "my-own-password");
      expect(again.status).toBe(200);
      const againPath = fake.authorize(
        (await readJson(again)).url,
        person("pending-sub", "p@corp.test"),
      );
      const linked = await app.req(againPath, {
        redirect: "manual",
        cookie: `quackui_oidc=${cookieValue(again, "quackui_oidc")}; ${cookie}`,
      });
      expect(linked.headers.get("location")).toBe(`${app.base}/account?sso=linked`);
    });

    test("a link completed without the session that started it links nothing", async () => {
      await createUser(app, "linker@example.com", "viewer");
      const { cookie } = await app.login("linker@example.com", "password-123");
      const res = await link(cookie ?? "", "password-123");
      const state = cookieValue(res, "quackui_oidc");
      const path = fake.authorize((await readJson(res)).url, person("linker-sub", "x@corp.test"));
      const other = (await app.login("linker@example.com", "password-123")).cookie ?? "";
      for (const c of [`quackui_oidc=${state}`, `quackui_oidc=${state}; ${other}`]) {
        const cb = await app.req(path, { redirect: "manual", cookie: c });
        expect(cb.headers.get("location")).toMatch(/error=failed|sso=failed/);
        expect(cookieValue(cb, "quackui_session")).toBeNull();
      }
      const [{ n }] =
        await app.sql`SELECT count(*)::int AS n FROM user_identities WHERE subject = 'linker-sub'`;
      expect(n).toBe(0);
    });

    test("linking an identity of another account, or a second identity, is refused", async () => {
      await sso(app, fake, person("taken-sub", "taken@example.com"));
      await createUser(app, "second@example.com", "editor");
      let { cookie } = await app.login("second@example.com", "password-123");
      const run = async (identity: FakeIdentity) => {
        const res = await link(cookie ?? "", "password-123");
        const state = cookieValue(res, "quackui_oidc");
        const path = fake.authorize((await readJson(res)).url, identity);
        return app.req(path, { redirect: "manual", cookie: `quackui_oidc=${state}; ${cookie}` });
      };
      const conflict = await run(person("taken-sub", "taken@example.com"));
      expect(conflict.headers.get("location")).toBe(`${app.base}/account?sso=link_conflict`);
      const first = await run(person("second-sub", "second@example.com"));
      expect(first.headers.get("location")).toBe(`${app.base}/account?sso=linked`);
      cookie = `quackui_session=${cookieValue(first, "quackui_session")}`;
      // Now a password session again to start another link (the SSO session can't re-enter a
      // password it doesn't need, but the API only asks for the account's password).
      cookie = (await app.login("second@example.com", "password-123")).cookie;
      const second = await run(person("second-sub-2", "second@example.com"));
      expect(second.headers.get("location")).toBe(`${app.base}/account?sso=link_conflict`);
    });
  });

  describe("group mapping", () => {
    let mapped: App;
    let mfake: FakeProvider;
    let db: Awaited<ReturnType<typeof freshDatabase>>;
    const map = { finance: "Finance", sales: ["Sales"], ghosts: "Nobody", all: "Everyone" };

    async function groupId(name: string) {
      const [g] = await mapped.sql`SELECT id FROM groups WHERE name = ${name}`;
      return g.id as string;
    }
    async function memberships(email: string) {
      const rows = await mapped.sql`
        SELECT g.name::text AS name, m.sso_managed FROM group_members m
        JOIN groups g ON g.id = m.group_id JOIN users u ON u.id = m.user_id
        WHERE u.email = ${email} ORDER BY g.name`;
      return rows.map(
        (r: { name: string; sso_managed: boolean }) => `${r.name}${r.sso_managed ? "*" : ""}`,
      );
    }

    beforeAll(async () => {
      mfake = await fakeProvider({ issuer: "https://groups.test" });
      db = await freshDatabase();
      mapped = await startApp(
        { ...mfake.env, QUACKUI_OIDC_GROUP_MAP: JSON.stringify(map) },
        { oidcFetch: mfake.fetch, db },
      );
      const cookie = await adminCookie(mapped);
      for (const name of ["Finance", "Sales", "Manual"]) {
        await mapped.req("/api/groups", { cookie, json: { name } });
      }
    });
    afterAll(async () => {
      await mapped.close();
      await db.drop();
    });

    test("memberships follow the claim; unmapped manual groups stay", async () => {
      const email = "grp@example.com";
      await sso(mapped, mfake, person("grp", email, { groups: ["sales", "all"] }));
      expect(await memberships(email)).toEqual(["Sales*"]);
      const [u] = await mapped.sql`SELECT id FROM users WHERE email = ${email}`;
      const cookie = await adminCookie(mapped);
      await mapped.req(`/api/groups/${await groupId("Manual")}/members`, {
        cookie,
        json: { userId: u.id },
      });
      await sso(mapped, mfake, person("grp", email, { groups: ["finance", "ghosts"] }));
      expect(await memberships(email)).toEqual(["Finance*", "Manual"]);
      // Missing claim removes mapped memberships, keeps manual ones.
      const warn = spyOn(console, "log");
      await sso(mapped, mfake, { sub: "grp", id: { email, email_verified: true } });
      warn.mockRestore();
      expect(await memberships(email)).toEqual(["Manual"]);
      // A single string claim works too.
      await sso(mapped, mfake, person("grp", email, { groups: "finance" }));
      expect(await memberships(email)).toEqual(["Finance*", "Manual"]);
      // Claims never change roles.
      const [{ role }] =
        await mapped.sql`SELECT role::text AS role FROM users WHERE email = ${email}`;
      expect(role).toBe("viewer");
    });

    test("a manual membership of a mapped group is taken over or removed by sign-in", async () => {
      const email = "manual-mapped@example.com";
      await sso(mapped, mfake, person("mm", email, { groups: [] }));
      const [u] = await mapped.sql`SELECT id FROM users WHERE email = ${email}`;
      const cookie = await adminCookie(mapped);
      await mapped.req(`/api/groups/${await groupId("Finance")}/members`, {
        cookie,
        json: { userId: u.id },
      });
      await mapped.req(`/api/groups/${await groupId("Sales")}/members`, {
        cookie,
        json: { userId: u.id },
      });
      expect(await memberships(email)).toEqual(["Finance", "Sales"]);
      await sso(mapped, mfake, person("mm", email, { groups: ["finance"] }));
      expect(await memberships(email)).toEqual(["Finance*"]);
    });

    test("groups show SSO markers to admins", async () => {
      const cookie = await adminCookie(mapped);
      const list = (await readJson(await mapped.req("/api/groups", { cookie }))).groups;
      const flags = Object.fromEntries(
        list.map((g: { name: string; ssoMapped: boolean }) => [g.name, g.ssoMapped]),
      );
      expect(flags).toEqual({ Everyone: false, Finance: true, Sales: true, Manual: false });
      const detail = await readJson(
        await mapped.req(`/api/groups/${await groupId("Finance")}`, { cookie }),
      );
      expect(detail.group.ssoMapped).toBe(true);
      expect(detail.members.every((m: { ssoManaged: boolean }) => m.ssoManaged)).toBe(true);
    });

    test("startup removes managed memberships of groups the map no longer resolves", async () => {
      const email = "recon@example.com";
      await sso(mapped, mfake, person("recon", email, { groups: ["finance", "sales"] }));
      const [u] = await mapped.sql`SELECT id FROM users WHERE email = ${email}`;
      const cookie = await adminCookie(mapped);
      await mapped.req(`/api/groups/${await groupId("Manual")}/members`, {
        cookie,
        json: { userId: u.id },
      });
      expect(await memberships(email)).toEqual(["Finance*", "Manual", "Sales*"]);
      // Rename Sales so the map no longer names it, and drop the Finance mapping.
      await mapped.req(`/api/groups/${await groupId("Sales")}`, {
        method: "PATCH",
        cookie,
        json: { name: "Sales EMEA" },
      });
      const removed = await reconcileManagedMemberships(mapped.sql, {
        groupMap: { sales: ["Sales"] },
      });
      expect(removed).toBeGreaterThanOrEqual(2);
      expect(await memberships(email)).toEqual(["Manual"]);
    });
  });

  describe("sessions and password policy", () => {
    test("SSO sessions end after the maximum age", async () => {
      const r = await sso(app, fake, person("aged", "aged@example.com"));
      expect((await me(app, r.cookie)).status).toBe(200);
      const id = hashToken((r.cookie ?? "").split("=")[1] ?? "");
      await app.sql`UPDATE sessions SET created_at = now() - interval '25 hours' WHERE id = ${id}`;
      expect((await me(app, r.cookie)).status).toBe(401);
    });

    test("SSO sessions end when SSO is turned off or the issuer changes", async () => {
      const db = await freshDatabase();
      const a = await fakeProvider({ issuer: "https://old.test" });
      const one = await startApp(a.env, { oidcFetch: a.fetch, db });
      const r = await sso(one, a, person("switch", "switch@example.com"));
      // Admin links at the old issuer.
      const adminC = await adminCookie(one);
      const linkRes = await one.req("/api/auth/oidc/link", {
        cookie: adminC,
        json: { currentPassword: ADMIN.password },
      });
      const state = cookieValue(linkRes, "quackui_oidc");
      const path = a.authorize((await readJson(linkRes)).url, person("old-admin", ADMIN.email));
      await one.req(path, { redirect: "manual", cookie: `quackui_oidc=${state}; ${adminC}` });
      await one.close();

      const off = await startApp({}, { db });
      expect((await me(off, r.cookie)).status).toBe(401);
      await off.close();

      const b = await fakeProvider({ issuer: "https://new.test" });
      const two = await startApp(b.env, { oidcFetch: b.fetch, db });
      try {
        expect((await me(two, r.cookie)).status).toBe(401);
        // The non-admin relinks by email; the admin is refused until they link while signed in.
        const relinked = await sso(two, b, person("switch-new", "switch@example.com"));
        expect(relinked.cookie).not.toBeNull();
        const adminTry = await sso(two, b, person("new-admin", ADMIN.email));
        expect(adminTry.location).toBe(`${two.base}/login?error=refused`);
        const adminC2 = await adminCookie(two);
        expect((await readJson(await me(two, adminC2))).user.ssoLinked).toBe(false);
        const linkRes2 = await two.req("/api/auth/oidc/link", {
          cookie: adminC2,
          json: { currentPassword: ADMIN.password },
        });
        const state2 = cookieValue(linkRes2, "quackui_oidc");
        const path2 = b.authorize((await readJson(linkRes2)).url, person("new-admin", ADMIN.email));
        const cb = await two.req(path2, {
          redirect: "manual",
          cookie: `quackui_oidc=${state2}; ${adminC2}`,
        });
        expect(cb.headers.get("location")).toBe(`${two.base}/account?sso=linked`);
        const later = await sso(two, b, person("new-admin", ADMIN.email));
        expect((await readJson(await me(two, later.cookie))).user.email).toBe(ADMIN.email);
      } finally {
        await two.close();
        await db.drop();
      }
    });

    test("admins-only password sign-in: non-admins get the generic error; demotion ends sessions", async () => {
      const db = await freshDatabase();
      const p = await fakeProvider({ issuer: "https://policy.test" });
      const open = await startApp(p.env, { oidcFetch: p.fetch, db });
      const editorId = await createUser(open, "pol-editor@example.com", "editor");
      const adminId = await createUser(open, "pol-admin@example.com", "admin");
      const editorSession = (await open.login("pol-editor@example.com", "password-123")).cookie;
      await open.close();

      const limited = await startApp(
        { ...p.env, QUACKUI_PASSWORD_LOGIN: "admins" },
        { oidcFetch: p.fetch, db },
      );
      try {
        expect(await readJson(await limited.req("/api/auth/options"))).toEqual({
          password: "admins",
          sso: { label: "Sign in with SSO" },
          passwordReset: false,
        });
        expect((await me(limited, editorSession)).status).toBe(401);
        const verify = spyOn(Bun.password, "verify");
        const editor = await limited.login("pol-editor@example.com", "password-123");
        expect(editor.res.status).toBe(401);
        expect((await readJson(editor.res)).error.message).toBe("Invalid email or password");
        expect(verify).toHaveBeenCalledTimes(1);
        verify.mockClear();
        const unknown = await limited.login("nobody@example.com", "password-123");
        expect(unknown.res.status).toBe(401);
        expect(verify).toHaveBeenCalledTimes(1);
        verify.mockRestore();
        // Break-glass: the provider is down and an admin with a password signs in.
        p.state.down = true;
        const adminLogin = await limited.login("pol-admin@example.com", "password-123");
        expect(adminLogin.res.status).toBe(200);
        p.state.down = false;
        // Demoted while limited: the password session ends at its next request.
        const boot = await adminCookie(limited);
        await limited.req(`/api/users/${adminId}`, {
          method: "PATCH",
          cookie: boot,
          json: { role: "editor" },
        });
        expect((await me(limited, adminLogin.cookie)).status).toBe(401);
        // Promoting again doesn't revive the ended session.
        await limited.req(`/api/users/${adminId}`, {
          method: "PATCH",
          cookie: boot,
          json: { role: "admin" },
        });
        expect((await me(limited, adminLogin.cookie)).status).toBe(401);
        // The last admin with a password can't be demoted while passwords are admins-only.
        await limited.sql`UPDATE users SET password_hash = NULL WHERE email = ${ADMIN.email}`;
        const guard = await limited.req(`/api/users/${adminId}`, {
          method: "PATCH",
          cookie: boot,
          json: { role: "editor" },
        });
        expect(guard.status).toBe(409);
        expect(editorId).toBeTruthy();
      } finally {
        await limited.close();
        await db.drop();
      }
    });

    test("accounts without a password: generic errors, rate limiting, no password change, admin reset", async () => {
      const r = await sso(app, fake, person("nopw", "nopw@example.com"));
      const verify = spyOn(Bun.password, "verify");
      const attempt = await app.login("nopw@example.com", "anything-at-all", "198.51.100.7");
      expect(attempt.res.status).toBe(401);
      expect((await readJson(attempt.res)).error.message).toBe("Invalid email or password");
      expect(verify).toHaveBeenCalledTimes(1);
      verify.mockRestore();
      const [{ n }] =
        await app.sql`SELECT count(*)::int AS n FROM login_attempts WHERE key = 'email:nopw@example.com'`;
      expect(n).toBe(1);

      const change = await app.req("/api/auth/password", {
        cookie: r.cookie ?? "",
        json: { currentPassword: "x", newPassword: "new-password-1" },
      });
      expect(change.status).toBe(400);

      const cookie = await adminCookie(app);
      const users = (await readJson(await app.req("/api/users", { cookie }))).users;
      const row = users.find((u: { email: string }) => u.email === "nopw@example.com");
      expect(row).toMatchObject({ hasPassword: false, ssoLinked: true, mustChangePassword: false });
      const reset = await app.req(`/api/users/${row.id}/password`, {
        cookie,
        json: { password: "set-by-admin" },
      });
      expect((await readJson(reset)).user.hasPassword).toBe(true);

      // Single sign-on never used the admin's password, so only a password session must change it.
      const again = await sso(app, fake, person("nopw", "nopw@example.com"));
      const ssoMe = await readJson(await me(app, again.cookie));
      expect(ssoMe.user.mustChangePassword).toBe(false);
      expect((await app.req("/api/reports", { cookie: again.cookie ?? "" })).status).toBe(200);
      const pw = await app.login("nopw@example.com", "set-by-admin");
      expect((await readJson(pw.res)).user.mustChangePassword).toBe(true);
      expect((await app.req("/api/reports", { cookie: pw.cookie ?? "" })).status).toBe(403);
    });

    test("startup warns when admins-only and no active admin has a password", async () => {
      const db = await freshDatabase();
      try {
        await migrate(db.sql);
        await db.sql`INSERT INTO users (email, display_name, role, password_hash)
                     VALUES ('sso-admin@example.com', 'A', 'admin', NULL)`;
        expect(await warnIfNoPasswordAdmin(db.sql, "admins")).toBe(true);
        expect(await warnIfNoPasswordAdmin(db.sql, "all")).toBe(false);
        await db.sql`UPDATE users SET password_hash = 'x'`;
        expect(await warnIfNoPasswordAdmin(db.sql, "admins")).toBe(false);
      } finally {
        await db.drop();
      }
    });
  });
});

describe.skipIf(!hasDb)("SSO migration", () => {
  test("keeps existing users and sessions working as password sessions", async () => {
    const db = await freshDatabase();
    try {
      const all = loadMigrations();
      const before = all.filter((m) => m.name < "0011");
      await migrate(db.sql, before);
      const [u] = await db.sql`INSERT INTO users (email, display_name, role, password_hash)
                               VALUES ('old@example.com', 'Old', 'editor', 'hash') RETURNING id`;
      await db.sql`INSERT INTO sessions (id, user_id, auth_epoch) VALUES ('s1', ${u.id}, 0)`;
      expect(await migrate(db.sql, all)).toEqual(
        all.filter((m) => m.name >= "0011").map((m) => m.name),
      );
      const [s] = await db.sql`SELECT auth_method, oidc_issuer FROM sessions WHERE id = 's1'`;
      expect(s).toEqual({ auth_method: "password", oidc_issuer: null });
      await db.sql`INSERT INTO users (email, display_name, role) VALUES ('new@example.com', 'N', 'viewer')`;
      const [{ n }] =
        await db.sql`SELECT count(*)::int AS n FROM users WHERE password_hash IS NULL`;
      expect(n).toBe(1);
    } finally {
      await db.drop();
    }
  });
});
