import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { join } from "node:path";
import type { ModelDefinition } from "@quackui/shared";
import { makeDb } from "../../../packages/query/test/fixtures.ts";
import { linkViewer } from "../src/access/index.ts";
import { modelSnapshot, rowAccessFor } from "../src/access/rows.ts";
import { beginAttempts, forgiveAttempt } from "../src/auth/ratelimit.ts";
import { hashToken } from "../src/auth/session.ts";
import { cleanupShareLinks } from "../src/share/links.ts";
import {
  admissions,
  PASSWORD_FAILURES_PER_ADDRESS,
  PASSWORD_FAILURES_PER_LINK,
  VIEWS_PER_ADDRESS,
} from "../src/share/routes.ts";
import { CANT_SHOW } from "../src/share/view.ts";
import { WRITE } from "./delivery-fixture.ts";
import {
  everyoneId,
  reviewAll,
  type SourcesApp,
  sharedFolder,
  startSourcesApp,
} from "./fixtures.ts";
import { hasDb, readJson, settlePasswords } from "./harness.ts";

const D = (t: string, c: string) => `d:hr.main.${t}.${c}`;
const email = D("people", "email");
const team = D("people", "team");
const salary = "m:hr.main.pay.salary.sum";
const days = "m:hr.main.pay.days.sum";
// biome-ignore lint/suspicious/noExplicitAny: test JSON
type Any = any;
type U = { id: string; email: string; cookie: string };
const UNKNOWN = "00000000-0000-4000-8000-000000000099";

describe.skipIf(!hasDb)("share links", () => {
  let app: SourcesApp;
  let source: string;
  let model: string;
  let folder: string;
  let report: string;
  let everyone: string;
  let hr: string;
  let other: string;
  let boss: U; // editor in HR
  let staff: U; // editor, Everyone only
  let reader: U; // viewer, Everyone only

  const req = (path: string, init: RequestInit & { json?: unknown; cookie?: string } = {}) =>
    app.req(path, init);
  const call = async (method: string, path: string, cookie: string, json?: unknown) => {
    const res = await req(path, { method, cookie, ...(json === undefined ? {} : { json }) });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : null) as Any };
  };
  const admin = () => app.admin;
  async function user(role: "admin" | "editor" | "viewer"): Promise<U> {
    const mail = `${role}-${crypto.randomUUID().slice(0, 8)}@x.io`;
    const r = await req("/api/users", {
      json: { email: mail, displayName: mail, role, password: "password-123" },
      cookie: admin(),
    });
    const { user: u } = await readJson(r);
    await settlePasswords(app.sql);
    return { id: u.id, email: mail, cookie: (await app.login(mail, "password-123")).cookie ?? "" };
  }
  async function group(name: string, members: U[]): Promise<string> {
    const id = (await call("POST", "/api/groups", admin(), { name })).body.group.id;
    for (const m of members)
      await call("POST", `/api/groups/${id}/members`, admin(), { userId: m.id });
    return id;
  }
  const protect = (
    table: string,
    column: string,
    grants: Record<string, "full" | "masked"> | null,
  ) =>
    call("PUT", `/api/sources/${source}/column-security`, admin(), {
      schema: "main",
      table,
      column,
      grants: grants && Object.entries(grants).map(([groupId, level]) => ({ groupId, level })),
    });
  const enable = (enabled = true) => call("PUT", "/api/share-settings", admin(), { enabled });
  const grantModel = (groupIds: string[]) =>
    call("PUT", `/api/models/${model}/grants`, admin(), { groupIds });
  async function newReport(definition: object): Promise<string> {
    const r = await call("POST", "/api/reports", admin(), {
      name: `R ${crypto.randomUUID().slice(0, 6)}`,
      modelId: model,
      folderId: folder,
      ...WRITE,
      definition,
    });
    if (r.status !== 201) throw new Error(JSON.stringify(r.body));
    return r.body.report.id;
  }
  const create = (who: { cookie: string }, over: object = {}, id = report) =>
    call("POST", `/api/reports/${id}/share-links`, who.cookie, {
      name: "Partner",
      expiresInDays: 7,
      groupId: everyone,
      ...over,
    });
  async function link(over: object = {}, who: { cookie: string } = boss, id = report) {
    const r = await create(who, over, id);
    if (r.status !== 201) throw new Error(`create ${r.status} ${JSON.stringify(r.body)}`);
    return { id: r.body.link.id as string, secret: r.body.secret as string, link: r.body.link };
  }
  async function view(secret: string, password?: string, ip?: string) {
    const res = await req("/api/share/view", {
      json: { secret, ...(password === undefined ? {} : { password }) },
      ...(ip ? { headers: { "x-forwarded-for": ip } } : {}),
    });
    return { res, status: res.status, body: (await res.json()) as Any };
  }
  const audits = async (action: string) =>
    (await app.sql`SELECT action, outcome, actor_kind, target_id, details::text AS details
      FROM audit_log WHERE action = ${action} ORDER BY id`) as Any[];
  const list = async (who: { cookie: string }, id = report) =>
    (await call("GET", `/api/reports/${id}/share-links`, who.cookie)).body;

  beforeAll(async () => {
    app = await startSourcesApp({}, false);
    await makeDb(join(app.dataDir, "hr.duckdb"), [
      "CREATE TABLE people (id INTEGER PRIMARY KEY, email VARCHAR UNIQUE, team VARCHAR)",
      "INSERT INTO people VALUES (1, 'secret-a@x.io', 'Ops'), (2, 'secret-b@x.io', 'Dev')",
      "CREATE TABLE pay (person_id INTEGER REFERENCES people(id), salary INTEGER, days INTEGER)",
      "INSERT INTO pay VALUES (1, 111111, 5), (2, 222222, 7)",
    ]);
    await app.sources.run();
    const { sources } = (await call("GET", "/api/sources", admin())).body;
    source = sources[0].id;
    const d = (
      await call("POST", "/api/models/draft", admin(), { sources: [{ sourceId: source }] })
    ).body;
    const definition = reviewAll(d.definition) as ModelDefinition;
    const made = await call("POST", "/api/models", admin(), {
      name: "HR",
      sources: d.sources,
      definition,
      ...WRITE,
    });
    model = made.body.model.id;
    everyone = await everyoneId(app);
    await grantModel([everyone]);
    boss = await user("editor");
    staff = await user("editor");
    reader = await user("viewer");
    hr = await group("HR", [boss]);
    other = await group("Other", []);
    folder = await sharedFolder(app);
    report = await newReport({
      filters: [],
      blocks: [{ id: "s", type: "table", title: "Pay", columns: [team, salary] }],
    });
  }, 60_000);
  afterAll(() => app?.close());
  beforeEach(async () => {
    await app.sql`DELETE FROM login_attempts`;
    await app.sql`DELETE FROM share_links`;
    for (const c of ["salary", "days"]) await protect("pay", c, null);
    await protect("people", "email", null);
    await grantModel([everyone]);
    await enable();
  });

  test("off until an admin turns it on, and saving no change records nothing", async () => {
    await enable(false);
    expect((await call("GET", "/api/share-settings", reader.cookie)).body).toEqual({
      enabled: false,
    });
    expect((await call("PUT", "/api/share-settings", boss.cookie, { enabled: true })).status).toBe(
      403,
    );
    const before = (await audits("share.settings")).length;
    await enable(false);
    expect((await audits("share.settings")).length).toBe(before);
    const refused = await create(boss);
    expect([refused.status, refused.body.error.code]).toEqual([403, "share_links_disabled"]);
    await enable();
    expect((await audits("share.settings")).length).toBe(before + 1);
    expect((await create(boss)).status).toBe(201);
  });

  test("creating stores only a hash, and the list never holds the secret", async () => {
    const made = await link({ password: "long-password" });
    const [row] = await app.sql`SELECT * FROM share_links WHERE id = ${made.id}`;
    expect(row.secret_hash).toBe(hashToken(made.secret));
    expect(JSON.stringify(row)).not.toContain(made.secret);
    expect(row.password_hash).toStartWith("$argon2id$");
    expect(made.link).toMatchObject({ hasPassword: true, working: true, stopped: null });
    const seen = JSON.stringify(await list(boss));
    expect(seen).not.toContain(made.secret);
    expect(seen).not.toContain(row.secret_hash);
    const entry = (await audits("share.create")).at(-1);
    expect(JSON.stringify(entry)).not.toContain(made.secret);
    expect(JSON.stringify(entry)).not.toContain("long-password");
  });

  test("the request is bounded", async () => {
    for (const over of [
      { expiresInDays: 0 },
      { expiresInDays: 366 },
      { name: " " },
      { password: "short" },
      { groupId: "nope" },
    ])
      expect((await create(boss, over)).status).toBe(400);
    expect((await create(boss, { expiresInDays: 365 })).status).toBe(201);
  });

  test("groups: Everyone and one's own; admins any; unknown looks like another's", async () => {
    expect((await create(boss, { groupId: hr })).status).toBe(201);
    const notMine = await create(staff, { groupId: hr });
    const unknown = await create(staff, { groupId: UNKNOWN });
    expect([notMine.status, notMine.body.error.code]).toEqual([400, "share_group_not_allowed"]);
    expect(unknown).toEqual(notMine);
    expect((await create({ cookie: admin() }, { groupId: hr })).status).toBe(201);
    expect((await list(staff)).groups.map((g: Any) => g.id)).toEqual([everyone]);
    // Neither the group nor Everyone may use the model.
    await grantModel([hr]);
    expect((await create(boss)).body.error.code).toBe("share_group_not_allowed");
    expect((await create(boss, { groupId: hr })).status).toBe(201);
  });

  test("only those who can edit the report, with a session", async () => {
    expect((await create(reader)).status).toBe(403);
    const hidden = (await call("POST", "/api/folders", admin(), { name: "Hidden" })).body.folder.id;
    const [was] = await app.sql`SELECT folder_id FROM reports WHERE id = ${report}`;
    await app.sql`UPDATE reports SET folder_id = ${hidden} WHERE id = ${report}`;
    expect((await create(boss)).status).toBe(404);
    expect((await call("GET", `/api/reports/${report}/share-links`, boss.cookie)).status).toBe(404);
    await app.sql`UPDATE reports SET folder_id = ${was.folder_id} WHERE id = ${report}`;
    const { secret } = (
      await call("POST", "/api/tokens", boss.cookie, {
        name: "t",
        expiresInDays: 1,
        scopes: null,
      })
    ).body;
    const viaToken = await fetch(`${app.base}/api/reports/${report}/share-links`, {
      headers: { authorization: `Bearer ${secret}` },
    });
    expect(viaToken.status).toBe(403);
    expect((await call("GET", "/api/share-links", boss.cookie)).status).toBe(403);
    expect((await call("GET", "/api/share-links", admin())).status).toBe(200);
  });

  test("at most 50 unexpired links per report, however many are made at once", async () => {
    await app.sql`
      INSERT INTO share_links (secret_hash, report_id, group_id, created_by, name, expires_at)
      SELECT 'h' || i, ${report}, ${everyone}, ${boss.id}, 'x', now() + interval '1 day'
      FROM generate_series(1, 48) i`;
    const made = await Promise.all(Array.from({ length: 6 }, () => create(boss)));
    expect(made.filter((r) => r.status === 201)).toHaveLength(2);
    expect(made.find((r) => r.status !== 201)?.body.error.code).toBe("share_link_limit");
    await app.sql`UPDATE share_links SET expires_at = now() - interval '1 second' WHERE name = 'x'`;
    expect((await create(boss)).status).toBe(201);
  });

  test("a viewer is in the group and Everyone only", async () => {
    await protect("pay", "salary", { [hr]: "full" });
    const snapshot = await modelSnapshot(app.sql, model);
    if (!snapshot) throw new Error("no model");
    const as = async (g: string) =>
      (await rowAccessFor(app.sql, linkViewer(g), model, snapshot)).columns;
    expect((await as(hr)).hidden).toEqual([]);
    expect((await as(other)).hidden).not.toEqual([]);
    expect((await as(everyone)).hidden).not.toEqual([]);
  });

  test("views show the group's data, not the creator's, and nothing else", async () => {
    await protect("pay", "salary", { [hr]: "full" });
    const full = await view((await link({ groupId: hr })).secret);
    expect(full.status).toBe(200);
    expect(full.res.headers.get("cache-control")).toBe("no-store");
    expect(full.body.blocks.s.results.main.rows).toHaveLength(2);
    expect(JSON.stringify(full.body)).not.toMatch(/"sql"|"params"|SELECT/);
    const limited = await view((await link()).secret);
    expect(limited.body.blocks.s).toEqual({ status: "unavailable", message: CANT_SHOW });
    const text = JSON.stringify(limited.body);
    expect(text).not.toContain("111111");
    expect(text).not.toContain("salary");
    await protect("pay", "salary", { [hr]: "full", [everyone]: "masked" });
    const masked = await view((await link()).secret);
    expect(masked.body.columnsMasked).toBe(true);
    expect(JSON.stringify(masked.body)).not.toContain("111111");
  });

  test("a shown link counts a view of its report; a refused one doesn't", async () => {
    const id = await newReport({
      filters: [],
      blocks: [{ id: "s", type: "table", columns: [team] }],
    });
    const views = async () => {
      await app.runs.usage.flush();
      const [r] = await app.sql`SELECT COALESCE(sum(views), 0)::int AS n FROM report_usage_days
        WHERE report_id = ${id}`;
      return r.n as number;
    };
    const made = await link({ password: "long-password" }, boss, id);
    expect((await view(made.secret, "wrong-password")).status).toBe(403);
    expect(await views()).toBe(0);
    expect((await view(made.secret, "long-password")).status).toBe(200);
    expect(await views()).toBe(1);
    const [u] = await app.sql`SELECT last_viewed_at FROM report_usage WHERE report_id = ${id}`;
    expect(u.last_viewed_at).not.toBeNull();
    // A count that can't be stored doesn't stop the view.
    const spy = spyOn(app.runs.usage as Any, "write").mockImplementation(() =>
      Promise.reject(new Error("database down")),
    );
    try {
      expect((await view(made.secret, "long-password")).status).toBe(200);
    } finally {
      spy.mockRestore();
    }
    expect(await views()).toBe(1);
  });

  test("filters, unused labels and empty reports", async () => {
    const filtered = await newReport({
      filters: [{ id: "f1", field: email, op: "eq", values: ["secret-a@x.io"] }],
      blocks: [
        {
          id: "s",
          type: "table",
          columns: [team, days],
          filters: [{ field: email, op: "eq", values: ["secret-a@x.io"] }],
        },
      ],
    });
    const seen = await view((await link({}, boss, filtered)).secret);
    expect(seen.body.blocks.s.results.main.rows).toEqual([["Ops", 5]]);
    expect(seen.body.definition.filters).toEqual([]);
    expect(seen.body.definition.blocks[0].filters).toEqual([]);
    expect(JSON.stringify(seen.body)).not.toContain("secret-a");
    expect(Object.keys(seen.body.labels).sort()).toEqual([team, days].sort());
    const text = await newReport({
      filters: [],
      blocks: [{ id: "x", type: "text", markdown: "Hello" }],
    });
    const content = await view((await link({}, boss, text)).secret);
    expect(content.body.definition.blocks[0].markdown).toBe("Hello");
  });

  test("hidden, masked and filtered-by-hidden blocks; sections only of shown blocks", async () => {
    await protect("people", "email", { [hr]: "full" });
    await protect("pay", "days", { [hr]: "full", [everyone]: "masked" });
    const id = await newReport({
      filters: [],
      tabs: [
        { id: "a", name: "A" },
        { id: "b", name: "B", section: { field: email } },
      ],
      blocks: [
        { id: "hid", tabId: "a", type: "table", title: "Hid", columns: [email, days] },
        { id: "mask", tabId: "a", type: "table", columns: [team, days] },
        {
          id: "filt",
          tabId: "a",
          type: "table",
          columns: [team],
          filters: [{ field: email, op: "eq", values: ["secret-a@x.io"] }],
        },
        { id: "plain", tabId: "a", type: "table", columns: [team, salary] },
        { id: "sec", tabId: "b", type: "table", columns: [team, salary] },
      ].map((b, i) => ({ ...b, layout: { x: 0, y: i * 300, w: 400, h: 280 } })),
    });
    const { body } = await view((await link({}, boss, id)).secret);
    const status = (b: string) => body.blocks[b].status;
    expect(["hid", "mask", "filt", "plain", "sec"].map(status)).toEqual([
      "unavailable",
      "ok",
      "unavailable",
      "ok",
      "unavailable",
    ]);
    expect(body.columnsMasked).toBe(true);
    expect(body.definition.tabs).toEqual([
      { id: "a", name: "A" },
      { id: "b", name: "B" },
    ]);
    expect(body.definition.blocks[0].title).toBe("Hid");
    expect(JSON.stringify(body)).not.toMatch(/email|secret-a/);
  });

  test("prompt answers are fixed, checked, and named only when the link has their field", async () => {
    const asked = await newReport({
      filters: [
        { id: "p1", field: team, op: "in", values: [], prompt: { label: "Team", required: true } },
        { id: "p2", field: email, op: "in", values: [], prompt: { label: "Who", required: false } },
      ],
      blocks: [{ id: "s", type: "table", columns: [team, days] }],
    });
    const missing = await create(boss, {}, asked);
    expect(missing.status).toBe(400);
    const made = await link({ answers: { p1: ["Ops"] } }, boss, asked);
    const seen = await view(made.secret);
    expect(seen.body.blocks.s.results.main.rows).toEqual([["Ops", 5]]);
    expect(JSON.stringify(seen.body.facts)).toContain("Ops");
    await protect("people", "email", { [hr]: "full" });
    // Filtered by a field the link's viewers no longer have: no data, and no name of it.
    expect(JSON.stringify((await view(made.secret)).body)).not.toContain("Who");
    await protect("people", "email", null);
    await app.sql`UPDATE share_links SET answers = '{"p1":null}'::jsonb WHERE id = ${made.id}`;
    expect((await view(made.secret)).status).toBe(404);
    expect((await list(boss, asked)).links[0]).toMatchObject({
      working: false,
      stopped: "answers",
    });
  });

  test("an answered prompt that filters by something else stops the link", async () => {
    const prompt = {
      id: "p1",
      field: team,
      op: "in",
      values: [],
      prompt: { label: "Team", required: false },
    };
    const id = await newReport({
      filters: [prompt],
      blocks: [{ id: "s", type: "table", columns: [team, days] }],
    });
    const made = await link({ answers: { p1: ["Ops"] } }, boss, id);
    const cleared = await link({ answers: { p1: null } }, boss, id);
    const [{ definition }] = await app.sql`SELECT definition FROM reports WHERE id = ${id}`;
    const base = typeof definition === "string" ? JSON.parse(definition) : definition;
    const save = (over: object) =>
      app.sql`UPDATE reports SET definition = ${JSON.stringify({ ...base, filters: [{ ...base.filters[0], ...over }] })}::jsonb
        WHERE id = ${id}`;
    for (const over of [{ op: "not_in" }, { field: email }]) {
      await save(over);
      expect((await view(made.secret)).status).toBe(404);
      expect((await view(cleared.secret)).status).toBe(404);
      expect((await list(boss, id)).links.map((l: Any) => l.stopped)).toEqual([
        "answers",
        "answers",
      ]);
    }
    await save({ prompt: { required: false, label: "Renamed" } });
    expect((await view(made.secret)).status).toBe(200);
    // A report this version can't read: the same 404, and lists still work.
    await app.sql`UPDATE reports SET definition = '{"blocks":[{"type":"future"}]}'::jsonb WHERE id = ${id}`;
    expect((await view(made.secret)).status).toBe(404);
    expect((await call("GET", "/api/share-links", admin())).status).toBe(200);
  });

  test("an answered prompt whose case setting changes stops the link; old signatures are case-sensitive", async () => {
    const prompt = {
      id: "p1",
      field: team,
      op: "contains",
      values: [],
      prompt: { label: "Team", required: false },
    };
    const id = await newReport({
      filters: [prompt],
      blocks: [{ id: "s", type: "table", columns: [team, days] }],
    });
    const made = await link({ answers: { p1: ["op"] } }, boss, id);
    // Case-sensitive: "op" isn't in "Ops".
    expect((await view(made.secret)).body.blocks.s.results.main.rows).toEqual([]);
    // What a link made before case settings recorded.
    const [{ prompts }] = await app.sql`SELECT prompts FROM share_links WHERE id = ${made.id}`;
    expect(typeof prompts === "string" ? JSON.parse(prompts) : prompts).toEqual({
      p1: { field: team, op: "contains" },
    });
    const [{ definition }] = await app.sql`SELECT definition FROM reports WHERE id = ${id}`;
    const base = typeof definition === "string" ? JSON.parse(definition) : definition;
    const save = (over: object) =>
      app.sql`UPDATE reports SET definition = ${JSON.stringify({ ...base, filters: [{ ...base.filters[0], ...over }] })}::jsonb
        WHERE id = ${id}`;
    await save({ ignoreCase: false });
    expect((await view(made.secret)).status).toBe(200);
    // Ignoring case would show Ops, which wasn't shared.
    await save({ ignoreCase: true });
    expect((await view(made.secret)).status).toBe(404);
    expect((await list(boss, id)).links[0]).toMatchObject({ working: false, stopped: "answers" });
    // A link made now answers, ignoring case, until the prompt matches case again.
    const any = await link({ answers: { p1: ["op"] } }, boss, id);
    const seen = await view(any.secret);
    expect(seen.body.blocks.s.results.main.rows).toEqual([["Ops", 5]]);
    expect(JSON.stringify(seen.body.facts)).toContain("contains op (any case)");
    await save({});
    expect((await view(any.secret)).status).toBe(404);
    expect((await view(made.secret)).status).toBe(200);
  });

  test("every link that doesn't work answers the same, and works again when the cause is undone", async () => {
    const made = await link({ groupId: hr, password: "long-password" });
    const unknown = await view("nothing-here");
    expect(unknown.status).toBe(404);
    const dead = async () =>
      expect(await view(made.secret).then((v) => v.body)).toEqual(unknown.body);
    const alive = async () => expect((await view(made.secret, "long-password")).status).toBe(200);
    await alive();
    const cases: [string, () => Promise<unknown>, () => Promise<unknown>][] = [
      ["disabled", () => enable(false), () => enable()],
      [
        "creator",
        () => app.sql`UPDATE users SET disabled_at = now() WHERE id = ${boss.id}`,
        () => app.sql`UPDATE users SET disabled_at = NULL WHERE id = ${boss.id}`,
      ],
      [
        "creator",
        () => app.sql`UPDATE users SET role = 'viewer' WHERE id = ${boss.id}`,
        () => app.sql`UPDATE users SET role = 'editor' WHERE id = ${boss.id}`,
      ],
      [
        "group",
        () => app.sql`DELETE FROM group_members WHERE user_id = ${boss.id}`,
        () => app.sql`INSERT INTO group_members (group_id, user_id) VALUES (${hr}, ${boss.id})`,
      ],
      [
        "model",
        async () => {
          // The creator keeps the model through another group.
          await app.sql`INSERT INTO group_members (group_id, user_id) VALUES (${other}, ${boss.id})`;
          await grantModel([other]);
        },
        async () => {
          await grantModel([everyone]);
          await app.sql`DELETE FROM group_members WHERE group_id = ${other}`;
        },
      ],
    ];
    for (const [why, stop, start] of cases) {
      await stop();
      await dead();
      const all = (await call("GET", "/api/share-links", admin())).body.links;
      expect([why, all[0].stopped]).toEqual([why, why]);
      await start();
      await alive();
    }
    // Expired: no reason, and nothing to undo but the date.
    await app.sql`UPDATE share_links SET expires_at = now() - interval '1 second'`;
    await dead();
    expect((await list(boss)).links[0]).toMatchObject({ working: false, stopped: null });
    await app.sql`UPDATE share_links SET expires_at = now() + interval '1 day'`;
    expect((await call("DELETE", `/api/share-links/${made.id}`, boss.cookie)).status).toBe(204);
    await dead();
  });

  test("a report moved where the creator can't edit stops its links", async () => {
    const made = await link();
    const hidden = (await call("POST", "/api/folders", admin(), { name: "Away" })).body.folder.id;
    await app.sql`UPDATE reports SET folder_id = ${hidden} WHERE id = ${report}`;
    expect((await view(made.secret)).status).toBe(404);
    await app.sql`UPDATE reports SET folder_id = ${folder} WHERE id = ${report}`;
    expect((await view(made.secret)).status).toBe(200);
  });

  test("passwords: asked for, refused with an entry, limited by address and by link", async () => {
    const made = await link({ password: "long-password" });
    expect((await view(made.secret)).body.error.code).toBe("share_password_required");
    const wrong = await view(made.secret, "wrong-password");
    expect([wrong.status, wrong.body.error.code]).toEqual([403, "share_password_wrong"]);
    const entry = (await audits("share.view")).at(-1);
    expect(entry).toMatchObject({ outcome: "failure", actor_kind: "anonymous" });
    expect(JSON.stringify(entry)).not.toContain("wrong-password");
    // Successes don't count.
    for (let i = 0; i < 3; i++) expect((await view(made.secret, "long-password")).status).toBe(200);
    for (let i = 1; i < PASSWORD_FAILURES_PER_ADDRESS; i++)
      expect((await view(made.secret, "wrong-password")).status).toBe(403);
    expect((await view(made.secret, "long-password")).status).toBe(429);
    await app.sql`DELETE FROM login_attempts`;
    await app.sql`INSERT INTO login_attempts (key)
      SELECT ${`share:${made.id}`} FROM generate_series(1, ${PASSWORD_FAILURES_PER_LINK})`;
    expect((await view(made.secret, "long-password")).status).toBe(429);
  }, 30_000);

  test("views are limited per address", async () => {
    const made = await link();
    expect((await view(made.secret)).status).toBe(200);
    await app.sql`INSERT INTO login_attempts (key)
      SELECT key FROM login_attempts, generate_series(2, ${VIEWS_PER_ADDRESS})
      WHERE key LIKE ${`share-view:${made.id}:%`}`;
    expect((await view(made.secret)).status).toBe(429);
  });

  test("attempts: any key at its limit refuses and records nothing, however concurrent", async () => {
    const keys = ["a", "b", "c"].map((k) => ({ key: `test:${k}`, limit: k === "b" ? 3 : 10 }));
    const all = await Promise.all(Array.from({ length: 8 }, () => beginAttempts(app.sql, keys)));
    const ok = all.filter((a) => !a.limited);
    expect(ok).toHaveLength(3);
    expect(ok[0]?.ids).toHaveLength(3);
    const count = async () =>
      (await app.sql`SELECT count(*)::int AS n FROM login_attempts WHERE key LIKE 'test:%'`)[0].n;
    expect(await count()).toBe(9);
    for (const a of ok) await forgiveAttempt(app.sql, a);
    expect(await count()).toBe(0);
  });

  test("a link revoked or limited during a view releases nothing", async () => {
    const made = await link({ groupId: hr });
    const real = app.exports.fromShare.bind(app.exports);
    const during = async (change: () => Promise<unknown>) => {
      app.exports.fromShare = async (...args) => {
        const out = await real(...args);
        await change();
        return out;
      };
      try {
        return await view(made.secret);
      } finally {
        app.exports.fromShare = real;
      }
    };
    const changed = await during(() => protect("pay", "salary", { [other]: "full" }));
    expect([changed.status, changed.body.error.code]).toEqual([503, "share_busy"]);
    expect(changed.res.headers.get("retry-after")).toBe("10");
    expect(JSON.stringify(changed.body)).not.toContain("111111");
    await protect("pay", "salary", null);
    const edited = await during(
      () => app.sql`UPDATE reports SET revision = revision + 1 WHERE id = ${report}`,
    );
    expect([edited.status, edited.body.error.code]).toEqual([503, "share_busy"]);
    expect((await view(made.secret)).status).toBe(200);
    await app.sql`DELETE FROM audit_log WHERE target_id = ${made.id}`;
    const revoked = await during(() => call("DELETE", `/api/share-links/${made.id}`, boss.cookie));
    expect(revoked.status).toBe(404);
    expect((await audits("share.view")).filter((e) => e.target_id === made.id)).toEqual([]);
  });

  test("a view that can't be recorded isn't released", async () => {
    const made = await link();
    await app.sql.unsafe(
      "ALTER TABLE audit_log ADD CONSTRAINT no_view CHECK (action <> 'share.view') NOT VALID",
    );
    try {
      const refused = await view(made.secret);
      expect(refused.status).toBe(500);
      expect(JSON.stringify(refused.body)).not.toContain("111111");
      const [row] = await app.sql`SELECT last_viewed_at FROM share_links WHERE id = ${made.id}`;
      expect(row.last_viewed_at).toBeNull();
    } finally {
      await app.sql.unsafe("ALTER TABLE audit_log DROP CONSTRAINT no_view");
    }
  });

  test("views beyond the slots and queue are refused, and exports keep theirs", async () => {
    const made = await link();
    const held: (() => void)[] = [];
    for (let i = 0; i < 2; i++)
      held.push(await app.exports.shares.acquire(new AbortController().signal, 1000));
    const stop = new AbortController();
    const waiting = Array.from({ length: 8 }, () =>
      app.exports.shares.acquire(stop.signal, 20_000).catch(() => {}),
    );
    const refused = await view(made.secret);
    expect([refused.status, refused.body.error.code]).toEqual([503, "share_busy"]);
    const exported = await req(`/api/reports/${report}/export`, {
      json: { format: "csv", blockId: "s" },
      cookie: admin(),
    });
    expect(exported.status).toBe(200);
    stop.abort();
    await Promise.all(waiting);
    for (const release of held) release();
    expect((await view(made.secret)).status).toBe(200);
  });

  test("at most a few links are looked up at once", async () => {
    const made = await link();
    const stop = new AbortController();
    const held = await Promise.all(Array.from({ length: 4 }, () => admissions.acquire()));
    const waiting = Array.from({ length: 32 }, () =>
      admissions.acquire(stop.signal).catch(() => {}),
    );
    expect((await view(made.secret)).status).toBe(503);
    expect((await view("unknown")).status).toBe(503);
    stop.abort();
    await Promise.all(waiting);
    for (const release of held) release();
    expect((await view(made.secret)).status).toBe(200);
  });

  test("sessions are ignored and the Origin check stays", async () => {
    const made = await link();
    await app.sql`UPDATE users SET must_change_password = true WHERE id = ${reader.id}`;
    const signedIn = await req("/api/share/view", {
      json: { secret: made.secret },
      cookie: reader.cookie,
    });
    expect(signedIn.status).toBe(200);
    await settlePasswords(app.sql);
    const [entry] = (await audits("share.view")).slice(-1);
    expect(entry.actor_kind).toBe("anonymous");
    const cross = await fetch(`${app.base}/api/share/view`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://evil.example" },
      body: JSON.stringify({ secret: made.secret }),
    });
    expect(cross.status).toBe(403);
  });

  test("lists: editors see all links, but another's group name and reason only if theirs", async () => {
    const made = await link({ groupId: hr });
    const asStaff = (await list(staff)).links[0];
    expect(asStaff).toMatchObject({ id: made.id, group: null, working: true });
    expect((await list(boss)).links[0].group).toEqual({ id: hr, name: "HR" });
    await app.sql`DELETE FROM group_members WHERE user_id = ${boss.id}`;
    expect((await list(staff)).links[0]).toMatchObject({ working: false, stopped: null });
    expect((await list(boss)).links[0].stopped).toBe("group");
    await app.sql`INSERT INTO group_members (group_id, user_id) VALUES (${hr}, ${boss.id})`;
    expect((await call("DELETE", `/api/share-links/${made.id}`, reader.cookie)).status).toBe(403);
    // Another editor of the report may revoke it, also while links are off.
    await enable(false);
    expect((await call("DELETE", `/api/share-links/${made.id}`, staff.cookie)).status).toBe(204);
    expect((await call("DELETE", `/api/share-links/${made.id}`, staff.cookie)).status).toBe(404);
    expect((await audits("share.revoke")).at(-1)?.target_id).toBe(made.id);
  });

  test("rows follow the group's and Everyone's rules, whoever made the link", async () => {
    const rules = `/api/models/${model}/row-rules`;
    const only = (t: string) => ({
      conditions: [{ dimension: team, values: [t] }],
    });
    const ok = async (r: Promise<{ status: number; body: Any }>) => {
      const { status, body } = await r;
      if (status >= 300) throw new Error(`${status} ${JSON.stringify(body)}`);
    };
    const shown = async (groupId: string) => {
      const { body } = await view((await link({ groupId }, { cookie: admin() })).secret);
      const rows = (body.blocks.s.results?.main.rows ?? []) as Any[][];
      return { scope: body.rowScope, teams: rows.map((r) => r[0]).sort() };
    };
    const made = await link({ groupId: hr }, { cookie: admin() });
    try {
      await ok(call("PUT", `${rules}/${hr}`, admin(), only("Ops")));
      await ok(call("PUT", `/api/models/${model}/row-security`, admin(), { enabled: true }));
      expect(await shown(hr)).toEqual({ scope: "limited", teams: ["Ops"] });
      expect((await shown(other)).scope).toBe("none");
      const attribute = (
        await call("POST", "/api/attributes", admin(), { name: "Team", kind: "text" })
      ).body.attribute.id;
      await ok(
        call("PUT", `${rules}/${other}`, admin(), { conditions: [{ dimension: team, attribute }] }),
      );
      expect(await shown(other)).toEqual({ scope: "none", teams: [] });
      await ok(call("DELETE", `${rules}/${other}`, admin()));
      expect((await list(boss)).groups.find((g: Any) => g.id === hr).rowScope).toBe("limited");
      await ok(call("PUT", `${rules}/${everyone}`, admin(), only("Dev")));
      expect(await shown(hr)).toEqual({ scope: "limited", teams: ["Dev", "Ops"] });
      expect(await shown(other)).toEqual({ scope: "limited", teams: ["Dev"] });
      await ok(call("DELETE", `${rules}/${hr}`, admin()));
      expect((await view(made.secret)).body.blocks.s.results.main.rows.length).toBe(1);
    } finally {
      await call("PUT", `/api/models/${model}/row-security`, admin(), { enabled: false });
      await call("DELETE", `${rules}/${hr}`, admin());
      await call("DELETE", `${rules}/${everyone}`, admin());
    }
  });

  test("only images the report uses", async () => {
    const id = await newReport({ filters: [], blocks: [] });
    const image = async () => {
      const bytes = new Uint8Array(64);
      bytes.set([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0,
        0, 4, 0, 0, 0, 3,
      ]);
      const form = new FormData();
      form.append("file", new File([bytes], "a.png", { type: "image/png" }));
      const r = await req(`/api/reports/${id}/images`, {
        method: "POST",
        body: form,
        cookie: admin(),
      });
      return (await readJson(r)).image.id as string;
    };
    const used = await image();
    const unused = await image();
    const tab = { id: "p", name: "Page 1" };
    const definition = {
      filters: [],
      layout: { mode: "free", snap: true },
      tabs: [tab],
      blocks: [
        {
          id: "i",
          tabId: "p",
          type: "image",
          imageId: used,
          alt: "Logo",
          decorative: false,
          fit: "contain",
          layout: { x: 0, y: 0, w: 200, h: 200 },
        },
      ],
    };
    await app.sql`UPDATE reports SET definition = ${JSON.stringify(definition)}::jsonb WHERE id = ${id}`;
    const seen = await view((await link({}, boss, id)).secret);
    expect(Object.keys(seen.body.assets)).toEqual([used]);
    expect(JSON.stringify(seen.body)).not.toContain(unused);
  });

  test("a change whose entry can't be stored isn't made", async () => {
    await app.sql.unsafe(
      "ALTER TABLE audit_log ADD CONSTRAINT no_share CHECK (action NOT LIKE 'share.%') NOT VALID",
    );
    try {
      expect((await create(boss)).status).toBe(500);
      expect((await enable(false)).status).toBe(500);
    } finally {
      await app.sql.unsafe("ALTER TABLE audit_log DROP CONSTRAINT no_share");
    }
    expect((await list(boss)).links).toEqual([]);
    expect((await call("GET", "/api/share-settings", boss.cookie)).body.enabled).toBe(true);
  });

  test("links go with their report, group or creator, and 30 days after they expire", async () => {
    const left = async () => (await app.sql`SELECT count(*)::int AS n FROM share_links`)[0].n;
    const own = await newReport({ filters: [], blocks: [] });
    await link({}, { cookie: admin() }, own);
    expect((await call("DELETE", `/api/reports/${own}`, admin())).status).toBe(204);
    expect(await left()).toBe(0);
    const temp = await group("Temp", [boss]);
    await link({ groupId: temp });
    expect((await call("DELETE", `/api/groups/${temp}`, admin())).status).toBe(204);
    expect(await left()).toBe(0);
    expect((await audits("group.delete")).at(-1)?.details).toContain('"shareLinks": 1');
    const gone = await user("editor");
    await link({}, gone);
    await app.sql`DELETE FROM users WHERE id = ${gone.id}`;
    expect(await left()).toBe(0);
    await link();
    await link();
    await app.sql`UPDATE share_links SET expires_at = now() - interval '29 days'`;
    await app.sql`UPDATE share_links SET expires_at = now() - interval '31 days'
      WHERE id = (SELECT id FROM share_links LIMIT 1)`;
    await cleanupShareLinks(app.sql);
    expect(await left()).toBe(1);
  });
});
