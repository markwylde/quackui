import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { ModelDefinition } from "@quackui/shared";
import { loadMigrations, migrate } from "../src/migrate.ts";
import {
  createUser,
  reviewAll,
  type SourcesApp,
  sharedFolder,
  shareModel,
  sourceByPath,
  startSourcesApp,
} from "./fixtures.ts";
import { freshDatabase, hasDb, readJson } from "./harness.ts";

const D = (t: string, c: string) => `d:retail.main.${t}.${c}`;
const M = (t: string, c: string, a: string) => `m:retail.main.${t}.${c}.${a}`;
const category = D("dim_product", "category");
const year = D("dim_date", "year");
const qty = M("sales", "quantity", "sum");

const table = (columns: string[], title?: string) => ({
  filters: [],
  blocks: [{ id: "t", type: "table", title, columns }],
});

type Revision = { revision: number; name: string; current: boolean; createdBy: unknown };

describe.skipIf(!hasDb)("report revisions migration", () => {
  test("keeps each existing report's current revision with its last saver and time", async () => {
    const db = await freshDatabase();
    const { sql } = db;
    try {
      const all = loadMigrations();
      await migrate(
        sql,
        all.filter((m) => m.name < "0021"),
      );
      const [u] = await sql`
        INSERT INTO users (email, display_name, role, password_hash)
        VALUES ('e@x.io', 'Eve', 'editor', 'x') RETURNING id`;
      const [model] = await sql`
        INSERT INTO models (name, current_version) VALUES ('Retail', 1) RETURNING id`;
      const [folder] = await sql`
        SELECT id FROM folders WHERE parent_id IS NULL AND root_owner_id IS NULL LIMIT 1`;
      const [r] = await sql`
        INSERT INTO reports (name, model_id, folder_id, definition, revision, updated_by, updated_at)
        VALUES ('Sales', ${model.id}, ${folder.id}, '{"blocks":[]}', 7, ${u.id}, '2026-01-02T03:04:05Z')
        RETURNING id`;
      expect(await migrate(sql, all)).toContain("0021_report_revisions.sql");
      const kept = await sql`
        SELECT revision, name, definition, created_by, created_at FROM report_revisions
        WHERE report_id = ${r.id}`;
      expect(kept).toEqual([
        {
          revision: 7,
          name: "Sales",
          definition: { blocks: [] },
          created_by: u.id,
          created_at: new Date("2026-01-02T03:04:05Z"),
        },
      ]);
    } finally {
      await db.drop();
    }
  });
});

describe.skipIf(!hasDb)("report revisions API", () => {
  let app: SourcesApp;
  let editor: string;
  let other: string;
  let viewer: string;
  let modelId: string;
  let team: string;

  const create = async (name: string, definition: object = table([category]), cookie = editor) => {
    const r = await app.req("/api/reports", {
      json: { folderId: team, name, modelId, definition },
      cookie,
    });
    expect(r.status).toBe(201);
    return (await readJson(r)).report as { id: string; revision: number };
  };
  const put = (id: string, body: object, cookie = editor) =>
    app.req(`/api/reports/${id}`, { method: "PUT", json: body, cookie });
  const save = async (id: string, revision: number, definition: object, name = "R") => {
    const r = await put(id, { name, definition, revision });
    expect(r.status).toBe(200);
    return (await readJson(r)).report;
  };
  const list = (id: string, cookie = editor) => app.req(`/api/reports/${id}/revisions`, { cookie });
  const revisions = async (id: string) =>
    ((await readJson(await list(id))).revisions as Revision[]).map((r) => r.revision);
  const read = (id: string, n: number, cookie = editor) =>
    app.req(`/api/reports/${id}/revisions/${n}`, { cookie });
  const restore = (id: string, n: number, baseRevision: number, cookie = editor) =>
    app.req(`/api/reports/${id}/revisions/${n}/restore`, { json: { baseRevision }, cookie });
  const errorOf = async (r: Response) => [r.status, (await readJson(r)).error.code];

  beforeAll(async () => {
    app = await startSourcesApp({ QUACKUI_REPORT_REVISIONS: "3" });
    await app.sources.run();
    editor = await createUser(app, "editor");
    other = await createUser(app, "editor");
    viewer = await createUser(app, "viewer");
    const retail = await sourceByPath(app, "samples/retail.duckdb");
    const d = await readJson(
      await app.req("/api/models/draft", {
        json: { sources: [{ sourceId: retail.id }] },
        cookie: app.admin,
      }),
    );
    const m = await app.req("/api/models", {
      json: {
        name: "Retail",
        sources: d.sources,
        definition: reviewAll(d.definition) as ModelDefinition,
      },
      cookie: app.admin,
    });
    modelId = (await readJson(m)).model.id;
    await shareModel(app, modelId);
    team = await sharedFolder(app);
  });
  afterAll(() => app.close());

  test("create keeps revision 1; saves keep earlier ones; the limit drops the oldest", async () => {
    const r = await create("Kept");
    const first = await readJson(await list(r.id));
    expect(first.limit).toBe(3);
    expect(first.revisions).toEqual([
      {
        revision: 1,
        name: "Kept",
        createdBy: { id: expect.any(String), displayName: "A editor" },
        createdAt: expect.any(String),
        current: true,
      },
    ]);
    await save(r.id, 1, table([category, qty]), "Kept");
    const two = await readJson(await read(r.id, 1));
    expect(two.revision).toMatchObject({
      revision: 1,
      name: "Kept",
      description: null,
      current: false,
    });
    expect(
      two.revision.definition.blocks[0].columns.map((c: { field: string }) => c.field),
    ).toEqual([category]);
    expect((await readJson(await read(r.id, 2))).revision.current).toBe(true);
    await save(r.id, 2, table([year]), "Kept");
    await save(r.id, 3, table([year, qty]), "Kept");
    expect(await revisions(r.id)).toEqual([4, 3, 2]);
    expect(await errorOf(await read(r.id, 1))).toEqual([404, "not_found"]);
    expect(await errorOf(await read(r.id, 99))).toEqual([404, "not_found"]);
    expect((await read(r.id, 0)).status).toBe(404);
  });

  test("duplicate starts its own history; a move makes no revision; delete removes them", async () => {
    const r = await create("Orig");
    await save(r.id, 1, table([year]), "Orig");
    const dup = await app.req(`/api/reports/${r.id}/duplicate`, { json: {}, cookie: editor });
    const copy = (await readJson(dup)).report;
    expect(await revisions(copy.id)).toEqual([1]);
    const elsewhere = await sharedFolder(app, "Elsewhere");
    const moved = await app.req(`/api/reports/${r.id}/move`, {
      json: { folderId: elsewhere },
      cookie: editor,
    });
    expect(moved.status).toBe(200);
    expect(await revisions(r.id)).toEqual([2, 1]);
    expect((await app.req(`/api/reports/${r.id}`, { method: "DELETE", cookie: editor })).ok).toBe(
      true,
    );
    expect(await app.sql`SELECT 1 FROM report_revisions WHERE report_id = ${r.id}`).toEqual([]);
  });

  test("a revision saved without a snapshot is listed from the report and kept at the next save", async () => {
    const r = await create("Gap");
    // As if an older version saved revision 2 without history.
    await app.sql`UPDATE reports SET revision = 2, name = 'Gap 2' WHERE id = ${r.id}`;
    const listed = (await readJson(await list(r.id))).revisions as Revision[];
    expect(listed.map((x) => [x.revision, x.name, x.current])).toEqual([
      [2, "Gap 2", true],
      [1, "Gap", false],
    ]);
    expect((await read(r.id, 2)).status).toBe(200);
    await save(r.id, 2, table([year]), "Gap 3");
    expect(await revisions(r.id)).toEqual([3, 2, 1]);
    expect((await readJson(await read(r.id, 2))).revision.name).toBe("Gap 2");
  });

  test("restore saves the revision as a new one, applies the limit and is audited", async () => {
    const r = await create("Restore me");
    await save(r.id, 1, table([category, qty], "Two"), "Restore me");
    await save(r.id, 2, table([year], "Three"), "Renamed");
    const res = await restore(r.id, 1, 3);
    expect(res.status).toBe(200);
    const report = (await readJson(res)).report;
    expect(report).toMatchObject({ revision: 4, name: "Restore me" });
    expect(report.updatedBy.displayName).toBe("A editor");
    expect(report.definition.blocks[0].columns.map((c: { field: string }) => c.field)).toEqual([
      category,
    ]);
    // Limit 3: revision 1 is dropped once 4 is saved.
    expect(await revisions(r.id)).toEqual([4, 3, 2]);
    const [entry] = await app.sql`
      SELECT details, target_name FROM audit_log
      WHERE action = 'report.restore' AND target_id = ${r.id}`;
    expect(entry).toEqual({
      target_name: "Restore me",
      details: {
        fromRevision: 1,
        revision: 4,
        changes: { name: { from: "Renamed", to: "Restore me" } },
      },
    });
  });

  test("restore is refused without changing anything", async () => {
    const r = await create("Refused");
    await save(r.id, 1, table([year]), "Refused");
    const before = await app.sql`SELECT * FROM reports WHERE id = ${r.id}`;
    const kept = await app.sql`SELECT * FROM report_revisions WHERE report_id = ${r.id}`;

    expect(await errorOf(await restore(r.id, 1, 1))).toEqual([409, "stale_revision"]);
    expect(await errorOf(await restore(r.id, 2, 2))).toEqual([409, "already_current"]);
    expect(await errorOf(await restore(r.id, 7, 2))).toEqual([404, "not_found"]);
    expect((await restore(r.id, 1, 2, viewer)).status).toBe(403);
    expect(
      (await app.req(`/api/reports/${r.id}/revisions/1/restore`, { json: {}, cookie: editor }))
        .status,
    ).toBe(400);

    // A field the model no longer has.
    await app.sql`UPDATE report_revisions SET definition = ${JSON.stringify(table(["m:retail.main.sales.gone.sum"]))}::jsonb
      WHERE report_id = ${r.id} AND revision = 1`;
    const invalid = await restore(r.id, 1, 2);
    expect(invalid.status).toBe(400);
    const problem = (await readJson(invalid)).error;
    expect(problem.code).toBe("invalid_report");
    expect(JSON.stringify(problem.details.problems)).toContain("gone");

    // Chart settings this version can't handle.
    await app.sql`UPDATE report_revisions SET definition = ${JSON.stringify({
      filters: [],
      blocks: [{ id: "c", type: "chart", chart: "hologram", category: year, measures: [qty] }],
    })}::jsonb WHERE report_id = ${r.id} AND revision = 1`;
    expect(await errorOf(await restore(r.id, 1, 2))).toEqual([409, "unsupported_chart"]);

    // A setting from a newer version, which this one would drop.
    await app.sql`UPDATE report_revisions SET definition = ${JSON.stringify({ ...table([category]), theme: "neon" })}::jsonb
      WHERE report_id = ${r.id} AND revision = 1`;
    expect(await errorOf(await restore(r.id, 1, 2))).toEqual([409, "unreadable_revision"]);
    await app.sql`UPDATE report_revisions SET definition = ${JSON.stringify({
      filters: [],
      blocks: [{ id: "t", type: "table", columns: [category], glow: true }],
    })}::jsonb WHERE report_id = ${r.id} AND revision = 1`;
    expect(await errorOf(await restore(r.id, 1, 2))).toEqual([409, "unreadable_revision"]);
    // One this version can't read at all: refused, and reading it says why.
    await app.sql`UPDATE report_revisions SET definition = '{"filters": 5, "blocks": []}'::jsonb
      WHERE report_id = ${r.id} AND revision = 1`;
    expect(await errorOf(await restore(r.id, 1, 2))).toEqual([409, "unreadable_revision"]);
    expect(await errorOf(await read(r.id, 1))).toEqual([409, "unreadable_revision"]);

    // Its name taken by another report on the same model in the folder.
    await app.sql`UPDATE report_revisions SET definition = ${JSON.stringify(table([category]))}::jsonb,
      name = 'Taken' WHERE report_id = ${r.id} AND revision = 1`;
    await create("Taken");
    expect(await errorOf(await restore(r.id, 1, 2))).toEqual([409, "name_taken"]);

    expect(await app.sql`SELECT * FROM reports WHERE id = ${r.id}`).toEqual(before);
    const after = await app.sql`SELECT * FROM report_revisions WHERE report_id = ${r.id}`;
    expect(after.map((k: { revision: number }) => k.revision)).toEqual(
      kept.map((k: { revision: number }) => k.revision),
    );
  });

  test("a revision saved in an older shape restores upgraded", async () => {
    const r = await create("Legacy");
    await save(r.id, 1, table([year]), "Legacy");
    const legacy = {
      filters: [],
      blocks: [
        { id: "t", type: "table", columns: [category, qty], width: "full" },
        { id: "c", type: "chart", chart: "column", category: year, measures: [qty], width: "half" },
      ],
    };
    await app.sql`UPDATE report_revisions SET definition = ${JSON.stringify(legacy)}::jsonb
      WHERE report_id = ${r.id} AND revision = 1`;
    const read1 = (await readJson(await read(r.id, 1))).revision.definition;
    expect(read1.tabs).toHaveLength(1);
    const res = await restore(r.id, 1, 2);
    expect(res.status).toBe(200);
    const def = (await readJson(res)).report.definition;
    expect(def.blocks.map((b: { id: string }) => b.id)).toEqual(["t", "c"]);
    expect(def.blocks[0].layout).toEqual({ x: 0, y: 0, w: 1120, h: 360 });
  });

  test("a save and a restore at once: one wins, the other is stale", async () => {
    const r = await create("Race");
    await save(r.id, 1, table([year]), "Race");
    const results = await Promise.all([
      put(r.id, { name: "Race", definition: table([qty, year]), revision: 2 }),
      restore(r.id, 1, 2),
    ]);
    expect(results.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(await revisions(r.id)).toEqual([3, 2, 1]);
  });

  test("history needs edit: 403 when visible, 404 when hidden", async () => {
    const r = await create("Mine");
    expect((await list(r.id, viewer)).status).toBe(403);
    expect((await read(r.id, 1, viewer)).status).toBe(403);
    const view = await sharedFolder(app, "Read only", "view");
    const ro = await app.req("/api/reports", {
      json: { folderId: view, name: "RO", modelId, definition: table([category]) },
      cookie: app.admin,
    });
    const roId = (await readJson(ro)).report.id;
    expect((await list(roId, other)).status).toBe(403);
    const hidden = await app.req("/api/reports", {
      json: { name: "Private", modelId, definition: table([category]) },
      cookie: editor,
    });
    const hiddenId = (await readJson(hidden)).report.id;
    expect((await list(hiddenId, other)).status).toBe(404);
    expect((await read(hiddenId, 1, other)).status).toBe(404);
    expect((await restore(hiddenId, 1, 1, other)).status).toBe(404);
    expect((await list(hiddenId)).status).toBe(200);
  });
});
