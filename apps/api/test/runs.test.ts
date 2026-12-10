import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { join } from "node:path";
import {
  CHART_TEMPLATE_IDS,
  type ChartBlock,
  type ModelDefinition,
  type QueryResult,
  type QuerySpec,
  ReportDefinitionReadSchema,
} from "@quackui/shared";
import { makeDb } from "../../../packages/query/test/fixtures.ts";
import { createWebServer } from "../../web/server.ts";
import {
  catalogueDefinitions,
  catalogueStatements,
} from "../../web/test/fixtures/chartCatalogue.ts";
import { loadConfig } from "../src/config.ts";
import { HttpError } from "../src/http.ts";
import { runDuration, runsFinished } from "../src/metrics.ts";
import type { Loaded } from "../src/query/service.ts";
import { ScheduleService } from "../src/runs/schedules.ts";
import { type QueryRunner, RunService, SCHEDULED_QUEUE } from "../src/runs/service.ts";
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
const year = D("dim_date", "year");
const qty = M("sales", "quantity", "sum");

const definition = (required = false) => ({
  filters: [{ id: "p1", field: year, op: "eq", values: [], prompt: { label: "Year", required } }],
  blocks: [
    {
      id: "t",
      type: "table",
      title: "Top categories",
      columns: [category, qty],
      sort: [{ field: qty, dir: "desc" }],
      limit: 5,
      layout: { x: 0, y: 0, w: 400, h: 300 },
    },
    {
      id: "x",
      type: "crosstab",
      rows: [category],
      columns: [year],
      measures: [qty],
      totals: { rows: true, columns: true, grand: true },
      layout: { x: 0, y: 400, w: 400, h: 300 },
    },
  ],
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

describe.skipIf(!hasDb)("report runs and schedules", () => {
  let app: SourcesApp;
  let viewer: string;
  let editor: string;
  let modelId: string;
  let reportId: string;
  let requiredId: string;
  let team: string;

  const runOf = async (id: string, cookie = viewer) =>
    (await readJson(await app.req(`/api/runs/${id}`, { cookie }))).run;
  const resultsOf = async (id: string) =>
    (await readJson(await app.req(`/api/runs/${id}/results`, { cookie: viewer }))).results;
  const finished = (id: string) =>
    until(async () => {
      const r = await runOf(id);
      return r.status !== "queued" && r.status !== "running" ? r : null;
    });

  beforeAll(async () => {
    app = await startSourcesApp({}, true, { jobs: true });
    await app.sources.run();
    viewer = await createUser(app, "viewer");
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
    const mk = async (name: string, def: object) => {
      const r = await app.req("/api/reports", {
        json: { name, modelId, folderId: team, definition: def },
        cookie: editor,
      });
      expect(r.status).toBe(201);
      return (await readJson(r)).report.id as string;
    };
    reportId = await mk("Sales overview", definition());
    requiredId = await mk("Yearly", definition(true));
  });
  afterAll(() => app.close());

  test("a viewer runs a report: queued, then succeeded, with SQL, results and logs", async () => {
    const counted = { trigger: "manual", status: "succeeded" };
    const before = [runsFinished.get(counted), runDuration.count(counted)];
    const r = await app.req(`/api/reports/${reportId}/runs`, {
      json: { answers: { p1: [2024] } },
      cookie: viewer,
    });
    expect(r.status).toBe(202);
    const started = (await readJson(r)).run;
    expect(started.status).toBe("queued");
    expect(started.trigger).toBe("manual");
    expect(started.requestedBy.displayName).toBe("A viewer");
    const run = await finished(started.id);
    expect(run.status).toBe("succeeded");
    expect([runsFinished.get(counted), runDuration.count(counted)]).toEqual([
      (before[0] ?? 0) + 1,
      (before[1] ?? 0) + 1,
    ]);
    expect(run.answers).toEqual({ p1: [2024] });
    expect(run.modelVersion).toBe(1);
    expect(run.labels.prompts.p1).toBe("Year");
    expect(
      run.queries.map((q: { blockId: string; part: string }) => `${q.blockId}:${q.part}`),
    ).toEqual(["t:main", "x:main", "x:rowTotals", "x:colTotals", "x:grand"]);
    for (const q of run.queries) {
      expect(q.status).toBe("ok");
      expect(q.sql).toContain("SELECT");
      expect(q.params).toContain(2024);
      expect(q.durationMs).toBeGreaterThanOrEqual(0);
    }
    const msgs = run.logs.map((l: { message: string }) => l.message);
    expect(msgs[0]).toBe("Queued");
    expect(msgs).toContain('Finished "Top categories"');
    expect(msgs[msgs.length - 1]).toMatch(/^Finished: succeeded/);
    const res = await readJson(await app.req(`/api/runs/${run.id}/results`, { cookie: viewer }));
    expect(res.results).toHaveLength(5);
    expect(res.results[0].result.rows.length).toBeGreaterThan(0);
    expect(res.results[0].result.cached).toBe(false);

    // The snapshot keeps the definition as run.
    const rep = (await readJson(await app.req(`/api/reports/${reportId}`, { cookie: editor })))
      .report;
    const def = structuredClone(rep.definition);
    def.blocks[0].columns = [category];
    def.blocks[0].sort = [];
    expect(
      (
        await app.req(`/api/reports/${reportId}`, {
          method: "PUT",
          json: { name: rep.name, definition: def, revision: rep.revision },
          cookie: editor,
        })
      ).status,
    ).toBe(200);
    expect((await runOf(run.id)).definition.blocks[0].columns).toEqual([
      { field: category },
      { field: qty },
    ]);
    def.blocks[0].columns = [category, qty];
    def.blocks[0].sort = [{ field: qty, dir: "desc" }];
    await app.req(`/api/reports/${reportId}`, {
      method: "PUT",
      json: { name: rep.name, definition: def, revision: rep.revision + 1 },
      cookie: editor,
    });
  });

  test("rerunning a saved chart uses its current measure and revalidates the recorded answers", async () => {
    const chartId = "category-chart";
    const amount = M("sales", "net_amount", "sum");
    const oldLayout = { x: 16, y: 24, w: 560, h: 320 };
    const oldChart = {
      id: chartId,
      type: "chart",
      chart: "column",
      category,
      measures: [qty],
      layout: oldLayout,
    };
    const filters = definition(true).filters;
    const create = await app.req("/api/reports", {
      json: {
        name: "Chart measure history",
        modelId,
        folderId: team,
        definition: { filters, blocks: [oldChart] },
      },
      cookie: editor,
    });
    expect(create.status).toBe(201);
    const report = (await readJson(create)).report;
    const path = `/api/reports/${report.id}/runs`;
    const start = async (answers: unknown) => {
      const res = await app.req(path, { json: { answers }, cookie: viewer });
      expect(res.status).toBe(202);
      return finished((await readJson(res)).run.id);
    };

    const oldRun = await start({ p1: [2024] });
    expect(oldRun.status).toBe("succeeded");
    const oldResults = await resultsOf(oldRun.id);
    expect(oldResults).toMatchObject([
      { blockId: chartId, part: "main", result: { columns: [{ id: category }, { id: qty }] } },
    ]);
    expect(oldResults[0].result.rows.length).toBeGreaterThan(0);

    const currentChart = { ...oldChart, measures: [amount], layout: { ...oldLayout, w: 640 } };
    const save = (revision: number, nextFilters: unknown) =>
      app.req(`/api/reports/${report.id}`, {
        method: "PUT",
        json: {
          revision,
          name: report.name,
          definition: { filters: nextFilters, blocks: [currentChart] },
        },
        cookie: editor,
      });
    const update = await save(report.revision, filters);
    expect(update.status).toBe(200);
    const revision = (await readJson(update)).report.revision;

    const proxy = createWebServer({ apiUrl: app.base, staticDir: app.dataDir, port: 0 });
    const fromHistory = (suffix = "") =>
      fetch(`http://127.0.0.1:${proxy.port}/api/runs/${oldRun.id}${suffix}`, {
        headers: { cookie: viewer },
      });
    const execute = spyOn(app.queries, "execute");
    let historical: typeof oldRun;
    try {
      const snapshot = await fromHistory();
      expect(snapshot.status).toBe(200);
      historical = (await readJson(snapshot)).run;
      expect(historical.reportRevision).toBe(report.revision);
      expect(historical.definition.blocks).toMatchObject([oldChart]);
      const recorded = await fromHistory("/results");
      expect(recorded.status).toBe(200);
      expect((await readJson(recorded)).results).toEqual(oldResults);
      expect(execute).not.toHaveBeenCalled();
    } finally {
      execute.mockRestore();
      proxy.stop(true);
    }

    const rerun = await start(historical.answers);
    expect(rerun.status).toBe("succeeded");
    expect(rerun.answers).toEqual({ p1: [2024] });
    expect(rerun.reportRevision).toBe(revision);
    expect(rerun.definition.blocks).toMatchObject([currentChart]);
    expect(rerun.queries).toMatchObject([{ blockId: chartId, part: "main", params: [2024] }]);
    expect(await resultsOf(rerun.id)).toMatchObject([
      {
        blockId: chartId,
        part: "main",
        result: { columns: [{ id: category }, { id: amount }] },
      },
    ]);

    const required = await save(revision, [
      ...filters,
      {
        id: "p2",
        field: category,
        op: "eq",
        values: [],
        prompt: { label: "Product category", required: true },
      },
    ]);
    expect(required.status).toBe(200);
    const rejected = await app.req(path, { json: { answers: historical.answers }, cookie: viewer });
    expect(rejected.status).toBe(400);
    expect(await readJson(rejected)).toMatchObject({
      error: { code: "prompt_required", message: '"Product category" needs an answer' },
    });
    const list = await readJson(
      await app.req(`/api/runs?reportId=${report.id}`, { cookie: viewer }),
    );
    expect(list.runs.map((run: { id: string }) => run.id)).toEqual([rerun.id, oldRun.id]);
  });

  test("a maximum-size v1 map configuration reaches the history snapshot through the proxy", async () => {
    const proxy = createWebServer({ apiUrl: app.base, staticDir: app.dataDir, port: 0 });
    try {
      const origin = `http://127.0.0.1:${proxy.port}`;
      const send = (path: string, body?: object) =>
        fetch(origin + path, {
          method: body ? "POST" : "GET",
          headers: { origin, cookie: editor, "content-type": "application/json" },
          body: body ? JSON.stringify(body) : undefined,
        });
      const limit = 128 * 1024;
      const overrides = { title: [{ id: "title", text: "" }] };
      const title = overrides.title[0];
      if (!title) throw new Error("Missing title fixture");
      title.text = "x".repeat(limit - Buffer.byteLength(JSON.stringify(overrides)));
      const feature = {
        type: "Feature",
        properties: { key: "Toys", note: "" },
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [0, 0],
              [1, 0],
              [1, 1],
              [0, 0],
            ],
          ],
        },
      };
      const geometry = { type: "FeatureCollection", features: [feature] };
      feature.properties.note = "x".repeat(limit - Buffer.byteLength(JSON.stringify(geometry)));
      expect(Buffer.byteLength(JSON.stringify(overrides))).toBe(limit);
      expect(Buffer.byteLength(JSON.stringify(geometry))).toBe(limit);
      const chartConfig = {
        version: 1,
        templateRevision: 1,
        preset: "orchid",
        asset: { kind: "inline", featureKey: "key", revision: 1, geometry },
        overrides,
      };
      const chart = {
        id: "map-chart",
        type: "chart",
        chart: "map",
        layout: { x: 16, y: 24, w: 560, h: 320 },
        chartConfig,
        bindings: {
          region: [{ id: "region", field: category }],
          values: [{ id: "value", field: qty }],
        },
      };
      const totalLimit = 1024 * 1024;
      const settingsBytes = Buffer.byteLength(JSON.stringify(chartConfig));
      const lastTitleLength = title.text.length - (settingsBytes * 4 - totalLimit);
      const blocksFor = (lastLength: number) =>
        Array.from({ length: 4 }, (_, index) => ({
          ...chart,
          id: index === 0 ? chart.id : `${chart.id}-${index}`,
          layout: { ...chart.layout, y: chart.layout.y + index * 340 },
          chartConfig:
            index < 3
              ? chartConfig
              : {
                  ...chartConfig,
                  overrides: { title: [{ ...title, text: title.text.slice(0, lastLength) }] },
                },
        }));
      const blocks = blocksFor(lastTitleLength);
      expect(
        blocks.reduce(
          (total, block) => total + Buffer.byteLength(JSON.stringify(block.chartConfig)),
          0,
        ),
      ).toBe(totalLimit);
      const body = {
        name: "Max chart configuration",
        modelId,
        folderId: team,
        chartWriteVersion: 1,
        definition: { blocks },
      };
      const excessive = await send("/api/reports", {
        ...body,
        definition: { blocks: blocksFor(lastTitleLength + 1) },
      });
      expect(excessive.status).toBe(400);
      expect((await readJson(excessive)).error.message).toContain("Combined report chart settings");
      const create = await send("/api/reports", body);
      const created = await readJson(create);
      expect({ status: create.status, error: created.error }).toEqual({
        status: 201,
        error: undefined,
      });
      const start = await send(`/api/reports/${created.report.id}/runs`, { answers: {} });
      expect(start.status).toBe(202);
      const run = await finished((await readJson(start)).run.id);
      expect(run.status).toBe("succeeded");

      const snapshot = await send(`/api/runs/${run.id}`);
      expect(snapshot.status).toBe(200);
      const detail = (await readJson(snapshot)).run;
      expect(detail.definition.blocks).toMatchObject(blocks);
      const recorded = await send(`/api/runs/${run.id}/results`);
      expect(recorded.status).toBe(200);
      const results = (await readJson(recorded)).results;
      expect(results).toMatchObject(
        blocks.map((block) => ({
          blockId: block.id,
          part: "main",
          result: { columns: [{ id: category }, { id: qty }] },
        })),
      );

      // A newer chart version can still expose its recorded rows by the original block ID.
      const future = {
        ...detail.definition,
        blocks: [{ ...chart, chartConfig: { version: 9 } }, ...blocks.slice(1)],
      };
      await app.sql`UPDATE report_runs SET definition = ${JSON.stringify(future)}::jsonb WHERE id = ${run.id}`;
      const unavailable = await send(`/api/runs/${run.id}`);
      expect(unavailable.status).toBe(200);
      const unavailableBlocks = (await readJson(unavailable)).run.definition.blocks;
      expect(unavailableBlocks[0]).toMatchObject({
        id: chart.id,
        layout: chart.layout,
        unavailableChart: { reason: "configuration" },
      });
      expect(unavailableBlocks.slice(1)).toMatchObject(blocks.slice(1));
      expect(await resultsOf(run.id)).toEqual(results);
    } finally {
      proxy.stop(true);
    }
  }, 30_000);

  test("every chart template binds, executes, reloads and renders its retained model result", async () => {
    const path = "chart_catalogue.duckdb";
    await makeDb(join(app.dataDir, path), catalogueStatements);
    await app.sources.run();
    const source = await sourceByPath(app, path);
    const draftResponse = await app.req("/api/models/draft", {
      cookie: app.admin,
      json: { sources: [{ sourceId: source.id }] },
    });
    expect(draftResponse.status).toBe(200);
    const draft = await readJson(draftResponse);
    const modelDefinition = reviewAll(draft.definition) as ModelDefinition;
    const table = modelDefinition.tables[0]?.ref;
    if (!table) throw new Error("Missing chart fixture table");
    modelDefinition.measures.push({
      id: "m:fixtureAmount",
      label: "Fixture amount",
      table,
      column: "amount",
      aggregation: "sum",
      additivity: { kind: "additive" },
    });
    const modelResponse = await app.req("/api/models", {
      cookie: app.admin,
      json: {
        name: "Chart catalogue fixtures",
        sources: draft.sources,
        definition: modelDefinition,
      },
    });
    const modelBody = await readJson(modelResponse);
    expect({ status: modelResponse.status, error: modelBody.error }).toEqual({
      status: 201,
      error: undefined,
    });
    const fixtureModel = modelBody.model;
    await shareModel(app, fixtureModel.id);
    const packs = catalogueDefinitions(draft.sources[0].alias);
    const rendered = [];
    const rendererFixture = new URL(
      "../../web/test/fixtures/renderCatalogueChart.ts",
      import.meta.url,
    );
    const {
      renderCatalogueChart,
    }: {
      renderCatalogueChart: (block: ChartBlock, result: QueryResult) => Promise<string>;
    } = await import(rendererFixture.href);
    for (const [index, definition] of packs.entries()) {
      const save = await app.req("/api/reports", {
        cookie: editor,
        json: {
          name: `Chart catalogue fixture ${index + 1}`,
          definition,
          chartWriteVersion: 1,
          modelId: fixtureModel.id,
          folderId: team,
        },
      });
      const saved = await readJson(save);
      expect({ status: save.status, error: saved.error }).toEqual({
        status: 201,
        error: undefined,
      });
      const current = await app.req(`/api/reports/${saved.report.id}`, { cookie: viewer });
      expect(current.status).toBe(200);
      expect((await readJson(current)).report.definition).toEqual(saved.report.definition);
      const start = await app.req(`/api/reports/${saved.report.id}/runs`, {
        cookie: viewer,
        json: {},
      });
      expect(start.status).toBe(202);
      const snapshot = await finished((await readJson(start)).run.id);
      expect([snapshot.status, snapshot.error, snapshot.logs]).toMatchObject([
        "succeeded",
        null,
        expect.any(Array),
      ]);
      expect(snapshot.definition).toEqual(saved.report.definition);
      const recorded = await resultsOf(snapshot.id);
      const blocks = ReportDefinitionReadSchema.parse(snapshot.definition).blocks;
      expect(recorded).toHaveLength(blocks.length);
      for (const block of blocks) {
        if (block.type !== "chart") throw new Error("Expected chart fixture");
        const part = recorded.find((entry: { blockId: string }) => entry.blockId === block.id);
        if (!part?.result?.rows.length) throw new Error(`No recorded data for ${block.chart}`);
        const svg = await renderCatalogueChart(block, part.result);
        expect(svg, `Rendered ${block.chart}`).toContain("<path");
        rendered.push(block.chart);
      }
    }
    expect(rendered).toEqual([...CHART_TEMPLATE_IDS]);
  }, 60_000);

  test("a report with a measure aggregated another way saves, runs and labels it", async () => {
    const avg = `${qty}~avg`;
    const r = await app.req("/api/reports", {
      json: {
        name: "Average quantity",
        modelId,
        folderId: team,
        definition: {
          blocks: [
            {
              id: "t",
              type: "table",
              columns: [category, qty, avg],
              sort: [{ field: avg, dir: "desc" }],
              layout: { x: 0, y: 0, w: 400, h: 300 },
            },
          ],
        },
      },
      cookie: editor,
    });
    expect(r.status).toBe(201);
    const id = (await readJson(r)).report.id;
    const started = (
      await readJson(await app.req(`/api/reports/${id}/runs`, { json: {}, cookie: viewer }))
    ).run;
    const run = await finished(started.id);
    expect(run.status).toBe("succeeded");
    const res = await readJson(await app.req(`/api/runs/${run.id}/results`, { cookie: viewer }));
    const cols = res.results[0].result.columns.map((c: { id: string; label: string }) => [
      c.id,
      c.label,
    ]);
    expect(cols.slice(1)).toEqual([
      [qty, "Quantity"],
      [avg, "Quantity (Avg)"],
    ]);
    const rows = res.results[0].result.rows as number[][];
    expect(rows[0]?.[2]).toBeGreaterThanOrEqual(rows[1]?.[2] ?? 0);

    const bad = await app.req("/api/reports", {
      json: {
        name: "Bad",
        modelId,
        folderId: team,
        definition: {
          blocks: [
            {
              id: "t",
              type: "table",
              columns: [`${qty}~median`],
              layout: { x: 0, y: 0, w: 400, h: 300 },
            },
          ],
        },
      },
      cookie: editor,
    });
    expect(bad.status).toBe(400);
  });

  test("answers are checked; a required prompt with no answer is refused and nothing is queued", async () => {
    const before = (await app.sql`SELECT count(*)::int AS n FROM report_runs`)[0].n;
    const r = await app.req(`/api/reports/${requiredId}/runs`, { json: {}, cookie: viewer });
    expect(r.status).toBe(400);
    expect((await readJson(r)).error).toMatchObject({ code: "prompt_required" });
    const bad = await app.req(`/api/reports/${requiredId}/runs`, {
      json: { answers: { nope: [1] } },
      cookie: viewer,
    });
    expect((await readJson(bad)).error.code).toBe("invalid_answer");
    expect((await app.sql`SELECT count(*)::int AS n FROM report_runs`)[0].n).toBe(before);
  });

  test("cancel: queued runs stop at once; finished runs are 409; only the requester or an editor", async () => {
    // A run inserted without a job stays queued until we cancel it.
    const [q] = await app.sql`
      INSERT INTO report_runs (report_id, report_name, trigger, status, definition, report_revision, model_id, requested_by)
      SELECT id, name, 'manual', 'queued', definition, revision, model_id, NULL FROM reports WHERE id = ${reportId}
      RETURNING id`;
    const other = await createUser(app, "viewer");
    expect(
      (await app.req(`/api/runs/${q.id}/cancel`, { method: "POST", cookie: other })).status,
    ).toBe(403);
    const cancelled = { trigger: "manual", status: "cancelled" };
    const before = [runsFinished.get(cancelled), runDuration.count(cancelled)];
    const c = await app.req(`/api/runs/${q.id}/cancel`, { method: "POST", cookie: editor });
    expect(c.status).toBe(200);
    // Counted once, with no duration: it never started.
    expect([runsFinished.get(cancelled), runDuration.count(cancelled)]).toEqual([
      (before[0] ?? 0) + 1,
      before[1] ?? 0,
    ]);
    expect((await readJson(c)).run).toMatchObject({ status: "cancelled", cancelRequested: true });
    expect(
      (await app.req(`/api/runs/${q.id}/cancel`, { method: "POST", cookie: editor })).status,
    ).toBe(200);
    await app.runs.execute(q.id); // the worker finds nothing to claim
    expect((await runOf(q.id)).status).toBe("cancelled");

    const [done] = await app.sql`SELECT id FROM report_runs WHERE status = 'succeeded' LIMIT 1`;
    const f = await app.req(`/api/runs/${done.id}/cancel`, { method: "POST", cookie: editor });
    expect(f.status).toBe(409);
    expect((await readJson(f)).error.code).toBe("run_finished");
    const [after] =
      await app.sql`SELECT cancel_requested_at FROM report_runs WHERE id = ${done.id}`;
    expect(after.cancel_requested_at).toBeNull();
  });

  test("the run list filters by report and status and pages with a cursor", async () => {
    for (let i = 0; i < 3; i++)
      await app.sql`
        INSERT INTO report_runs (report_id, report_name, trigger, status, definition, report_revision, model_id, queued_at, finished_at)
        SELECT id, name, 'manual', 'failed', definition, revision, model_id, now() - ${`${i + 1} hours`}::interval, now()
        FROM reports WHERE id = ${requiredId}`;
    const all = await readJson(
      await app.req(`/api/runs?reportId=${requiredId}`, { cookie: viewer }),
    );
    expect(all.runs).toHaveLength(3);
    expect(all.runs.every((r: { report: { name: string } }) => r.report.name === "Yearly")).toBe(
      true,
    );
    const p1 = await readJson(
      await app.req(`/api/runs?reportId=${requiredId}&limit=2`, { cookie: viewer }),
    );
    expect(p1.runs).toHaveLength(2);
    const p2 = await readJson(
      await app.req(
        `/api/runs?reportId=${requiredId}&limit=2&before=${encodeURIComponent(p1.next)}`,
        { cookie: viewer },
      ),
    );
    expect(p2.runs).toHaveLength(1);
    expect(p2.next).toBeNull();
    const ok = await readJson(await app.req("/api/runs?status=succeeded", { cookie: viewer }));
    expect(ok.runs.every((r: { status: string }) => r.status === "succeeded")).toBe(true);
    expect((await app.req("/api/runs?status=nope", { cookie: viewer })).status).toBe(400);

    // Cursors keep Postgres's microseconds, so runs a fraction of a millisecond apart all page.
    const [rep] = await app.sql`
      INSERT INTO reports (name, model_id, folder_id, definition) SELECT 'Micro', model_id, folder_id, definition
      FROM reports WHERE id = ${requiredId} RETURNING id`;
    for (const us of ["123456", "123400", "123300"])
      await app.sql`
        INSERT INTO report_runs (report_id, report_name, trigger, status, definition, report_revision, model_id, queued_at)
        SELECT id, name, 'manual', 'failed', definition, revision, model_id, ${`2026-01-01T00:00:00.${us}Z`}::timestamptz
        FROM reports WHERE id = ${rep.id}`;
    const seen: string[] = [];
    let next: string | null = null;
    do {
      const page = await readJson(
        await app.req(
          `/api/runs?reportId=${rep.id}&limit=1${next ? `&before=${encodeURIComponent(next)}` : ""}`,
          { cookie: viewer },
        ),
      );
      seen.push(...page.runs.map((x: { id: string }) => x.id));
      next = page.next;
    } while (next);
    expect(seen).toHaveLength(3);
  });

  describe("execution (stub query runner)", () => {
    type Gate = { spec: QuerySpec; release: (r?: Error) => void; signal?: AbortSignal };
    let real: Loaded;
    const fakeResult = (rows: number): QueryResult => ({
      columns: [{ id: "a", label: "A", role: "dimension", kind: "text", type: "VARCHAR" }],
      rows: Array.from({ length: rows }, (_, i) => [`v${i}`]),
      rowCount: rows,
      truncated: false,
      sql: "SELECT 1",
      params: [],
      durationMs: 1,
      cached: false,
      modelVersion: 1,
      ranAt: new Date().toISOString(),
    });

    function stub(opts: {
      load?: () => Promise<Loaded>;
      run?: (spec: QuerySpec, signal?: AbortSignal) => Promise<QueryResult>;
    }): QueryRunner {
      return {
        loadPinned: opts.load ?? (async () => real),
        prepare: (_loaded, spec) => ({
          sql: "SELECT stub",
          params: [],
          resolvedPeriods: [],
          run: (signal) => (opts.run ? opts.run(spec, signal) : Promise.resolve(fakeResult(2))),
        }),
      };
    }

    const service = (q: QueryRunner, env: Record<string, string> = {}) =>
      new RunService(app.sql, loadConfig({ ...env }).runs, q);

    const insertRun = async (def: object) => {
      const [r] = await app.sql`
        INSERT INTO report_runs (report_id, report_name, trigger, status, definition, report_revision, model_id, answers, run_as)
        SELECT id, name, 'manual', 'queued', ${JSON.stringify(def)}::jsonb, revision, model_id, '{}'::jsonb,
          (SELECT id FROM users WHERE role = 'admin' ORDER BY created_at LIMIT 1)
        FROM reports WHERE id = ${reportId} RETURNING id`;
      return r.id as string;
    };
    const status = async (id: string) =>
      (await app.sql`SELECT status, error_code FROM report_runs WHERE id = ${id}`)[0];

    beforeAll(async () => {
      const [admin] = await app.sql`SELECT id FROM users WHERE role = 'admin' LIMIT 1`;
      real = await app.queries.load({ id: admin.id, role: "admin" }, modelId);
    });

    test("one failing block makes the run partial and keeps the others", async () => {
      const s = service(
        stub({
          run: async (spec) => {
            if (spec.dimensions.includes(year))
              throw new HttpError(504, "query_timeout", "The query took too long");
            return fakeResult(3);
          },
        }),
      );
      const id = await insertRun(definition());
      await s.execute(id);
      expect(await status(id)).toEqual({ status: "partial", error_code: null });
      const qs =
        await app.sql`SELECT block_id, part, status, error_code FROM run_queries WHERE run_id = ${id} ORDER BY seq`;
      expect(qs[0]).toMatchObject({ block_id: "t", status: "ok" });
      expect(qs[1]).toMatchObject({ block_id: "x", status: "error", error_code: "query_timeout" });
    });

    test("model needs review, nothing set up, and every block failing all fail the run", async () => {
      const review = service(
        stub({
          load: () =>
            Promise.reject(new HttpError(409, "model_needs_review", "The model needs review")),
        }),
      );
      const a = await insertRun(definition());
      await review.execute(a);
      expect(await status(a)).toEqual({ status: "failed", error_code: "model_needs_review" });
      expect(
        (await app.sql`SELECT count(*)::int AS n FROM run_queries WHERE run_id = ${a}`)[0].n,
      ).toBe(0);

      const b = await insertRun({
        filters: [],
        blocks: [{ id: "e", type: "table", layout: { x: 0, y: 0, w: 400, h: 300 } }],
      });
      await service(stub({})).execute(b);
      expect(await status(b)).toEqual({ status: "failed", error_code: "nothing_to_run" });

      const c = await insertRun(definition());
      await service(
        stub({ run: () => Promise.reject(new HttpError(422, "query_too_large", "Too large")) }),
      ).execute(c);
      expect(await status(c)).toEqual({ status: "failed", error_code: "blocks_failed" });
    });

    test("every query uses the version pinned at the start", async () => {
      const seen: number[] = [];
      let loads = 0;
      const s = new RunService(app.sql, loadConfig({}).runs, {
        loadPinned: async () => {
          loads++;
          return real;
        },
        prepare: (loaded) => ({
          sql: "x",
          params: [],
          resolvedPeriods: [],
          run: async () => {
            seen.push(loaded.version);
            return fakeResult(1);
          },
        }),
      });
      const id = await insertRun(definition());
      await s.execute(id);
      expect(loads).toBe(1);
      expect(new Set(seen)).toEqual(new Set([real.version]));
    });

    test("cancelling a running run stops its query and keeps earlier results", async () => {
      const gates: Gate[] = [];
      const s = service(
        stub({
          run: (spec, signal) => {
            if (!spec.dimensions.includes(year)) return Promise.resolve(fakeResult(2));
            return new Promise((resolve, reject) => {
              signal?.addEventListener("abort", () =>
                reject(new HttpError(499, "cancelled", "cancelled")),
              );
              gates.push({ spec, signal, release: () => resolve(fakeResult(1)) });
            });
          },
        }),
      );
      const id = await insertRun(definition());
      const done = s.execute(id);
      await until(async () => gates.length > 0);
      await s.cancel(id, { id: "x", name: "Ed" });
      await done;
      expect((await status(id)).status).toBe("cancelled");
      const qs =
        await app.sql`SELECT block_id, status, result IS NOT NULL AS kept FROM run_queries WHERE run_id = ${id} ORDER BY seq`;
      expect(qs).toEqual([
        { block_id: "t", status: "ok", kept: true },
        { block_id: "x", status: "cancelled", kept: false },
      ]);
    });

    test("a cancel that lands after the last query still wins", async () => {
      let id = "";
      const s = service(
        stub({
          run: async () => {
            // The cancel is recorded while this last query finishes; no controller sees it in time.
            await app.sql`UPDATE report_runs SET cancel_requested_at = now() WHERE id = ${id}`;
            return fakeResult(1);
          },
        }),
      );
      id = await insertRun({
        filters: [],
        blocks: [
          { id: "t", type: "table", columns: [category], layout: { x: 0, y: 0, w: 400, h: 300 } },
        ],
      });
      await s.execute(id);
      expect((await status(id)).status).toBe("cancelled");
    });

    test("a job aborted before the claim leaves the run for reconcile", async () => {
      const id = await insertRun(definition());
      await service(stub({})).execute(id, AbortSignal.abort());
      expect((await status(id)).status).toBe("queued");
    });

    test("a run past its time limit fails with run_timeout", async () => {
      const s = service(
        stub({
          run: (_spec, signal) =>
            new Promise((_r, reject) =>
              signal?.addEventListener("abort", () => reject(new HttpError(499, "cancelled", "x"))),
            ),
        }),
        { QUACKUI_RUN_TIMEOUT_S: "10" },
      );
      (s.config as { timeoutMs: number }).timeoutMs = 300;
      const id = await insertRun(definition());
      await s.execute(id);
      expect(await status(id)).toEqual({ status: "failed", error_code: "run_timeout" });
    });

    test("results past the snapshot budget are dropped, counts kept, and logged", async () => {
      const s = service(stub({ run: async () => fakeResult(2000) }));
      (s.config as { maxBytes: number }).maxBytes = 25_000;
      const id = await insertRun(definition());
      await s.execute(id);
      expect((await status(id)).status).toBe("succeeded");
      const qs =
        await app.sql`SELECT row_count, result_omitted, result IS NULL AS gone FROM run_queries WHERE run_id = ${id} ORDER BY seq`;
      expect(qs[0]).toEqual({ row_count: 2000, result_omitted: false, gone: false });
      expect(qs[1]).toEqual({ row_count: 2000, result_omitted: true, gone: true });
      const logs =
        await app.sql`SELECT message FROM run_logs WHERE run_id = ${id} AND level = 'warn'`;
      expect(logs.length).toBeGreaterThan(0);
      expect(logs[0].message).toMatch(/rows not kept/);
    });

    test("reconcile fails interrupted running runs and queued runs whose job is gone", async () => {
      const a = await insertRun(definition());
      await app.sql`UPDATE report_runs SET status = 'running', started_at = now() WHERE id = ${a}`;
      const b = await insertRun(definition());
      await app.sql`UPDATE report_runs SET queued_at = now() - interval '5 minutes', job_id = ${crypto.randomUUID()} WHERE id = ${b}`;
      await app.sql`INSERT INTO run_queries (run_id, seq, block_id, part, status) VALUES (${a}, 1, 't', 'main', 'running')`;
      const s = service(stub({}));
      s.boss = app.runs.boss;
      // Every run reconcile ends is counted once, whatever runs earlier tests left behind.
      const endedTotal = () =>
        ["manual", "schedule"]
          .flatMap((trigger) =>
            ["failed", "cancelled"].map((status) => runsFinished.get({ trigger, status })),
          )
          .reduce((a, b) => a + b, 0);
      const before = endedTotal();
      const ended = await s.reconcile(true);
      expect(ended).toBeGreaterThanOrEqual(2);
      expect(endedTotal()).toBe(before + ended);
      const [q] = await app.sql`SELECT status, error_code FROM run_queries WHERE run_id = ${a}`;
      expect(q).toEqual({ status: "error", error_code: "interrupted" });
      expect(await status(a)).toEqual({ status: "failed", error_code: "interrupted" });
      expect(await status(b)).toEqual({ status: "failed", error_code: "interrupted" });
    });

    describe("runs nothing is executing", () => {
      let periodic: { mockRestore: () => void };
      // The app's own periodic reconcile doesn't know the runs of the services made here.
      beforeAll(() => {
        periodic = spyOn(app.runs, "reconcile").mockResolvedValue(0);
      });
      afterAll(() => periodic.mockRestore());

      const age = (id: string, by = "1 hour") =>
        app.sql`UPDATE report_runs SET started_at = now() - ${by}::interval WHERE id = ${id}`;
      const leftBehind = async (by = "1 hour") => {
        const id = await insertRun(definition());
        await app.sql`UPDATE report_runs SET status = 'running' WHERE id = ${id}`;
        await age(id, by);
        return id;
      };
      const logs = async (id: string) =>
        (await app.sql`SELECT level, message FROM run_logs WHERE run_id = ${id} ORDER BY seq`) as {
          level: string;
          message: string;
        }[];
      /** A service whose statements can be intercepted. */
      const intercepted = (
        q: QueryRunner,
        on: {
          begin?: (go: () => Promise<unknown>) => Promise<unknown>;
          claim?: (go: () => Promise<unknown>) => Promise<unknown>;
        },
      ) => {
        const sql = new Proxy(app.sql, {
          apply: (target, self, args) => {
            const go = () => Reflect.apply(target as never, self, args);
            const text = (args[0] as string[]).join("?");
            return on.claim && text.includes("SET status = 'running'")
              ? on.claim(async () => await go())
              : go();
          },
          get: (target, key) => {
            const v = Reflect.get(target, key, target);
            if (key === "begin" && on.begin) {
              const begin = on.begin;
              return (fn: never) => begin(() => target.begin(fn));
            }
            return typeof v === "function" ? v.bind(target) : v;
          },
        });
        const s = new RunService(sql, loadConfig({}).runs, q);
        s.boss = app.runs.boss;
        return s;
      };

      test("a run whose result can't be recorded is failed by a later reconcile", async () => {
        let down = true;
        const s = intercepted(stub({}), {
          begin: (go) => (down ? Promise.reject(new Error("database is down")) : go()),
        });
        const id = await insertRun(definition());
        await expect(s.execute(id)).rejects.toThrow("database is down");
        expect((await status(id)).status).toBe("running");
        await app.sql`INSERT INTO run_queries (run_id, seq, block_id, part, status) VALUES (${id}, 99, 't', 'main', 'running')`;

        // Too fresh, then still down, then up.
        down = false;
        await s.reconcile();
        expect((await status(id)).status).toBe("running");
        await age(id, "1 minute");
        down = true;
        await s.reconcile();
        expect((await status(id)).status).toBe("running");
        down = false;
        await s.reconcile();
        expect(await status(id)).toEqual({ status: "failed", error_code: "interrupted" });
        const qs =
          await app.sql`SELECT seq, status, error_code, result IS NOT NULL AS kept FROM run_queries WHERE run_id = ${id} ORDER BY seq`;
        expect(qs[0]).toMatchObject({ status: "ok", kept: true });
        expect(qs.at(-1)).toMatchObject({ seq: 99, status: "error", error_code: "interrupted" });
        const before = await logs(id);
        expect(before.at(-1)).toEqual({
          level: "error",
          message: "The run stopped before its result could be recorded",
        });
        await s.reconcile();
        expect(await logs(id)).toEqual(before);
      });

      test("a run being executed is untouched, however long it takes", async () => {
        const gates: (() => void)[] = [];
        const s = service(
          stub({
            run: () =>
              new Promise((resolve) => {
                gates.push(() => resolve(fakeResult(1)));
              }),
          }),
        );
        s.boss = app.runs.boss;
        const id = await insertRun({
          filters: [],
          blocks: [
            { id: "t", type: "table", columns: [category], layout: { x: 0, y: 0, w: 400, h: 300 } },
          ],
        });
        const done = s.execute(id);
        await until(async () => gates.length > 0);
        await age(id);
        // A duplicate delivery neither runs it nor forgets it.
        await s.execute(id);
        await s.reconcile();
        expect((await status(id)).status).toBe("running");
        gates[0]?.();
        await done;
        expect((await status(id)).status).toBe("succeeded");
      });

      test("a run is registered before its claim returns", async () => {
        let id = "";
        const s: RunService = intercepted(stub({}), {
          claim: async (go) => {
            const rows = await go();
            await age(id);
            await s.reconcile();
            return rows;
          },
        });
        id = await insertRun(definition());
        await s.execute(id);
        expect((await status(id)).status).toBe("succeeded");
      });

      test("a claim that fails, before or after it took effect, leaves nothing registered", async () => {
        let applied = false;
        const s = intercepted(stub({}), {
          claim: async (go) => {
            if (applied) await go();
            throw new Error("connection lost");
          },
        });
        const a = await insertRun(definition());
        await expect(s.execute(a)).rejects.toThrow("connection lost");
        expect((await status(a)).status).toBe("queued");
        applied = true;
        const b = await insertRun(definition());
        await expect(s.execute(b)).rejects.toThrow("connection lost");
        await age(b);
        await s.reconcile();
        expect(await status(b)).toEqual({ status: "failed", error_code: "interrupted" });
      });

      test("a requested cancel wins, at startup too", async () => {
        for (const startup of [false, true]) {
          const id = await leftBehind();
          await app.sql`UPDATE report_runs SET cancel_requested_at = now() WHERE id = ${id}`;
          await app.sql`INSERT INTO run_queries (run_id, seq, block_id, part, status) VALUES (${id}, 1, 't', 'main', 'running')`;
          const s = service(stub({}));
          s.boss = app.runs.boss;
          await s.reconcile(startup);
          expect(await status(id)).toEqual({ status: "cancelled", error_code: null });
          const [q] =
            await app.sql`SELECT status, error_code FROM run_queries WHERE run_id = ${id}`;
          expect(q).toEqual({ status: "cancelled", error_code: null });
        }
      });

      test("a run that can't be ended at startup keeps its queries for the next try", async () => {
        const id = await leftBehind();
        await app.sql`UPDATE report_runs SET cancel_requested_at = now() WHERE id = ${id}`;
        await app.sql`INSERT INTO run_queries (run_id, seq, block_id, part, status) VALUES (${id}, 1, 't', 'main', 'running')`;
        let down = true;
        const s = intercepted(stub({}), {
          begin: (go) => (down ? Promise.reject(new Error("no")) : go()),
        });
        await s.reconcile(true);
        down = false;
        await s.reconcile();
        expect(await status(id)).toEqual({ status: "cancelled", error_code: null });
        const [q] = await app.sql`SELECT status, error_code FROM run_queries WHERE run_id = ${id}`;
        expect(q).toEqual({ status: "cancelled", error_code: null });
      });

      test("a run left behind for weeks ends, and one that can't end doesn't hold up others", async () => {
        const a = await leftBehind("60 days");
        const b = await leftBehind();
        let calls = 0;
        const s = intercepted(stub({}), {
          begin: (go) => (calls++ ? go() : Promise.reject(new Error("no"))),
        });
        await s.reconcile();
        const ended = [await status(a), await status(b)].filter((r) => r.status === "failed");
        expect(ended).toHaveLength(1);
        await s.reconcile();
        for (const id of [a, b])
          expect(await status(id)).toEqual({ status: "failed", error_code: "interrupted" });
      });

      test("the schedule's next turn is no longer skipped", async () => {
        const made = await app.req(`/api/reports/${reportId}/schedules`, {
          json: {
            name: "Left behind",
            cron: "0 7 * * *",
            timezone: "Europe/London",
            answers: { p1: [2023] },
          },
          cookie: editor,
        });
        const { id: scheduleId } = (await readJson(made)).schedule;
        // No worker, so queued runs stay queued.
        const s = service(stub({}));
        s.boss = {
          ...(app.boss as NonNullable<typeof app.boss>),
          send: async () => crypto.randomUUID(),
          getJobById: async () => ({ state: "created" }),
        } as unknown as RunService["boss"];
        const sched = new ScheduleService(app.sql, s);
        expect(await sched.fire("left-1", scheduleId)).toBe("started");
        await app.sql`UPDATE report_runs SET status = 'running', started_at = now() - interval '1 hour'
          WHERE trigger_job_id = 'left-1'`;
        expect(await sched.fire("left-2", scheduleId)).toBe("skipped");
        await s.reconcile();
        expect(await sched.fire("left-3", scheduleId)).toBe("started");
        await app.sql`UPDATE report_runs SET status = 'cancelled' WHERE trigger_job_id = 'left-3'`;
        await app.req(`/api/schedules/${scheduleId}`, { method: "DELETE", cookie: editor });
      });
    });

    test("retention keeps the newest finished manual runs and never active ones", async () => {
      const [r] = await app.sql`
        INSERT INTO reports (name, model_id, folder_id, definition) SELECT 'Retention', model_id, folder_id, definition FROM reports WHERE id = ${reportId} RETURNING id`;
      for (let i = 0; i < 4; i++)
        await app.sql`
          INSERT INTO report_runs (report_id, report_name, trigger, status, definition, report_revision, model_id, queued_at)
          SELECT id, name, 'manual', 'succeeded', definition, revision, model_id, now() - ${`${i} minutes`}::interval
          FROM reports WHERE id = ${r.id}`;
      await app.sql`
        INSERT INTO report_runs (report_id, report_name, trigger, status, definition, report_revision, model_id, queued_at)
        SELECT id, name, 'manual', 'queued', definition, revision, model_id, now() - interval '1 day'
        FROM reports WHERE id = ${r.id}`;
      const s = service(stub({}), { QUACKUI_RUN_RETENTION: "2" });
      await s.purge();
      const left =
        await app.sql`SELECT status FROM report_runs WHERE report_id = ${r.id} ORDER BY queued_at DESC`;
      expect(left.map((x: { status: string }) => x.status)).toEqual([
        "succeeded",
        "succeeded",
        "queued",
      ]);
    });

    describe("retention groups", () => {
      const KEEP = { QUACKUI_RUN_RETENTION: "2" };
      const copies: string[] = [];
      afterEach(async () => {
        for (const id of copies.splice(0)) {
          const r = await app.req(`/api/reports/${id}`, { method: "DELETE", cookie: editor });
          expect(r.ok).toBe(true);
        }
      });
      const copy = async () => {
        const [r] = await app.sql`
          INSERT INTO reports (name, model_id, folder_id, definition)
          SELECT 'Retention groups ' || gen_random_uuid(), model_id, folder_id, definition FROM reports WHERE id = ${reportId} RETURNING id`;
        copies.push(r.id);
        return r.id as string;
      };
      const schedule = async (report: string, name: string, enabled = true) => {
        const r = await app.req(`/api/reports/${report}/schedules`, {
          json: { name, cron: "0 7 1 1 *", timezone: "UTC", answers: {}, enabled },
          cookie: editor,
        });
        expect(r.status).toBe(201);
        return (await readJson(r)).schedule.id as string;
      };
      const add = async (
        report: string,
        minutesAgo: number,
        scheduleId: string | null = null,
        status = "succeeded",
      ) => {
        const [r] = await app.sql`
          INSERT INTO report_runs (report_id, report_name, trigger, schedule_id, schedule_name, status, definition, report_revision, model_id, queued_at)
          SELECT id, name, ${scheduleId ? "schedule" : "manual"}, ${scheduleId}::uuid,
            (SELECT name FROM report_schedules WHERE id = ${scheduleId}::uuid), ${status}, definition, revision, model_id,
            now() - ${`${minutesAgo} minutes`}::interval
          FROM reports WHERE id = ${report} RETURNING id`;
        return r.id as string;
      };
      const left = async (report: string) =>
        (await app.sql`SELECT id FROM report_runs WHERE report_id = ${report}`)
          .map((x: { id: string }) => x.id)
          .sort();
      const purge = () => service(stub({}), KEEP).purge();

      test("manual runs push out no scheduled run, and other reports don't count", async () => {
        const report = await copy();
        const other = await copy();
        const s = await schedule(report, "Monthly");
        const scheduled = [await add(report, 500, s), await add(report, 400, s)];
        const manual = [await add(report, 2), await add(report, 1)];
        for (let i = 10; i < 15; i++) await add(report, i);
        const elsewhere = await add(other, 900);
        await purge();
        expect(await left(report)).toEqual([...scheduled, ...manual].sort());
        expect(await left(other)).toEqual([elsewhere]);
      });

      test("each schedule keeps its own, disabled ones and skipped turns included", async () => {
        const report = await copy();
        const often = await schedule(report, "Often");
        const rare = await schedule(report, "Rare");
        const off = await schedule(report, "Off", false);
        const keep = [
          await add(report, 1, often, "skipped"),
          await add(report, 2, often),
          await add(report, 600, rare),
          await add(report, 700, off),
          await add(report, 800, off, "failed"),
          // Newest, so counting them would push out a finished one; recent, so reconcile leaves them.
          await add(report, 0, often, "running"),
          await add(report, 0, rare, "queued"),
          await add(report, 650, rare),
          await add(report, 900),
        ];
        await add(report, 3, often);
        await add(report, 4, often, "skipped");
        await add(report, 850, off);
        await purge();
        expect(await left(report)).toEqual(keep.sort());
        const active = await app.sql`
          SELECT status FROM report_runs WHERE report_id = ${report}
            AND status IN ('queued', 'running') ORDER BY status`;
        expect(active.map((x: { status: string }) => x.status)).toEqual(["queued", "running"]);
      });

      test("deleted schedules share one limit, apart from manual runs and live schedules", async () => {
        const report = await copy();
        const a = await schedule(report, "A");
        const b = await schedule(report, "B");
        const live = await schedule(report, "Live");
        const keep = [
          await add(report, 1, a),
          await add(report, 2, b),
          await add(report, 500, live),
          await add(report, 600),
          await add(report, 700),
        ];
        await add(report, 3, a);
        await add(report, 4, b);
        for (const id of [a, b]) {
          const r = await app.req(`/api/schedules/${id}`, { method: "DELETE", cookie: editor });
          expect(r.ok).toBe(true);
        }
        await purge();
        expect(await left(report)).toEqual(keep.sort());
      });
    });
  });

  describe("schedules", () => {
    const base = { name: "Morning", cron: "0 7 * * *", timezone: "Europe/London", answers: {} };
    const keys = async () =>
      (await app.boss?.getSchedules(SCHEDULED_QUEUE))?.map((s) => [s.key, s.cron]) ?? [];

    test("validation: cron fields, minimum gap, time zone, prompt answers", async () => {
      const post = (body: object) =>
        app.req(`/api/reports/${requiredId}/schedules`, { json: body, cookie: editor });
      for (const [body, msg] of [
        [{ ...base, cron: "* * * * *", answers: { p1: [2024] } }, /every 5 minutes/],
        [
          {
            ...base,
            cron: "0,5,10,15,20,25,30,35,40,45,50,55,56 * * * *",
            answers: { p1: [2024] },
          },
          /every 5 minutes/,
        ],
        [{ ...base, cron: "0 7 * *", answers: { p1: [2024] } }, /five-field/],
        [{ ...base, cron: "0 25 * * *", answers: { p1: [2024] } }, /cron expression isn't valid/],
        [{ ...base, timezone: "Mars/Olympus", answers: { p1: [2024] } }, /time zone/],
        [base, /"Year" needs an answer/],
      ] as const) {
        const r = await post(body);
        expect(r.status).toBe(400);
        const e = (await readJson(r)).error;
        expect(e.code).toBe("invalid_schedule");
        expect(e.message).toMatch(msg);
      }
      expect((await post({ ...base, answers: { p1: [2024] } })).status).toBe(201);
      // viewers read but can't change schedules
      expect(
        (await app.req(`/api/reports/${requiredId}/schedules`, { json: base, cookie: viewer }))
          .status,
      ).toBe(403);
      const list = await readJson(
        await app.req(`/api/reports/${requiredId}/schedules`, { cookie: viewer }),
      );
      expect(list.schedules).toHaveLength(1);
      expect(list.schedules[0].next).toHaveLength(3);
      for (const n of list.schedules[0].next)
        expect(
          new Intl.DateTimeFormat("en-GB", {
            timeZone: "Europe/London",
            hour: "2-digit",
            minute: "2-digit",
          }).format(new Date(n)),
        ).toBe("07:00");
      const p = await readJson(
        await app.req("/api/schedules/preview", {
          json: { cron: "30 9 * * 1-5", timezone: "UTC" },
          cookie: editor,
        }),
      );
      expect(p.next).toHaveLength(5);
    });

    test("saving, editing, disabling and deleting keep pg-boss in step; housekeeping is untouched", async () => {
      const r = await app.req(`/api/reports/${reportId}/schedules`, {
        json: { ...base, name: "Daily" },
        cookie: editor,
      });
      expect(r.status).toBe(201);
      const s = (await readJson(r)).schedule;
      expect(s.enabled).toBe(true);
      expect(await keys()).toContainEqual([s.id, "0 7 * * *"]);
      const dup = await app.req(`/api/reports/${reportId}/schedules`, {
        json: { ...base, name: "daily" },
        cookie: editor,
      });
      expect(dup.status).toBe(409);

      await app.req(`/api/schedules/${s.id}`, {
        method: "PUT",
        json: { ...base, name: "Daily", cron: "15 8 * * 1-5" },
        cookie: editor,
      });
      expect(await keys()).toContainEqual([s.id, "15 8 * * 1-5"]);
      await app.req(`/api/schedules/${s.id}`, {
        method: "PUT",
        json: { ...base, name: "Daily", enabled: false },
        cookie: editor,
      });
      expect((await keys()).map((k) => k[0])).not.toContain(s.id);

      // reconcile repairs a lost registration
      await app.req(`/api/schedules/${s.id}`, {
        method: "PUT",
        json: { ...base, name: "Daily" },
        cookie: editor,
      });
      await app.boss?.unschedule(SCHEDULED_QUEUE, s.id);
      expect((await app.schedules.reconcile()).added).toBeGreaterThanOrEqual(1);
      expect((await keys()).map((k) => k[0])).toContain(s.id);

      expect(
        (await app.req(`/api/schedules/${s.id}`, { method: "DELETE", cookie: editor })).status,
      ).toBe(204);
      expect((await keys()).map((k) => k[0])).not.toContain(s.id);
      const all = (await app.boss?.getSchedules())?.map((x) => x.name) ?? [];
      expect(all).toContain("auth.cleanup");
      expect(all).toContain("sources.scan");
    });

    test("a turn starts a run; an overlapping turn is skipped; a duplicate delivery is ignored", async () => {
      const s = (
        await readJson(
          await app.req(`/api/reports/${reportId}/schedules`, {
            json: { ...base, name: "Fire", answers: { p1: [2023] } },
            cookie: editor,
          }),
        )
      ).schedule;
      // A service without a worker, so the run stays queued while we fire again.
      const runs = new RunService(app.sql, app.config.runs, app.queries);
      runs.boss = {
        ...(app.boss as NonNullable<typeof app.boss>),
        send: async () => crypto.randomUUID(),
      } as unknown as RunService["boss"];
      const sched = new ScheduleService(app.sql, runs);
      expect(await sched.fire("job-1", s.id)).toBe("started");
      expect(await sched.fire("job-1", s.id)).toBe("ignored");
      const skipped = { trigger: "schedule", status: "skipped" };
      const before = runsFinished.get(skipped);
      expect(await sched.fire("job-2", s.id)).toBe("skipped");
      expect(runsFinished.get(skipped)).toBe(before + 1);
      const rows = await app.sql`
        SELECT trigger, schedule_name, status, error_code, answers, run_as FROM report_runs
        WHERE schedule_id = ${s.id} ORDER BY queued_at`;
      expect(rows.map((r: { status: string }) => r.status)).toEqual(["queued", "skipped"]);
      // A skipped turn still records its principal: the owner at firing time.
      expect(rows[1].run_as).toBe(rows[0].run_as);
      expect(rows[1].run_as).toBeTruthy();
      expect(rows[0]).toMatchObject({ trigger: "schedule", schedule_name: "Fire" });
      expect(rows[1].error_code).toBe("previous_run_active");

      // Through the real worker: a fired run runs with the schedule's answers.
      await app.sql`UPDATE report_runs SET status = 'cancelled' WHERE schedule_id = ${s.id} AND status = 'queued'`;
      expect(await app.schedules.fire("job-3", s.id)).toBe("started");
      const [r] = await app.sql`SELECT id FROM report_runs WHERE trigger_job_id = 'job-3'`;
      const run = await finished(r.id);
      expect(run.status).toBe("succeeded");
      expect(run.schedule.name).toBe("Fire");
      expect(run.answers).toEqual({ p1: [2023] });
    });

    test("a schedule with stale answers can still be turned off; a disabled one never fires", async () => {
      const s = (
        await readJson(
          await app.req(`/api/reports/${requiredId}/schedules`, {
            json: { ...base, name: "Stale", answers: { p1: [2024] } },
            cookie: editor,
          }),
        )
      ).schedule;
      const off = await app.req(`/api/schedules/${s.id}`, {
        method: "PUT",
        json: { ...base, name: "Stale", answers: {}, enabled: false },
        cookie: editor,
      });
      expect(off.status).toBe(200);
      const on = await app.req(`/api/schedules/${s.id}`, {
        method: "PUT",
        json: { ...base, name: "Stale", answers: {}, enabled: true },
        cookie: editor,
      });
      expect(on.status).toBe(400);
      expect(await app.schedules.fire("job-off", s.id)).toBe("ignored");
    });

    test("deleting a report removes its runs and schedules, and unschedules", async () => {
      const mk = await app.req("/api/reports", {
        json: { name: "Doomed", modelId, folderId: team, definition: definition() },
        cookie: editor,
      });
      const id = (await readJson(mk)).report.id;
      const s = (
        await readJson(
          await app.req(`/api/reports/${id}/schedules`, { json: base, cookie: editor }),
        )
      ).schedule;
      const run = (
        await readJson(await app.req(`/api/reports/${id}/runs`, { json: {}, cookie: editor }))
      ).run;
      await finished(run.id);
      expect(
        (await app.req(`/api/reports/${id}`, { method: "DELETE", cookie: editor })).status,
      ).toBe(204);
      expect(
        (await app.sql`SELECT count(*)::int AS n FROM report_runs WHERE report_id = ${id}`)[0].n,
      ).toBe(0);
      expect(
        (await app.sql`SELECT count(*)::int AS n FROM report_schedules WHERE id = ${s.id}`)[0].n,
      ).toBe(0);
      expect((await keys()).map((k) => k[0])).not.toContain(s.id);
      expect((await app.req(`/api/runs/${run.id}`, { cookie: viewer })).status).toBe(404);
    });
  });

  describe("relative date periods", () => {
    const orderDate = D("dim_date", "full_date");
    const periodDefinition = (zone?: string) => ({
      ...(zone ? { timeZone: zone } : {}),
      filters: [
        {
          id: "when",
          field: orderDate,
          op: "in_period",
          values: ["today"],
          prompt: { label: "When", required: false },
        },
      ],
      blocks: [
        {
          id: "t",
          type: "table",
          columns: [category, qty],
          filters: [{ field: orderDate, op: "in_period", values: ["last:7:day"] }],
          layout: { x: 0, y: 0, w: 400, h: 300 },
        },
        {
          id: "x",
          type: "crosstab",
          rows: [category],
          columns: [year],
          measures: [qty],
          totals: { rows: true, columns: true, grand: true },
          layout: { x: 0, y: 400, w: 400, h: 300 },
        },
      ],
    });
    const mkPeriodReport = async (name: string, zone?: string) => {
      const r = await app.req("/api/reports", {
        json: {
          name,
          modelId,
          folderId: team,
          writeFeatures: ["relativeDates"],
          definition: periodDefinition(zone),
        },
        cookie: editor,
      });
      expect(r.status).toBe(201);
      return (await readJson(r)).report.id as string;
    };
    const todayIn = (at: string, zone: string) =>
      new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(new Date(at));

    test("a manual run fixes one instant in the report's zone for every query, across midnight", async () => {
      const id = await mkPeriodReport("Periods manual", "Pacific/Kiritimati");
      const asOfs: number[] = [];
      let calls = 0;
      // Each query takes long enough that, without a fixed instant, later ones would see a new day.
      const runner: QueryRunner = {
        loadPinned: (as, m) => app.queries.loadPinned(as, m),
        prepare: (loaded, spec, asOf) => {
          asOfs.push(asOf?.getTime() ?? Number.NaN);
          calls++;
          return app.queries.prepare(loaded, spec, asOf);
        },
      };
      const runs = new RunService(app.sql, app.config.runs, runner);
      runs.boss = {
        ...(app.boss as NonNullable<typeof app.boss>),
        send: async () => crypto.randomUUID(),
      } as unknown as RunService["boss"];
      const runId = await runs.start(
        id,
        { when: ["previous:month"] },
        // A manual run needs a requester who can still view the report.
        {
          kind: "manual",
          userId: (await app.sql`SELECT id FROM users WHERE role = 'admin' LIMIT 1`)[0].id,
        },
      );
      await runs.execute(runId);
      expect(calls).toBeGreaterThan(2);
      expect(new Set(asOfs).size).toBe(1);
      const run = await runOf(runId);
      expect(run.status).toBe("succeeded");
      expect(run.periodZone).toBe("Pacific/Kiritimati");
      expect(new Date(run.asOf).getTime()).toBe(asOfs[0] as number);
      const today = todayIn(run.asOf, "Pacific/Kiritimati");
      const byPeriod = Object.fromEntries(
        run.resolvedPeriods.map((p: { period: string }) => [p.period, p]),
      );
      expect(Object.keys(byPeriod).sort()).toEqual(["last:7:day", "previous:month"]);
      expect(byPeriod["last:7:day"]).toMatchObject({ timeZone: "Pacific/Kiritimati", end: today });
      expect(byPeriod["previous:month"].start).toMatch(/-01$/);
      // Queries ran on the recorded dates.
      for (const q of run.queries) {
        expect(q.params).toContain(byPeriod["previous:month"].start);
        if (q.blockId === "t") expect(q.params).toContain(byPeriod["last:7:day"].start);
      }
    });

    test("a scheduled run uses the schedule's zone and resolves relative answers afresh", async () => {
      const id = await mkPeriodReport("Periods scheduled");
      const s = (
        await readJson(
          await app.req(`/api/reports/${id}/schedules`, {
            json: {
              name: "NY",
              cron: "0 21 * * *",
              timezone: "America/New_York",
              answers: { when: ["yesterday"] },
            },
            cookie: editor,
          }),
        )
      ).schedule;
      expect(await app.schedules.fire(`job-periods-${s.id}`, s.id)).toBe("started");
      const [r] = await app.sql`SELECT id FROM report_runs WHERE schedule_id = ${s.id}`;
      const run = await finished(r.id);
      expect(run.status).toBe("succeeded");
      expect(run.answers).toEqual({ when: ["yesterday"] });
      expect(run.periodZone).toBe("America/New_York");
      const today = todayIn(run.asOf, "America/New_York");
      const yesterday = run.resolvedPeriods.find(
        (p: { period: string }) => p.period === "yesterday",
      );
      expect(yesterday.timeZone).toBe("America/New_York");
      expect(yesterday.end < today).toBe(true);
      // Opening the run later shows the recorded dates without resolving again.
      expect((await runOf(r.id)).resolvedPeriods).toEqual(run.resolvedPeriods);
    });

    test("period answers are checked; old runs show no period dates", async () => {
      const id = await mkPeriodReport("Periods answers");
      const bad = await app.req(`/api/reports/${id}/runs`, {
        json: { answers: { when: ["2024-01-01"] } },
        cookie: viewer,
      });
      expect(bad.status).toBe(400);
      expect((await readJson(bad)).error.code).toBe("invalid_answer");
      const range = await app.req(`/api/reports/${id}/runs`, {
        json: { answers: { when: ["range:2024-01-01:2024-01-31"] } },
        cookie: viewer,
      });
      expect(range.status).toBe(202);
      const ranged = await finished((await readJson(range)).run.id);
      expect(
        ranged.resolvedPeriods.find((p: { period: string }) => p.period.startsWith("range")),
      ).toMatchObject({ start: "2024-01-01", end: "2024-01-31" });

      const [old] = await app.sql`
        INSERT INTO report_runs (report_id, report_name, trigger, status, definition, report_revision, model_id, answers, finished_at)
        SELECT id, name, 'manual', 'succeeded', definition, revision, model_id, '{}'::jsonb, now()
        FROM reports WHERE id = ${reportId} RETURNING id`;
      const legacy = await runOf(old.id);
      expect(legacy).toMatchObject({ periodZone: null, asOf: null, resolvedPeriods: null });
    });
  });
});
