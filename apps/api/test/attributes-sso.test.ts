import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { reconcileAttributeValues } from "../src/access/attributes.ts";
import { type FakeIdentity, type FakeProvider, fakeProvider } from "./fake-oidc.ts";
import { ADMIN, hasDb, readJson, startApp } from "./harness.ts";

type App = Awaited<ReturnType<typeof startApp>>;

describe.skipIf(!hasDb)("attributes from single sign-on", () => {
  let fake: FakeProvider;
  let app: App;
  let admin: string;
  const ids: Record<string, string> = {};

  const req = (path: string, method: string, json?: unknown) =>
    app.req(path, { method, json, cookie: admin });
  const attribute = async (name: string, kind: string, claim: string) => {
    const r = await req("/api/attributes", "POST", { name, kind, claim });
    expect(r.status).toBe(201);
    ids[name] = (await readJson(r)).attribute.id;
  };
  const values = async (email: string, name: string) => {
    const [r] =
      await app.sql`SELECT v.vals FROM user_attribute_values v JOIN users u ON u.id = v.user_id
      WHERE u.email = ${email} AND v.attribute_id = ${ids[name]}`;
    return r ? (typeof r.vals === "string" ? JSON.parse(r.vals) : r.vals) : null;
  };
  const entries = async (email: string) => {
    const rows = await app.sql`SELECT actor_kind, details FROM audit_log
      WHERE action = 'user.attributes' AND target_name = ${email} ORDER BY id`;
    return rows.map((r: { actor_kind: string; details: unknown }) => ({
      actor: r.actor_kind,
      details: (typeof r.details === "string" ? JSON.parse(r.details) : r.details) as {
        attribute: string;
      },
    }));
  };
  const person = (sub: string, claims: Record<string, unknown> = {}): FakeIdentity => ({
    sub,
    id: { email: `${sub}@example.com`, email_verified: true, name: sub, groups: [], ...claims },
  });
  const begin = async (path = "/api/auth/oidc/start", init: object = {}) => {
    const start = await app.req(path, { redirect: "manual", ...init });
    const state = start.headers
      .getSetCookie()
      .map((c) => /^quackui_oidc=([^;]+)/.exec(c)?.[1])
      .find(Boolean);
    return { location: start.headers.get("location") ?? "", state, start };
  };
  const finish = (b: Awaited<ReturnType<typeof begin>>, who: FakeIdentity, cookie = "") =>
    app.req(fake.authorize(b.location, who), {
      redirect: "manual",
      cookie: [`quackui_oidc=${b.state}`, cookie].filter(Boolean).join("; "),
    });
  const signedIn = (r: Response) =>
    r.headers.getSetCookie().some((c) => /^quackui_session=[^;]+/.test(c));
  const sso = async (who: FakeIdentity) => finish(await begin(), who);

  beforeAll(async () => {
    fake = await fakeProvider();
    app = await startApp(fake.env, { oidcFetch: fake.fetch });
    admin = (await app.login(ADMIN.email, ADMIN.password)).cookie ?? "";
    await attribute("Region", "text", "region");
    await attribute("Cost centre", "number", "https://example.com/cost");
    await attribute("Mail", "text", "email");
  });
  afterAll(() => app.close());
  const reset = () => app.sql`DELETE FROM login_attempts`;

  test("a sign-in sets, changes and removes values, recording real changes", async () => {
    const email = "ada@example.com";
    expect(
      signedIn(
        await sso(person("ada", { region: ["UK", "Ireland"], "https://example.com/cost": "42" })),
      ),
    ).toBe(true);
    expect(await values(email, "Region")).toEqual(["Ireland", "UK"]);
    expect(await values(email, "Cost centre")).toEqual([42]);
    expect(await values(email, "Mail")).toEqual([email]);
    const n = (await entries(email)).length;
    expect(n).toBe(3);
    // Reordered values are the same values.
    await sso(person("ada", { region: ["Ireland", "UK"], "https://example.com/cost": 42 }));
    expect((await entries(email)).length).toBe(n);
    await sso(person("ada", { region: "FR", "https://example.com/cost": 42 }));
    expect(await values(email, "Region")).toEqual(["FR"]);
    await sso(person("ada"));
    expect(await values(email, "Region")).toBeNull();
    expect(await values(email, "Cost centre")).toBeNull();
    await reset();
  });

  test("UserInfo fills a claim the ID token lacks, and never overrides one", async () => {
    const who = (id: Record<string, unknown>) => ({
      ...person("uma", id),
      userInfo: { region: "FR" },
    });
    await sso(who({}));
    expect(await values("uma@example.com", "Region")).toEqual(["FR"]);
    await sso(who({ region: "UK" }));
    expect(await values("uma@example.com", "Region")).toEqual(["UK"]);
    await sso(who({ region: null }));
    expect(await values("uma@example.com", "Region")).toBeNull();
    await reset();
  });

  test("unusable claims remove values and still sign in; an unverified email sets none", async () => {
    const warn = spyOn(console, "log");
    await sso(person("ben", { region: "UK", "https://example.com/cost": 1 }));
    const r = await sso(person("ben", { region: { a: 1 }, "https://example.com/cost": 1.5 }));
    expect(signedIn(r)).toBe(true);
    expect(await values("ben@example.com", "Region")).toBeNull();
    expect(await values("ben@example.com", "Cost centre")).toBeNull();
    warn.mockRestore();
    await sso(person("ben", { email_verified: false }));
    expect(await values("ben@example.com", "Mail")).toBeNull();
    await reset();
  });

  test("a refused sign-in changes nothing", async () => {
    await sso(person("cy", { region: "UK" }));
    fake.state.tamper = "nonce";
    const warn = spyOn(console, "log");
    expect(signedIn(await sso(person("cy", { region: "US" })))).toBe(false);
    warn.mockRestore();
    fake.state.tamper = null;
    expect(await values("cy@example.com", "Region")).toEqual(["UK"]);
    await app.sql`UPDATE users SET disabled_at = now() WHERE email = 'cy@example.com'`;
    expect(signedIn(await sso(person("cy", { region: "US" })))).toBe(false);
    expect(await values("cy@example.com", "Region")).toEqual(["UK"]);
    await reset();
  });

  test("a callback whose claims are older than a later change is refused", async () => {
    const email = "dee@example.com";
    await sso(person("dee", { region: "UK" }));
    // The old claims are read, then a newer sign-in completes, then the old callback goes on.
    fake.state.onToken = () => sso(person("dee", { region: "FR" }));
    const r = await sso(person("dee", { region: "US" }));
    expect(signedIn(r)).toBe(false);
    expect(await values(email, "Region")).toEqual(["FR"]);
    // Nothing to change: an older callback with the same values is fine.
    fake.state.onToken = () => sso(person("dee", { region: "UK" }));
    expect(signedIn(await sso(person("dee", { region: "UK" })))).toBe(true);
    // Removed by an admin while in flight.
    fake.state.onToken = async () => {
      const [u] = await app.sql`SELECT id FROM users WHERE email = ${email}`;
      const del = await req(`/api/users/${u.id}/attributes/${ids.Region}`, "PUT", { values: [] });
      expect(del.status).toBe(200);
    };
    expect(signedIn(await sso(person("dee", { region: "UK" })))).toBe(false);
    expect(await values(email, "Region")).toBeNull();
    // A newer sign-in found no claim, which changed nothing: the older one can't bring it back.
    fake.state.onToken = () => sso(person("dee"));
    expect(signedIn(await sso(person("dee", { region: "UK" })))).toBe(false);
    expect(await values(email, "Region")).toBeNull();
    // Starting again works.
    expect(signedIn(await sso(person("dee", { region: "UK" })))).toBe(true);
    expect(await values(email, "Region")).toEqual(["UK"]);
    await reset();
  });

  test("a mapping edited while a callback is in flight never takes the old claim", async () => {
    await sso(person("eve", { region: "UK", area: "North" }));
    const remap = async (...claims: string[]) => {
      for (const claim of claims) {
        const r = await req(`/api/attributes/${ids.Region}`, "PATCH", { claim });
        expect(r.status).toBe(200);
      }
    };
    const eve = () => sso(person("eve", { region: "UK", area: "North" }));
    // Another claim: it wasn't read, so there is nothing to set and the old claim isn't used.
    fake.state.onToken = () => remap("area");
    await eve();
    expect(await values("eve@example.com", "Region")).toBeNull();
    await eve();
    expect(await values("eve@example.com", "Region")).toEqual(["North"]);
    // Away and back: the claim was read before the change, so the sign-in is refused.
    fake.state.onToken = () => remap("region", "area");
    expect(signedIn(await eve())).toBe(false);
    expect(await values("eve@example.com", "Region")).toBeNull();
    await req(`/api/attributes/${ids.Region}`, "PATCH", { claim: "region" });
    await reset();
  });

  test("concurrent first sign-ins that agree both succeed", async () => {
    const both = await Promise.all([1, 2].map(() => sso(person("hal", { region: "UK" }))));
    expect(both.map(signedIn)).toEqual([true, true]);
    expect(await values("hal@example.com", "Region")).toEqual(["UK"]);
    await reset();
  });

  test("concurrent sign-ins leave one consistent set", async () => {
    await sso(person("flo", { region: "UK" }));
    const all = await Promise.all(
      ["A", "B", "C", "D"].map((region) => sso(person("flo", { region }))),
    );
    expect(all.some(signedIn)).toBe(true);
    const v = await values("flo@example.com", "Region");
    expect(v).toHaveLength(1);
    expect(["A", "B", "C", "D"]).toContain(v[0]);
    await reset();
  });

  test("startup removes values of another issuer or client, or all when SSO is off", async () => {
    const email = "gil@example.com";
    const origin = { issuer: fake.issuer, clientId: fake.clientId };
    const manual = await req("/api/attributes", "POST", { name: "Manual", kind: "text" });
    ids.Manual = (await readJson(manual)).attribute.id;
    for (const other of [
      { ...origin, issuer: "https://else.test" },
      { ...origin, clientId: "else" },
      null,
    ]) {
      await sso(person("gil", { region: "UK" }));
      const [u] = await app.sql`SELECT id FROM users WHERE email = ${email}`;
      await req(`/api/users/${u.id}/attributes/${ids.Manual}`, "PUT", { values: ["kept"] });
      await reconcileAttributeValues(app.sql, origin);
      expect(await values(email, "Region")).toEqual(["UK"]);
      expect(await reconcileAttributeValues(app.sql, other)).toBeGreaterThan(0);
      expect(await values(email, "Region")).toBeNull();
      expect(await values(email, "Manual")).toEqual(["kept"]);
      expect((await entries(email)).at(-1)?.actor).toBe("system");
      await reset();
    }
  });

  test("linking an account takes its values too", async () => {
    const b = await begin("/api/auth/oidc/link", {
      cookie: admin,
      json: { currentPassword: ADMIN.password },
    });
    const body = await readJson(b.start);
    const url = b.location || body.url || body.redirect || body.location;
    expect(url).toBeTruthy();
    await finish(
      { ...b, location: url },
      person("root", { region: "UK", email: ADMIN.email }),
      admin,
    );
    expect(await values(ADMIN.email, "Region")).toEqual(["UK"]);
  });
});
