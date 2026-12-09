import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  CHART_WRITE_VERSION,
  type ModelDefinition,
  type ReportSummary,
  WRITE_FEATURES,
} from "@quackui/shared";
import {
  createUser,
  everyoneId,
  reviewAll,
  type SourcesApp,
  sharedFolder,
  shareModel,
  sourceByPath,
  startSourcesApp,
} from "./fixtures.ts";
import { hasDb, readJson } from "./harness.ts";

const category = "d:retail.main.dim_product.category";
const year = "d:retail.main.dim_date.year";
const WRITE = { chartWriteVersion: CHART_WRITE_VERSION, writeFeatures: [...WRITE_FEATURES] };

const definition = {
  tabs: [{ id: "t1", name: "Quarterly" }],
  filters: [
    {
      id: "p1",
      field: year,
      op: "eq",
      values: [],
      prompt: { label: "Pick a year", required: false },
    },
  ],
  layout: { mode: "free", snap: true },
  blocks: [
    {
      id: "b1",
      tabId: "t1",
      type: "table",
      title: "Margin trend by month",
      columns: [{ field: category, label: "Brand name" }],
      layout: { x: 0, y: 0, w: 400, h: 300 },
    },
    {
      id: "b2",
      tabId: "t1",
      type: "text",
      markdown: "**Churn** see [notes](https://example.com/x)",
      layout: { x: 0, y: 400, w: 400, h: 100 },
    },
  ],
};

describe.skipIf(!hasDb)("report favourites, tags and search", () => {
  let app: SourcesApp;
  let viewer: string;
  let editor: string;
  let editor2: string;
  let modelId: string;
  let team: string;

  const create = async (name: string, json: object = {}, cookie = editor) => {
    const r = await app.req("/api/reports", {
      json: { name, modelId, folderId: team, ...WRITE, ...json },
      cookie,
    });
    const b = await readJson(r);
    if (r.status !== 201) throw new Error(JSON.stringify(b));
    return b.report as ReportSummary & { revision: number };
  };
  const setTags = (id: string, tags: unknown, cookie = editor) =>
    app.req(`/api/reports/${id}/tags`, { method: "PUT", json: { tags }, cookie });
  const star = (id: string, cookie: string, on = true) =>
    app.req(`/api/reports/${id}/favourite`, { method: on ? "PUT" : "DELETE", cookie });
  const list = async (cookie: string, query = ""): Promise<ReportSummary[]> => {
    const r = await app.req(`/api/reports${query}`, { cookie });
    expect(r.status).toBe(200);
    return (await readJson(r)).reports;
  };
  const one = async (cookie: string, id: string) => (await list(cookie)).find((r) => r.id === id);
  const search = async (cookie: string, q: string, extra = "") =>
    list(cookie, `?q=${encodeURIComponent(q)}${extra}`);
  const audits = (id: string) =>
    app.sql`SELECT details FROM audit_log WHERE action = 'report.tags' AND target_id = ${id} ORDER BY id`;
  const grant = async (folder: string, level: "view" | "edit" | null) => {
    const r = await app.req(`/api/folders/${folder}/grants`, {
      method: "PUT",
      json: { grants: level ? [{ groupId: await everyoneId(app), level }] : [] },
      cookie: app.admin,
    });
    expect(r.status).toBe(200);
  };

  beforeAll(async () => {
    app = await startSourcesApp();
    await app.sources.run();
    viewer = await createUser(app, "viewer");
    editor = await createUser(app, "editor");
    editor2 = await createUser(app, "editor");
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

  describe("tags", () => {
    test("an editor tags a report; everyone who can view sees it; revision is unchanged", async () => {
      const r = await create("Tagged");
      const res = await setTags(r.id, [" Finance ", "finance", "Monthly"]);
      expect(res.status).toBe(200);
      const body = (await readJson(res)).report;
      expect(body.tags).toEqual(["Finance", "Monthly"]);
      expect(body.revision).toBe(r.revision);
      expect(body.updatedAt).toBe(r.updatedAt);
      expect((await one(viewer, r.id))?.tags).toEqual(["Finance", "Monthly"]);
      const [entry] = await audits(r.id);
      expect(entry.details.changes.tags).toMatchObject({ to: ["Finance", "Monthly"] });

      // The same tags again change nothing and record nothing.
      expect((await setTags(r.id, ["Finance", "Monthly"])).status).toBe(200);
      expect(await audits(r.id)).toHaveLength(1);
      // Another editor's tag change leaves Last saved as it was.
      const again = await readJson(await setTags(r.id, ["Ops"], editor2));
      expect(again.report.updatedBy).toEqual(r.updatedBy);

      expect((await readJson(await setTags(r.id, []))).report.tags).toEqual([]);
    });

    test("a change made from stale tags is refused and keeps the other change", async () => {
      const r = await create("Raced tags");
      await setTags(r.id, ["Finance"]);
      const first = await app.req(`/api/reports/${r.id}/tags`, {
        method: "PUT",
        json: { tags: ["Finance", "Ops"], expected: ["Finance"] },
        cookie: editor,
      });
      expect(first.status).toBe(200);
      const second = await app.req(`/api/reports/${r.id}/tags`, {
        method: "PUT",
        json: { tags: ["Finance", "Monthly"], expected: ["Finance"] },
        cookie: editor2,
      });
      expect(second.status).toBe(409);
      expect((await readJson(second)).error).toMatchObject({
        code: "stale_tags",
        details: { tags: ["Finance", "Ops"] },
      });
      expect((await one(editor, r.id))?.tags).toEqual(["Finance", "Ops"]);
    });

    test("invalid tags are refused and leave the tags alone", async () => {
      const r = await create("Invalid tags");
      await setTags(r.id, ["Keep"]);
      for (const bad of [
        Array.from({ length: 11 }, (_, i) => `t${i}`),
        ["x".repeat(33)],
        [""],
        ["a\nb"],
        "Finance",
      ]) {
        const res = await setTags(r.id, bad);
        expect(res.status).toBe(400);
        expect((await readJson(res)).error.code).toBe("bad_request");
      }
      expect((await one(editor, r.id))?.tags).toEqual(["Keep"]);
    });

    test("who may tag: view-only 403, global viewer 403, hidden 404", async () => {
      const viewOnly = await sharedFolder(app, "View only", "view");
      const inViewOnly = await create("In view only", { folderId: undefined }, app.admin);
      await app.req(`/api/reports/${inViewOnly.id}/move`, {
        json: { folderId: viewOnly },
        cookie: app.admin,
      });
      expect((await setTags(inViewOnly.id, ["x"], editor)).status).toBe(403);
      const team1 = await create("Team report");
      expect((await setTags(team1.id, ["x"], viewer)).status).toBe(403);
      // In editor2's My reports, which editor can't see.
      const hidden = await create("Hidden", { folderId: undefined }, editor2);
      expect((await setTags(hidden.id, ["x"], editor)).status).toBe(404);
      expect((await setTags(hidden.id, ["x"], viewer)).status).toBe(403);
      expect((await setTags(crypto.randomUUID(), ["x"], editor)).status).toBe(404);
    });

    test("saves, restore and duplicate keep tags", async () => {
      const r = await create("Keeps tags", { definition });
      await setTags(r.id, ["Monthly"]);
      // The editor opened revision 1 before the tags changed; saving is not stale.
      const saved = await app.req(`/api/reports/${r.id}`, {
        method: "PUT",
        json: { name: "Keeps tags", definition, revision: r.revision, ...WRITE },
        cookie: editor,
      });
      expect(saved.status).toBe(200);
      expect((await readJson(saved)).report).toMatchObject({ revision: 2, tags: ["Monthly"] });
      const restored = await app.req(`/api/reports/${r.id}/revisions/1/restore`, {
        json: { baseRevision: 2 },
        cookie: editor,
      });
      expect(restored.status).toBe(200);
      expect((await one(editor, r.id))?.tags).toEqual(["Monthly"]);
      const dup = await app.req(`/api/reports/${r.id}/duplicate`, { json: {}, cookie: editor });
      expect(dup.status).toBe(201);
      expect((await readJson(dup)).report.tags).toEqual(["Monthly"]);
    });
  });

  describe("favourites", () => {
    test("personal, idempotent, and only on reports the user can view", async () => {
      const r = await create("Starred");
      expect((await star(r.id, viewer)).status).toBe(204);
      expect((await star(r.id, viewer)).status).toBe(204);
      expect((await one(viewer, r.id))?.favourite).toBe(true);
      expect((await one(editor, r.id))?.favourite).toBe(false);
      expect((await star(r.id, viewer, false)).status).toBe(204);
      expect((await star(r.id, viewer, false)).status).toBe(204);
      expect((await one(viewer, r.id))?.favourite).toBe(false);
      expect(
        await app.sql`SELECT 1 FROM audit_log WHERE target_id = ${r.id} AND action <> 'report.create'`,
      ).toHaveLength(0);

      const hidden = await create("Hidden fav", { folderId: undefined }, editor2);
      const unknown = await star(crypto.randomUUID(), viewer);
      const put = await star(hidden.id, viewer);
      expect(put.status).toBe(404);
      expect(await readJson(put)).toEqual(await readJson(unknown));
      expect((await star(hidden.id, viewer, false)).status).toBe(404);
    });

    test("hidden favourites drop out of lists and come back with access", async () => {
      const folder = await sharedFolder(app, "Comes and goes", "view");
      const r = await create("Comes and goes", { folderId: undefined }, app.admin);
      await app.req(`/api/reports/${r.id}/move`, { json: { folderId: folder }, cookie: app.admin });
      await star(r.id, viewer);
      await grant(folder, null);
      expect(await one(viewer, r.id)).toBeUndefined();
      await grant(folder, "view");
      expect((await one(viewer, r.id))?.favourite).toBe(true);
    });

    test("deleting a report or user removes its favourites", async () => {
      const r = await create("Deleted");
      const someone = await createUser(app, "viewer");
      await star(r.id, someone);
      await star(r.id, viewer);
      const someoneId = (await readJson(await app.req("/api/auth/me", { cookie: someone }))).user
        .id as string;
      await app.sql`DELETE FROM users WHERE id = ${someoneId}`;
      expect(
        await app.sql`SELECT 1 FROM report_favourites WHERE user_id = ${someoneId}`,
      ).toHaveLength(0);
      expect(
        (await app.req(`/api/reports/${r.id}`, { method: "DELETE", cookie: editor })).status,
      ).toBe(204);
      expect(await app.sql`SELECT 1 FROM report_favourites WHERE report_id = ${r.id}`).toHaveLength(
        0,
      );
    });
  });

  describe("search", () => {
    let found: string;
    beforeAll(async () => {
      const r = await create("Sales overview", { definition, description: "For the board" });
      await setTags(r.id, ["Finance"]);
      found = r.id;
    });
    const matchOf = async (q: string, cookie = viewer) =>
      (await search(cookie, q)).find((r) => r.id === found)?.match;

    test("matches each place and says where", async () => {
      expect(await matchOf("sales")).toEqual({ in: "name", text: "Sales overview" });
      expect(await matchOf("board")).toEqual({ in: "description", text: "For the board" });
      expect(await matchOf("finance")).toEqual({ in: "tag", text: "Finance" });
      expect(await matchOf("quarterly")).toEqual({ in: "tab", text: "Quarterly" });
      expect((await matchOf("margin trend"))?.in).toBe("title");
      expect(await matchOf("sales churn")).toEqual({ in: "text", text: "Churn see notes" });
      expect((await matchOf("brand"))?.in).toBe("column");
      expect((await matchOf("pick a year"))?.in).toBe("prompt");
      expect(await matchOf("finance churn")).toBeDefined();
    });

    test("ignores field ids and link addresses", async () => {
      expect(await matchOf("https")).toBeUndefined();
      expect(await matchOf("dim_product")).toBeUndefined();
    });

    test("covers only viewable reports, and folderId narrows it", async () => {
      const hidden = await create("Secret zebra", { folderId: undefined }, editor2);
      expect((await search(viewer, "zebra")).map((r) => r.id)).not.toContain(hidden.id);
      expect((await search(editor2, "zebra")).map((r) => r.id)).toContain(hidden.id);
      const other = await sharedFolder(app, "Elsewhere");
      expect(await search(viewer, "churn", `&folderId=${other}`)).toEqual([]);
      expect((await search(viewer, "churn", `&folderId=${team}`)).map((r) => r.id)).toContain(
        found,
      );
    });

    test("blank queries list everything; long queries are refused", async () => {
      const all = await list(viewer);
      const blank = await search(viewer, "   ");
      expect(blank.map((r) => r.id)).toEqual(all.map((r) => r.id));
      expect(blank.every((r) => r.match === undefined)).toBe(true);
      const r = await app.req(`/api/reports?q=${"x".repeat(201)}`, { cookie: viewer });
      expect(r.status).toBe(400);
      expect((await readJson(r)).error.code).toBe("bad_request");
    });
  });

  test("token scopes: tags and favourites need reports:write", async () => {
    const r = await create("Tokened");
    const mint = async (scopes: string[]) =>
      (
        await readJson(
          await app.req("/api/tokens", {
            json: { name: "script", expiresInDays: 30, scopes },
            cookie: editor,
          }),
        )
      ).secret as string;
    const call = (secret: string, path: string, method: string, json?: unknown) =>
      fetch(`${app.base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${secret}`,
          ...(json === undefined ? {} : { "content-type": "application/json" }),
        },
        body: json === undefined ? undefined : JSON.stringify(json),
      });
    const read = await mint(["reports:read"]);
    const write = await mint(["reports:write"]);
    expect((await call(read, `/api/reports/${r.id}/tags`, "PUT", { tags: ["a"] })).status).toBe(
      403,
    );
    expect((await call(read, `/api/reports/${r.id}/favourite`, "PUT")).status).toBe(403);
    expect((await call(write, `/api/reports/${r.id}/tags`, "PUT", { tags: ["a"] })).status).toBe(
      200,
    );
    expect((await call(write, `/api/reports/${r.id}/favourite`, "PUT")).status).toBe(204);
    expect((await call(write, `/api/reports/${r.id}/favourite`, "DELETE")).status).toBe(204);
  });
});
