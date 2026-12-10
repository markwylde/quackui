import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  type DefinitionsBundle,
  type ImportPlan,
  MAX_BUNDLE_MODELS,
  type ModelDefinition,
} from "@quackui/shared";
import {
  createUser,
  reviewAll,
  type SourcesApp,
  sourceByPath,
  startSourcesApp,
} from "./fixtures.ts";
import { hasDb, readJson } from "./harness.ts";

const D = (t: string, c: string) => `d:retail.main.${t}.${c}`;
const M = (t: string, c: string, a: string) => `m:retail.main.${t}.${c}.${a}`;
const category = D("dim_product", "category");
const qty = M("sales", "quantity", "sum");
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

function png(width = 4, height = 3, bytes = 64): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(bytes);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const v = new DataView(b.buffer);
  v.setUint32(16, width);
  v.setUint32(20, height);
  return b;
}

const table = (id: string, extra: object = {}) => ({
  id,
  type: "table",
  columns: [category, qty],
  ...extra,
});

type Bundle = DefinitionsBundle;

describe.skipIf(!hasDb)("definitions as code (models-reports-as-code)", () => {
  let app: SourcesApp;
  let editor: string;
  let modelId: string;
  let modelDef: ModelDefinition;
  let team: string;
  let finance: string;
  const ids = { detail: "", monthly: "", private: "" };

  const post = (path: string, json: unknown, cookie = app.admin, headers: object = {}) =>
    app.req(path, { json, cookie, headers: headers as Record<string, string> });
  const exportText = async (json: unknown = { all: true }) => {
    const r = await post("/api/definitions/export", json);
    if (r.status !== 200) throw new Error(`export ${r.status}: ${await r.text()}`);
    return r.text();
  };
  const exported = async (json: unknown = { all: true }): Promise<Bundle> =>
    JSON.parse(await exportText(json));
  const preview = async (body: object): Promise<ImportPlan> => {
    const r = await post("/api/definitions/import/preview", body);
    const b = await readJson(r);
    if (r.status !== 200) throw new Error(`preview ${r.status}: ${JSON.stringify(b)}`);
    return b;
  };
  const apply = async (body: object) => {
    const plan = await preview(body);
    return post("/api/definitions/import", { ...body, planId: plan.planId });
  };
  const count = async (table: string) =>
    Number((await app.sql.unsafe(`SELECT count(*)::int AS n FROM ${table}`))[0].n);
  const counts = async () => ({
    models: await count("models"),
    versions: await count("model_versions"),
    reports: await count("reports"),
    revisions: await count("report_revisions"),
    folders: await count("folders"),
    audit: await count("audit_log"),
  });
  const createReport = async (name: string, folderId: string, definition: object, extra = {}) => {
    const r = await post("/api/reports", {
      name,
      modelId,
      folderId,
      definition,
      writeFeatures: ["drillThrough", "reportContent"],
      ...extra,
    });
    const b = await readJson(r);
    if (r.status !== 201) throw new Error(JSON.stringify(b));
    return b.report.id as string;
  };
  const report = async (id: string) =>
    (await readJson(await app.req(`/api/reports/${id}`, { cookie: app.admin }))).report;
  const itemOf = (plan: ImportPlan, name: string) => plan.items.find((i) => i.name === name);

  beforeAll(async () => {
    app = await startSourcesApp({}, true, { jobs: true });
    // A second copy of retail, standing in for another environment's file.
    mkdirSync(join(app.dataDir, "prod"), { recursive: true });
    copyFileSync(
      join(app.dataDir, "samples", "retail.duckdb"),
      join(app.dataDir, "prod", "retail.duckdb"),
    );
    await app.sources.run();
    editor = await createUser(app, "editor");
    const retail = await sourceByPath(app, "samples/retail.duckdb");
    const d = await readJson(
      await post("/api/models/draft", { sources: [{ sourceId: retail.id }] }),
    );
    modelDef = reviewAll(d.definition);
    const m = await post("/api/models", {
      name: "Retail",
      sources: d.sources,
      definition: modelDef,
    });
    modelId = (await readJson(m)).model.id;
    team = (await readJson(await post("/api/folders", { name: "Team" }))).folder.id;
    finance = (await readJson(await post("/api/folders", { name: "Finance", parentId: team })))
      .folder.id;
    ids.detail = await createReport("Detail", finance, { blocks: [table("t")] });
    ids.monthly = await createReport(
      "Monthly",
      finance,
      {
        blocks: [
          table("a", { drillThrough: { report: ids.detail } }),
          table("b", { drillThrough: { report: crypto.randomUUID() } }),
          { id: "c", type: "chart", category, measures: [qty] },
          { id: "i", type: "image", alt: "Logo" },
        ],
      },
      {},
    );
    // A picture in the image block.
    const f = new FormData();
    f.append("file", new File([png()], "a.png", { type: "image/png" }));
    const img = await readJson(
      await app.req(`/api/reports/${ids.monthly}/images`, {
        method: "POST",
        body: f,
        cookie: app.admin,
      }),
    );
    const cur = await report(ids.monthly);
    const put = await app.req(`/api/reports/${ids.monthly}`, {
      method: "PUT",
      json: {
        name: "Monthly",
        revision: cur.revision,
        definition: {
          ...cur.definition,
          blocks: cur.definition.blocks.map((b: { id: string }) =>
            b.id === "i" ? { ...b, imageId: img.image.id } : b,
          ),
        },
        writeFeatures: ["drillThrough", "reportContent"],
      },
      cookie: app.admin,
    });
    if (put.status !== 200) throw new Error(await put.text());
    await app.req(`/api/reports/${ids.monthly}/tags`, {
      method: "PUT",
      json: { tags: ["finance"] },
      cookie: app.admin,
    });
    // A report in the admin's own My reports.
    ids.private = await createReport("Mine", undefined as unknown as string, { blocks: [] });
  }, 120_000);
  afterAll(() => app.close());

  describe("export", () => {
    test("names things instead of ids, without secrets or history", async () => {
      const r = await post("/api/definitions/export", { reports: [ids.monthly] });
      expect(r.status).toBe(200);
      expect(r.headers.get("content-disposition")).toBe(
        'attachment; filename="quackui-definitions.json"',
      );
      expect(r.headers.get("cache-control")).toBe("no-store");
      const text = await r.text();
      expect(text).not.toMatch(UUID);
      expect(text).not.toContain('"revision"');
      expect(text).not.toContain("createdAt");
      const b: Bundle = JSON.parse(text);
      expect(b.format).toBe("quackui.definitions/v1");
      expect(b.sources).toEqual([
        { key: "data:samples/retail.duckdb", kind: "data", path: "samples/retail.duckdb" },
      ]);
      expect(b.models.map((m) => [m.name, m.sources])).toEqual([
        ["Retail", [{ alias: "retail", source: "data:samples/retail.duckdb" }]],
      ]);
      const [monthly] = b.reports;
      expect(monthly).toMatchObject({
        name: "Monthly",
        model: "Retail",
        folder: ["Team", "Finance"],
        tags: ["finance"],
      });
      const blocks = monthly?.definition.blocks as Record<string, unknown>[];
      expect(blocks[0]?.drillThrough).toEqual({
        report: { folder: ["Team", "Finance"], model: "Retail", name: "Detail" },
      });
      // A drill-through to a report that is gone is left out; the image keeps its alt text.
      expect(blocks[1]?.drillThrough).toBeUndefined();
      expect(blocks[3]).toMatchObject({ type: "image", alt: "Logo" });
      expect(blocks[3]).not.toHaveProperty("imageId");
    });

    test("is byte-identical when nothing changed, and a change touches only its entry", async () => {
      const a = await exportText();
      expect(await exportText()).toBe(a);
      const cur = await report(ids.detail);
      await app.req(`/api/reports/${ids.detail}`, {
        method: "PUT",
        json: {
          name: "Detail",
          description: "Rows",
          revision: cur.revision,
          definition: cur.definition,
        },
        cookie: app.admin,
      });
      const b = await exportText();
      const la = a.split("\n");
      const lb = b.split("\n");
      expect(lb.length).toBe(la.length);
      expect(lb.filter((line, i) => line !== la[i])).toEqual(['      "description": "Rows",']);
    });

    test("everything leaves out My reports; choosing one is refused", async () => {
      const all = await exported();
      expect(all.reports.map((r) => r.name)).not.toContain("Mine");
      const r = await post("/api/definitions/export", { reports: [ids.private] });
      expect(r.status).toBe(400);
    });

    test("unknown and empty selections are refused", async () => {
      expect(
        (await post("/api/definitions/export", { models: [crypto.randomUUID()] })).status,
      ).toBe(404);
      expect((await post("/api/definitions/export", {})).status).toBe(400);
    });

    test("an unsupported chart is refused rather than stripped", async () => {
      const id = await createReport("Future", finance, { blocks: [] });
      await app.sql`UPDATE reports SET definition = ${JSON.stringify({
        tabs: [{ id: "p", name: "Page" }],
        blocks: [{ id: "x", type: "chart", tabId: "p", chart: "from-the-future" }],
      })}::jsonb WHERE id = ${id}`;
      const r = await post("/api/definitions/export", { reports: [id] });
      expect(r.status).toBe(409);
      await app.sql`DELETE FROM reports WHERE id = ${id}`;
    });

    test("Postgres and uploaded sources are named, not located", async () => {
      const copy = await sourceByPath(app, "prod/retail.duckdb");
      const d = await readJson(
        await post("/api/models/draft", { sources: [{ sourceId: copy.id }] }),
      );
      const m = await readJson(
        await post("/api/models", {
          name: "Warehouse",
          sources: d.sources,
          definition: reviewAll(d.definition),
        }),
      );
      // Stand the copy in for a Postgres source, then for an upload stored under its id.
      await app.sql`UPDATE sources SET location = 'postgres', name = 'warehouse', relative_path = 'warehouse' WHERE id = ${copy.id}`;
      let b = await exported({ models: [m.model.id] });
      expect(b.sources).toEqual([
        { key: "postgres:warehouse", kind: "postgres", path: "warehouse" },
      ]);
      await app.sql`UPDATE sources SET location = 'uploads', name = 'q3.duckdb', relative_path = ${`${copy.id}/q3.duckdb`} WHERE id = ${copy.id}`;
      const text = await exportText({ models: [m.model.id] });
      expect(text).not.toContain(copy.id);
      b = JSON.parse(text);
      expect(b.sources[0]?.key).toBe("uploads:q3.duckdb");
      await app.sql`UPDATE sources SET location = 'data', name = 'retail.duckdb', relative_path = 'prod/retail.duckdb' WHERE id = ${copy.id}`;
      await app.sql`DELETE FROM models WHERE id = ${m.model.id}`;
    });

    test("never hands out a file import would refuse", async () => {
      // Copies of Retail, past the model limit.
      await app.sql`
        INSERT INTO models (id, name, current_version)
        SELECT gen_random_uuid(), 'Bulk ' || n, 1 FROM generate_series(1, ${MAX_BUNDLE_MODELS}) n`;
      try {
        await app.sql`
          INSERT INTO model_versions (model_id, version, definition)
          SELECT m.id, 1, v.definition FROM models m, model_versions v
          WHERE m.name LIKE 'Bulk %' AND v.model_id = ${modelId}
            AND v.version = (SELECT current_version FROM models WHERE id = ${modelId})`;
        const r = await post("/api/definitions/export", { all: true });
        expect(r.status).toBe(400);
        expect((await readJson(r)).error.message).toContain(`at most ${MAX_BUNDLE_MODELS} models`);
      } finally {
        await app.sql`DELETE FROM models WHERE name LIKE 'Bulk %'`;
      }
    });

    test("is recorded, and only for admins", async () => {
      const before = await count("audit_log");
      await exportText({ models: [modelId] });
      const [e] = await app.sql`SELECT action, details FROM audit_log ORDER BY id DESC LIMIT 1`;
      expect(e.action).toBe("definitions.export");
      expect(await count("audit_log")).toBe(before + 1);
      for (const path of [
        "/api/definitions/export",
        "/api/definitions/import/preview",
        "/api/definitions/import",
      ])
        expect(
          (await post(path, { all: true, bundle: "{}", planId: "a".repeat(64) }, editor)).status,
        ).toBe(403);
    });
  });

  describe("preview and import", () => {
    test("previewing changes nothing, and a round trip is unchanged", async () => {
      // A dangling drill-through is left out of the export, so importing it back would drop it.
      const cur = await report(ids.monthly);
      const put = await app.req(`/api/reports/${ids.monthly}`, {
        method: "PUT",
        json: {
          name: "Monthly",
          revision: cur.revision,
          definition: {
            ...cur.definition,
            blocks: cur.definition.blocks.map(
              ({ drillThrough, ...b }: { id: string; drillThrough?: object }) =>
                b.id === "b" ? b : { ...b, drillThrough },
            ),
          },
          writeFeatures: ["drillThrough", "reportContent"],
        },
        cookie: app.admin,
      });
      expect(put.status).toBe(200);
      const bundle = await exportText();
      const before = await counts();
      const plan = await preview({ bundle });
      expect(plan.hasProblems).toBe(false);
      expect(plan.items.filter((i) => i.action !== "unchanged")).toEqual([]);
      expect(plan.sources[0]).toMatchObject({
        key: "data:samples/retail.duckdb",
        matchedBy: "default",
      });
      expect(await counts()).toEqual(before);
      // Applying it changes nothing and records nothing.
      const r = await post("/api/definitions/import", { bundle, planId: plan.planId });
      expect(r.status).toBe(200);
      expect((await readJson(r)).counts).toMatchObject({
        created: 0,
        updated: 0,
        foldersCreated: 0,
      });
      expect(await counts()).toEqual(before);
    });

    test("a malformed bundle is refused with where it is wrong", async () => {
      for (const bundle of [
        "not json",
        '{"format":"other/v1"}',
        '{"format":"quackui.definitions/v1"}',
      ]) {
        const r = await post("/api/definitions/import/preview", { bundle });
        expect(r.status).toBe(400);
        expect((await readJson(r)).error.code).toBe("invalid_bundle");
      }
    });

    test("a folder map imports copies into new folders, with drill-throughs between them", async () => {
      const bundle = await exportText({ reports: [ids.monthly, ids.detail] });
      const folderMap = [{ from: ["Team", "Finance"], to: ["Staging", "Finance"] }];
      const before = await counts();
      const plan = await preview({ bundle, folderMap });
      expect(plan.folders).toEqual([
        { path: ["Staging"], exists: false },
        { path: ["Staging", "Finance"], exists: false },
      ]);
      expect(itemOf(plan, "Monthly")).toMatchObject({
        action: "create",
        folder: ["Staging", "Finance"],
      });
      expect(itemOf(plan, "Monthly")?.warnings[0]).toContain("upload its picture");
      expect(itemOf(plan, "Retail")?.action).toBe("unchanged");
      const r = await post("/api/definitions/import", { bundle, folderMap, planId: plan.planId });
      const result = await readJson(r);
      expect(r.status).toBe(200);
      expect(result.counts).toEqual({ created: 2, updated: 0, unchanged: 1, foldersCreated: 2 });
      const after = await counts();
      expect(after.reports).toBe(before.reports + 2);
      const copy = await report(
        result.items.find((i: { name: string }) => i.name === "Monthly").id,
      );
      const detailCopy = result.items.find((i: { name: string }) => i.name === "Detail").id;
      expect(copy.folder.name).toBe("Finance");
      expect(copy.tags).toEqual(["finance"]);
      expect(copy.definition.blocks[0].drillThrough).toEqual({ report: detailCopy });
      // The legacy chart stays legacy; the image block is empty.
      expect(copy.definition.blocks[2].chartConfig).toBeUndefined();
      expect(copy.definition.blocks[3].imageId).toBeNull();
      const audit = await app.sql`
        SELECT action, details FROM audit_log ORDER BY id DESC LIMIT 10`;
      const actions = audit.map((a: { action: string }) => a.action);
      expect(actions).toContain("definitions.import");
      expect(actions).toContain("folder.create");
      const created = audit.find((a: { action: string }) => a.action === "report.create");
      expect(created.details.imported).toBe(true);
      // The same again changes nothing.
      const again = await preview({ bundle, folderMap });
      expect(again.items.every((i) => i.action === "unchanged")).toBe(true);
    });

    test("updates keep version and revision history; tags alone keep the revision", async () => {
      const b = await exported({ reports: [ids.monthly] });
      const [model] = b.models;
      const [monthly] = b.reports;
      if (!model || !monthly) throw new Error("missing");
      model.description = "From Git";
      const versions = await count("model_versions");
      let r = await apply({ bundle: JSON.stringify(b) });
      expect(r.status).toBe(200);
      expect(await count("model_versions")).toBe(versions + 1);

      const before = await report(ids.monthly);
      monthly.tags = ["finance", "monthly"];
      r = await apply({ bundle: JSON.stringify(b) });
      expect((await readJson(r)).counts.updated).toBe(1);
      const after = await report(ids.monthly);
      expect(after.tags).toEqual(["finance", "monthly"]);
      expect(after.revision).toBe(before.revision);
      // The picture stays in the image block with the same id.
      expect(after.definition.blocks[3].imageId).toBe(before.definition.blocks[3].imageId);

      monthly.description = "Changed";
      r = await apply({ bundle: JSON.stringify(b) });
      expect(r.status).toBe(200);
      expect((await report(ids.monthly)).revision).toBe(before.revision + 1);
    });

    test("problems are found item by item", async () => {
      const b = await exported({ reports: [ids.monthly] });
      const model = b.models[0] as Bundle["models"][number];
      const monthly = b.reports[0] as Bundle["reports"][number];
      const broken = structuredClone(b);
      (broken.models[0] as typeof model).definition.dimensions = model.definition.dimensions.map(
        (d) => (d.id === category ? { ...d, column: "nope" } : d),
      );
      let plan = await preview({ bundle: JSON.stringify(broken) });
      expect(plan.hasProblems).toBe(true);
      expect(itemOf(plan, "Retail")?.problems.length).toBeGreaterThan(0);
      expect(itemOf(plan, "Monthly")?.problems).toEqual([
        { code: "model_problems", message: "Its model has problems" },
      ]);

      const fields = structuredClone(b);
      const blocks = (fields.reports[0] as typeof monthly).definition.blocks as {
        columns?: string[];
      }[];
      (blocks[0] as { columns: string[] }).columns = ["d:nope"];
      plan = await preview({ bundle: JSON.stringify(fields) });
      expect(itemOf(plan, "Monthly")?.problems.map((p) => p.code)).toContain("unknown_field");

      const alias = structuredClone(b);
      const def = JSON.stringify(model.definition).replaceAll('"alias":"retail"', '"alias":"shop"');
      (alias.models[0] as typeof model).sources = [
        { alias: "shop", source: "data:samples/retail.duckdb" },
      ];
      (alias.models[0] as typeof model).definition = JSON.parse(def);
      alias.reports = [];
      plan = await preview({ bundle: JSON.stringify(alias) });
      expect(itemOf(plan, "Retail")?.problems.map((p) => p.code)).toContain("alias_changed");

      const refs = structuredClone(b);
      const r0 = refs.reports[0] as typeof monthly;
      r0.model = "Nope";
      plan = await preview({ bundle: JSON.stringify(refs) });
      expect(itemOf(plan, "Monthly")?.problems.map((p) => p.code)).toContain("unknown_model");

      const self = structuredClone(b);
      const sb = (self.reports[0] as typeof monthly).definition.blocks as Record<string, unknown>[];
      (sb[0] as Record<string, unknown>).drillThrough = {
        report: { folder: ["Team", "Finance"], model: "Retail", name: "Monthly" },
      };
      (sb[1] as Record<string, unknown>).drillThrough = {
        report: { folder: ["Team"], model: "Retail", name: "Nowhere" },
      };
      plan = await preview({ bundle: JSON.stringify(self) });
      const codes = itemOf(plan, "Monthly")?.problems.map((p) => p.code);
      expect(codes).toContain("drill_through");
      expect(codes).toContain("unknown_drill_through");
    });

    test("a report on a model only in the target uses that model", async () => {
      const b = await exported({ reports: [ids.detail] });
      b.models = [];
      b.sources = [];
      const plan = await preview({ bundle: JSON.stringify(b) });
      expect(plan.hasProblems).toBe(false);
      expect(itemOf(plan, "Detail")?.action).toBe("unchanged");
    });

    test("sources bind by map or by path, and must be ready", async () => {
      const copy = await sourceByPath(app, "prod/retail.duckdb");
      const b = await exported({ models: [modelId] });
      const m = b.models[0] as Bundle["models"][number];
      m.name = "Retail prod";
      let plan = await preview({
        bundle: JSON.stringify(b),
        sourceMap: { "data:samples/retail.duckdb": copy.id },
      });
      expect(plan.sources[0]).toMatchObject({ sourceId: copy.id, matchedBy: "map" });
      expect(itemOf(plan, "Retail prod")).toMatchObject({ action: "create", problems: [] });
      expect(itemOf(plan, "Retail prod")?.warnings[0]).toContain("Only admins");

      b.sources = [{ key: "data:nowhere.duckdb", kind: "data", path: "nowhere.duckdb" }];
      m.sources = [{ alias: "retail", source: "data:nowhere.duckdb" }];
      plan = await preview({ bundle: JSON.stringify(b) });
      expect(plan.problems.map((p) => p.code)).toEqual(["unbound_source"]);

      await app.sql`UPDATE sources SET status = 'missing' WHERE id = ${copy.id}`;
      plan = await preview({
        bundle: JSON.stringify(b),
        sourceMap: { "data:nowhere.duckdb": copy.id },
      });
      expect(plan.problems.map((p) => p.code)).toEqual(["source_not_ready"]);
      await app.sql`UPDATE sources SET status = 'ready' WHERE id = ${copy.id}`;
    });

    test("a column protection conflict is an item problem; the rest is still checked", async () => {
      const copy = await sourceByPath(app, "prod/retail.duckdb");
      await app.sql`INSERT INTO column_protections (source_id, schema_name, table_name, column_name)
        VALUES (${copy.id}, 'main', 'sales', 'gone')`;
      const b = await exported({ reports: [ids.detail] });
      (b.models[0] as Bundle["models"][number]).name = "Retail protected";
      (b.reports[0] as Bundle["reports"][number]).model = "Retail protected";
      const plan = await preview({
        bundle: JSON.stringify(b),
        sourceMap: { "data:samples/retail.duckdb": copy.id },
      });
      expect(itemOf(plan, "Retail protected")?.problems[0]?.code).toBe(
        "column_protection_conflict",
      );
      expect(itemOf(plan, "Detail")?.problems[0]?.code).toBe("model_problems");
      await app.sql`DELETE FROM column_protections WHERE source_id = ${copy.id}`;
    });

    test("a row security decision must be made in QuackUI", async () => {
      const g = await readJson(await post("/api/groups", { name: "UK" }));
      const rule = await app.req(`/api/models/${modelId}/row-rules/${g.group.id}`, {
        method: "PUT",
        json: { conditions: [{ dimension: category, values: ["Toys"] }] },
        cookie: app.admin,
      });
      expect(rule.status).toBe(200);
      const b = await exported({ models: [modelId] });
      const m = b.models[0] as Bundle["models"][number];
      m.definition.dimensions = m.definition.dimensions.filter((d) => d.id !== category);
      const plan = await preview({ bundle: JSON.stringify(b) });
      const p = itemOf(plan, "Retail")?.problems[0];
      expect(p?.code).toBe("row_rule_conflict");
      expect(p?.message).toContain("Make this change in QuackUI first");
      await app.req(`/api/groups/${g.group.id}`, { method: "DELETE", cookie: app.admin });
    });

    test("folder maps match whole names, longest first, and paths can't be too deep", async () => {
      const b = await exported({ reports: [ids.detail] });
      let plan = await preview({
        bundle: JSON.stringify(b),
        folderMap: [
          { from: ["team"], to: ["X"] },
          { from: ["Team", "Finance"], to: ["Y"] },
          { from: ["Team", "Fin"], to: ["Z"] },
        ],
      });
      expect(itemOf(plan, "Detail")?.folder).toEqual(["Y"]);
      plan = await preview({
        bundle: JSON.stringify(b),
        folderMap: [{ from: ["Team"], to: Array.from({ length: 10 }, (_, i) => `L${i}`) }],
      });
      expect(itemOf(plan, "Detail")?.problems.map((p) => p.code)).toContain("folder_too_deep");
    });

    test("two reports landing in one place are a problem", async () => {
      const b = await exported({ reports: [ids.detail] });
      const r = b.reports[0] as Bundle["reports"][number];
      b.reports = [r, { ...r, folder: ["Team", "Other"] }];
      const plan = await preview({
        bundle: JSON.stringify(b),
        folderMap: [{ from: ["Team", "Other"], to: ["Team", "Finance"] }],
      });
      expect(plan.problems.map((p) => p.code)).toEqual(["duplicate_report"]);
      // Only the duplicate is reported, not the failed save against its twin.
      for (const item of plan.items.filter((i) => i.kind === "report"))
        expect(item.problems.map((p) => p.code)).toEqual(["duplicate_report"]);
    });

    test("uploads with the same name round-trip without a map", async () => {
      const samples = await sourceByPath(app, "samples/retail.duckdb");
      const copy = await sourceByPath(app, "prod/retail.duckdb");
      const d = await readJson(
        await post("/api/models/draft", { sources: [{ sourceId: copy.id }] }),
      );
      const m = await readJson(
        await post("/api/models", {
          name: "Warehouse",
          sources: d.sources,
          definition: reviewAll(d.definition),
        }),
      );
      try {
        for (const x of [samples, copy])
          await app.sql`UPDATE sources SET location = 'uploads', name = 'q3.duckdb', relative_path = ${`${x.id}/q3.duckdb`} WHERE id = ${x.id}`;
        const b = await exported({ models: [modelId, m.model.id] });
        expect(b.sources.map((x) => x.key)).toEqual(["uploads:q3.duckdb", "uploads:q3.duckdb#2"]);
        const plan = await preview({ bundle: JSON.stringify(b) });
        expect(plan.problems).toEqual([]);
        expect(plan.sources.map((x) => [x.key, x.sourceId])).toEqual([
          ["uploads:q3.duckdb", samples.id],
          ["uploads:q3.duckdb#2", copy.id],
        ]);
        expect(plan.items.every((i) => i.action === "unchanged")).toBe(true);
      } finally {
        await app.sql`UPDATE sources SET location = 'data', name = 'retail.duckdb', relative_path = 'samples/retail.duckdb' WHERE id = ${samples.id}`;
        await app.sql`UPDATE sources SET location = 'data', name = 'retail.duckdb', relative_path = 'prod/retail.duckdb' WHERE id = ${copy.id}`;
        await app.sql`DELETE FROM models WHERE id = ${m.model.id}`;
      }
    });

    test("a drill-through into My reports is kept, though no file can name it", async () => {
      const id = await createReport("To mine", team, {
        blocks: [table("t", { drillThrough: { report: ids.private } })],
      });
      try {
        const b = await exported({ reports: [id] });
        expect(JSON.stringify(b)).not.toContain("drillThrough");
        const plan = await preview({ bundle: JSON.stringify(b) });
        expect(itemOf(plan, "To mine")?.action).toBe("unchanged");
        (b.reports[0] as Bundle["reports"][number]).description = "Edited in Git";
        expect((await apply({ bundle: JSON.stringify(b) })).status).toBe(200);
        expect((await report(id)).definition.blocks[0].drillThrough).toEqual({
          report: ids.private,
        });
      } finally {
        await app.sql`DELETE FROM reports WHERE id = ${id}`;
      }
    });

    test("a report kept as it is must still fit its model when the bundle changes the model", async () => {
      const b = await exported({ reports: [ids.detail] });
      const model = b.models[0] as Bundle["models"][number];
      model.definition.dimensions = model.definition.dimensions.filter((d) => d.id !== category);
      const plan = await preview({ bundle: JSON.stringify(b) });
      expect(plan.hasProblems).toBe(true);
      expect(itemOf(plan, "Detail")?.problems.length).toBeGreaterThan(0);
    });

    test("two new reports may drill through to each other", async () => {
      const b = await exported({ reports: [ids.detail] });
      const d = b.reports[0] as Bundle["reports"][number];
      const ref = (name: string) => ({ report: { folder: ["Loop"], model: "Retail", name } });
      const withDrill = (name: string, to: string): Bundle["reports"][number] => {
        const def = structuredClone(d.definition) as { blocks: Record<string, unknown>[] };
        def.blocks = def.blocks.map((blk) => ({ ...blk, drillThrough: ref(to) }));
        return { ...d, name, folder: ["Loop"], definition: def as typeof d.definition };
      };
      b.reports = [withDrill("A", "B"), withDrill("B", "A")];
      const r = await apply({ bundle: JSON.stringify(b) });
      const out = await readJson(r);
      expect(r.status).toBe(200);
      const idOf = (n: string) => out.items.find((i: { name: string }) => i.name === n).id;
      expect((await report(idOf("A"))).definition.blocks[0].drillThrough).toEqual({
        report: idOf("B"),
      });
      expect((await report(idOf("B"))).definition.blocks[0].drillThrough).toEqual({
        report: idOf("A"),
      });
    });

    test("a report saved since the preview makes it stale", async () => {
      const b = await exported({ reports: [ids.detail] });
      (b.reports[0] as Bundle["reports"][number]).description = "Stale check";
      const bundle = JSON.stringify(b);
      const plan = await preview({ bundle });
      const cur = await report(ids.detail);
      const put = await app.req(`/api/reports/${ids.detail}`, {
        method: "PUT",
        json: {
          name: cur.name,
          description: "Edited meanwhile",
          revision: cur.revision,
          definition: cur.definition,
          writeFeatures: ["drillThrough", "reportContent"],
        },
        cookie: app.admin,
      });
      expect(put.status).toBe(200);
      const r = await post("/api/definitions/import", { bundle, planId: plan.planId });
      expect([r.status, (await readJson(r)).error.code]).toEqual([409, "plan_changed"]);
      expect((await report(ids.detail)).description).toBe("Edited meanwhile");
    });

    test("a change since the preview, or a plan with problems, is refused and saves nothing", async () => {
      const b = await exported({ reports: [ids.detail] });
      (b.reports[0] as Bundle["reports"][number]).description = "Again";
      const bundle = JSON.stringify(b);
      const plan = await preview({ bundle });
      const cur = await report(ids.detail);
      await app.req(`/api/reports/${ids.detail}/tags`, {
        method: "PUT",
        json: { tags: ["moved"] },
        cookie: app.admin,
      });
      const before = await counts();
      let r = await post("/api/definitions/import", { bundle, planId: plan.planId });
      expect([r.status, (await readJson(r)).error.code]).toEqual([409, "plan_changed"]);
      expect(await counts()).toEqual(before);
      expect((await report(ids.detail)).revision).toBe(cur.revision);

      (b.reports[0] as Bundle["reports"][number]).model = "Nope";
      const bad = JSON.stringify(b);
      const p2 = await preview({ bundle: bad });
      r = await post("/api/definitions/import", { bundle: bad, planId: p2.planId });
      expect([r.status, (await readJson(r)).error.code]).toEqual([400, "import_problems"]);
      expect(await counts()).toEqual(before);
    });

    test("API tokens: admin:read previews, admin:write imports", async () => {
      const token = async (scopes: string[]) =>
        (
          await readJson(
            await post("/api/tokens", { name: `t${scopes}`, expiresInDays: 1, scopes }),
          )
        ).secret as string;
      const read = await token(["admin:read"]);
      const write = await token(["admin:write"]);
      const as = (secret: string) => ({ authorization: `Bearer ${secret}` });
      const call = (path: string, json: unknown, secret: string) =>
        app.req(path, { json, headers: as(secret) });
      const bundle = await exportText({ models: [modelId] });
      const p = await call("/api/definitions/import/preview", { bundle }, read);
      expect(p.status).toBe(200);
      const { planId } = await readJson(p);
      expect((await call("/api/definitions/import", { bundle, planId }, read)).status).toBe(403);
      expect((await call("/api/definitions/export", { all: true }, write)).status).toBe(200);
      expect((await call("/api/definitions/import", { bundle, planId }, write)).status).toBe(200);
    });
  });
});
