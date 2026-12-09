import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createHmac } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelDefinition } from "@quackui/shared";
import { makeDb } from "../../../packages/query/test/fixtures.ts";
import { embedViewer } from "../src/access/index.ts";
import { modelSnapshot, rowAccessFor } from "../src/access/rows.ts";
import { TOKEN_ROUTES } from "../src/auth/token-scopes.ts";
import { SecretBox } from "../src/delivery/secrets.ts";
import { createApp, rotateApp } from "../src/embed/apps.ts";
import { VIEWS_PER_ADDRESS } from "../src/embed/routes.ts";
import {
  checkClaims,
  decodeBase64url,
  parseToken,
  resolveAttributes,
  signatureValid,
} from "../src/embed/token.ts";
import { Limiter } from "../src/query/service.ts";
import { CANT_SHOW } from "../src/share/view.ts";
import { WRITE } from "./delivery-fixture.ts";
import { everyoneId, reviewAll, type SourcesApp, startSourcesApp } from "./fixtures.ts";
import { hasDb, readJson, settlePasswords } from "./harness.ts";

// biome-ignore lint/suspicious/noExplicitAny: test JSON
type Any = any;

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");

/** Signs claims the way a host's server would. */
function signToken(secret: string, claims: object, header: object = { alg: "HS256", typ: "JWT" }) {
  const input = `${b64(header)}.${b64(claims)}`;
  return `${input}.${createHmac("sha256", secret).update(input).digest("base64url")}`;
}

const APP = "11111111-1111-4111-8111-111111111111";
const now = () => Math.floor(Date.now() / 1000);

describe("embed tokens", () => {
  const claims = (over: object = {}) => ({
    iss: APP,
    report: "22222222-2222-4222-8222-222222222222",
    group: "33333333-3333-4333-8333-333333333333",
    sub: "user-42",
    iat: now(),
    exp: now() + 300,
    ...over,
  });

  test("a well-signed token verifies and its claims hold", () => {
    const parsed = parseToken(signToken("s3cret", claims()));
    expect(parsed).not.toBeNull();
    expect(signatureValid("s3cret", parsed as Any)).toBe(true);
    expect(signatureValid("other", parsed as Any)).toBe(false);
    expect(checkClaims(parsed?.payload, now(), APP).ok).toBe(true);
  });

  test("a wrong-length signature is refused before comparing", () => {
    const t = signToken("s3cret", claims());
    const short = `${t.split(".").slice(0, 2).join(".")}.AAAA`;
    expect(signatureValid("s3cret", parseToken(short) as Any)).toBe(false);
  });

  test("only HS256, no crit, typ JWT or absent", () => {
    for (const header of [
      { alg: "none" },
      { alg: "HS512" },
      { alg: "RS256" },
      { alg: "HS256", typ: "JOSE" },
      { alg: "HS256", crit: ["exp"] },
    ])
      expect(parseToken(signToken("s", claims(), header))).toBeNull();
    expect(parseToken(signToken("s", claims(), { alg: "HS256" }))).not.toBeNull();
  });

  test("strict base64url", () => {
    expect(decodeBase64url("YQ")).toEqual(new Uint8Array([97]));
    expect(decodeBase64url("YQ==")).toBeNull();
    expect(decodeBase64url("Y+")).toBeNull();
    // Non-canonical: trailing bits set.
    expect(decodeBase64url("YR")).toBeNull();
    const t = signToken("s", claims());
    expect(parseToken(`${t}=`)).toBeNull();
    expect(parseToken(`${t}.x`)).toBeNull();
    expect(parseToken("x".repeat(9000))).toBeNull();
  });

  test("lifetime, future iat, skew and expiry", () => {
    const t = now();
    const check = (over: object, at = t) => checkClaims(claims(over), at, APP);
    expect(check({ iat: t, exp: t + 600 }).ok).toBe(true);
    expect(check({ iat: t, exp: t + 601 })).toEqual({ ok: false, reason: "invalid" });
    expect(check({ iat: t, exp: t })).toEqual({ ok: false, reason: "invalid" });
    expect(check({ iat: t + 365 * 86400, exp: t + 365 * 86400 + 300 })).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(check({ iat: t + 50, exp: t + 300 }).ok).toBe(true);
    expect(check({ iat: t - 400, exp: t - 30 }).ok).toBe(true);
    expect(check({ iat: t - 400, exp: t - 61 })).toEqual({ ok: false, reason: "expired" });
  });

  test("the token's app must be the page's", () => {
    expect(checkClaims(claims(), now(), "44444444-4444-4444-8444-444444444444")).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  test("the README's signing example makes tokens that verify", async () => {
    const readme = await Bun.file(join(import.meta.dir, "../../../README.md")).text();
    const section = readme.slice(readme.indexOf("## Embedding"));
    const code = /```js\n([\s\S]*?)```/.exec(section)?.[1];
    if (!code) throw new Error("no example");
    const file = join(tmpdir(), `embed-example-${crypto.randomUUID()}.mjs`);
    await Bun.write(file, code);
    const { embedToken } = (await import(file)) as {
      embedToken: (secret: string, claims: object) => string;
    };
    const parsed = parseToken(embedToken("s3cret", claims()));
    expect(parsed).not.toBeNull();
    expect(signatureValid("s3cret", parsed as Any)).toBe(true);
    expect(checkClaims(parsed?.payload, now(), APP).ok).toBe(true);
  });

  test("attributes by name, of the right kind, at most 1,000", () => {
    const defined = [
      { id: "a1", name: "Region", kind: "text" as const },
      { id: "a2", name: "Level", kind: "number" as const },
    ];
    expect(resolveAttributes({ region: ["UK", "UK", "IE"], LEVEL: [3] }, defined)).toEqual([
      { id: "a1", kind: "text", name: "Region", vals: ["IE", "UK"] },
      { id: "a2", kind: "number", name: "Level", vals: [3] },
    ]);
    expect(resolveAttributes({ Level: ["abc"] }, defined)).toBeNull();
    expect(resolveAttributes({ Level: [1.5] }, defined)).toBeNull();
    expect(resolveAttributes({ Unknown: ["x"] }, defined)).toBeNull();
    expect(resolveAttributes({ Region: ["a"], region: ["b"] }, defined)).toBeNull();
    expect(resolveAttributes({ Region: [] }, defined)).toEqual([
      { id: "a1", kind: "text", name: "Region", vals: [] },
    ]);
    expect(resolveAttributes(undefined, defined)).toEqual([]);
  });
});

const D = (t: string, c: string) => `d:hr.main.${t}.${c}`;
const team = D("people", "team");
const email = D("people", "email");
const salary = "m:hr.main.pay.salary.sum";
const KEY = Buffer.alloc(32, 7).toString("base64");

describe.skipIf(!hasDb)("embedding", () => {
  let app: SourcesApp;
  let source: string;
  let model: string;
  let folder: string;
  let hidden: string;
  let report: string;
  let privateReport: string;
  let everyone: string;
  let hr: string;
  let other: string;
  let attribute: string;
  let editor: string;

  const call = async (method: string, path: string, cookie: string, json?: unknown) => {
    const res = await app.req(path, { method, cookie, ...(json === undefined ? {} : { json }) });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : null) as Any };
  };
  const admin = () => app.admin;
  async function ok<T extends { status: number; body: Any }>(p: Promise<T>): Promise<T> {
    const r = await p;
    if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
    return r;
  }
  async function group(name: string): Promise<string> {
    return (await ok(call("POST", "/api/groups", admin(), { name }))).body.group.id;
  }
  async function newReport(folderId: string, blocks: object[]): Promise<string> {
    const r = await ok(
      call("POST", "/api/reports", admin(), {
        name: `R ${crypto.randomUUID().slice(0, 6)}`,
        modelId: model,
        folderId,
        ...WRITE,
        definition: { filters: [], blocks },
      }),
    );
    return r.body.report.id;
  }
  async function newApp(over: object = {}) {
    const r = await ok(
      call("POST", "/api/embed/apps", admin(), {
        name: `Portal ${crypto.randomUUID().slice(0, 6)}`,
        origins: ["https://portal.example.com"],
        groupIds: [hr],
        ...over,
      }),
    );
    return { id: r.body.app.id as string, secret: r.body.secret as string, app: r.body.app };
  }
  const token = (a: { id: string; secret: string }, over: object = {}) =>
    signToken(a.secret, {
      iss: a.id,
      report,
      group: hr,
      sub: "user-42",
      iat: now(),
      exp: now() + 300,
      attributes: { Team: ["Ops"] },
      ...over,
    });
  async function view(appId: string, t: string, ip?: string) {
    const res = await app.req("/api/embed/view", {
      json: { app: appId, token: t },
      ...(ip ? { headers: { "x-forwarded-for": ip } } : {}),
    });
    return { res, status: res.status, body: (await res.json()) as Any };
  }
  const rows = (body: Any) =>
    ((body.blocks.s.results?.main.rows ?? []) as Any[][]).map((r) => r[0]).sort();
  const audits = async (action: string) =>
    (await app.sql`SELECT action, actor_kind, actor_id, target_id, ip, details::text AS details
      FROM audit_log WHERE action = ${action} ORDER BY id`) as Any[];

  beforeAll(async () => {
    app = await startSourcesApp({ QUACKUI_SECRET_KEY: KEY }, false);
    await makeDb(join(app.dataDir, "hr.duckdb"), [
      "CREATE TABLE people (id INTEGER PRIMARY KEY, email VARCHAR UNIQUE, team VARCHAR)",
      "INSERT INTO people VALUES (1, 'secret-a@x.io', 'Ops'), (2, 'secret-b@x.io', 'Dev')",
      "CREATE TABLE pay (person_id INTEGER REFERENCES people(id), salary INTEGER)",
      "INSERT INTO pay VALUES (1, 111111), (2, 222222)",
    ]);
    await app.sources.run();
    source = (await call("GET", "/api/sources", admin())).body.sources[0].id;
    const d = (
      await call("POST", "/api/models/draft", admin(), { sources: [{ sourceId: source }] })
    ).body;
    model = (
      await ok(
        call("POST", "/api/models", admin(), {
          name: "HR",
          sources: d.sources,
          definition: reviewAll(d.definition) as ModelDefinition,
          ...WRITE,
        }),
      )
    ).body.model.id;
    everyone = await everyoneId(app);
    hr = await group("HR");
    other = await group("Other");
    await ok(call("PUT", `/api/models/${model}/grants`, admin(), { groupIds: [hr, other] }));
    folder = (await ok(call("POST", "/api/folders", admin(), { name: "Embedded" }))).body.folder.id;
    await ok(
      call("PUT", `/api/folders/${folder}/grants`, admin(), {
        grants: [
          { groupId: hr, level: "view" },
          { groupId: other, level: "view" },
        ],
      }),
    );
    hidden = (await ok(call("POST", "/api/folders", admin(), { name: "Private" }))).body.folder.id;
    report = await newReport(folder, [
      { id: "s", type: "table", title: "Pay", columns: [team, salary] },
      { id: "e", type: "table", title: "Emails", columns: [email] },
    ]);
    privateReport = await newReport(hidden, [{ id: "s", type: "table", columns: [team, salary] }]);
    attribute = (await ok(call("POST", "/api/attributes", admin(), { name: "Team", kind: "text" })))
      .body.attribute.id;
    await ok(
      call("PUT", `/api/models/${model}/row-rules/${hr}`, admin(), {
        conditions: [{ dimension: team, attribute }],
      }),
    );
    await ok(call("PUT", `/api/models/${model}/row-security`, admin(), { enabled: true }));
    const mail = `editor-${crypto.randomUUID().slice(0, 8)}@x.io`;
    await ok(
      call("POST", "/api/users", admin(), {
        email: mail,
        displayName: mail,
        role: "editor",
        password: "password-123",
      }),
    );
    await settlePasswords(app.sql);
    editor = (await app.login(mail, "password-123")).cookie ?? "";
  }, 60_000);
  afterAll(() => app?.close());
  beforeEach(async () => {
    await app.sql`DELETE FROM login_attempts`;
    await app.sql`DELETE FROM embed_apps`;
    await call("PUT", `/api/sources/${source}/column-security`, admin(), {
      schema: "main",
      table: "people",
      column: "email",
      grants: null,
    });
  });

  test("the access key and rows follow the token's attribute values", async () => {
    const snapshot = await modelSnapshot(app.sql, model);
    if (!snapshot) throw new Error("no model");
    const of = (vals: string[]) =>
      rowAccessFor(
        app.sql,
        embedViewer(hr, [{ id: attribute, kind: "text", vals }]),
        model,
        snapshot,
      );
    const ops = await of(["Ops"]);
    const dev = await of(["Dev"]);
    expect(ops.scope).toBe("limited");
    expect(ops.accessKey).not.toBe(dev.accessKey);
    expect((await of([])).scope).toBe("none");
    const none = await rowAccessFor(app.sql, embedViewer(hr, []), model, snapshot);
    expect(none.scope).toBe("none");
  });

  test("only admins with a session manage apps; secrets are shown once and stored sealed", async () => {
    expect((await call("GET", "/api/embed/apps", editor)).status).toBe(403);
    expect(
      (
        await call("POST", "/api/embed/apps", editor, {
          name: "X",
          origins: ["https://a.example"],
          groupIds: [hr],
        })
      ).status,
    ).toBe(403);
    expect(Object.keys(TOKEN_ROUTES).filter((r) => r.includes("/embed"))).toEqual([]);
    const made = await newApp({ name: "Portal" });
    expect(made.secret.length).toBeGreaterThanOrEqual(43);
    expect(made.app).toMatchObject({
      name: "Portal",
      origins: ["https://portal.example.com"],
      groups: [{ id: hr, name: "HR" }],
      lastUsedAt: null,
    });
    const listed = JSON.stringify((await call("GET", "/api/embed/apps", admin())).body);
    expect(listed).toContain("Portal");
    expect(listed).not.toContain(made.secret);
    const [row] = await app.sql`SELECT * FROM embed_apps WHERE id = ${made.id}`;
    expect(JSON.stringify(row)).not.toContain(made.secret);
    expect(row.secret_sealed).toStartWith("v1:");
    const entry = (await audits("embed.create")).at(-1);
    expect(entry.target_id).toBe(made.id);
    expect(entry.details).not.toContain(made.secret);
    const dup = await call("POST", "/api/embed/apps", admin(), {
      name: "PORTAL",
      origins: ["https://a.example"],
      groupIds: [hr],
    });
    expect([dup.status, dup.body.error.code]).toEqual([409, "embed_app_name_taken"]);
  });

  test("groups must exist and not be Everyone; origins must be origins", async () => {
    for (const groupIds of [[everyone], ["00000000-0000-4000-8000-000000000099"]]) {
      const r = await call("POST", "/api/embed/apps", admin(), {
        name: "X",
        origins: ["https://a.example"],
        groupIds,
      });
      expect([r.status, r.body.error.code]).toEqual([400, "embed_group_not_allowed"]);
    }
    for (const origins of [["https://a.example/path"], ["http://a.example"], []]) {
      const r = await call("POST", "/api/embed/apps", admin(), {
        name: "X",
        origins,
        groupIds: [hr],
      });
      expect(r.status).toBe(400);
    }
    expect((await call("GET", "/api/embed/apps", admin())).body.apps).toEqual([]);
  });

  test("without a secret key, apps can't be created", async () => {
    try {
      await createApp(
        app.sql,
        new SecretBox(null),
        { id: crypto.randomUUID() },
        { name: "X", origins: ["https://a.example"], groupIds: [hr] },
        async () => {},
      );
      throw new Error("created");
    } catch (err) {
      expect((err as Any).code).toBe("secret_key_missing");
      expect((err as Error).message).toContain("embedding");
    }
  });

  test("without a secret key, secrets can't be rotated either: 409", async () => {
    const a = await newApp();
    try {
      await rotateApp(app.sql, new SecretBox(null), a.id, async () => {});
      throw new Error("rotated");
    } catch (err) {
      expect([(err as Any).status, (err as Any).code]).toEqual([409, "secret_key_missing"]);
    }
  });

  test("at most 100 apps; names are unique on rename too", async () => {
    const a = await newApp({ name: "Unique one" });
    const b = await newApp();
    const taken = await call("PATCH", `/api/embed/apps/${b.id}`, admin(), { name: "UNIQUE ONE" });
    expect([taken.status, taken.body.error.code]).toEqual([409, "embed_app_name_taken"]);
    const [{ n }] = await app.sql`SELECT count(*)::int AS n FROM embed_apps`;
    await app.sql`INSERT INTO embed_apps (name, origins, secret_sealed)
      SELECT 'filler ' || i, '["https://a.example"]'::jsonb, 'v1:x'
      FROM generate_series(1, ${100 - n}) i`;
    const full = await call("POST", "/api/embed/apps", admin(), {
      name: "One more",
      origins: ["https://a.example"],
      groupIds: [hr],
    });
    expect([full.status, full.body.error.code]).toEqual([409, "embed_app_limit"]);
    await app.sql`DELETE FROM embed_apps WHERE name LIKE 'filler %'`;
    await ok(call("DELETE", `/api/embed/apps/${a.id}`, admin()));
  });

  test("a token shows the report with the rows its attributes allow", async () => {
    const a = await newApp();
    const shown = await view(a.id, token(a));
    expect(shown.status).toBe(200);
    expect(shown.res.headers.get("cache-control")).toBe("no-store");
    expect(rows(shown.body)).toEqual(["Ops"]);
    expect(shown.body.rowScope).toBe("limited");
    expect(JSON.stringify(shown.body)).not.toContain("222222");
    const dev = await view(a.id, token(a, { attributes: { team: ["Dev"] } }));
    expect(rows(dev.body)).toEqual(["Dev"]);
    const none = await view(a.id, token(a, { attributes: undefined }));
    expect([none.body.rowScope, rows(none.body)]).toEqual(["none", []]);
    await view(a.id, token(a), "198.51.100.7");
    const entry = (await audits("embed.view")).at(-1);
    expect(entry.ip).toBe("198.51.100.7");
    expect(entry.actor_kind).not.toBe("user");
    expect(entry.actor_id).toBeNull();
    expect(JSON.parse(entry.details)).toMatchObject({
      reportId: report,
      group: "HR",
      user: "user-42",
    });
    // Attribute names, never their values.
    const withValues = (await audits("embed.view")).find((e) => e.details.includes("attributes"));
    expect(JSON.parse(withValues.details).attributes).toEqual(["Team"]);
    expect(withValues.details).not.toContain("Ops");
    const [used] = await app.sql`SELECT last_used_at FROM embed_apps WHERE id = ${a.id}`;
    expect(used.last_used_at).not.toBeNull();
  });

  test("a shown embed counts a view of its report; a refused token doesn't", async () => {
    const a = await newApp();
    const views = async () => {
      await app.runs.usage.flush();
      const [r] = await app.sql`SELECT COALESCE(sum(views), 0)::int AS n FROM report_usage_days
        WHERE report_id = ${report}`;
      return r.n as number;
    };
    const before = await views();
    expect((await view(a.id, "not-a-token")).status).toBe(401);
    expect((await view(a.id, token(a, { iat: now() - 500, exp: now() - 120 }))).status).toBe(401);
    expect(await views()).toBe(before);
    expect((await view(a.id, token(a))).status).toBe(200);
    expect(await views()).toBe(before + 1);
    // A count that can't be stored doesn't stop the embed.
    const spy = spyOn(app.runs.usage as Any, "write").mockImplementation(() =>
      Promise.reject(new Error("database down")),
    );
    try {
      expect((await view(a.id, token(a))).status).toBe(200);
    } finally {
      spy.mockRestore();
    }
    expect(await views()).toBe(before + 1);
  });

  test("several views of one app at once all load", async () => {
    const a = await newApp();
    const all = await Promise.all([1, 2, 3, 4].map(() => view(a.id, token(a))));
    expect(all.map((v) => v.status)).toEqual([200, 200, 200, 200]);
    const [used] = await app.sql`SELECT last_used_at FROM embed_apps WHERE id = ${a.id}`;
    expect(used.last_used_at).not.toBeNull();
  });

  test("a group the app doesn't list is not found, before attributes are read", async () => {
    const a = await newApp();
    const t = token(a, { group: other, attributes: { Unknown: ["x"] } });
    const r = await view(a.id, t);
    expect([r.status, r.body.error.code]).toEqual([404, "embed_not_found"]);
  });

  test("bad tokens get one invalid answer; expired ones say so", async () => {
    const a = await newApp();
    const b = await newApp();
    const bodies = new Set<string>();
    for (const [appId, t] of [
      [
        a.id,
        signToken("wrong", { iss: a.id, report, group: hr, sub: "u", iat: now(), exp: now() + 60 }),
      ],
      [
        "00000000-0000-4000-8000-000000000099",
        token({ id: "00000000-0000-4000-8000-000000000099", secret: a.secret }),
      ],
      [b.id, token(a)],
      [a.id, token(a, { iat: now(), exp: now() + 1800 })],
      [a.id, token(a, { iat: now() + 86400, exp: now() + 86400 + 60 })],
      [a.id, token(a, { attributes: { Unknown: ["x"] } })],
      [a.id, token(a, { attributes: { Team: [1] } })],
      [a.id, "not-a-token"],
    ] as [string, string][]) {
      const r = await view(appId, t);
      expect(r.status).toBe(401);
      bodies.add(JSON.stringify(r.body));
    }
    expect(bodies.size).toBe(1);
    expect(JSON.parse([...bodies][0] ?? "{}").error.code).toBe("embed_token_invalid");
    const old = await view(a.id, token(a, { iat: now() - 500, exp: now() - 120 }));
    expect([old.status, old.body.error.code]).toEqual([401, "embed_token_expired"]);
    expect((await audits("embed.view")).filter((e) => e.target_id === a.id)).toEqual([]);
  });

  test("a group the app doesn't list, or a report the group can't see, is not found", async () => {
    const a = await newApp();
    const notListed = await view(a.id, token(a, { group: other }));
    expect([notListed.status, notListed.body.error.code]).toEqual([404, "embed_not_found"]);
    const hiddenReport = await view(a.id, token(a, { report: privateReport }));
    expect([hiddenReport.status, hiddenReport.body.error.code]).toEqual([404, "embed_not_found"]);
    const unknown = await view(a.id, token(a, { report: "00000000-0000-4000-8000-000000000099" }));
    expect(unknown.body).toEqual(hiddenReport.body);
  });

  test("a hidden column's block can't be shown; the others can", async () => {
    await ok(
      call("PUT", `/api/sources/${source}/column-security`, admin(), {
        schema: "main",
        table: "people",
        column: "email",
        grants: [],
      }),
    );
    const a = await newApp();
    const r = await view(a.id, token(a));
    expect(r.body.blocks.e).toEqual({ status: "unavailable", message: CANT_SHOW });
    expect(rows(r.body)).toEqual(["Ops"]);
    expect(JSON.stringify(r.body)).not.toContain("secret-a");
  });

  test("changing origins, rotating and deleting", async () => {
    const a = await newApp();
    const frame = (id: string) => call("GET", `/api/embed/apps/${id}/frame`, "");
    expect((await frame(a.id)).body).toEqual({ origins: ["https://portal.example.com"] });
    const changed = await ok(
      call("PATCH", `/api/embed/apps/${a.id}`, admin(), {
        origins: ["https://b.example", "http://localhost:5173"],
      }),
    );
    expect(changed.body.app.origins).toEqual(["http://localhost:5173", "https://b.example"]);
    expect((await frame(a.id)).body.origins).toEqual([
      "http://localhost:5173",
      "https://b.example",
    ]);
    expect(JSON.parse((await audits("embed.update")).at(-1).details).changes.origins).toBeTruthy();
    const before = token(a);
    const rotated = await ok(call("POST", `/api/embed/apps/${a.id}/rotate`, admin()));
    expect(rotated.body.secret).not.toBe(a.secret);
    expect((await view(a.id, before)).status).toBe(401);
    expect((await view(a.id, token({ id: a.id, secret: rotated.body.secret }))).status).toBe(200);
    expect((await audits("embed.rotate")).at(-1).target_id).toBe(a.id);
    await ok(call("DELETE", `/api/embed/apps/${a.id}`, admin()));
    expect((await frame(a.id)).status).toBe(404);
    expect((await frame("not-a-uuid")).status).toBe(404);
    expect((await view(a.id, token({ id: a.id, secret: rotated.body.secret }))).status).toBe(401);
  });

  test("deleting a group removes it from apps", async () => {
    const temp = await group(`Temp ${crypto.randomUUID().slice(0, 6)}`);
    const a = await newApp({ groupIds: [hr, temp] });
    await ok(call("DELETE", `/api/groups/${temp}`, admin()));
    const [listed] = (await call("GET", "/api/embed/apps", admin())).body.apps;
    expect(listed.groups.map((g: Any) => g.id)).toEqual([hr]);
    expect((await view(a.id, token(a, { group: temp }))).status).toBe(404);
  });

  test("changes during a view release nothing", async () => {
    const a = await newApp();
    const real = app.exports.fromShare.bind(app.exports);
    const during = async (change: () => Promise<unknown>, t = token(a)) => {
      app.exports.fromShare = async (...args) => {
        const out = await real(...args);
        await change();
        return out;
      };
      try {
        return await view(a.id, t);
      } finally {
        app.exports.fromShare = real;
      }
    };
    const edited = await during(
      () => app.sql`UPDATE reports SET revision = revision + 1 WHERE id = ${report}`,
    );
    expect([edited.status, edited.body.error.code]).toEqual([503, "embed_busy"]);
    expect(edited.res.headers.get("retry-after")).toBe("10");
    expect(JSON.stringify(edited.body)).not.toContain("111111");
    const ruled = await during(() =>
      call("PUT", `/api/models/${model}/row-rules/${hr}`, admin(), { unrestricted: true }),
    );
    expect(ruled.status).toBe(503);
    await ok(
      call("PUT", `/api/models/${model}/row-rules/${hr}`, admin(), {
        conditions: [{ dimension: team, attribute }],
      }),
    );
    const ungranted = await during(() =>
      call("PUT", `/api/folders/${folder}/grants`, admin(), {
        grants: [{ groupId: other, level: "view" }],
      }),
    );
    expect([ungranted.status, ungranted.body.error.code]).toEqual([404, "embed_not_found"]);
    await ok(
      call("PUT", `/api/folders/${folder}/grants`, admin(), {
        grants: [
          { groupId: hr, level: "view" },
          { groupId: other, level: "view" },
        ],
      }),
    );
    const rotated = await during(() => call("POST", `/api/embed/apps/${a.id}/rotate`, admin()));
    expect([rotated.status, rotated.body.error.code]).toEqual([401, "embed_token_invalid"]);
    expect((await audits("embed.view")).filter((e) => e.target_id === a.id)).toEqual([]);
  });

  test("an app deleted during a view releases nothing", async () => {
    const a = await newApp();
    const real = app.exports.fromShare.bind(app.exports);
    app.exports.fromShare = async (...args) => {
      const out = await real(...args);
      await call("DELETE", `/api/embed/apps/${a.id}`, admin());
      return out;
    };
    try {
      const r = await view(a.id, token(a));
      expect([r.status, r.body.error.code]).toEqual([401, "embed_token_invalid"]);
    } finally {
      app.exports.fromShare = real;
    }
  });

  test("a full embed pool says busy, while share views keep their own", async () => {
    const a = await newApp();
    const acquire = app.exports.embeds.acquire.bind(app.exports.embeds);
    const full = new Limiter(0, 0);
    app.exports.embeds.acquire = (...args) => full.acquire(...args);
    try {
      const r = await view(a.id, token(a));
      expect([r.status, r.body.error.code]).toEqual([503, "embed_busy"]);
      expect(r.res.headers.get("retry-after")).toBe("10");
      expect(app.exports.shares.running).toBe(0);
    } finally {
      app.exports.embeds.acquire = acquire;
    }
    expect((await view(a.id, token(a))).status).toBe(200);
  });

  test("renaming an attribute breaks tokens that use the old name", async () => {
    const a = await newApp();
    await ok(call("PATCH", `/api/attributes/${attribute}`, admin(), { name: "Squad" }));
    try {
      const old = await view(a.id, token(a));
      expect([old.status, old.body.error.code]).toEqual([401, "embed_token_invalid"]);
      const renamed = await view(a.id, token(a, { attributes: { Squad: ["Ops"] } }));
      expect(rows(renamed.body)).toEqual(["Ops"]);
    } finally {
      await ok(call("PATCH", `/api/attributes/${attribute}`, admin(), { name: "Team" }));
    }
  });

  test("views are limited per app and address", async () => {
    const a = await newApp();
    const ip = "203.0.113.9";
    await app.sql`INSERT INTO login_attempts (key)
      SELECT ${`embed-view:${a.id}:${ip}`} FROM generate_series(1, ${VIEWS_PER_ADDRESS})`;
    const r = await view(a.id, token(a), ip);
    expect(r.status).toBe(429);
    expect((await view(a.id, token(a), "203.0.113.10")).status).toBe(200);
  });

  test("a session sent with a view changes nothing", async () => {
    const a = await newApp();
    const res = await app.req("/api/embed/view", {
      json: { app: a.id, token: token(a, { attributes: undefined }) },
      cookie: admin(),
    });
    const body = await readJson(res);
    expect(body.rowScope).toBe("none");
  });
});
