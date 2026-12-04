import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { ModelDefinition } from "@quackui/shared";
import {
  createUser,
  reviewAll,
  type SourcesApp,
  sharedFolder,
  shareModel,
  sourceByPath,
  startSourcesApp,
} from "./fixtures.ts";
import { hasDb, readJson } from "./harness.ts";

const D = (t: string, c: string) => `d:retail.main.${t}.${c}`;
const M = (t: string, c: string, a: string) => `m:retail.main.${t}.${c}.${a}`;
const category = D("dim_product", "category");
const order = D("sales", "order_id");
const qty = M("sales", "quantity", "sum");

const table = (drillThrough: object) => ({
  id: "t",
  type: "table",
  columns: [category, qty],
  drillThrough,
});

describe.skipIf(!hasDb)("drill-through API (drill-through)", () => {
  let app: SourcesApp;
  let editor: string;
  let modelId: string;
  let team: string;

  beforeAll(async () => {
    app = await startSourcesApp({}, true, { jobs: true });
    await app.sources.run();
    editor = await createUser(app, "editor");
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

  const create = (definition: object, writeFeatures?: string[]) =>
    app.req("/api/reports", {
      json: {
        name: `Drill ${crypto.randomUUID()}`,
        modelId,
        folderId: team,
        definition,
        ...(writeFeatures ? { writeFeatures } : {}),
      },
      cookie: editor,
    });

  test("saving needs the drillThrough write feature", async () => {
    const refused = await create({ blocks: [table({ columns: [order, qty] })] }, ["kpiTiles"]);
    expect(refused.status).toBe(409);
    expect((await readJson(refused)).error).toMatchObject({
      code: "unsupported_write_features",
      details: { missing: ["drillThrough"] },
    });
    const saved = await create({ blocks: [table({ columns: [order, qty] })] }, ["drillThrough"]);
    expect(saved.status).toBe(201);
    const report = (await readJson(saved)).report;
    expect(report.definition.blocks[0].drillThrough).toEqual({ columns: [order, qty] });
    // An old client can't save over it.
    const old = await app.req(`/api/reports/${report.id}`, {
      method: "PUT",
      json: {
        name: report.name,
        revision: report.revision,
        definition: { blocks: [{ id: "t", type: "table", columns: [category] }] },
      },
      cookie: editor,
    });
    expect(old.status).toBe(409);
  });

  test("invalid settings and a target that is the report itself are refused", async () => {
    const bad = await create({ blocks: [table({ columns: [`${qty}~max`, "d:nope"] })] }, [
      "drillThrough",
    ]);
    expect(bad.status).toBe(400);
    const problems = (await readJson(bad)).error.details.problems.map(
      (p: { code: string; itemId?: string }) => [p.code, p.itemId],
    );
    expect(problems).toEqual([
      ["drill_through", `${qty}~max`],
      ["unknown_field", "d:nope"],
    ]);

    const saved = (
      await readJson(await create({ blocks: [table({ columns: [order] })] }, ["drillThrough"]))
    ).report;
    const self = await app.req(`/api/reports/${saved.id}`, {
      method: "PUT",
      json: {
        name: saved.name,
        revision: saved.revision,
        definition: { blocks: [table({ report: saved.id })] },
        writeFeatures: ["drillThrough"],
      },
      cookie: editor,
    });
    expect(self.status).toBe(400);
    expect((await readJson(self)).error.details.problems[0]).toMatchObject({
      code: "drill_through",
      blockId: "t",
    });
    // Another report, even one the editor can't open, is fine.
    const other = await app.req(`/api/reports/${saved.id}`, {
      method: "PUT",
      json: {
        name: saved.name,
        revision: saved.revision,
        definition: { blocks: [table({ report: crypto.randomUUID() })] },
        writeFeatures: ["drillThrough"],
      },
      cookie: editor,
    });
    expect(other.status).toBe(200);
  });

  test("detail rows answer through the query API with the row cap", async () => {
    const viewer = await createUser(app, "viewer");
    const r = await app.req(`/api/models/${modelId}/query`, {
      json: {
        spec: {
          dimensions: [order, category],
          measures: [qty],
          limit: 3,
          detail: { measure: qty },
        },
      },
      cookie: viewer,
    });
    const b = await readJson(r);
    expect(r.status).toBe(200);
    expect([b.rows.length, b.truncated]).toEqual([3, true]);
    const bad = await app.req(`/api/models/${modelId}/query`, {
      json: { spec: { dimensions: [category], detail: { measure: category } } },
      cookie: viewer,
    });
    expect(bad.status).toBe(400);
    expect((await readJson(bad)).error.code).toBe("invalid_query");
  });
});
