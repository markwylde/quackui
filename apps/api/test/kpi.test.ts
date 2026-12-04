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
const orderDate = D("dim_date", "full_date");
const qty = M("sales", "quantity", "sum");
const net = M("sales", "net_amount", "sum");

const kpi = (extra: object = {}) => ({
  id: "k",
  type: "kpi",
  title: "Units",
  measure: qty,
  target: { kind: "measure", field: net },
  comparison: { field: orderDate, period: "this:year", against: "year" },
  layout: { x: 0, y: 0, w: 280, h: 160 },
  ...extra,
});

const until = async <T>(fn: () => Promise<T | null | undefined | false>, ms = 20_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out waiting");
    await Bun.sleep(100);
  }
};

describe.skipIf(!hasDb)("KPI tiles API (kpi-tiles)", () => {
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
        name: `KPIs ${crypto.randomUUID()}`,
        modelId,
        folderId: team,
        definition,
        ...(writeFeatures ? { writeFeatures } : {}),
      },
      cookie: editor,
    });

  test("saving needs the kpiTiles write feature, and an old client can't save over a KPI", async () => {
    const refused = await create({ blocks: [kpi()] }, ["relativeDates"]);
    expect(refused.status).toBe(409);
    expect((await readJson(refused)).error).toMatchObject({
      code: "unsupported_write_features",
      details: { missing: ["kpiTiles"] },
    });
    const saved = await create({ blocks: [kpi()] }, ["kpiTiles"]);
    expect(saved.status).toBe(201);
    const report = (await readJson(saved)).report;
    expect(report.definition.blocks[0]).toMatchObject({
      type: "kpi",
      measure: qty,
      comparison: { against: "year" },
    });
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

  test("an invalid KPI is refused, naming the block", async () => {
    const bad = await create(
      { blocks: [kpi({ comparison: { field: category, against: "period" } })] },
      ["kpiTiles"],
    );
    expect(bad.status).toBe(400);
    const { error } = await readJson(bad);
    expect(error.code).toBe("invalid_report");
    expect(JSON.stringify(error)).toContain('"blockId":"k"');
  });

  test("a run stores the KPI's main and comparison queries and both periods' dates", async () => {
    const saved = await create({ blocks: [kpi()] }, ["kpiTiles"]);
    const reportId = (await readJson(saved)).report.id;
    const start = await app.req(`/api/reports/${reportId}/runs`, { json: {}, cookie: editor });
    expect(start.status).toBe(202);
    const id = (await readJson(start)).run.id;
    const run = await until(async () => {
      const r = (await readJson(await app.req(`/api/runs/${id}`, { cookie: editor }))).run;
      return r.status !== "queued" && r.status !== "running" ? r : null;
    });
    expect(run.status).toBe("succeeded");
    expect(
      run.queries.map((q: { blockId: string; part: string }) => `${q.blockId}:${q.part}`),
    ).toEqual(["k:main", "k:comparison"]);
    const periods = run.resolvedPeriods.map((p: { period: string }) => p.period).sort();
    expect(periods).toEqual(["this:year", "yearago:this:year"]);
    const byPeriod = Object.fromEntries(
      run.resolvedPeriods.map((p: { period: string; start: string }) => [p.period, p.start]),
    );
    expect(Number(byPeriod["yearago:this:year"].slice(0, 4))).toBe(
      Number(byPeriod["this:year"].slice(0, 4)) - 1,
    );
    const res = await readJson(await app.req(`/api/runs/${id}/results`, { cookie: editor }));
    expect(res.results.map((r: { part: string }) => r.part).sort()).toEqual(["comparison", "main"]);
  });
});
