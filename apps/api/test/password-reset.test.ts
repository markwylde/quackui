import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { PasswordResetService, type ResetJob } from "../src/auth/password-reset.ts";
import { cleanupSessions, createSession, hashToken } from "../src/auth/session.ts";
import { type Any, type DeliveryApp, startDeliveryApp, type U, until } from "./delivery-fixture.ts";
import { readMail } from "./fake-smtp.ts";
import { hasDb, readJson, startApp } from "./harness.ts";

const NEW = "a-brand-new-password";

describe.skipIf(!hasDb)("password reset email", () => {
  let x: DeliveryApp;
  let mail: Any;
  beforeAll(async () => {
    x = await startDeliveryApp();
    mail = await makeDestination("Account mail");
    await choose(mail.id);
  }, 60_000);
  afterAll(() => x?.close());
  beforeEach(async () => {
    await x.app.sql`DELETE FROM login_attempts`;
    await x.app.sql`DELETE FROM password_resets`;
    await x.app.sql`DELETE FROM audit_log`;
    x.control.sent.length = 0;
    x.smtp.mails.length = 0;
    x.smtp.script(() => null);
    await choose(mail.id);
  });

  const makeDestination = async (name: string, extra: object = {}, top: object = {}) => {
    const r = await x.req("/api/destinations", {
      json: { type: "email", name, config: x.emailConfig(extra), ...top },
      cookie: x.admin(),
    });
    expect(r.status).toBe(201);
    return (await readJson(r)).destination;
  };
  const choose = async (id: string, enabled = true, cookie = x.admin()) =>
    x.req(`/api/destinations/${id}/account-email`, { method: "PUT", json: { enabled }, cookie });
  const forgot = (email: string, ip = "10.0.0.1", headers: Record<string, string> = {}) =>
    x.req("/api/auth/forgot-password", {
      json: { email },
      headers: { "x-forwarded-for": ip, ...headers },
    });
  const reset = (token: string, newPassword = NEW) =>
    x.req("/api/auth/reset-password", { json: { token, newPassword } });
  const jobs = () =>
    x.control.sent.filter((s) => s.queue === "auth.password-reset").map((s) => s.data as ResetJob);
  const work = async (lastTry = false) => {
    for (const j of jobs()) await x.app.passwordResets.process(j, lastTry);
    x.control.sent.length = 0;
  };
  const tokensSent = () =>
    x.smtp.mails.map((m) => /#token=([\w-]{43})/.exec(readMail(m).text)?.[1] ?? "");
  const linkFor = async (u: { email: string }) => {
    x.smtp.mails.length = 0;
    expect((await forgot(u.email)).status).toBe(204);
    await work();
    const [t] = tokensSent();
    expect(t).toHaveLength(43);
    return t as string;
  };
  const login = (email: string, password: string) =>
    x.req("/api/auth/login", { json: { email, password } });
  const me = (cookie: string) => x.req("/api/auth/me", { cookie });
  const entries = (action: string): Promise<Any[]> =>
    x.app.sql`SELECT * FROM audit_log WHERE action = ${action} ORDER BY id`;
  const user = () => x.user("viewer");
  const refused = async (r: Response) => {
    expect(r.status).toBe(400);
    expect((await readJson(r)).error.code).toBe("invalid_reset_link");
  };

  describe("requests", () => {
    test("an eligible account is emailed a link on the public address; a hash is stored", async () => {
      const u = await user();
      const r = await forgot(` ${u.email.toUpperCase()} `, "10.0.0.9", {
        "x-forwarded-host": "evil.example",
        "x-forwarded-proto": "http",
      });
      expect(r.status).toBe(204);
      expect(x.smtp.mails).toHaveLength(0);
      await work();
      const [m] = x.smtp.mails;
      expect(m?.to).toEqual([u.email]);
      const text = readMail(m as Any).text;
      expect(text).toContain("https://bi.example.com/reset-password#token=");
      expect(text).not.toContain("evil.example");
      const [token] = tokensSent();
      const rows = await x.app.sql`SELECT id FROM password_resets`;
      expect(rows.map((r: Any) => r.id)).toEqual([hashToken(token as string)]);
      const [e] = await entries("auth.password_reset_request");
      expect(e).toMatchObject({
        actor_kind: "anonymous",
        outcome: "success",
        target_id: u.id,
        target_name: u.email,
        ip: "10.0.0.9",
      });
      expect(JSON.stringify(e)).not.toContain(token as string);
    });

    test("every email gets the same answer and the same job; ineligible ones get no email", async () => {
      const disabled = await user();
      await x.app.sql`UPDATE users SET disabled_at = now() WHERE id = ${disabled.id}`;
      const sso = await user();
      await x.app.sql`UPDATE users SET password_hash = NULL WHERE id = ${sso.id}`;
      const known = await user();
      const answers = [];
      for (const email of [known.email, "nobody@x.io", disabled.email, sso.email]) {
        const r = await forgot(email);
        answers.push([r.status, await r.text()]);
      }
      expect(new Set(answers.map(String)).size).toBe(1);
      expect(jobs()).toHaveLength(4);
      await work();
      expect(x.smtp.mails.map((m) => m.to[0])).toEqual([known.email]);
      const found = await entries("auth.password_reset_request");
      expect(found.map((e) => [e.outcome, JSON.parse(JSON.stringify(e.details)).reason])).toEqual([
        ["success", undefined],
        ["failure", "unknown_email"],
        ["failure", "disabled"],
        ["failure", "no_password"],
      ]);
      expect(found[1].target_name).toBe("nobody@x.io");
    });

    test("with password sign-in limited to admins, only admins get links, and old ones stop", async () => {
      const viewer = await user();
      const admin = await x.user("admin");
      const token = await linkFor(viewer);
      const limited = new PasswordResetService(
        x.app.sql,
        { publicUrl: "https://bi.example.com", passwordLogin: "admins" },
        x.app.destinations,
      );
      x.smtp.mails.length = 0;
      for (const u of [viewer, admin])
        await limited.process({ email: u.email, ip: "10.0.0.1", at: Date.now() }, false);
      expect(x.smtp.mails.map((m) => m.to[0])).toEqual([admin.email]);
      const err = await limited.reset({ token, newPassword: NEW }, "10.0.0.1").catch((e) => e);
      expect(err.code).toBe("invalid_reset_link");
      await limited.reset({ token: tokensSent()[0] as string, newPassword: NEW }, "10.0.0.1");
    });

    test("only offered while an enabled destination is chosen; a sent link still works", async () => {
      const u = await user();
      const options = async () => (await readJson(await x.req("/api/auth/options"))).passwordReset;
      expect(await options()).toBe(true);
      const token = await linkFor(u);
      await choose(mail.id, false);
      expect(await options()).toBe(false);
      for (const email of [u.email, "nobody@x.io"]) expect((await forgot(email)).status).toBe(404);
      await choose(mail.id);
      const { id, type, name, email: config } = mail;
      const set = (enabled: boolean) =>
        x.req(`/api/destinations/${id}`, {
          method: "PUT",
          json: { type, name, enabled, config },
          cookie: x.admin(),
        });
      await set(false);
      expect(await options()).toBe(false);
      await set(true);
      // An edit keeps the choice.
      expect(await options()).toBe(true);
      await choose(mail.id, false);
      expect((await reset(token)).status).toBe(204);
    });

    test("not offered without the public URL or the secret key", async () => {
      const bare = await startApp({});
      try {
        expect((await readJson(await bare.req("/api/auth/options"))).passwordReset).toBe(false);
        const r = await bare.req("/api/auth/forgot-password", { json: { email: "a@x.io" } });
        expect(r.status).toBe(404);
      } finally {
        await bare.close();
      }
    });

    test("needs a matching Origin, even with an API token", async () => {
      const u = await user();
      const { secret } = await readJson(
        await x.req("/api/tokens", {
          json: { name: "t", expiresInDays: 1, scopes: null },
          cookie: u.cookie,
        }),
      );
      for (const [path, json] of [
        ["/api/auth/forgot-password", { email: u.email }],
        ["/api/auth/reset-password", { token: "t", newPassword: NEW }],
      ] as const) {
        const headers = { origin: "https://evil.example", authorization: `Bearer ${secret}` };
        expect((await x.req(path, { json, headers })).status).toBe(403);
      }
      expect(jobs()).toHaveLength(0);
    });

    test("a request that can't be queued fails alike for everyone and isn't counted", async () => {
      const u = await user();
      const { boss } = x.app.passwordResets;
      x.app.passwordResets.boss = null;
      const quiet = spyOn(console, "error").mockImplementation(() => {});
      try {
        for (const email of [u.email, "nobody@x.io"])
          expect((await forgot(email)).status).toBe(500);
      } finally {
        x.app.passwordResets.boss = boss;
        quiet.mockRestore();
      }
      expect(await x.app.sql`SELECT 1 FROM login_attempts`).toHaveLength(0);
    });
  });

  describe("limits", () => {
    test("three per email in any spelling, known or not; refused ones aren't counted", async () => {
      const u = await user();
      for (const email of [u.email, "nobody@x.io"]) {
        const spellings = [email, email.toUpperCase(), ` ${email}`];
        for (const s of spellings) expect((await forgot(s)).status).toBe(204);
        const before = await x.app.sql`SELECT 1 FROM login_attempts`;
        expect((await forgot(email)).status).toBe(429);
        expect(await x.app.sql`SELECT 1 FROM login_attempts`).toHaveLength(before.length);
      }
      expect(jobs()).toHaveLength(6);
      expect(await entries("auth.password_reset_request")).toHaveLength(0);
      // Sign-in is counted apart.
      expect((await login(u.email, "password-123")).status).toBe(200);
      await x.app.sql`UPDATE login_attempts SET attempted_at = now() - interval '16 minutes'`;
      expect((await forgot(u.email)).status).toBe(204);
    });

    test("concurrent requests don't slip past", async () => {
      const all = await Promise.all(Array.from({ length: 8 }, () => forgot("many@x.io")));
      expect(all.filter((r) => r.status === 204)).toHaveLength(3);
      expect(all.filter((r) => r.status === 429)).toHaveLength(5);
    });

    test("twenty per IP", async () => {
      for (let i = 0; i < 20; i++)
        expect((await forgot(`p${i}@x.io`, "10.1.1.1")).status).toBe(204);
      expect((await forgot("p20@x.io", "10.1.1.1")).status).toBe(429);
      expect((await forgot("p20@x.io", "10.1.1.2")).status).toBe(204);
    });
  });

  describe("sending", () => {
    test("a temporary failure is tried again and recorded once, without the link", async () => {
      const u = await user();
      await forgot(u.email);
      const [job] = jobs() as [ResetJob];
      x.smtp.script((c) => (c === "END" ? "451 secret words" : null));
      await expect(x.app.passwordResets.process(job, false)).rejects.toThrow();
      expect(await entries("auth.password_reset_request")).toHaveLength(0);
      await x.app.passwordResets.process(job, true);
      const found = await entries("auth.password_reset_request");
      expect(found).toHaveLength(1);
      expect(found[0].outcome).toBe("failure");
      expect(found[0].details).toEqual({ reason: "rejected" });
      expect(JSON.stringify(found)).not.toContain("secret words");
    });

    test("a request left waiting for over an hour is dropped", async () => {
      const u = await user();
      await x.app.passwordResets.process(
        { email: u.email, ip: "x", at: Date.now() - 61 * 60_000 },
        false,
      );
      expect(x.smtp.mails).toHaveLength(0);
    });

    test("a permanent failure isn't tried again", async () => {
      const u = await user();
      await forgot(u.email);
      x.smtp.script((c) => (c.startsWith("RCPT") ? "550 no" : null));
      await work();
      const [e] = await entries("auth.password_reset_request");
      expect(e.details).toEqual({ reason: "rejected" });
    });

    test("an unexpected failure is recorded on the last try only", async () => {
      const u = await user();
      const send = spyOn(x.app.destinations, "sendAccountEmail").mockImplementation(async () => {
        throw new Error("boom");
      });
      try {
        for (const last of [false, true])
          await expect(
            x.app.passwordResets.process({ email: u.email, ip: "x", at: Date.now() }, last),
          ).rejects.toThrow("boom");
      } finally {
        send.mockRestore();
      }
      const found = await entries("auth.password_reset_request");
      expect(found.map((e) => e.details)).toEqual([{ reason: "internal" }]);
    });

    test("an account disabled while its request is handled gets no link", async () => {
      const u = await user();
      const real = x.app.destinations.accountEmail.bind(x.app.destinations);
      const chosen = spyOn(x.app.destinations, "accountEmail").mockImplementation(async () => {
        await x.app.sql`UPDATE users SET disabled_at = now() WHERE id = ${u.id}`;
        return real();
      });
      try {
        await x.app.passwordResets.process({ email: u.email, ip: "x", at: Date.now() }, false);
      } finally {
        chosen.mockRestore();
      }
      expect(x.smtp.mails).toHaveLength(0);
      expect(await x.app.sql`SELECT 1 FROM password_resets WHERE user_id = ${u.id}`).toHaveLength(
        0,
      );
    });

    test("the destination chosen when sending is used, and its domains kept to", async () => {
      const u = await user();
      const other = await makeDestination("Other mail", {
        from: "other@corp.example",
        allowedDomains: ["corp.example"],
      });
      await forgot(u.email);
      await choose(other.id);
      await work();
      expect(x.smtp.mails).toHaveLength(0);
      const other2 = await makeDestination("Other mail 2", { from: "other@corp.example" });
      await forgot(u.email);
      await choose(other2.id);
      await work();
      expect(x.smtp.mails.map((m) => m.from)).toEqual(["other@corp.example"]);
      await forgot(u.email);
      await choose(other2.id, false);
      await work();
      const reasons = (await entries("auth.password_reset_request")).map((e) => e.details.reason);
      expect(reasons).toEqual(["domain_not_allowed", undefined, "not_set_up"]);
    });

    test("secrets that can't be opened are recorded; reset stays offered", async () => {
      const u = await user();
      const [was] = await x.app
        .sql`SELECT secrets FROM delivery_destinations WHERE id = ${mail.id}`;
      await x.app
        .sql`UPDATE delivery_destinations SET secrets = '{"check":"v1:bad"}'::jsonb WHERE id = ${mail.id}`;
      try {
        expect((await forgot(u.email)).status).toBe(204);
        await work();
        const [e] = await entries("auth.password_reset_request");
        expect(e.details).toEqual({ reason: "configuration" });
      } finally {
        const back = typeof was.secrets === "string" ? was.secrets : JSON.stringify(was.secrets);
        await x.app
          .sql`UPDATE delivery_destinations SET secrets = ${back}::text::jsonb WHERE id = ${mail.id}`;
      }
    });
  });

  describe("resetting", () => {
    test("sets the password and ends sessions, API tokens and the sign-in limit", async () => {
      const u = await user();
      const json = { name: "t", expiresInDays: 1, scopes: null };
      const { secret } = await readJson(await x.req("/api/tokens", { json, cookie: u.cookie }));
      await x.app.sql`UPDATE users SET must_change_password = true WHERE id = ${u.id}`;
      for (let i = 0; i < 10; i++) await login(u.email, "wrong-password");
      expect((await login(u.email, "password-123")).status).toBe(429);
      const ips = async () =>
        (await x.app.sql`SELECT 1 FROM login_attempts WHERE key LIKE 'ip:%'`).length;
      const ipFailures = await ips();
      const token = await linkFor(u);
      expect((await me(u.cookie)).status).toBe(200);
      const r = await reset(token);
      expect(r.status).toBe(204);
      expect(r.headers.get("set-cookie")).toBeNull();
      expect((await me(u.cookie)).status).toBe(401);
      const bearer = { headers: { authorization: `Bearer ${secret}` } };
      expect((await x.req("/api/auth/me", bearer)).status).toBe(401);
      expect(await ips()).toBe(ipFailures);
      expect((await login(u.email, "password-123")).status).toBe(401);
      const ok = await login(u.email, NEW);
      expect(ok.status).toBe(200);
      expect((await readJson(ok)).user.mustChangePassword).toBe(false);
      const found = await entries("auth.password_reset");
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({
        actor_kind: "user",
        actor_id: u.id,
        target_id: u.id,
        outcome: "success",
        details: { tokensRevoked: 1 },
      });
      expect(JSON.stringify(found)).not.toContain(token);
    });

    test("a link works once, also at the same time, and ends the others", async () => {
      const u = await user();
      const [a, b] = [await linkFor(u), await linkFor(u)];
      const one = await Promise.all([reset(a), reset(a, "another-password-1")]);
      expect(one.map((r) => r.status).sort()).toEqual([204, 400]);
      await refused(await reset(a));
      await refused(await reset(b));
      await x.app.sql`DELETE FROM login_attempts`;
      const [c, d] = [await linkFor(u), await linkFor(u)];
      const two = await Promise.all([reset(c, "third-password-1"), reset(d, "fourth-password-1")]);
      expect(two.map((r) => r.status).sort()).toEqual([204, 400]);
    });

    test("expired and unknown links are refused and purged", async () => {
      const u = await user();
      const token = await linkFor(u);
      await x.app.sql`UPDATE password_resets SET expires_at = now() - interval '1 second'`;
      await refused(await reset(token));
      await refused(await reset("made-up"));
      expect((await login(u.email, "password-123")).status).toBe(200);
      await cleanupSessions(x.app.sql);
      expect(await x.app.sql`SELECT 1 FROM password_resets`).toHaveLength(0);
      const [row] = await (async () => {
        await linkFor(u);
        return x.app
          .sql`SELECT extract(epoch FROM expires_at - created_at)::int AS s FROM password_resets`;
      })();
      expect(row.s).toBe(3600);
    });

    test("another password change, an admin reset or disabling ends the link", async () => {
      const acts: ((u: U) => Promise<Response>)[] = [
        (u) =>
          x.req("/api/auth/password", {
            json: { currentPassword: "password-123", newPassword: "changed-password" },
            cookie: u.cookie,
          }),
        (u) =>
          x.req(`/api/users/${u.id}/password`, {
            json: { password: "from-an-admin" },
            cookie: x.admin(),
          }),
        (u) =>
          x.req(`/api/users/${u.id}`, {
            method: "PATCH",
            json: { disabled: true },
            cookie: x.admin(),
          }),
      ];
      for (const act of acts) {
        const u = await user();
        const token = await linkFor(u);
        expect((await act(u)).status).toBe(200);
        await refused(await reset(token));
      }
    });

    test("a role change ends the link, even if changed back", async () => {
      const u = await user();
      const token = await linkFor(u);
      for (const role of ["editor", "viewer"]) {
        const r = await x.req(`/api/users/${u.id}`, {
          method: "PATCH",
          json: { role },
          cookie: x.admin(),
        });
        expect(r.status).toBe(200);
      }
      await refused(await reset(token));
    });

    test("a sign-in checking the old password while a reset commits is dead on arrival", async () => {
      const u = await user();
      const token = await linkFor(u);
      const real = Bun.password.verify;
      let resume = () => {};
      let reached = () => {};
      const held = new Promise<void>((r) => {
        resume = r;
      });
      const checking = new Promise<void>((r) => {
        reached = r;
      });
      let first = true;
      const verify = spyOn(Bun.password, "verify").mockImplementation((async (
        ...a: Parameters<typeof real>
      ) => {
        const ok = await real(...a);
        if (first) {
          first = false;
          reached();
          await held;
        }
        return ok;
      }) as typeof real);
      try {
        const pending = login(u.email, "password-123");
        await checking;
        expect((await reset(token)).status).toBe(204);
        resume();
        const r = await pending;
        const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
        expect(cookie).toContain("quackui_session=");
        expect((await me(cookie)).status).toBe(401);
      } finally {
        resume();
        verify.mockRestore();
      }
    });

    test("a refused new password leaves the link usable", async () => {
      const u = await user();
      const token = await linkFor(u);
      expect((await reset(token, "short")).status).toBe(400);
      const same = await reset(token, "password-123");
      expect(same.status).toBe(400);
      expect((await readJson(same)).error.message).toContain("different");
      expect((await me(u.cookie)).status).toBe(200);
      expect((await reset(token)).status).toBe(204);
    });

    test("a session or API token begun before the reset is dead on arrival", async () => {
      const u = await user();
      const json = { name: "t", expiresInDays: 1, scopes: null };
      const { secret } = await readJson(await x.req("/api/tokens", { json, cookie: u.cookie }));
      const [row] = await x.app.sql`SELECT * FROM api_tokens WHERE user_id = ${u.id}`;
      const token = await linkFor(u);
      const [{ auth_epoch }] = await x.app.sql`SELECT auth_epoch FROM users WHERE id = ${u.id}`;
      expect((await reset(token)).status).toBe(204);
      // What a sign-in still checking the old password would create.
      const s = await createSession(x.app.sql, u.id, auth_epoch, { userAgent: null, ip: "x" });
      expect((await me(`quackui_session=${s}`)).status).toBe(401);
      // And a token whose creation finished after it.
      expect(await x.app.sql`SELECT 1 FROM api_tokens WHERE user_id = ${u.id}`).toHaveLength(0);
      await x.app.sql`INSERT INTO api_tokens ${x.app.sql(row)}`;
      const bearer = { headers: { authorization: `Bearer ${secret}` } };
      expect((await x.req("/api/auth/me", bearer)).status).toBe(401);
    });

    test("reads little before refusing", async () => {
      const r = await x.req("/api/auth/reset-password", {
        json: { token: "t".repeat(20_000), newPassword: "password-456" },
      });
      expect(r.status).toBe(413);
    });

    test("hashes only for a valid link", async () => {
      const hash = spyOn(Bun.password, "hash");
      await refused(await reset("made-up"));
      expect(hash).not.toHaveBeenCalled();
      hash.mockRestore();
    });
  });

  describe("choosing the destination", () => {
    const list = async (cookie = x.admin()) =>
      (await readJson(await x.req("/api/destinations", { cookie }))).destinations as Any[];
    const chosen = async () => (await list()).filter((d) => d.accountEmail).map((d) => d.id);

    test("moves, also when chosen at once, and is recorded; pending deliveries stay", async () => {
      const b = await makeDestination("Move B");
      const c = await makeDestination("Move C");
      const revision = async () =>
        (await x.app.sql`SELECT id, revision FROM delivery_destinations ORDER BY id`).map(
          (r: Any) => [r.id, r.revision],
        );
      const before = await revision();
      await x.app.sql`DELETE FROM audit_log`;
      expect((await choose(b.id)).status).toBe(200);
      expect(await chosen()).toEqual([b.id]);
      expect(await revision()).toEqual(before);
      const found = await entries("destination.update");
      expect(found.map((e) => [e.target_id, e.details.changes.accountEmail])).toEqual([
        [mail.id, { from: true, to: false }],
        [b.id, { from: false, to: true }],
      ]);
      expect((await choose(b.id)).status).toBe(200);
      expect(await entries("destination.update")).toHaveLength(2);
      const both = await Promise.all([choose(mail.id), choose(c.id)]);
      expect(both.map((r) => r.status)).toEqual([200, 200]);
      expect(await chosen()).toHaveLength(1);
    });

    test("waits for no schedule being saved with either destination", async () => {
      const b = await makeDestination("Busy B");
      await x.app.sql.begin(async (tx) => {
        await tx`SELECT 1 FROM delivery_destinations WHERE id IN (${mail.id}, ${b.id}) FOR SHARE`;
        expect((await choose(b.id)).status).toBe(200);
        expect((await choose(mail.id)).status).toBe(200);
      });
    });

    test("only email, only admins in a session; editors can't see it", async () => {
      expect((await choose(x.chat)).status).toBe(400);
      expect((await choose(x.hook)).status).toBe(400);
      expect((await choose(crypto.randomUUID())).status).toBe(404);
      const editor = await x.user("editor");
      expect((await choose(mail.id, false, editor.cookie)).status).toBe(403);
      for (const d of await list(editor.cookie)) expect(d).not.toHaveProperty("accountEmail");
      const { secret } = await readJson(
        await x.req("/api/tokens", {
          json: { name: "t", expiresInDays: 1, scopes: null },
          cookie: (await x.user("admin")).cookie,
        }),
      );
      const r = await x.req(`/api/destinations/${mail.id}/account-email`, {
        method: "PUT",
        json: { enabled: false },
        headers: { authorization: `Bearer ${secret}` },
      });
      expect(r.status).toBe(403);
      expect(await chosen()).toEqual([mail.id]);
    });

    test("deleting it stops account email", async () => {
      const d = await makeDestination("Short-lived");
      await choose(d.id);
      const r = await x.req(`/api/destinations/${d.id}`, { method: "DELETE", cookie: x.admin() });
      expect(r.status).toBe(204);
      expect((await readJson(await x.req("/api/auth/options"))).passwordReset).toBe(false);
    });
  });
});

describe.skipIf(!hasDb)("password reset email through the queue", () => {
  test("a request ends in an email", async () => {
    const x = await startDeliveryApp({}, { jobs: true });
    try {
      const u = await x.user("viewer");
      const json = { type: "email", name: "Account", config: x.emailConfig() };
      const { destination } = await readJson(
        await x.req("/api/destinations", { json, cookie: x.admin() }),
      );
      await x.req(`/api/destinations/${destination.id}/account-email`, {
        method: "PUT",
        json: { enabled: true },
        cookie: x.admin(),
      });
      const r = await x.req("/api/auth/forgot-password", { json: { email: u.email } });
      expect(r.status).toBe(204);
      await until(async () => x.smtp.mails.some((m) => m.to.includes(u.email)));
      const queue = await x.app.boss?.getQueue("auth.password-reset");
      expect(queue).toMatchObject({ retryLimit: 3, deleteAfterSeconds: 3600 });
    } finally {
      await x.close();
    }
  }, 60_000);
});
