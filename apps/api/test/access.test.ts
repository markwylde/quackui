import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { ModelDefinition } from "@quackui/shared";
import { canEditSchedules, EDIT, reportLevel, VIEW } from "../src/access/index.ts";
import { createRoutes } from "../src/app.ts";
import type { AppDeps } from "../src/http.ts";
import { runsFinished } from "../src/metrics.ts";
import { loadMigrations, migrate } from "../src/migrate.ts";
import { reviewAll, type SourcesApp, sourceByPath, startSourcesApp } from "./fixtures.ts";
import { freshDatabase, hasDb, readJson, settlePasswords } from "./harness.ts";

const D = (t: string, c: string) => `d:retail.main.${t}.${c}`;
const M = (t: string, c: string, a: string) => `m:retail.main.${t}.${c}.${a}`;
const category = D("dim_product", "category");
const qty = M("sales", "quantity", "sum");
const tableDef = {
  filters: [],
  blocks: [{ id: "t", type: "table", columns: [category, qty] }],
};

describe.skipIf(!hasDb)("upgrade migration", () => {
  test("keeps today's access: Shared, grants, private roots, schedule owners, run principals", async () => {
    const db = await freshDatabase();
    const { sql } = db;
    try {
      const all = loadMigrations();
      const before = all.filter((m) => m.name < "0009");
      await migrate(sql, before);
      const [admin] = await sql`
        INSERT INTO users (email, display_name, role, password_hash)
        VALUES ('a@x.io', 'Ada', 'admin', 'x') RETURNING id`;
      const [viewer] = await sql`
        INSERT INTO users (email, display_name, role, password_hash)
        VALUES ('v@x.io', 'Vic', 'viewer', 'x') RETURNING id`;
      const [editor] = await sql`
        INSERT INTO users (email, display_name, role, password_hash)
        VALUES ('e@x.io', 'Eve', 'editor', 'x') RETURNING id`;
      const [source] = await sql`
        INSERT INTO sources (location, relative_path, name) VALUES ('data', 'x.duckdb', 'x.duckdb')
        RETURNING id`;
      const [model] = await sql`
        INSERT INTO models (name, current_version) VALUES ('Retail', 1) RETURNING id`;
      await sql`INSERT INTO model_versions (model_id, version, definition) VALUES (${model.id}, 1, '{}')`;
      await sql`INSERT INTO model_version_sources (model_id, version, alias, source_id, fingerprint)
                VALUES (${model.id}, 1, 'x', ${source.id}, 'fp')`;
      const reports: string[] = [];
      for (const name of ["Sales", "Stock"]) {
        const [r] = await sql`
          INSERT INTO reports (name, model_id, definition, created_by, updated_by)
          VALUES (${name}, ${model.id}, '{}', ${admin.id}, ${admin.id}) RETURNING id`;
        reports.push(r.id);
      }
      const [sched] = await sql`
        INSERT INTO report_schedules (report_id, name, cron, timezone, created_by, updated_by)
        VALUES (${reports[0]}, 'Daily', '0 7 * * *', 'UTC', ${admin.id}, ${viewer.id}) RETURNING id`;
      const [old] = await sql`
        INSERT INTO report_schedules (report_id, name, cron, timezone, created_by)
        VALUES (${reports[1]}, 'Old', '0 7 * * *', 'UTC', ${admin.id}) RETURNING id`;
      const [manual] = await sql`
        INSERT INTO report_runs (report_id, report_name, trigger, requested_by, status, definition, report_revision, model_id)
        VALUES (${reports[0]}, 'Sales', 'manual', ${viewer.id}, 'succeeded', '{}', 1, ${model.id}) RETURNING id`;
      const [scheduled] = await sql`
        INSERT INTO report_runs (report_id, report_name, trigger, schedule_id, schedule_name, status, definition, report_revision, model_id)
        VALUES (${reports[0]}, 'Sales', 'schedule', ${sched.id}, 'Daily', 'succeeded', '{}', 1, ${model.id}) RETURNING id`;

      expect(await migrate(sql, all)).toEqual(
        all.filter((m) => m.name >= "0009").map((m) => m.name),
      );

      const [everyone] = await sql`SELECT id, name::text AS name FROM groups WHERE builtin`;
      expect(everyone.name).toBe("Everyone");
      const [shared] = await sql`
        SELECT id FROM folders WHERE name = 'Shared' AND parent_id IS NULL AND root_owner_id IS NULL`;
      expect(
        await sql`SELECT group_id, level FROM folder_grants WHERE folder_id = ${shared.id}`,
      ).toEqual([{ group_id: everyone.id, level: "edit" }]);
      const placed = await sql`SELECT DISTINCT folder_id FROM reports`;
      expect(placed).toEqual([{ folder_id: shared.id }]);
      expect(await sql`SELECT model_id, group_id FROM model_grants`).toEqual([
        { model_id: model.id, group_id: everyone.id },
      ]);
      const roots = await sql`
        SELECT root_owner_id, name::text AS name FROM folders WHERE root_owner_id IS NOT NULL ORDER BY name`;
      expect(roots.map((r: { root_owner_id: string }) => r.root_owner_id).sort()).toEqual(
        [admin.id, editor.id, viewer.id].sort(),
      );
      expect(roots.every((r: { name: string }) => r.name === "My reports")).toBe(true);
      const owners = await sql`SELECT id, owner_id FROM report_schedules ORDER BY name`;
      expect(owners).toEqual([
        { id: sched.id, owner_id: viewer.id },
        { id: old.id, owner_id: admin.id },
      ]);
      const principals = await sql`SELECT id, run_as FROM report_runs`;
      expect(
        new Map(principals.map((r: { id: string; run_as: string }) => [r.id, r.run_as])),
      ).toEqual(
        new Map([
          [manual.id, viewer.id],
          [scheduled.id, viewer.id],
        ]),
      );
      // Names are unique per folder and model now.
      const [other] = await sql`INSERT INTO folders (name) VALUES ('Other') RETURNING id`;
      await sql`INSERT INTO reports (name, model_id, folder_id, definition)
                VALUES ('sales', ${model.id}, ${other.id}, '{}')`;
      expect(
        sql`INSERT INTO reports (name, model_id, folder_id, definition)
            VALUES ('SALES', ${model.id}, ${shared.id}, '{}')`,
      ).rejects.toThrow();

      // Everyone keeps what their role allowed before: viewers read, editors and admins change.
      const level = (id: string, role: "admin" | "editor" | "viewer") =>
        reportLevel(sql, { id, role }, reports[0] as string);
      expect([
        await level(admin.id, "admin"),
        await level(editor.id, "editor"),
        await level(viewer.id, "viewer"),
      ]).toEqual([EDIT, EDIT, VIEW]);
      // The last saver was since demoted to viewer: their schedule can't run until re-saved.
      expect(await canEditSchedules(sql, viewer.id, reports[0] as string)).toBe(false);
      expect(await canEditSchedules(sql, admin.id, reports[1] as string)).toBe(true);
    } finally {
      await db.drop();
    }
  });
});

describe.skipIf(!hasDb)("access control", () => {
  let app: SourcesApp;
  let everyone: string;
  let retail: string;
  let web: string;
  type U = { id: string; cookie: string };
  let ed: U; // editor with no grants of their own
  let ed2: U;
  let viewer: U;
  let viewer2: U;

  const req = app_req;
  function app_req(path: string, init: RequestInit & { json?: unknown; cookie?: string } = {}) {
    return app.req(path, init);
  }
  const get = (path: string, cookie: string) => req(path, { cookie });
  const status = async (p: Promise<Response>) => (await p).status;
  const body = async (p: Promise<Response>) => readJson(await p);

  async function user(role: "admin" | "editor" | "viewer"): Promise<U> {
    const email = `${role}-${crypto.randomUUID().slice(0, 8)}@x.io`;
    const r = await req("/api/users", {
      json: {
        email,
        displayName: `${role} ${email.slice(-12, -5)}`,
        role,
        password: "password-123",
      },
      cookie: app.admin,
    });
    expect(r.status).toBe(201);
    const { user: u } = await readJson(r);
    await settlePasswords(app.sql);
    return { id: u.id, cookie: (await app.login(email, "password-123")).cookie ?? "" };
  }

  async function group(name: string, members: U[] = []): Promise<string> {
    const r = await req("/api/groups", { json: { name }, cookie: app.admin });
    expect(r.status).toBe(201);
    const id = (await readJson(r)).group.id as string;
    for (const m of members)
      expect(
        await status(
          req(`/api/groups/${id}/members`, { json: { userId: m.id }, cookie: app.admin }),
        ),
      ).toBe(200);
    return id;
  }

  async function folder(name: string, parentId?: string, cookie = app.admin): Promise<string> {
    const r = await req("/api/folders", { json: { name, parentId }, cookie });
    const b = await readJson(r);
    if (r.status !== 201) throw new Error(`folder ${name}: ${r.status} ${JSON.stringify(b)}`);
    return b.folder.id;
  }

  const grantFolder = (id: string, grants: { groupId: string; level: "view" | "edit" }[]) =>
    req(`/api/folders/${id}/grants`, { method: "PUT", json: { grants }, cookie: app.admin });
  const grantModel = (id: string, groupIds: string[]) =>
    req(`/api/models/${id}/grants`, { method: "PUT", json: { groupIds }, cookie: app.admin });

  async function report(
    name: string,
    folderId: string | undefined,
    modelId = retail,
    cookie = app.admin,
  ): Promise<string> {
    const r = await req("/api/reports", {
      json: {
        name,
        modelId,
        folderId,
        definition: modelId === retail ? tableDef : { filters: [], blocks: [] },
      },
      cookie,
    });
    const b = await readJson(r);
    if (r.status !== 201) throw new Error(`report ${name}: ${r.status} ${JSON.stringify(b)}`);
    return b.report.id;
  }

  async function createModel(name: string, path: string): Promise<string> {
    const s = await sourceByPath(app, path);
    const d = await readJson(
      await req("/api/models/draft", {
        json: { sources: [{ sourceId: s.id }] },
        cookie: app.admin,
      }),
    );
    const r = await req("/api/models", {
      json: { name, sources: d.sources, definition: reviewAll(d.definition) as ModelDefinition },
      cookie: app.admin,
    });
    expect(r.status).toBe(201);
    return (await readJson(r)).model.id;
  }

  const reportNames = async (cookie: string, query = "") =>
    (await body(get(`/api/reports${query}`, cookie))).reports.map((r: { name: string }) => r.name);
  const folderList = async (cookie: string) =>
    (await body(get("/api/folders", cookie))).folders as {
      id: string;
      name: string;
      parentId: string | null;
      kind: string;
      permission: string;
      canManage: boolean;
      canCreate: boolean;
    }[];

  beforeAll(async () => {
    app = await startSourcesApp({}, true, { jobs: true });
    await app.sources.run();
    everyone = (await body(get("/api/groups", app.admin))).groups.find(
      (g: { builtin: boolean }) => g.builtin,
    ).id;
    retail = await createModel("Retail", "samples/retail.duckdb");
    web = await createModel("Web", "samples/web_analytics.duckdb");
    ed = await user("editor");
    ed2 = await user("editor");
    viewer = await user("viewer");
    viewer2 = await user("viewer");
  });
  afterAll(() => app.close());

  describe("groups", () => {
    test("admins manage groups; names are unique ignoring case; others get 403", async () => {
      const id = await group("Analysts");
      const dup = await req("/api/groups", { json: { name: "ANALYSTS" }, cookie: app.admin });
      expect([dup.status, (await readJson(dup)).error.code]).toEqual([409, "name_taken"]);
      for (const cookie of [ed.cookie, viewer.cookie]) {
        expect(await status(get("/api/groups", cookie))).toBe(403);
        expect(await status(req("/api/groups", { json: { name: "X" }, cookie }))).toBe(403);
        expect(await status(get(`/api/groups/${id}`, cookie))).toBe(403);
      }
      const renamed = await req(`/api/groups/${id}`, {
        method: "PATCH",
        json: { name: "Analysis" },
        cookie: app.admin,
      });
      expect((await readJson(renamed)).group.name).toBe("Analysis");
    });

    test("Everyone can't be renamed, deleted or have members edited", async () => {
      for (const r of [
        req(`/api/groups/${everyone}`, {
          method: "PATCH",
          json: { name: "All" },
          cookie: app.admin,
        }),
        req(`/api/groups/${everyone}`, { method: "DELETE", cookie: app.admin }),
        req(`/api/groups/${everyone}/members`, { json: { userId: ed.id }, cookie: app.admin }),
        req(`/api/groups/${everyone}/members/${ed.id}`, { method: "DELETE", cookie: app.admin }),
      ]) {
        const res = await r;
        expect([res.status, (await readJson(res)).error.code]).toEqual([409, "group_builtin"]);
      }
    });

    test("membership grants access on the next request; deleting the group takes it away", async () => {
      const v = await user("viewer");
      const f = await folder("Finance");
      const finance = await group("Finance");
      await grantFolder(f, [{ groupId: finance, level: "view" }]);
      await grantModel(retail, [finance]);
      await report("Budget", f);
      expect(await reportNames(v.cookie)).not.toContain("Budget");
      await req(`/api/groups/${finance}/members`, { json: { userId: v.id }, cookie: app.admin });
      expect(await reportNames(v.cookie)).toContain("Budget");
      expect(
        await status(req(`/api/groups/${finance}`, { method: "DELETE", cookie: app.admin })),
      ).toBe(204);
      expect(await reportNames(v.cookie)).not.toContain("Budget");
      expect(await status(get("/api/auth/me", v.cookie))).toBe(200);
      expect((await body(get(`/api/models/${retail}/grants`, app.admin))).grants).toEqual([]);
    });

    test("an API token follows its owner's groups", async () => {
      const v = await user("viewer");
      const g = await group("Token models", [v]);
      await grantModel(retail, [g]);
      const { secret } = await body(
        req("/api/tokens", { json: { name: "t", expiresInDays: 1 }, cookie: v.cookie }),
      );
      const query = () =>
        status(
          fetch(`${app.base}/api/models/${retail}/query`, {
            method: "POST",
            headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
            body: JSON.stringify({ spec: { dimensions: [category], measures: [qty] } }),
          }),
        );
      expect(await query()).toBe(200);
      await grantModel(retail, []);
      expect(await query()).toBe(404);
    });

    test("a new user is in Everyone without setup", async () => {
      const f = await folder("Announcements");
      await grantFolder(f, [{ groupId: everyone, level: "view" }]);
      const v = await user("viewer");
      expect((await folderList(v.cookie)).map((x) => x.name)).toContain("Announcements");
    });
  });

  describe("folders", () => {
    test("inherited and combined grants", async () => {
      const u = await user("editor");
      const a = await group("Sales readers", [u]);
      const b = await group("EMEA editors", [u]);
      const sales = await folder("Sales");
      const emea = await folder("EMEA", sales);
      const deep = await folder("Deals", emea);
      const apac = await folder("APAC", sales);
      await grantFolder(sales, [{ groupId: a, level: "view" }]);
      await grantFolder(emea, [{ groupId: b, level: "edit" }]);
      const list = new Map((await folderList(u.cookie)).map((f) => [f.id, f]));
      expect(list.get(sales)?.permission).toBe("view");
      expect(list.get(apac)?.permission).toBe("view");
      expect(list.get(emea)?.permission).toBe("edit");
      expect(list.get(deep)?.permission).toBe("edit");
      // Edit on EMEA lets them create below it, not rename EMEA (its parent is view only).
      expect(list.get(emea)).toMatchObject({ canCreate: true, canManage: false });
      expect(list.get(deep)).toMatchObject({ canManage: true });
      const grants = await body(get(`/api/folders/${deep}/grants`, app.admin));
      expect(grants.grants).toEqual([]);
      expect(
        grants.inherited.map((g: { groupName: string; level: string; from: { name: string } }) => [
          g.groupName,
          g.level,
          g.from.name,
        ]),
      ).toEqual([
        ["EMEA editors", "edit", "EMEA"],
        ["Sales readers", "view", "Sales"],
      ]);
    });

    test("a grant only on a subfolder hides its ancestors", async () => {
      const u = await user("editor");
      const g = await group("HR public", [u]);
      const hr = await folder("HR");
      const pub = await folder("Public", hr);
      await folder("Secret", hr);
      await grantFolder(pub, [{ groupId: g, level: "edit" }]);
      const list = await folderList(u.cookie);
      const names = list.map((f) => f.name);
      expect(names).toContain("Public");
      expect(names).not.toContain("HR");
      expect(names).not.toContain("Secret");
      expect(list.find((f) => f.id === pub)).toMatchObject({
        parentId: null,
        canCreate: true,
        canManage: false,
      });
      expect(await status(get(`/api/folders/${hr}`, u.cookie))).toBe(404);
      // Naming the hidden parent answers like any other folder id: it confirms nothing.
      for (const parentId of [hr, crypto.randomUUID()]) {
        expect(
          await status(
            req(`/api/folders/${pub}`, { method: "PATCH", json: { parentId }, cookie: u.cookie }),
          ),
        ).toBe(403);
      }
      // They can create inside Public but not rename or delete Public.
      const inner = await folder("Inner", pub, u.cookie);
      expect(
        await status(
          req(`/api/folders/${pub}`, { method: "PATCH", json: { name: "P" }, cookie: u.cookie }),
        ),
      ).toBe(403);
      expect(await status(req(`/api/folders/${pub}`, { method: "DELETE", cookie: u.cookie }))).toBe(
        403,
      );
      expect(
        await status(req(`/api/folders/${inner}`, { method: "DELETE", cookie: u.cookie })),
      ).toBe(204);
    });

    test("only admins manage top-level folders; editors manage subfolders they can edit the parent of", async () => {
      const u = await user("editor");
      const g = await group("Sales team", [u]);
      const top = await folder("Sales top");
      await grantFolder(top, [{ groupId: g, level: "edit" }]);
      expect(await status(req("/api/folders", { json: { name: "Mine" }, cookie: u.cookie }))).toBe(
        403,
      );
      expect(await status(req(`/api/folders/${top}`, { method: "DELETE", cookie: u.cookie }))).toBe(
        403,
      );
      expect(
        await status(
          req(`/api/folders/${top}`, { method: "PATCH", json: { name: "S" }, cookie: u.cookie }),
        ),
      ).toBe(403);
      const q1 = await folder("Q1", top, u.cookie);
      const renamed = await req(`/api/folders/${q1}`, {
        method: "PATCH",
        json: { name: "Q1 2026" },
        cookie: u.cookie,
      });
      expect((await readJson(renamed)).folder.name).toBe("Q1 2026");
      // Moving shared folders is for admins.
      const q2 = await folder("Q2", top, u.cookie);
      expect(
        await status(
          req(`/api/folders/${q2}`, { method: "PATCH", json: { parentId: q1 }, cookie: u.cookie }),
        ),
      ).toBe(403);
      expect(await status(req(`/api/folders/${q1}`, { method: "DELETE", cookie: u.cookie }))).toBe(
        204,
      );
      // Viewers never manage folders, whatever their grants.
      const v = await user("viewer");
      await req(`/api/groups/${g}/members`, { json: { userId: v.id }, cookie: app.admin });
      expect((await folderList(v.cookie)).find((f) => f.id === top)?.permission).toBe("view");
      expect(
        await status(req("/api/folders", { json: { name: "x", parentId: top }, cookie: v.cookie })),
      ).toBe(403);
    });

    test("sibling names are unique; depth is capped at 10; cycles are refused", async () => {
      const root = await folder("Deep");
      const dup = await req("/api/folders", { json: { name: "deep" }, cookie: app.admin });
      expect([dup.status, (await readJson(dup)).error.code]).toEqual([409, "name_taken"]);
      const chain = [root];
      for (let i = 2; i <= 10; i++) chain.push(await folder(`L${i}`, chain[chain.length - 1]));
      const tooDeep = await req("/api/folders", {
        json: { name: "L11", parentId: chain[9] },
        cookie: app.admin,
      });
      expect([tooDeep.status, (await readJson(tooDeep)).error.code]).toEqual([
        400,
        "folder_too_deep",
      ]);
      // Moving a two-level subtree under level 9 would make it 11 deep.
      const other = await folder("Other tree");
      const kid = await folder("Kid", other);
      await folder("Grandkid", kid);
      const move = await req(`/api/folders/${kid}`, {
        method: "PATCH",
        json: { parentId: chain[8] },
        cookie: app.admin,
      });
      expect([move.status, (await readJson(move)).error.code]).toEqual([400, "folder_too_deep"]);
      // A cycle.
      const cycle = await req(`/api/folders/${root}`, {
        method: "PATCH",
        json: { parentId: chain[3] },
        cookie: app.admin,
      });
      expect([cycle.status, (await readJson(cycle)).error.code]).toEqual([400, "folder_cycle"]);
      const [r] = await app.sql`SELECT parent_id FROM folders WHERE id = ${root}`;
      expect(r.parent_id).toBeNull();
      // An admin move that fits.
      const ok = await req(`/api/folders/${kid}`, {
        method: "PATCH",
        json: { parentId: root },
        cookie: app.admin,
      });
      expect((await readJson(ok)).folder.parentId).toBe(root);
    });

    test("a folder with content can't be deleted, even when the content is hidden", async () => {
      const u = await user("editor");
      const g = await group("Box team", [u]);
      const top = await folder("Box");
      const box = await folder("Inner box", top);
      await grantFolder(top, [{ groupId: g, level: "edit" }]);
      const hidden = await folder("Locked", box);
      await grantFolder(hidden, []);
      // The editor sees "Locked" through inheritance; put a report it can't view in Inner box.
      await report("Hidden report", box, web);
      const res = await req(`/api/folders/${box}`, { method: "DELETE", cookie: u.cookie });
      const err = (await readJson(res)).error;
      expect([res.status, err.code]).toEqual([409, "folder_not_empty"]);
      expect(err.message).not.toContain("Hidden report");
    });

    test("My reports: private to its owner and admins, manageable inside, the root fixed", async () => {
      const mine = (await folderList(ed.cookie)).find((f) => f.kind === "private");
      if (!mine) throw new Error("no My reports");
      expect(mine).toMatchObject({
        name: "My reports",
        permission: "edit",
        canManage: false,
        canCreate: true,
      });
      const sub = await folder("Drafts", mine.id, ed.cookie);
      expect(
        await status(
          req(`/api/folders/${mine.id}`, {
            method: "PATCH",
            json: { name: "X" },
            cookie: ed.cookie,
          }),
        ),
      ).toBe(403);
      expect(
        await status(req(`/api/folders/${mine.id}`, { method: "DELETE", cookie: app.admin })),
      ).toBe(403);
      expect(await status(get(`/api/folders/${mine.id}`, ed2.cookie))).toBe(404);
      expect(await status(get(`/api/folders/${sub}`, ed2.cookie))).toBe(404);
      expect(
        await status(
          req(`/api/folders/${mine.id}/grants`, {
            method: "PUT",
            json: { grants: [{ groupId: everyone, level: "view" }] },
            cookie: app.admin,
          }),
        ),
      ).toBe(400);
      // A shared folder can't move into a private tree.
      const shared = await folder("Shared thing");
      expect(
        await status(
          req(`/api/folders/${shared}`, {
            method: "PATCH",
            json: { parentId: mine.id },
            cookie: app.admin,
          }),
        ),
      ).toBe(400);
    });
  });

  describe("reports", () => {
    test("a report created without a folder goes to My reports; others can't reach it", async () => {
      await grantModel(retail, [everyone]);
      const id = await report("Salaries", undefined, retail, ed.cookie);
      const r = await body(get(`/api/reports/${id}`, ed.cookie));
      expect(r.report.folder.name).toBe("My reports");
      expect(r.report.permission).toBe("edit");
      expect(await status(get(`/api/reports/${id}`, ed2.cookie))).toBe(404);
      expect(await reportNames(ed2.cookie)).not.toContain("Salaries");
      // Same name elsewhere is fine; names are per folder.
      const team = await folder("Salary team");
      await grantFolder(team, [{ groupId: everyone, level: "edit" }]);
      expect(await report("Salaries", team, retail, ed2.cookie)).toBeTruthy();
      const dup = await req("/api/reports", {
        json: { name: "SALARIES", modelId: retail, folderId: team },
        cookie: ed2.cookie,
      });
      expect([dup.status, (await readJson(dup)).error.code]).toEqual([409, "name_taken"]);
    });

    test("folder access without model use hides a report", async () => {
      const f = await folder("Web stuff");
      await grantFolder(f, [{ groupId: everyone, level: "edit" }]);
      const id = await report("Visits", f, web);
      expect(await reportNames(ed.cookie)).not.toContain("Visits");
      expect(await status(get(`/api/reports/${id}`, ed.cookie))).toBe(404);
      expect(await status(get(`/api/models/${web}`, ed.cookie))).toBe(404);
      // Nor can an editor create a report on a model they can't use.
      const create = await req("/api/reports", {
        json: { name: "Mine", modelId: web, folderId: f },
        cookie: ed.cookie,
      });
      expect(create.status).toBe(404);
      // A hidden report's name doesn't clash with one on a model they can use (no name_taken leak).
      await grantModel(retail, [everyone]);
      expect(await report("VISITS", f, retail, ed.cookie)).toBeTruthy();
    });

    test("a viewer with an edit grant can view but writes are 403", async () => {
      const f = await folder("Viewer edit");
      await grantFolder(f, [{ groupId: everyone, level: "edit" }]);
      const id = await report("Viewable", f);
      const r = await body(get(`/api/reports/${id}`, viewer.cookie));
      expect(r.report.permission).toBe("view");
      const save = await req(`/api/reports/${id}`, {
        method: "PUT",
        json: { name: "x", definition: tableDef, revision: 1 },
        cookie: viewer.cookie,
      });
      expect(save.status).toBe(403);
      expect(
        await status(req(`/api/reports/${id}`, { method: "DELETE", cookie: viewer.cookie })),
      ).toBe(403);
    });

    test("a view-only report: edit requests are 403, hidden ones 404", async () => {
      const f = await folder("Read only");
      await grantFolder(f, [{ groupId: everyone, level: "view" }]);
      const id = await report("Look only", f);
      const save = (cookie: string, rid = id) =>
        req(`/api/reports/${rid}`, {
          method: "PUT",
          json: { name: "x", definition: tableDef, revision: 1 },
          cookie,
        });
      expect((await body(get(`/api/reports/${id}`, ed.cookie))).report.permission).toBe("view");
      expect(await status(save(ed.cookie))).toBe(403);
      expect(
        await status(req(`/api/reports/${id}/move`, { json: { folderId: f }, cookie: ed.cookie })),
      ).toBe(403);
      // Duplicating from a view-only folder: default My reports, never the original's folder.
      const copy = await req(`/api/reports/${id}/duplicate`, { method: "POST", cookie: ed.cookie });
      expect(copy.status).toBe(201);
      expect((await readJson(copy)).report.folder.name).toBe("My reports");
      const into = await req(`/api/reports/${id}/duplicate`, {
        json: { folderId: f },
        cookie: ed.cookie,
      });
      expect(into.status).toBe(403);
      // A hidden report answers 404 to editors, and viewers' writes are 403 for hidden and unknown.
      const secret = await folder("Secret reports");
      const hid = await report("Hidden", secret);
      expect(await status(get(`/api/reports/${hid}`, ed.cookie))).toBe(404);
      expect(await status(save(ed.cookie, hid))).toBe(404);
      expect(await status(req(`/api/reports/${hid}/runs`, { json: {}, cookie: ed.cookie }))).toBe(
        404,
      );
      const a = await save(viewer.cookie, hid);
      const b = await save(viewer.cookie, crypto.randomUUID());
      expect([a.status, b.status]).toEqual([403, 403]);
      expect(await readJson(a)).toEqual(await readJson(b));
    });

    test("duplicate with no body copies into the same folder when editable", async () => {
      const f = await folder("Dup here");
      await grantFolder(f, [{ groupId: everyone, level: "edit" }]);
      const id = await report("Original", f);
      const res = await app.req(`/api/reports/${id}/duplicate`, {
        method: "POST",
        cookie: ed.cookie,
      });
      expect(res.status).toBe(201);
      const copy = (await readJson(res)).report;
      expect([copy.name, copy.folder.id, copy.revision]).toEqual(["Original (copy)", f, 1]);
    });

    test("publishing a private report by moving it; a taken name refuses the move", async () => {
      const f = await folder("Published");
      const readers = await group("Readers", [viewer2]);
      await grantFolder(f, [
        { groupId: readers, level: "view" },
        { groupId: everyone, level: "edit" },
      ]);
      const id = await report("Forecast", undefined, retail, ed.cookie);
      const run = await body(req(`/api/reports/${id}/runs`, { json: {}, cookie: ed.cookie }));
      expect(await status(get(`/api/reports/${id}`, viewer2.cookie))).toBe(404);
      expect(await status(get(`/api/runs/${run.run.id}`, viewer2.cookie))).toBe(404);
      const before = await body(get(`/api/reports/${id}`, ed.cookie));
      const moved = await req(`/api/reports/${id}/move`, {
        json: { folderId: f },
        cookie: ed.cookie,
      });
      expect(moved.status).toBe(200);
      const after = (await readJson(moved)).report;
      expect([after.id, after.revision, after.folder.id]).toEqual([id, before.report.revision, f]);
      expect(await status(get(`/api/reports/${id}`, viewer2.cookie))).toBe(200);
      expect(await status(get(`/api/runs/${run.run.id}`, viewer2.cookie))).toBe(200);
      // Moving another "forecast" into the same folder is a conflict, and nothing moves.
      const other = await report("forecast", undefined, retail, ed.cookie);
      const clash = await req(`/api/reports/${other}/move`, {
        json: { folderId: f },
        cookie: ed.cookie,
      });
      expect([clash.status, (await readJson(clash)).error.code]).toEqual([409, "name_taken"]);
      expect((await body(get(`/api/reports/${other}`, ed.cookie))).report.folder.name).toBe(
        "My reports",
      );
    });

    test("admins see every user's My reports, including disabled users', and can move their reports", async () => {
      const u = await user("editor");
      const id = await report("Private plan", undefined, retail, u.cookie);
      await req(`/api/users/${u.id}`, {
        method: "PATCH",
        json: { disabled: true },
        cookie: app.admin,
      });
      const listing = (await body(get("/api/folders/private", app.admin))).folders;
      const entry = listing.find((x: { owner: { id: string } }) => x.owner.id === u.id);
      expect(entry).toMatchObject({ owner: { disabled: true }, reportCount: 1 });
      expect(await status(get("/api/folders/private", ed.cookie))).toBe(403);
      expect(await status(get(`/api/reports/${id}`, app.admin))).toBe(200);
      expect(await status(get(`/api/reports/${id}`, ed.cookie))).toBe(404);
      const shared = await folder("Rescued");
      const moved = await req(`/api/reports/${id}/move`, {
        json: { folderId: shared },
        cookie: app.admin,
      });
      expect(moved.status).toBe(200);
      expect(await status(req(`/api/reports/${id}`, { method: "DELETE", cookie: app.admin }))).toBe(
        204,
      );
    });

    test("search covers every viewable report and carries its folder", async () => {
      const top = await folder("Search top");
      const sub = await folder("Search sub", top);
      await grantFolder(top, [{ groupId: everyone, level: "view" }]);
      await report("Needle one", sub);
      const hiddenFolder = await folder("Search hidden");
      await report("Needle two", hiddenFolder);
      const { reports } = await body(get("/api/reports", ed.cookie));
      const needles = reports.filter((r: { name: string }) => r.name.startsWith("Needle"));
      expect(
        needles.map((r: { name: string; folder: { name: string } }) => [r.name, r.folder.name]),
      ).toEqual([["Needle one", "Search sub"]]);
      expect(await reportNames(ed.cookie, `?folderId=${sub}`)).toEqual(["Needle one"]);
      expect(await reportNames(ed.cookie, `?folderId=${hiddenFolder}`)).toEqual([]);
    });
  });

  describe("models, queries and sources", () => {
    const spec = { dimensions: [category], measures: [qty] };

    test("an older model version lists only the sources the caller can browse", async () => {
      const m = await createModel("Switched", "samples/web_analytics.duckdb");
      await grantModel(m, [everyone]);
      const retailSource = await sourceByPath(app, "samples/retail.duckdb");
      // Version 2 moves the model onto retail, which (through this model) is all they may browse.
      await app.sql`INSERT INTO model_versions (model_id, version, definition)
        SELECT model_id, 2, definition FROM model_versions WHERE model_id = ${m} AND version = 1`;
      await app.sql`INSERT INTO model_version_sources (model_id, version, alias, source_id, fingerprint)
        SELECT ${m}, 2, alias, ${retailSource.id}, fingerprint FROM model_version_sources
        WHERE model_id = ${m} AND version = 1`;
      await app.sql`UPDATE models SET current_version = 2 WHERE id = ${m}`;
      // No other usable model reaches web_analytics for now.
      const webSource = await sourceByPath(app, "samples/web_analytics.duckdb");
      const others = app.sql`model_id <> ${m} AND model_id IN (
        SELECT model_id FROM model_version_sources WHERE source_id = ${webSource.id})`;
      const saved = await app.sql`SELECT model_id, group_id FROM model_grants WHERE ${others}`;
      await app.sql`DELETE FROM model_grants WHERE ${others}`;
      try {
        const v1 = async (cookie: string) =>
          (await body(get(`/api/models/${m}/versions/1`, cookie))).version.sources;
        expect(await v1(ed.cookie)).toEqual([]);
        expect((await v1(app.admin)).length).toBe(1);
      } finally {
        if (saved.length) await app.sql`INSERT INTO model_grants ${app.sql(saved)}`;
        await grantModel(m, []);
      }
    });

    test("revoked use answers 404 even for a cached query, batch and preview", async () => {
      const g = await group("Query users", [viewer]);
      await grantModel(retail, [everyone, g]);
      const run = () =>
        req(`/api/models/${retail}/query`, { json: { spec }, cookie: viewer.cookie });
      expect(await status(run())).toBe(200);
      expect((await body(run())).cached).toBe(true);
      await grantModel(retail, [everyone]);
      // Everyone still has use; drop that too.
      await grantModel(retail, []);
      expect(await status(run())).toBe(404);
      expect(
        await status(
          req(`/api/models/${retail}/query/sql`, { json: { spec }, cookie: viewer.cookie }),
        ),
      ).toBe(404);
      expect(
        await status(
          req(`/api/models/${retail}/query/batch`, {
            json: { expectedModelVersion: 1, specs: [spec] },
            cookie: viewer.cookie,
          }),
        ),
      ).toBe(404);
      const unknown = await req(`/api/models/${crypto.randomUUID()}/query`, {
        json: { spec },
        cookie: viewer.cookie,
      });
      expect(await readJson(unknown)).toEqual(await readJson(await run()));
      await grantModel(retail, [everyone]);
    });

    test("grants survive a new model version; new models start with none", async () => {
      await grantModel(retail, [everyone]);
      const d = await body(get(`/api/models/${retail}`, app.admin));
      expect(d.model.grantCount).toBe(1);
      const saved = await req(`/api/models/${retail}`, {
        method: "PUT",
        json: {
          name: d.model.name,
          description: "v2",
          sources: d.version.sources.map((s: { alias: string; sourceId: string }) => ({
            alias: s.alias,
            sourceId: s.sourceId,
          })),
          definition: d.version.definition,
          expectedVersion: d.model.currentVersion,
        },
        cookie: app.admin,
      });
      expect(saved.status).toBe(200);
      expect((await body(get(`/api/models/${retail}/grants`, app.admin))).grants).toMatchObject([
        { groupId: everyone, builtin: true },
      ]);
      expect(
        (await body(get("/api/models", ed.cookie))).models.map((m: { id: string }) => m.id),
      ).toEqual([retail]);
    });

    test("users see only sources behind models they can use", async () => {
      const r = await sourceByPath(app, "samples/retail.duckdb");
      const w = await sourceByPath(app, "samples/web_analytics.duckdb");
      const list = (await body(get("/api/sources", viewer.cookie))).sources.map(
        (s: { id: string }) => s.id,
      );
      expect(list).toEqual([r.id]);
      expect(await status(get(`/api/sources/${r.id}`, viewer.cookie))).toBe(200);
      expect(await status(get(`/api/sources/${w.id}`, viewer.cookie))).toBe(404);
      expect(await status(get(`/api/sources/${w.id}`, app.admin))).toBe(200);
    });
  });

  describe("runs and schedules", () => {
    let f: string;
    let rid: string;
    const base = { name: "Morning", cron: "0 7 * * *", timezone: "UTC", answers: {} };
    const terminal = async (id: string) => {
      for (let i = 0; i < 200; i++) {
        const [r] = await app.sql`SELECT status, error_code FROM report_runs WHERE id = ${id}`;
        if (r && r.status !== "queued" && r.status !== "running") return r;
        await Bun.sleep(25);
      }
      throw new Error("run never finished");
    };
    const queuedRun = async (
      trigger: "manual" | "schedule",
      runAs: string,
      scheduleId?: string,
    ) => {
      const [r] = await app.sql`
        INSERT INTO report_runs (report_id, report_name, trigger, schedule_id, status, definition,
          report_revision, model_id, answers, run_as)
        SELECT id, name, ${trigger}, ${scheduleId ?? null}, 'queued', definition, revision, model_id,
          '{}'::jsonb, ${runAs}
        FROM reports WHERE id = ${rid} RETURNING id`;
      return r.id as string;
    };

    beforeAll(async () => {
      await grantModel(retail, [everyone]);
      f = await folder("Runs");
      await grantFolder(f, [{ groupId: everyone, level: "edit" }]);
      rid = await report("Runnable", f);
    });

    test("the run list hides runs of reports the caller can't view and keeps pages full", async () => {
      const hidden = await folder("Hidden runs");
      const hid = await report("Hidden run report", hidden);
      for (let i = 0; i < 6; i++) {
        for (const id of [rid, hid])
          await app.sql`
            INSERT INTO report_runs (report_id, report_name, trigger, status, definition, report_revision, model_id, queued_at)
            SELECT id, name, 'manual', 'succeeded', definition, revision, model_id, now() - ${`${i} minutes`}::interval
            FROM reports WHERE id = ${id}`;
      }
      const seen: string[] = [];
      let next: string | null = null;
      for (let page = 0; page < 10; page++) {
        const q: string = `/api/runs?limit=2${next ? `&before=${encodeURIComponent(next)}` : ""}`;
        const res = await body(get(q, viewer.cookie));
        expect(res.runs.length === 2 || !res.next).toBe(true);
        for (const r of res.runs) seen.push(r.report.id);
        next = res.next;
        if (!next) break;
      }
      expect(seen.filter((x) => x === rid).length).toBeGreaterThanOrEqual(6);
      expect(seen).not.toContain(hid);
      for (const q of [`?reportId=${hid}`, `?reportId=${crypto.randomUUID()}`]) {
        const res = await req(`/api/runs${q}`, { cookie: viewer.cookie });
        expect(res.status).toBe(200);
        expect((await readJson(res)).runs).toEqual([]);
      }
    });

    test("a runs:write token starts, reads and cancels; its schedule outlives it", async () => {
      const u = await user("editor");
      const json = { name: "t", expiresInDays: 1, scopes: ["runs:write"] };
      const { token, secret } = await body(req("/api/tokens", { json, cookie: u.cookie }));
      const call = (method: string, path: string, data?: object) =>
        fetch(`${app.base}${path}`, {
          method,
          headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
          body: data && JSON.stringify(data),
        });
      const started = await call("POST", `/api/reports/${rid}/runs`, {});
      expect(started.status).toBe(202);
      const { run } = await readJson(started);
      expect(await status(call("GET", `/api/runs/${run.id}`))).toBe(200);
      expect(await status(call("POST", `/api/runs/${run.id}/cancel`))).toBe(200);
      expect(await status(call("GET", "/api/models"))).toBe(403);

      const made = await call("POST", `/api/reports/${rid}/schedules`, base);
      expect(made.status).toBe(201);
      const { schedule } = await readJson(made);
      const revoked = req(`/api/tokens/${token.id}`, { method: "DELETE", cookie: u.cookie });
      expect(await status(revoked)).toBe(204);
      expect(await status(call("GET", `/api/runs/${run.id}`))).toBe(401);
      const kept = await app.sql`
        SELECT owner_id, enabled FROM report_schedules WHERE id = ${schedule.id}`;
      expect(kept).toEqual([{ owner_id: u.id, enabled: true }]);
      const runId = await queuedRun("schedule", u.id, schedule.id);
      await app.runs.execute(runId);
      expect((await terminal(runId)).status).toBe("succeeded");
      await app.sql`DELETE FROM report_schedules WHERE id = ${schedule.id}`;
    });

    test("cancelling: the requester who can still view, or someone who can edit", async () => {
      const mine = await queuedRun("manual", viewer.id);
      await app.sql`UPDATE report_runs SET requested_by = ${viewer.id} WHERE id = ${mine}`;
      // The run says whether the caller may cancel it, so the web app offers only what works.
      const canCancel = async (cookie: string) =>
        (await body(get(`/api/runs/${mine}`, cookie))).run.canCancel;
      expect([await canCancel(viewer.cookie), await canCancel(viewer2.cookie)]).toEqual([
        true,
        false,
      ]);
      expect(await canCancel(ed.cookie)).toBe(true);
      expect(
        await status(req(`/api/runs/${mine}/cancel`, { method: "POST", cookie: viewer2.cookie })),
      ).toBe(403);
      expect(
        await status(req(`/api/runs/${mine}/cancel`, { method: "POST", cookie: viewer.cookie })),
      ).toBe(200);
      const theirs = await queuedRun("manual", viewer.id);
      expect(
        await status(req(`/api/runs/${theirs}/cancel`, { method: "POST", cookie: ed.cookie })),
      ).toBe(200);
    });

    test("a manual run whose requester lost view fails with access_denied before any query", async () => {
      const u = await user("viewer");
      const g = await group("Lose view", [u]);
      const lf = await folder("Lose view folder");
      await grantFolder(lf, [{ groupId: g, level: "view" }]);
      const lr = await report("Lose view report", lf);
      const [r] = await app.sql`
        INSERT INTO report_runs (report_id, report_name, trigger, status, definition, report_revision, model_id, answers, run_as, requested_by)
        SELECT id, name, 'manual', 'queued', definition, revision, model_id, '{}'::jsonb, ${u.id}, ${u.id}
        FROM reports WHERE id = ${lr} RETURNING id`;
      await grantFolder(lf, []);
      await app.runs.execute(r.id);
      expect(await terminal(r.id)).toEqual({ status: "failed", error_code: "access_denied" });
      expect(await app.sql`SELECT 1 FROM run_queries WHERE run_id = ${r.id}`).toEqual([]);
    });

    test("schedules record their owner; a disabled or demoted owner gives owner_unavailable", async () => {
      const owner = await user("editor");
      const created = await body(
        req(`/api/reports/${rid}/schedules`, { json: base, cookie: owner.cookie }),
      );
      const s = created.schedule;
      expect(s.owner.id).toBe(owner.id);
      expect(s.ownerCanRun).toBe(true);

      await req(`/api/users/${owner.id}`, {
        method: "PATCH",
        json: { disabled: true },
        cookie: app.admin,
      });
      const counted = { trigger: "schedule", status: "failed" };
      const before = runsFinished.get(counted);
      expect(await app.schedules.fire(`job-${crypto.randomUUID()}`, s.id)).toBe(
        "owner_unavailable",
      );
      expect(runsFinished.get(counted)).toBe(before + 1);
      const [failed] = await app.sql`
        SELECT id, status, error_code, run_as FROM report_runs WHERE schedule_id = ${s.id}
        ORDER BY queued_at DESC LIMIT 1`;
      expect(failed).toMatchObject({
        status: "failed",
        error_code: "owner_unavailable",
        run_as: owner.id,
      });
      expect(await app.sql`SELECT 1 FROM run_queries WHERE run_id = ${failed.id}`).toEqual([]);
      const listed = (await body(get(`/api/reports/${rid}/schedules`, ed.cookie))).schedules;
      expect(listed.find((x: { id: string }) => x.id === s.id)).toMatchObject({
        ownerCanRun: false,
      });

      // Re-enabled but demoted to viewer: still unavailable.
      await req(`/api/users/${owner.id}`, {
        method: "PATCH",
        json: { disabled: false, role: "viewer" },
        cookie: app.admin,
      });
      expect(await app.schedules.fire(`job-${crypto.randomUUID()}`, s.id)).toBe(
        "owner_unavailable",
      );

      // Someone who can edit the report's schedules saves it and takes ownership.
      const saved = await body(
        req(`/api/schedules/${s.id}`, { method: "PUT", json: base, cookie: ed.cookie }),
      );
      expect(saved.schedule).toMatchObject({ owner: { id: ed.id }, ownerCanRun: true });
      expect(await app.schedules.fire(`job-${crypto.randomUUID()}`, s.id)).toBe("started");
      const [started] = await app.sql`
        SELECT id, run_as FROM report_runs WHERE schedule_id = ${s.id} ORDER BY queued_at DESC LIMIT 1`;
      expect(started.run_as).toBe(ed.id);
      await terminal(started.id);
      await req(`/api/schedules/${s.id}`, { method: "DELETE", cookie: ed.cookie });
    });

    test("an owner reduced to view while a run is queued: owner_unavailable at execution", async () => {
      const owner = await user("editor");
      const g = await group("Schedule owners", [owner]);
      const sf = await folder("Owned");
      await grantFolder(sf, [{ groupId: g, level: "edit" }]);
      const sr = await report("Owned report", sf);
      const s = (
        await body(req(`/api/reports/${sr}/schedules`, { json: base, cookie: owner.cookie }))
      ).schedule;
      const [r] = await app.sql`
        INSERT INTO report_runs (report_id, report_name, trigger, schedule_id, status, definition, report_revision, model_id, answers, run_as)
        SELECT id, name, 'schedule', ${s.id}, 'queued', definition, revision, model_id, '{}'::jsonb, ${owner.id}
        FROM reports WHERE id = ${sr} RETURNING id`;
      await grantFolder(sf, [{ groupId: g, level: "view" }]);
      await app.runs.execute(r.id);
      expect(await terminal(r.id)).toEqual({ status: "failed", error_code: "owner_unavailable" });
      expect(await app.sql`SELECT 1 FROM run_queries WHERE run_id = ${r.id}`).toEqual([]);
      // The schedule stays saved.
      expect(await status(get(`/api/reports/${sr}/schedules`, app.admin))).toBe(200);
    });

    test("a queued run keeps its principal when the schedule changes owner or is deleted", async () => {
      const s = (
        await body(
          req(`/api/reports/${rid}/schedules`, {
            json: { ...base, name: "Keep principal" },
            cookie: ed.cookie,
          }),
        )
      ).schedule;
      const queued = await queuedRun("schedule", ed.id, s.id);
      await req(`/api/schedules/${s.id}`, {
        method: "PUT",
        json: { ...base, name: "Keep principal" },
        cookie: ed2.cookie,
      });
      const [one] = await app.sql`SELECT run_as FROM report_runs WHERE id = ${queued}`;
      expect(one.run_as).toBe(ed.id);
      await req(`/api/schedules/${s.id}`, { method: "DELETE", cookie: ed2.cookie });
      const [two] = await app.sql`SELECT run_as, schedule_id FROM report_runs WHERE id = ${queued}`;
      expect(two).toEqual({ run_as: ed.id, schedule_id: null });
    });

    test("viewers see schedules but can't change them; hidden reports' schedules are 404", async () => {
      const ro = await folder("Schedules read only");
      await grantFolder(ro, [{ groupId: everyone, level: "view" }]);
      const r = await report("Read only schedules", ro);
      const s = (await body(req(`/api/reports/${r}/schedules`, { json: base, cookie: app.admin })))
        .schedule;
      expect(await status(get(`/api/reports/${r}/schedules`, ed.cookie))).toBe(200);
      expect(
        await status(req(`/api/reports/${r}/schedules`, { json: base, cookie: ed.cookie })),
      ).toBe(403);
      expect(
        await status(
          req(`/api/schedules/${s.id}`, { method: "PUT", json: base, cookie: ed.cookie }),
        ),
      ).toBe(403);
      await grantFolder(ro, []);
      expect(await status(get(`/api/reports/${r}/schedules`, ed.cookie))).toBe(404);
      expect(
        await status(req(`/api/schedules/${s.id}`, { method: "DELETE", cookie: ed.cookie })),
      ).toBe(404);
    });
  });

  describe("every route", () => {
    type Entry =
      | { kind: "open" } // public, own session, or a list filtered by access
      | { kind: "item"; role: "viewer" | "editor" | "admin"; body?: unknown };

    const spec = { dimensions: [category], measures: [qty] };
    const sched = { name: "S", cron: "0 7 * * *", timezone: "UTC", answers: {} };
    const ROUTES: Record<string, Entry> = {
      "GET /api/health": { kind: "open" },
      "GET /metrics": { kind: "open" },
      "POST /api/auth/login": { kind: "open" },
      "POST /api/auth/forgot-password": { kind: "open" },
      "POST /api/auth/reset-password": { kind: "open" },
      "POST /api/auth/logout": { kind: "open" },
      "GET /api/auth/me": { kind: "open" },
      // Token-only; each tool is the REST route it mirrors (mcp.test.ts covers their access).
      "POST /api/mcp": { kind: "open" },
      "GET /api/mcp": { kind: "open" },
      "DELETE /api/mcp": { kind: "open" },
      "POST /api/auth/password": { kind: "open" },
      "GET /api/auth/options": { kind: "open" },
      "GET /api/auth/oidc/start": { kind: "open" },
      "GET /api/auth/oidc/callback": { kind: "open" },
      "POST /api/auth/oidc/link": { kind: "open" },
      "GET /api/users": { kind: "open" },
      // Admin only; the roles are covered in audit.test.ts.
      "GET /api/audit": { kind: "open" },
      "POST /api/audit/export": { kind: "open" },
      "GET /api/audit/settings": { kind: "open" },
      "PUT /api/audit/settings": { kind: "open" },
      "GET /api/usage/reports": { kind: "open" },
      "GET /api/usage/models": { kind: "open" },
      // Admin only; the roles are covered in definitions.test.ts.
      "POST /api/definitions/export": { kind: "open" },
      "POST /api/definitions/import/preview": { kind: "open" },
      "POST /api/definitions/import": { kind: "open" },
      // Admin only; the roles are covered in query-monitor.test.ts.
      "GET /api/queries/status": { kind: "open" },
      "GET /api/queries/active": { kind: "open" },
      "GET /api/queries/slowest": { kind: "open" },
      "GET /api/queries/failing": { kind: "open" },
      "GET /api/queries/reports": { kind: "open" },
      "GET /api/queries/models": { kind: "open" },
      "POST /api/queries/:id/cancel": { kind: "open" },
      "POST /api/users": { kind: "open" },
      "PATCH /api/users/:id": { kind: "item", role: "admin", body: { disabled: false } },
      "POST /api/users/:id/password": {
        kind: "item",
        role: "admin",
        body: { password: "password-123" },
      },
      "DELETE /api/users/:id": { kind: "item", role: "admin", body: { content: "delete" } },
      "GET /api/users/:id/deletion": { kind: "item", role: "admin" },
      "GET /api/users/:id/tokens": { kind: "item", role: "admin" },
      "DELETE /api/users/:id/tokens/:tokenId": { kind: "item", role: "admin" },
      "GET /api/tokens": { kind: "open" },
      "POST /api/tokens": { kind: "open" },
      "DELETE /api/tokens/:id": { kind: "item", role: "viewer" },
      // Public, or admin only; covered in sharelinks.test.ts.
      "POST /api/share/view": { kind: "open" },
      "GET /api/share-links": { kind: "open" },
      "GET /api/share-settings": { kind: "open" },
      "PUT /api/share-settings": { kind: "open" },
      "GET /api/reports/:id/share-links": { kind: "item", role: "viewer" },
      "POST /api/reports/:id/share-links": {
        kind: "item",
        role: "viewer",
        body: { name: "L", expiresInDays: 1, groupId: crypto.randomUUID() },
      },
      "DELETE /api/share-links/:id": { kind: "item", role: "viewer" },
      // Public, or admin only; covered in embed.test.ts.
      "POST /api/embed/view": { kind: "open" },
      "GET /api/embed/apps/:id/frame": { kind: "open" },
      "GET /api/embed/apps": { kind: "open" },
      "POST /api/embed/apps": { kind: "open" },
      "PATCH /api/embed/apps/:id": { kind: "open" },
      "DELETE /api/embed/apps/:id": { kind: "open" },
      "POST /api/embed/apps/:id/rotate": { kind: "open" },
      "GET /api/sources": { kind: "open" },
      "POST /api/sources/scan": { kind: "open" },
      "POST /api/sources/upload": { kind: "open" },
      "GET /api/sources/:id": { kind: "item", role: "viewer" },
      "DELETE /api/sources/:id": { kind: "item", role: "admin" },
      "PUT /api/sources/:id/csv-settings": {
        kind: "item",
        role: "admin",
        body: { settings: {} },
      },
      // Admin only; covered in postgres.test.ts.
      "POST /api/sources/postgres": { kind: "open" },
      "POST /api/sources/postgres/test": { kind: "open" },
      "PUT /api/sources/:id/postgres": {
        kind: "item",
        role: "admin",
        body: { name: "P", connection: { host: "db", database: "d", username: "u" } },
      },
      "POST /api/models/draft": { kind: "open" },
      "POST /api/models/refresh": { kind: "open" },
      "GET /api/models": { kind: "open" },
      "POST /api/models": { kind: "open" },
      "GET /api/models/:id": { kind: "item", role: "viewer" },
      "PUT /api/models/:id": { kind: "item", role: "admin" },
      "DELETE /api/models/:id": { kind: "item", role: "admin" },
      "GET /api/models/:id/versions": { kind: "item", role: "viewer" },
      "GET /api/models/:id/versions/:n": { kind: "item", role: "viewer" },
      "GET /api/models/:id/grants": { kind: "item", role: "admin" },
      "PUT /api/models/:id/grants": { kind: "item", role: "admin", body: { groupIds: [] } },
      "GET /api/models/:id/row-security": { kind: "item", role: "admin" },
      "GET /api/models/:id/aggregates": { kind: "item", role: "admin" },
      "POST /api/models/:id/aggregates": {
        kind: "item",
        role: "admin",
        body: {
          label: "x",
          table: { alias: "a", schema: "main", table: "t" },
          grain: ["d"],
          measures: ["m"],
        },
      },
      "GET /api/models/:id/aggregates/:aid": { kind: "item", role: "admin" },
      "PUT /api/models/:id/aggregates/:aid": { kind: "item", role: "admin", body: { label: "x" } },
      "DELETE /api/models/:id/aggregates/:aid": { kind: "item", role: "admin" },
      "POST /api/models/:id/aggregates/:aid/refresh": { kind: "item", role: "admin" },
      "PUT /api/models/:id/row-security": { kind: "item", role: "admin", body: { enabled: false } },
      "GET /api/models/:id/row-security/preview": { kind: "item", role: "admin" },
      "GET /api/sources/:id/column-security": { kind: "item", role: "admin" },
      "PUT /api/sources/:id/column-security": {
        kind: "item",
        role: "admin",
        body: { schema: "main", table: "t", column: "c", grants: null },
      },
      "GET /api/sources/:id/column-security/preview": { kind: "item", role: "admin" },
      "PUT /api/models/:id/row-rules/:groupId": {
        kind: "item",
        role: "admin",
        body: { unrestricted: true },
      },
      "DELETE /api/models/:id/row-rules/:groupId": { kind: "item", role: "admin" },
      "POST /api/models/:id/query": { kind: "item", role: "viewer", body: { spec } },
      "POST /api/models/:id/query/sql": { kind: "item", role: "viewer", body: { spec } },
      "POST /api/models/:id/query/batch": {
        kind: "item",
        role: "viewer",
        body: { expectedModelVersion: 1, specs: [spec] },
      },
      "GET /api/ask": { kind: "open" },
      "POST /api/models/:id/ask": { kind: "item", role: "editor", body: { question: "x" } },
      "GET /api/reports": { kind: "open" },
      "POST /api/reports": { kind: "open" },
      "GET /api/reports/:id": { kind: "item", role: "viewer" },
      "POST /api/reports/:id/views": { kind: "item", role: "viewer" },
      "PUT /api/reports/:id": {
        kind: "item",
        role: "editor",
        body: { name: "x", definition: tableDef, revision: 1 },
      },
      "DELETE /api/reports/:id": { kind: "item", role: "editor" },
      "POST /api/reports/:id/duplicate": { kind: "item", role: "editor", body: {} },
      "POST /api/reports/:id/move": { kind: "item", role: "editor", body: { folderId: "FOLDER" } },
      "PUT /api/reports/:id/tags": { kind: "item", role: "editor", body: { tags: ["x"] } },
      "PUT /api/reports/:id/favourite": { kind: "item", role: "viewer" },
      "DELETE /api/reports/:id/favourite": { kind: "item", role: "viewer" },
      "GET /api/reports/:id/revisions": { kind: "item", role: "editor" },
      "GET /api/reports/:id/revisions/:revision": { kind: "item", role: "editor" },
      "POST /api/reports/:id/revisions/:revision/restore": {
        kind: "item",
        role: "editor",
        body: { baseRevision: 1 },
      },
      "POST /api/reports/:id/runs": { kind: "item", role: "viewer", body: {} },
      "POST /api/reports/:id/images": { kind: "item", role: "editor" },
      "GET /api/reports/:id/images/:imageId": { kind: "item", role: "viewer" },
      "GET /api/reports/:id/schedules": { kind: "item", role: "viewer" },
      "POST /api/reports/:id/schedules": { kind: "item", role: "editor", body: sched },
      "GET /api/runs": { kind: "open" },
      "GET /api/runs/:id": { kind: "item", role: "viewer" },
      "GET /api/runs/:id/results": { kind: "item", role: "viewer" },
      "POST /api/runs/:id/cancel": { kind: "item", role: "viewer" },
      "POST /api/reports/:id/export": { kind: "item", role: "viewer", body: { format: "xlsx" } },
      "POST /api/runs/:id/export": { kind: "item", role: "viewer", body: { format: "xlsx" } },
      "GET /api/runs/:id/deliveries": { kind: "item", role: "editor" },
      "POST /api/runs/:id/deliveries": {
        kind: "item",
        role: "editor",
        body: { destinationId: "00000000-0000-4000-8000-000000000000" },
      },
      "POST /api/deliveries/:id/retry": { kind: "item", role: "editor" },
      "GET /api/destinations": { kind: "open" },
      "POST /api/destinations": { kind: "open" },
      "PUT /api/destinations/:id": {
        kind: "item",
        role: "admin",
        body: { type: "slack", name: "x" },
      },
      "DELETE /api/destinations/:id": { kind: "item", role: "admin" },
      "PUT /api/destinations/:id/account-email": {
        kind: "item",
        role: "admin",
        body: { enabled: false },
      },
      "POST /api/destinations/:id/test": { kind: "item", role: "admin", body: {} },
      "POST /api/schedules/preview": { kind: "open" },
      "PUT /api/schedules/:id": { kind: "item", role: "editor", body: sched },
      "DELETE /api/schedules/:id": { kind: "item", role: "editor" },
      "GET /api/groups": { kind: "open" },
      "POST /api/groups": { kind: "open" },
      "GET /api/attributes": { kind: "open" },
      "POST /api/attributes": { kind: "open" },
      "PATCH /api/attributes/:id": { kind: "item", role: "admin", body: { name: "x" } },
      "DELETE /api/attributes/:id": { kind: "item", role: "admin" },
      "GET /api/users/:id/attributes": { kind: "item", role: "admin" },
      "PUT /api/users/:id/attributes/:attributeId": {
        kind: "item",
        role: "admin",
        body: { values: ["x"] },
      },
      "GET /api/groups/:id": { kind: "item", role: "admin" },
      "PATCH /api/groups/:id": { kind: "item", role: "admin", body: { name: "x" } },
      "DELETE /api/groups/:id": { kind: "item", role: "admin" },
      "POST /api/groups/:id/members": { kind: "item", role: "admin", body: { userId: "USER" } },
      "DELETE /api/groups/:id/members/:userId": { kind: "item", role: "admin" },
      "GET /api/folders": { kind: "open" },
      "POST /api/folders": { kind: "open" },
      "GET /api/folders/private": { kind: "open" },
      "GET /api/folders/:id": { kind: "item", role: "viewer" },
      "PATCH /api/folders/:id": { kind: "item", role: "editor", body: { name: "x" } },
      "DELETE /api/folders/:id": { kind: "item", role: "editor" },
      "GET /api/folders/:id/grants": { kind: "item", role: "admin" },
      "PUT /api/folders/:id/grants": { kind: "item", role: "admin", body: { grants: [] } },
    };

    test("callers without the role get 403 for hidden and unknown ids alike; others get 404", async () => {
      const registered = Object.entries(createRoutes({} as AppDeps)).flatMap(([path, methods]) =>
        Object.keys(methods as object).map((m) => `${m} ${path}`),
      );
      const missing = registered.filter((r) => !(r in ROUTES));
      expect(missing).toEqual([]);

      // One hidden item of each kind, reachable by no grant: a folder, a report on an ungranted
      // model in it, its run and schedule, and that model's source.
      const hiddenModel = await createModel("Hidden model", "samples/web_analytics.duckdb");
      await grantModel(web, []);
      const hf = await folder("Hidden everything");
      const hr = await report("Hidden everything report", hf, hiddenModel);
      const [run] = await app.sql`
        INSERT INTO report_runs (report_id, report_name, trigger, status, definition, report_revision, model_id)
        SELECT id, name, 'manual', 'queued', definition, revision, model_id FROM reports WHERE id = ${hr}
        RETURNING id`;
      const s = (
        await body(req(`/api/reports/${hr}/schedules`, { json: sched, cookie: app.admin }))
      ).schedule;
      const src = await sourceByPath(app, "samples/web_analytics.duckdb");
      const [delivery] = await app.sql`
        INSERT INTO deliveries (run_id, trigger, destination_revision, destination_name,
          destination_type, content, status)
        VALUES (${run.id}, 'manual', 1, 'Hook', 'webhook', '{}'::jsonb, 'failed') RETURNING id`;
      const g = await group("Hidden group");
      const [shareLink] = await app.sql`
        INSERT INTO share_links (secret_hash, report_id, group_id, created_by, name, expires_at)
        VALUES ('hidden', ${hr}, ${g}, ${ed.id}, 'L', now() + interval '1 day') RETURNING id`;
      const visibleFolder = (await folderList(ed.cookie)).find((x) => x.kind === "private")?.id;
      const hidden: Record<string, string> = {
        "/api/reports/": hr,
        "/api/runs/": run.id,
        "/api/deliveries/": delivery.id,
        "/api/share-links/": shareLink.id,
        "/api/destinations/": crypto.randomUUID(),
        "/api/schedules/": s.id,
        "/api/models/": hiddenModel,
        "/api/sources/": src.id,
        "/api/folders/": hf,
        "/api/groups/": g,
        "/api/attributes/": crypto.randomUUID(),
        "/api/users/": viewer.id,
        "/api/tokens/": (
          await body(
            req("/api/tokens", {
              json: { name: "t", expiresInDays: 1 },
              cookie: (await user("viewer")).cookie,
            }),
          )
        ).token.id,
      };
      const fill = (path: string, id: string) => {
        const prefix = Object.keys(hidden).find((p) => path.startsWith(p)) ?? "";
        return path
          .replace(":id", id === "HIDDEN" ? (hidden[prefix] as string) : id)
          .replace(":imageId", crypto.randomUUID())
          .replace(":tokenId", crypto.randomUUID())
          .replace(":attributeId", crypto.randomUUID())
          .replace(":aid", crypto.randomUUID())
          .replace(":n", "1")
          .replace(":revision", "1")
          .replace(":userId", viewer.id);
      };
      const fillBody = (b: unknown) =>
        b === undefined
          ? undefined
          : JSON.parse(
              JSON.stringify(b)
                .replace('"FOLDER"', JSON.stringify(visibleFolder))
                .replace('"USER"', JSON.stringify(viewer.id)),
            );

      const rank = { viewer: 0, editor: 1, admin: 2 } as const;
      for (const key of registered) {
        const entry = ROUTES[key] as Entry;
        if (entry.kind !== "item") continue;
        const [method, path] = key.split(" ") as [string, string];
        const call = (cookie: string, id: string) =>
          req(fill(path, id), { method, cookie, json: fillBody(entry.body) });
        // Callers lacking the role.
        for (const [who, u] of [
          ["viewer", viewer],
          ["editor", ed],
        ] as const) {
          const a = await call(u.cookie, "HIDDEN");
          const b = await call(u.cookie, crypto.randomUUID());
          const ab = [await a.text(), await b.text()];
          if (rank[who] < rank[entry.role]) {
            expect({ key, who, status: [a.status, b.status] }).toEqual({
              key,
              who,
              status: [403, 403],
            });
          } else {
            expect({ key, who, status: [a.status, b.status] }).toEqual({
              key,
              who,
              status: [404, 404],
            });
          }
          expect({ key, who, body: ab[0] }).toEqual({ key, who, body: ab[1] });
        }
      }
    }, 60_000);
  });
});
