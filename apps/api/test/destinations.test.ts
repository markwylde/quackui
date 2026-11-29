import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { ConfigError, loadConfig } from "../src/config.ts";
import { DestinationService } from "../src/delivery/destinations.ts";
import { loadMigrations, migrate } from "../src/migrate.ts";
import {
  type Any,
  type DeliveryApp,
  SIGNING,
  startDeliveryApp,
  type U,
} from "./delivery-fixture.ts";
import { freshDatabase, hasDb, readJson } from "./harness.ts";

describe("delivery settings", () => {
  const KEY = Buffer.from(new Uint8Array(32).fill(1)).toString("base64");

  test("defaults, with the key optional", () => {
    const c = loadConfig({});
    expect(c.secretKey).toBeNull();
    expect(c.deliveries).toEqual({
      concurrency: 2,
      timeoutMs: 30_000,
      maxAttachmentBytes: 10 * 1024 * 1024,
      webhookMaxBytes: 1024 * 1024,
      allowedHosts: [],
    });
    expect(loadConfig({ QUACKUI_SECRET_KEY: "" }).secretKey).toBeNull();
    expect(loadConfig({ QUACKUI_SECRET_KEY: ` ${KEY} ` }).secretKey?.byteLength).toBe(32);
    expect(
      loadConfig({ QUACKUI_DELIVERY_ALLOWED_HOSTS: "Hooks.Internal, other" }).deliveries
        .allowedHosts,
    ).toEqual(["hooks.internal", "other"]);
  });

  test("a malformed key stops startup without repeating it", () => {
    for (const bad of [
      "short",
      KEY.slice(0, 40),
      `${KEY}AAAA`,
      Buffer.alloc(16).toString("base64"),
      "z".repeat(64),
    ]) {
      try {
        loadConfig({ QUACKUI_SECRET_KEY: bad });
        throw new Error("accepted");
      } catch (err) {
        expect(err).toBeInstanceOf(ConfigError);
        expect((err as Error).message).toContain("QUACKUI_SECRET_KEY");
        expect((err as Error).message).not.toContain(bad);
      }
    }
    expect(() => loadConfig({ QUACKUI_DELIVERY_ALLOWED_HOSTS: "https://x/" })).toThrow(ConfigError);
    expect(() => loadConfig({ QUACKUI_DELIVERY_CONCURRENCY: "0" })).toThrow(ConfigError);
  });
});

describe.skipIf(!hasDb)("delivery migration", () => {
  test("keeps schedules and runs, and deliveries go with their run", async () => {
    const db = await freshDatabase();
    try {
      const { sql } = db;
      const all = loadMigrations();
      await migrate(
        sql,
        all.filter((m) => m.name < "0012"),
      );
      const [u] = await sql`INSERT INTO users (email, display_name, role, password_hash)
        VALUES ('a@x.io', 'A', 'editor', 'h') RETURNING id`;
      const [m] =
        await sql`INSERT INTO models (name, current_version) VALUES ('M', 1) RETURNING id`;
      const [f] = await sql`INSERT INTO folders (name) VALUES ('F') RETURNING id`;
      const [r] = await sql`INSERT INTO reports (name, model_id, folder_id, definition)
        VALUES ('R', ${m.id}, ${f.id}, '{}'::jsonb) RETURNING id`;
      const [s] = await sql`INSERT INTO report_schedules (report_id, name, cron, timezone, owner_id)
        VALUES (${r.id}, 'S', '0 7 * * *', 'UTC', ${u.id}) RETURNING id`;
      const run = async () =>
        (
          await sql`INSERT INTO report_runs (report_id, report_name, trigger, schedule_id, status,
            definition, report_revision, model_id)
            VALUES (${r.id}, 'R', 'schedule', ${s.id}, 'succeeded', '{}'::jsonb, 1, ${m.id}) RETURNING id`
        )[0].id as string;
      const old = await run();

      expect(await migrate(sql, all)).toContain("0012_delivery_alerts.sql");
      const [kept] = await sql`SELECT alert, alert_last_known, alert_blocked, config_rev, owner_id
        FROM report_schedules WHERE id = ${s.id}`;
      expect(kept).toEqual({
        alert: null,
        alert_last_known: null,
        alert_blocked: false,
        config_rev: 1,
        owner_id: u.id,
      });
      const [was] =
        await sql`SELECT delivery_plan, alert_result FROM report_runs WHERE id = ${old}`;
      expect(was).toEqual({ delivery_plan: null, alert_result: null });

      const [d] =
        await sql`INSERT INTO delivery_destinations (type, name) VALUES ('webhook', 'H') RETURNING id`;
      const [sd] = await sql`INSERT INTO schedule_deliveries (schedule_id, destination_id, position)
        VALUES (${s.id}, ${d.id}, 0) RETURNING id`;
      const add = async (runId: string) => {
        const [x] = await sql`
          INSERT INTO deliveries (run_id, trigger, schedule_delivery_id, schedule_delivery_revision,
            destination_id, destination_revision, destination_name, destination_type, content)
          VALUES (${runId}, 'schedule', ${sd.id}, 1, ${d.id}, 1, 'H', 'webhook', '{}'::jsonb) RETURNING id`;
        await sql`INSERT INTO delivery_attempts (delivery_id) VALUES (${x.id})`;
      };
      const left = async () => [
        (await sql`SELECT count(*)::int AS n FROM deliveries`)[0].n,
        (await sql`SELECT count(*)::int AS n FROM delivery_attempts`)[0].n,
      ];
      const second = await run();
      await add(old);
      await add(second);
      // A purged run takes its deliveries and attempts with it.
      await sql`DELETE FROM report_runs WHERE id = ${old}`;
      expect(await left()).toEqual([1, 1]);
      // A destination in use stays.
      const refused = await sql`DELETE FROM delivery_destinations WHERE id = ${d.id}`.then(
        () => false,
        () => true,
      );
      expect(refused).toBe(true);
      // So do deleted reports.
      await sql`DELETE FROM reports WHERE id = ${r.id}`;
      expect(await left()).toEqual([0, 0]);
      expect((await sql`SELECT count(*)::int AS n FROM schedule_deliveries`)[0].n).toBe(0);
      await sql`DELETE FROM delivery_destinations WHERE id = ${d.id}`;
    } finally {
      await db.drop();
    }
  });
});

describe.skipIf(!hasDb)("destinations", () => {
  let x: DeliveryApp;
  let editor: U;
  let viewer: U;
  const PASSWORD = "smtp-password-1";
  const SECRETS = [PASSWORD, "xoxb-secret-token", "url-token", SIGNING, "xoxb-new-token"];
  const printed: string[] = [];
  const spies: { mockRestore: () => void }[] = [];

  beforeAll(async () => {
    for (const m of ["log", "error", "warn"] as const)
      spies.push(
        spyOn(console, m).mockImplementation((...a: unknown[]) => {
          printed.push(a.map(String).join(" "));
        }),
      );
    x = await startDeliveryApp();
    editor = await x.user("editor");
    viewer = await x.user("viewer");
  }, 60_000);
  afterAll(async () => {
    await x?.close();
    for (const s of spies) s.mockRestore();
  });
  beforeEach(() => x.quiet());

  const create = (json: object, cookie = x.admin()) => x.req("/api/destinations", { json, cookie });
  const put = (id: string, json: object) =>
    x.req(`/api/destinations/${id}`, { method: "PUT", json, cookie: x.admin() });
  const errorOf = async (r: Response) => ({ status: r.status, ...(await readJson(r)).error });
  const list = async (cookie = x.admin()) =>
    readJson(await x.req("/api/destinations", { cookie })) as Promise<Any>;
  const name = () => `D ${crypto.randomUUID().slice(0, 8)}`;
  const email = (extra: object = {}, top: object = {}) => ({
    type: "email",
    name: name(),
    config: x.emailConfig({ tls: "implicit", username: "u", host: "mail.corp.example", ...extra }),
    ...top,
  });
  const made = async (json: object) => (await readJson(await create(json))).destination as Any;

  test("only admins manage; editors see names, types and whether enabled", async () => {
    const d = await made(email({}, { password: PASSWORD }));
    for (const u of [editor, viewer]) {
      expect((await create({ type: "slack", name: name(), token: "t" }, u.cookie)).status).toBe(
        403,
      );
      for (const [method, path] of [
        ["PUT", `/api/destinations/${d.id}`],
        ["DELETE", `/api/destinations/${d.id}`],
        ["POST", `/api/destinations/${d.id}/test`],
      ] as const)
        expect((await x.req(path, { method, json: {}, cookie: u.cookie })).status).toBe(403);
    }
    expect((await x.req("/api/destinations", { cookie: viewer.cookie })).status).toBe(403);
    const seen = (await list(editor.cookie)).destinations as Any[];
    for (const s of seen) expect(Object.keys(s).sort()).toEqual(["enabled", "id", "name", "type"]);
    expect(JSON.stringify(seen)).not.toContain("corp.example");
    const full = (await list()).destinations.find((r: Any) => r.id === d.id);
    expect(full).toMatchObject({
      email: { host: "mail.corp.example", tls: "implicit", username: "u" },
      secrets: { password: true },
      scheduleCount: 0,
    });
  });

  test("an admin's API token sees settings only with the admin scope", async () => {
    const d = await made(email({}, { password: PASSWORD }));
    const a = await x.user("admin");
    const seen = async (scopes: string[]) => {
      const json = { name: "t", expiresInDays: 1, scopes };
      const { secret } = await readJson(await x.req("/api/tokens", { json, cookie: a.cookie }));
      const headers = { authorization: `Bearer ${secret}` };
      return JSON.stringify(await readJson(await x.req("/api/destinations", { headers })));
    };
    const limited = await seen(["runs:read"]);
    expect(limited).toContain(d.id);
    expect(limited).not.toContain("corp.example");
    expect(await seen(["runs:read", "admin:read"])).toContain("corp.example");
    expect(await seen(["admin:write"])).toContain("corp.example");
    expect(await seen(["models:read"])).not.toContain(d.id);
  });

  test("a saved Slack token and webhook address are never read back", async () => {
    const { destinations } = await list();
    const chat = destinations.find((d: Any) => d.id === x.chat);
    const hook = destinations.find((d: Any) => d.id === x.hook);
    expect(chat.secrets).toEqual({ token: true });
    expect(hook).toMatchObject({
      host: "hooks.test",
      secrets: { address: true, signingSecret: true },
    });
    expect(JSON.stringify(hook)).not.toContain("/in");
    const stored = JSON.stringify(
      await x.app.sql`SELECT config, secrets FROM delivery_destinations`,
    );
    for (const s of SECRETS) expect(stored).not.toContain(s);
  });

  test("credentials without TLS, and half a pair, are refused", async () => {
    for (const bad of [
      email({ tls: "none" }, { password: PASSWORD }),
      email({ tls: "none" }),
      email({ username: null }, { password: PASSWORD }),
      email(),
    ])
      expect((await errorOf(await create(bad))).status).toBe(400);
    expect((await create(email({ tls: "none", username: null }))).status).toBe(201);
  });

  test("changes that could send a password somewhere new need it again", async () => {
    const json = email({}, { password: PASSWORD });
    const d = await made(json);
    const { password: _, ...kept } = json as Any;
    const change = (config: object) =>
      put(d.id, { ...kept, config: { ...kept.config, ...config } });
    for (const c of [
      { host: "other.example" },
      { port: 2525 },
      { username: "v" },
      { tls: "starttls" },
    ])
      expect(await errorOf(await change(c))).toMatchObject({
        status: 400,
        code: "secrets_required",
      });
    expect(await errorOf(await change({ tls: "none" }))).toMatchObject({ status: 400 });
    // Anything else keeps it.
    const r = await change({ fromName: "Reports", allowedDomains: ["Corp.Example"] });
    expect(r.status).toBe(200);
    expect((await readJson(r)).destination).toMatchObject({
      secrets: { password: true },
      email: { allowedDomains: ["corp.example"] },
    });
    // With the password any change is allowed; a stronger TLS mode needs nothing.
    expect(
      (
        await put(d.id, {
          ...kept,
          config: { ...kept.config, host: "other.example", tls: "starttls" },
          password: PASSWORD,
        })
      ).status,
    ).toBe(200);
    expect((await change({ host: "other.example", tls: "implicit" })).status).toBe(200);
    // Without a username there is no password left behind.
    const bare = await change({ host: "third.example", username: null });
    expect((await readJson(bare)).destination.secrets).toEqual({ password: false });
  });

  test("a webhook's new address needs the signing secret; http and credentials are refused", async () => {
    const hook = (extra: object) => ({ type: "webhook", name: name(), ...extra });
    for (const address of ["http://hooks.test/", "https://u:p@hooks.test/", "nope"])
      expect((await errorOf(await create(hook({ address, signingSecret: SIGNING })))).status).toBe(
        400,
      );
    expect((await create(hook({ address: "https://hooks.test/" }))).status).toBe(400);
    expect((await create(hook({ signingSecret: SIGNING }))).status).toBe(400);
    expect(
      (await create(hook({ address: "https://hooks.test/", signingSecret: "short" }))).status,
    ).toBe(400);
    const json = hook({ address: "https://hooks.test/in/url-token", signingSecret: SIGNING });
    const d = await made(json);
    const base = { type: "webhook", name: (json as Any).name };
    expect(
      await errorOf(await put(d.id, { ...base, address: "https://other.test/" })),
    ).toMatchObject({ status: 400, code: "secrets_required" });
    expect((await put(d.id, { ...base, enabled: false })).status).toBe(200);
    const moved = await put(d.id, {
      ...base,
      address: "https://other.test/",
      signingSecret: SIGNING,
    });
    expect((await readJson(moved)).destination.host).toBe("other.test");
  });

  test("names are unique, types fixed, ids checked", async () => {
    const d = await made({ type: "slack", name: name(), token: "t" });
    expect(
      await errorOf(await create({ type: "slack", name: d.name.toUpperCase(), token: "t" })),
    ).toMatchObject({
      status: 409,
      code: "name_taken",
    });
    expect(
      (
        await put(d.id, {
          type: "webhook",
          name: d.name,
          address: "https://a.b/",
          signingSecret: SIGNING,
        })
      ).status,
    ).toBe(400);
    expect((await put(crypto.randomUUID(), { type: "slack", name: "x", token: "t" })).status).toBe(
      404,
    );
    expect((await put("nope", { type: "slack", name: "x", token: "t" })).status).toBe(404);
    expect((await create({ type: "slack", name: "a\r\nb", token: "t" })).status).toBe(400);
  });

  test("a destination in use can't be deleted, but can be disabled", async () => {
    const d = await made({ type: "slack", name: name(), token: "t" });
    const report = await x.createReport(editor.cookie);
    const deliveries = [{ destinationId: d.id, channel: "#a" }];
    const a = await x.schedule(report, editor.cookie, { deliveries });
    await x.schedule(report, editor.cookie, { deliveries: [...deliveries, ...deliveries] });
    const del = () => x.req(`/api/destinations/${d.id}`, { method: "DELETE", cookie: x.admin() });
    const refused = await errorOf(await del());
    expect(refused).toMatchObject({ status: 409, code: "destination_in_use" });
    expect(refused.message).toContain("2 schedules");
    expect((await put(d.id, { type: "slack", name: d.name, enabled: false })).status).toBe(200);
    for (const s of [
      a,
      ...(
        await readJson(await x.req(`/api/reports/${report}/schedules`, { cookie: editor.cookie }))
      ).schedules,
    ])
      await x.req(`/api/schedules/${s.id}`, { method: "DELETE", cookie: editor.cookie });
    expect((await del()).status).toBe(204);
    expect((await del()).status).toBe(404);
  });

  describe("test messages", () => {
    const testIt = async (id: string, json: object = {}) => {
      const r = await x.req(`/api/destinations/${id}/test`, { json, cookie: x.admin() });
      return { status: r.status, ...(await readJson(r)) } as Any;
    };

    test("each type sends one with no report data", async () => {
      expect(await testIt(x.mail, { recipient: "Ann@X.io" })).toMatchObject({
        ok: true,
        category: null,
      });
      expect(x.mailTo("ann@x.io")?.headers).toContain("Subject: QuackUI test message");
      expect(await testIt(x.chat, { channel: "#a" })).toMatchObject({ ok: true });
      expect(x.net.received.at(-1)?.path).toBe("/api/chat.postMessage");
      expect(await testIt(x.hook)).toMatchObject({ ok: true });
      expect(x.hookBodies()[0]).toMatchObject({
        event: "test",
        report: null,
        run: null,
        schedule: null,
      });
      expect((await testIt(x.mail)).status).toBe(400);
      expect((await testIt(x.chat)).status).toBe(400);
      expect((await testIt(crypto.randomUUID())).status).toBe(404);
    });

    test("failures come back as categories, without the server's words", async () => {
      x.smtp.script((c) => (c.startsWith("RCPT") ? "550 host-7.internal says no" : null));
      const r = await testIt(x.mail, { recipient: "a@x.io" });
      expect(r).toMatchObject({ status: 200, ok: false, category: "rejected" });
      expect(JSON.stringify(r)).not.toContain("internal");
      x.net.hosts.set("hooks.test", [{ address: "169.254.169.254", family: 4 }]);
      expect(await testIt(x.hook)).toMatchObject({ ok: false, category: "blocked" });
      expect(x.net.dialed).toEqual([]);
    });

    test("the allowed domains apply", async () => {
      const d = await made({
        type: "email",
        name: name(),
        config: x.emailConfig({ allowedDomains: ["corp.example"] }),
      });
      expect((await testIt(d.id, { recipient: "a@other.example" })).status).toBe(400);
      expect(await testIt(d.id, { recipient: "a@corp.example" })).toMatchObject({ ok: true });
    });
  });

  test("without a valid key nothing is saved or used, and the error names the setting", async () => {
    const message = {
      deliveryId: crypto.randomUUID(),
      trigger: "test",
      report: null,
      schedule: null,
      run: null,
      link: null,
      note: "",
      incomplete: false,
      omitted: [],
      data: null,
    } as const;
    for (const secretKey of [null, new Uint8Array(32).fill(9)]) {
      const service = new DestinationService(
        x.app.sql,
        { ...x.app.config, secretKey },
        x.net.network,
      );
      for (const id of [x.mail, x.chat, x.hook]) {
        const row = await service.row(id);
        const err = await service.send(row as Any, "a@x.io", message as Any).catch((e) => e);
        expect(err).toMatchObject({ category: "configuration", temporary: false });
        expect(err.message).toContain("QUACKUI_SECRET_KEY");
        const saved = await service
          .update(
            id,
            {
              type: row?.type,
              name: row?.name,
              enabled: true,
              config: x.emailConfig({ port: 1 }),
            } as Any,
            editor.id,
            async () => {},
          )
          .catch((e) => e);
        if (row?.type !== "email" || !secretKey) expect(saved.code).toStartWith("secret_key_");
      }
      expect((await service.list(true)).missingSettings).toEqual(
        secretKey ? [] : ["QUACKUI_SECRET_KEY"],
      );
    }
    expect(x.net.received).toEqual([]);
    expect(x.smtp.mails).toEqual([]);
  });

  test("no response or log held a secret", async () => {
    await put(x.chat, { type: "slack", name: "Chat", token: "xoxb-new-token" });
    const all = JSON.stringify([await list(), await list(editor.cookie)]);
    // A refused request doesn't echo what it held either.
    const echoes = await (
      await create({
        type: "webhook",
        name: name(),
        address: "http://x/url-token",
        signingSecret: SIGNING,
      })
    ).text();
    const invalid = await (
      await create({ type: "slack", name: "", token: "xoxb-new-token" })
    ).text();
    for (const s of SECRETS) {
      expect(all).not.toContain(s);
      expect(echoes).not.toContain(s);
      expect(invalid).not.toContain(s);
      expect(printed.join("\n")).not.toContain(s);
    }
  });
});
