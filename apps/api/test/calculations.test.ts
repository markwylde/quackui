import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Calculation, ModelDefinition } from "@quackui/shared";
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
const listPrice = D("dim_product", "list_price");
const qty = M("sales", "quantity", "sum");
const net = M("sales", "net_amount", "sum");
const FEATURES = ["relativeDates", "calculations"];

const calc = (id: string, role: Calculation["role"], formula: string, label: string) => ({
  id,
  role,
  formula,
  label,
});
const perUnit = calc("mc:per_unit", "measure", `[${net}] / [${qty}]`, "Net per unit");
const band = calc(
  "rc:band",
  "dimension",
  `if([${listPrice}] >= 100, "Premium", "Standard")`,
  "Band",
);
const margin = calc("rc:margin", "measure", `[mc:per_unit] * 100`, "Margin %");

const until = async <T>(fn: () => Promise<T | null | undefined | false>, ms = 20_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out waiting");
    await Bun.sleep(100);
  }
};

describe.skipIf(!hasDb)("calculations API", () => {
  let app: SourcesApp;
  let viewer: string;
  let editor: string;
  let team: string;
  let modelId: string;
  let base: { sources: unknown; definition: ModelDefinition };

  beforeAll(async () => {
    app = await startSourcesApp({}, true, { jobs: true });
    await app.sources.run();
    viewer = await createUser(app, "viewer");
    editor = await createUser(app, "editor");
    team = await sharedFolder(app);
    const retail = await sourceByPath(app, "samples/retail.duckdb");
    const d = await readJson(
      await app.req("/api/models/draft", {
        json: { sources: [{ sourceId: retail.id }] },
        cookie: app.admin,
      }),
    );
    base = { sources: d.sources, definition: reviewAll(d.definition) as ModelDefinition };
  });
  afterAll(() => app.close());

  const getModel = async () =>
    (await readJson(await app.req(`/api/models/${modelId}`, { cookie: app.admin }))) as {
      model: { name: string; currentVersion: number };
      version: { definition: ModelDefinition };
    };
  const putModel = async (definition: ModelDefinition, writeFeatures?: string[]) => {
    const m = await getModel();
    return app.req(`/api/models/${modelId}`, {
      method: "PUT",
      json: {
        name: m.model.name,
        sources: base.sources,
        definition,
        expectedVersion: m.model.currentVersion,
        ...(writeFeatures ? { writeFeatures } : {}),
      },
      cookie: app.admin,
    });
  };

  test("model calculations: write protection, validation and versions", async () => {
    const withCalc = { ...base.definition, calculations: [perUnit] };
    const undeclared = await app.req("/api/models", {
      json: { name: "Calc", sources: base.sources, definition: withCalc },
      cookie: app.admin,
    });
    expect(undeclared.status).toBe(409);
    expect((await readJson(undeclared)).error.code).toBe("unsupported_write_features");
    const created = await app.req("/api/models", {
      json: { name: "Calc", sources: base.sources, definition: withCalc, writeFeatures: FEATURES },
      cookie: app.admin,
    });
    expect(created.status).toBe(201);
    modelId = (await readJson(created)).model.id;
    await shareModel(app, modelId);

    // An outdated editor that dropped the calculations can't save over them.
    const old = await putModel(base.definition);
    expect(old.status).toBe(409);
    expect((await getModel()).version.definition.calculations).toEqual([perUnit]);

    // Removing a measure a calculation uses is refused, naming the calculation.
    const broken = {
      ...withCalc,
      measures: withCalc.measures.filter((m) => m.id !== qty),
    };
    const refused = await putModel(broken, FEATURES);
    expect(refused.status).toBe(400);
    const problems = (await readJson(refused)).error.details.problems as {
      itemId?: string;
      message: string;
    }[];
    const p = problems.find((x) => x.itemId === perUnit.id);
    expect(p?.message).toContain('"Net per unit"');
    expect(p?.message).toContain(qty);

    // Bad ids are refused.
    const shadow = await putModel(
      { ...withCalc, calculations: [{ ...perUnit, id: "rc:per_unit" }] },
      FEATURES,
    );
    expect(shadow.status).toBe(400);

    // A save keeps the id across versions.
    const relabelled = { ...withCalc, calculations: [{ ...perUnit, label: "Net / unit" }] };
    expect((await putModel(relabelled, FEATURES)).status).toBe(200);
    const after = await getModel();
    expect(after.model.currentVersion).toBe(2);
    expect(after.version.definition.calculations?.[0]?.id).toBe(perUnit.id);
    // Viewers may read the formula.
    const asViewer = await readJson(await app.req(`/api/models/${modelId}`, { cookie: viewer }));
    expect(asViewer.version.definition.calculations[0].formula).toBe(perUnit.formula);
  });

  test("queries: calculations, invalid formulas, preview, batch and the cache key", async () => {
    const q = (spec: object, path = "query") =>
      app.req(`/api/models/${modelId}/${path}`, { json: { spec }, cookie: viewer });
    const ok = await q({
      dimensions: [band.id],
      measures: [perUnit.id, margin.id],
      calculations: [band, margin],
      sort: [{ field: band.id, dir: "asc" }],
    });
    expect(ok.status).toBe(200);
    const r = await readJson(ok);
    expect(r.columns.map((c: { label: string }) => c.label)).toEqual([
      "Band",
      "Net / unit",
      "Margin %",
    ]);
    for (const row of r.rows) expect(row[2] as number).toBeCloseTo((row[1] as number) * 100, 6);

    // A viewer's formula naming a column no field exposes is invalid and nothing runs.
    const hidden = await q({
      dimensions: ["rc:x"],
      calculations: [calc("rc:x", "dimension", "[retail.main.dim_customer.email]", "X")],
    });
    expect(hidden.status).toBe(400);
    expect((await readJson(hidden)).error.code).toBe("invalid_query");
    const sql = await q(
      { measures: ["rc:y"], calculations: [calc("rc:y", "measure", "(SELECT 1)", "Y")] },
      "query/sql",
    );
    expect(sql.status).toBe(400);
    const shadow = await q({
      dimensions: [category],
      calculations: [
        calc("rc:y", "measure", `[${qty}]`, "Y"),
        calc("rc:y", "measure", `[${net}]`, "Z"),
      ],
    });
    expect((await readJson(shadow)).error.code).toBe("invalid_query");

    const batch = await app.req(`/api/models/${modelId}/query/batch`, {
      json: {
        expectedModelVersion: 2,
        specs: [
          { dimensions: [], measures: [margin.id], calculations: [margin], filters: [], sort: [] },
          {
            dimensions: [],
            measures: ["rc:bad"],
            calculations: [calc("rc:bad", "measure", "1", "B")],
            filters: [],
            sort: [],
          },
        ],
      },
      cookie: viewer,
    });
    expect(batch.status).toBe(200);
    const outcomes = (await readJson(batch)).outcomes;
    expect(outcomes[0].result.rows).toHaveLength(1);
    expect(outcomes[1].error.code).toBe("invalid_query");

    // Editing a formula under the same id and label doesn't reuse the cached result.
    const first = await readJson(
      await q({ measures: ["rc:k"], calculations: [calc("rc:k", "measure", `[${qty}]`, "K")] }),
    );
    const second = await readJson(
      await q({ measures: ["rc:k"], calculations: [calc("rc:k", "measure", `[${qty}] * 2`, "K")] }),
    );
    expect(second.cached).toBe(false);
    expect(second.rows[0][0]).toBe(Number(first.rows[0][0]) * 2);
  });

  test("queries: analytic calculations over the result", async () => {
    const q = (spec: object) =>
      app.req(`/api/models/${modelId}/query`, { json: { spec }, cookie: viewer });
    const share = calc("rc:share", "measure", `percent_of_total([${qty}])`, "Share");
    const rank = calc("rc:rank", "measure", `rank([${qty}])`, "Rank");
    const res = await q({
      dimensions: [category],
      measures: [qty, share.id, rank.id],
      calculations: [share, rank],
      sort: [{ field: qty, dir: "desc" }],
      limit: 2,
    });
    expect(res.status).toBe(200);
    const r = await readJson(res);
    expect(r.columns.map((c: { label: string }) => c.label)).toEqual([
      expect.any(String),
      expect.any(String),
      "Share",
      "Rank",
    ]);
    expect(r.rows.map((row: unknown[]) => row[3])).toEqual([1, 2]);
    // Shares of every category, not just the two shown.
    const all = await readJson(await q({ measures: [qty], dimensions: [] }));
    expect(r.rows[0][2] as number).toBeCloseTo(Number(r.rows[0][1]) / Number(all.rows[0][0]), 6);

    const filtered = await q({
      dimensions: [category],
      measures: [rank.id],
      calculations: [rank],
      filters: [{ field: rank.id, op: "lte", values: [3] }],
    });
    expect(filtered.status).toBe(400);
    expect((await readJson(filtered)).error.code).toBe("invalid_query");
  });

  test("report calculations: save, protection, uses and a run", async () => {
    const definition = {
      calculations: [band, margin],
      filters: [
        {
          id: "p",
          field: band.id,
          op: "in",
          values: ["Premium"],
          prompt: { label: "Band", required: false },
        },
      ],
      blocks: [{ id: "t", type: "table", columns: [category, margin.id] }],
    };
    const undeclared = await app.req("/api/reports", {
      json: { name: "Calcs", modelId, folderId: team, definition },
      cookie: editor,
    });
    expect(undeclared.status).toBe(409);
    // Only a reference to a model calculation still needs the declaration.
    const modelRef = await app.req("/api/reports", {
      json: {
        name: "Model ref",
        modelId,
        folderId: team,
        definition: { blocks: [{ id: "t", type: "table", columns: [perUnit.id] }] },
      },
      cookie: editor,
    });
    expect(modelRef.status).toBe(409);
    const clash = await app.req("/api/reports", {
      json: {
        name: "Clash",
        modelId,
        folderId: team,
        writeFeatures: FEATURES,
        definition: { ...definition, calculations: [{ ...band, label: "net / unit" }, margin] },
      },
      cookie: editor,
    });
    expect(clash.status).toBe(400);

    const saved = await app.req("/api/reports", {
      json: { name: "Calcs", modelId, folderId: team, writeFeatures: FEATURES, definition },
      cookie: editor,
    });
    expect(saved.status).toBe(201);
    const report = (await readJson(saved)).report;
    expect(report.definition.calculations).toHaveLength(2);

    // An outdated editor's save is refused and the report is unchanged.
    const old = await app.req(`/api/reports/${report.id}`, {
      method: "PUT",
      json: { name: "Calcs", revision: report.revision, definition: { blocks: [] } },
      cookie: editor,
    });
    expect(old.status).toBe(409);

    // An in-use calculation can't change its result type under the same id.
    const retyped = await app.req(`/api/reports/${report.id}`, {
      method: "PUT",
      json: {
        name: "Calcs",
        revision: report.revision,
        writeFeatures: FEATURES,
        definition: {
          ...definition,
          calculations: [{ ...margin }, { ...band, formula: `[${listPrice}] * 2` }],
        },
      },
      cookie: editor,
    });
    expect(retyped.status).toBe(400);
    const retypeProblems = (await readJson(retyped)).error.details.problems as { code: string }[];
    expect(retypeProblems.map((p) => p.code)).toContain("calculation_in_use");

    // A run keeps the calculation's values and labels with the run.
    const started = await app.req(`/api/reports/${report.id}/runs`, {
      json: { answers: {} },
      cookie: viewer,
    });
    expect(started.status).toBe(202);
    const runId = (await readJson(started)).run.id;
    const run = await until(async () => {
      const r = (await readJson(await app.req(`/api/runs/${runId}`, { cookie: viewer }))).run;
      return r.status !== "queued" && r.status !== "running" ? r : null;
    });
    expect(run.status).toBe("succeeded");
    expect(run.labels.fields[margin.id]).toBe("Margin %");
    expect(run.labels.fields[band.id]).toBe("Band");
    const results = (
      await readJson(await app.req(`/api/runs/${runId}/results`, { cookie: viewer }))
    ).results;
    const result = results[0].result;
    expect(result.columns[1]).toMatchObject({ id: margin.id, label: "Margin %", kind: "number" });
    expect(result.rows.length).toBeGreaterThan(0);
  });
});
