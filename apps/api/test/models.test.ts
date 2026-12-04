import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import {
  type DraftResponse,
  type ModelDefinition,
  type RefreshModelResponse,
  semanticItemKey,
} from "@quackui/shared";
import {
  createUser,
  makeDb,
  reviewAll,
  type SourcesApp,
  sampleFiles,
  shareModel,
  sourceByPath,
  startSourcesApp,
  upload,
} from "./fixtures.ts";
import { hasDb, readJson } from "./harness.ts";

describe.skipIf(!hasDb)("models", () => {
  let app: SourcesApp;
  let retail: { id: string };
  let web: { id: string };
  beforeAll(async () => {
    app = await startSourcesApp();
    const src = await sampleFiles();
    copyFileSync(join(src, "web_analytics.duckdb"), join(app.dataDir, "Sales 2024.duckdb"));
    copyFileSync(join(src, "web_analytics.duckdb"), join(app.dataDir, "sales-2024.duckdb"));
    await makeDb(join(app.dataDir, "tiny.duckdb"), [
      "CREATE TABLE dim_thing (thing_id INTEGER PRIMARY KEY, name VARCHAR)",
      "CREATE TABLE fact_events (event_id INTEGER PRIMARY KEY, thing_id INTEGER REFERENCES dim_thing(thing_id), amount DOUBLE, weight DOUBLE)",
      "INSERT INTO dim_thing VALUES (1, 'a'), (2, 'b')",
      "INSERT INTO fact_events VALUES (1, 1, 2.5, 1), (2, 2, 3.5, 2)",
    ]);
    await app.sources.run();
    retail = await sourceByPath(app, "samples/retail.duckdb");
    web = await sourceByPath(app, "samples/web_analytics.duckdb");
  });
  afterAll(() => app.close());

  const draft = async (sources: { sourceId: string; alias?: string }[]) =>
    app.req("/api/models/draft", { json: { sources }, cookie: app.admin });
  const create = (
    name: string,
    sources: unknown,
    definition: ModelDefinition,
    cookie = app.admin,
  ) => app.req("/api/models", { json: { name, sources, definition }, cookie });
  const update = (id: string, body: Record<string, unknown>, cookie = app.admin) =>
    app.req(`/api/models/${id}`, { method: "PUT", json: body, cookie });

  const refresh = (
    body: Partial<RefreshModelResponse> & { base?: { modelId: string; expectedVersion: number } },
    cookie = app.admin,
  ) => app.req("/api/models/refresh", { json: body, cookie });
  const interactiveCreate = (name: string, body: DraftResponse) =>
    app.req("/api/models", {
      json: { ...body, name, definition: reviewAll(body.definition) },
      cookie: app.admin,
    });

  async function reviewedDraft(sources: { sourceId: string; alias?: string }[]) {
    const d = await readJson(await draft(sources));
    return { sources: d.sources, definition: reviewAll(d.definition) as ModelDefinition };
  }

  test("drafts for retail, and retail + web analytics", async () => {
    const one = await readJson(await draft([{ sourceId: retail.id }]));
    expect(one.sources).toEqual([{ alias: "retail", sourceId: retail.id }]);
    expect(one.definition.tables).toHaveLength(8);
    const two = await readJson(await draft([{ sourceId: retail.id }, { sourceId: web.id }]));
    expect(two.sources.map((s: { alias: string }) => s.alias)).toEqual(["retail", "web_analytics"]);
    expect(
      two.definition.joins.some(
        (j: { from: { table: { table: string } } }) => j.from.table.table === "sessions",
      ),
    ).toBe(true);
  });

  test("default aliases are normalised and de-duplicated", async () => {
    const a = await sourceByPath(app, "Sales 2024.duckdb");
    const b = await sourceByPath(app, "sales-2024.duckdb");
    const d = await readJson(await draft([{ sourceId: a.id }, { sourceId: b.id }]));
    expect(d.sources.map((s: { alias: string }) => s.alias)).toEqual([
      "sales_2024",
      "sales_2024_2",
    ]);
  });

  test("drafting from a source that is not ready is rejected", async () => {
    const a = await sourceByPath(app, "Sales 2024.duckdb");
    await app.sql`UPDATE sources SET status = 'error' WHERE id = ${a.id}`;
    const r = await draft([{ sourceId: a.id }]);
    expect(r.status).toBe(400);
    expect((await readJson(r)).error.details.problems[0].message).toContain("Sales 2024.duckdb");
    await app.sources.run();
  });

  test("unreviewed items block saving; reviewed drafts save as version 1", async () => {
    const raw = await readJson(await draft([{ sourceId: retail.id }]));
    const bad = await create("Retail", raw.sources, raw.definition);
    expect(bad.status).toBe(400);
    const problems = (await readJson(bad)).error.details.problems;
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.every((p: { code: string }) => p.code === "unreviewed")).toBe(true);

    const r = await create("Retail", raw.sources, reviewAll(raw.definition));
    expect(r.status).toBe(201);
    const body = await readJson(r);
    expect(body.model).toMatchObject({ name: "Retail", currentVersion: 1, status: "ok" });
    expect(body.version.sources).toEqual([
      expect.objectContaining({
        alias: "retail",
        sourceId: retail.id,
        sourceName: "retail.duckdb",
        sourceLocation: "data",
        sourcePath: "samples/retail.duckdb",
      }),
    ]);
    // The model list carries the same source paths.
    const { models } = await readJson(await app.req("/api/models", { cookie: app.admin }));
    expect(models.find((x: { name: string }) => x.name === "Retail").sources).toEqual([
      expect.objectContaining({ sourceLocation: "data", sourcePath: "samples/retail.duckdb" }),
    ]);
    expect((await create("retail", raw.sources, reviewAll(raw.definition))).status).toBe(409);
  });

  test("editing creates version 2 and keeps version 1 intact; history lists both", async () => {
    const { models } = await readJson(await app.req("/api/models", { cookie: app.admin }));
    const m = models.find((x: { name: string }) => x.name === "Retail");
    const v1 = await readJson(
      await app.req(`/api/models/${m.id}/versions/1`, { cookie: app.admin }),
    );
    const two = await reviewedDraft([{ sourceId: retail.id }, { sourceId: web.id }]);
    const r = await update(m.id, { name: "Retail", expectedVersion: 1, ...two });
    expect(r.status).toBe(200);
    expect((await readJson(r)).model.currentVersion).toBe(2);
    const again = await readJson(
      await app.req(`/api/models/${m.id}/versions/1`, { cookie: app.admin }),
    );
    expect(again).toEqual(v1);
    expect(again.version.sources).toHaveLength(1);
    const hist = await readJson(
      await app.req(`/api/models/${m.id}/versions`, { cookie: app.admin }),
    );
    expect(hist.versions.map((v: { version: number }) => v.version)).toEqual([2, 1]);
    expect(hist.versions[0].createdBy).toBe("Administrator");
  });

  test("concurrent edits: exactly one wins, the other is 409", async () => {
    const { models } = await readJson(await app.req("/api/models", { cookie: app.admin }));
    const m = models.find((x: { name: string }) => x.name === "Retail");
    const body = {
      name: "Retail",
      expectedVersion: m.currentVersion,
      ...(await reviewedDraft([{ sourceId: retail.id }])),
    };
    const statuses = (await Promise.all([update(m.id, body), update(m.id, body)]))
      .map((r) => r.status)
      .sort();
    expect(statuses).toEqual([200, 409]);
  });

  test("an alias can't be renamed, and a missing source blocks saving", async () => {
    const { models } = await readJson(await app.req("/api/models", { cookie: app.admin }));
    const m = models.find((x: { name: string }) => x.name === "Retail");
    const d = await reviewedDraft([{ sourceId: retail.id, alias: "shop" }]);
    const r = await update(m.id, { name: "Retail", expectedVersion: m.currentVersion, ...d });
    expect(r.status).toBe(400);
    expect((await readJson(r)).error.details.problems[0].code).toBe("alias_changed");

    const file = join(app.dataDir, "samples/web_analytics.duckdb");
    renameSync(file, `${file}.away`);
    await app.sources.run();
    try {
      const w = await reviewedDraft([{ sourceId: retail.id }]);
      const r2 = await update(m.id, {
        name: "Retail",
        expectedVersion: m.currentVersion,
        sources: [...w.sources, { alias: "web_analytics", sourceId: web.id }],
        definition: w.definition,
      });
      expect(r2.status).toBe(400);
      expect((await readJson(r2)).error.details.problems[0].message).toContain(
        "web_analytics.duckdb is missing",
      );
    } finally {
      renameSync(`${file}.away`, file);
      await app.sources.run();
    }
  });

  test("roles: users with use read, only admins change", async () => {
    const viewer = await createUser(app, "viewer");
    const editor = await createUser(app, "editor");
    const { models } = await readJson(await app.req("/api/models", { cookie: app.admin }));
    const m = models[0];
    // A new model is usable only by admins until granted.
    expect(m.grantCount).toBe(0);
    expect((await readJson(await app.req("/api/models", { cookie: viewer }))).models).toEqual([]);
    expect((await app.req(`/api/models/${m.id}`, { cookie: viewer })).status).toBe(404);
    await shareModel(app, m.id);
    const seen = (await readJson(await app.req("/api/models", { cookie: viewer }))).models;
    expect(seen.map((x: { id: string }) => x.id)).toEqual([m.id]);
    expect(seen[0].grantCount).toBeUndefined();
    expect((await app.req(`/api/models/${m.id}`, { cookie: viewer })).status).toBe(200);
    const d = await reviewedDraft([{ sourceId: retail.id }]);
    for (const cookie of [viewer, editor]) {
      const dr = await app.req("/api/models/draft", {
        json: { sources: [{ sourceId: retail.id }] },
        cookie,
      });
      expect(dr.status).toBe(403);
      expect((await refresh(d, cookie)).status).toBe(403);
      expect((await create("Nope", d.sources, d.definition, cookie)).status).toBe(403);
      expect((await update(m.id, { name: "x", expectedVersion: 1, ...d }, cookie)).status).toBe(
        403,
      );
      expect((await app.req(`/api/models/${m.id}`, { method: "DELETE", cookie })).status).toBe(403);
    }
  });

  test("needs review after a structural change; data-only changes stay ok; a new version clears it", async () => {
    const tiny = await sourceByPath(app, "tiny.duckdb");
    const d = await reviewedDraft([{ sourceId: tiny.id }]);
    const created = await readJson(await create("Tiny", d.sources, d.definition));
    const id = created.model.id;

    await makeDb(join(app.dataDir, "tiny.duckdb"), [
      "INSERT INTO fact_events VALUES (3, 1, 1.0, 1)",
    ]);
    await app.sources.run();
    expect(
      (await readJson(await app.req(`/api/models/${id}`, { cookie: app.admin }))).model.status,
    ).toBe("ok");

    await makeDb(join(app.dataDir, "tiny.duckdb"), ["ALTER TABLE fact_events DROP COLUMN weight"]);
    await app.sources.run();
    const broken = await readJson(await app.req(`/api/models/${id}`, { cookie: app.admin }));
    expect(broken.model.status).toBe("needs_review");
    expect(broken.changes).toEqual([
      { alias: "tiny", sourceId: tiny.id, reason: "schema_changed" },
    ]);
    expect(broken.problems).toContainEqual(
      expect.objectContaining({
        code: "missing_column",
        itemId: "m:tiny.main.fact_events.weight.sum",
      }),
    );
    const list = await readJson(await app.req("/api/models", { cookie: app.admin }));
    expect(list.models.find((x: { id: string }) => x.id === id).status).toBe("needs_review");

    const fixed = await reviewedDraft([{ sourceId: tiny.id }]);
    const r = await update(id, { name: "Tiny", expectedVersion: 1, ...fixed });
    expect(r.status).toBe(200);
    expect((await readJson(r)).model.status).toBe("ok");
  });

  test("an upload referenced by an old version can't be deleted until the model is", async () => {
    const up = await readJson(
      await upload(app, "extra.duckdb", readFileSync(join(app.dataDir, "tiny.duckdb"))),
    );
    await app.sources.run();
    const tiny = await sourceByPath(app, "tiny.duckdb");
    const v1 = await reviewedDraft([{ sourceId: up.source.id }]);
    const m = (await readJson(await create("Uses upload", v1.sources, v1.definition))).model;
    const v2 = await reviewedDraft([{ sourceId: tiny.id }]);
    expect((await update(m.id, { name: "Uses upload", expectedVersion: 1, ...v2 })).status).toBe(
      200,
    );
    const del = await app.req(`/api/sources/${up.source.id}`, {
      method: "DELETE",
      cookie: app.admin,
    });
    expect(del.status).toBe(409);
    expect((await readJson(del)).error.message).toContain("Uses upload");
    expect(
      (await app.req(`/api/models/${m.id}`, { method: "DELETE", cookie: app.admin })).status,
    ).toBe(204);
    expect(
      (await app.req(`/api/sources/${up.source.id}`, { method: "DELETE", cookie: app.admin }))
        .status,
    ).toBe(204);
  });

  test("a save racing an introspection validates against the catalog it records", async () => {
    await makeDb(join(app.dataDir, "race.duckdb"), [
      "CREATE TABLE fact_events (id INTEGER PRIMARY KEY, amount DOUBLE, weight DOUBLE)",
      "INSERT INTO fact_events VALUES (1, 1, 1)",
    ]);
    await app.sources.run();
    const race = await sourceByPath(app, "race.duckdb");
    const d: DraftResponse = await readJson(await draft([{ sourceId: race.id }]));
    d.definition = reviewAll(d.definition);
    expect(d.definition.measures.some((m) => m.column === "weight")).toBe(true);

    // Simulate introspection committing a structural change while the save is in flight.
    const detail = await readJson(await app.req(`/api/sources/${race.id}`, { cookie: app.admin }));
    const changed = structuredClone(detail.catalog);
    const fact = changed.tables.find((t: { name: string }) => t.name === "fact_events");
    fact.columns = fact.columns.filter((c: { name: string }) => c.name !== "weight");
    const conn = await app.sql.reserve();
    try {
      await conn`BEGIN`;
      await conn`UPDATE source_catalogs SET catalog = ${JSON.stringify(changed)}::jsonb WHERE source_id = ${race.id}`;
      await conn`UPDATE sources SET fingerprint = 'changed' WHERE id = ${race.id}`;
      const saving = create("Race", d.sources, d.definition);
      const interactive = interactiveCreate("Interactive race", d);
      await Bun.sleep(300);
      await conn`COMMIT`;
      const r = await saving;
      expect(r.status).toBe(400);
      expect((await readJson(r)).error.details.problems).toContainEqual(
        expect.objectContaining({ code: "missing_column" }),
      );
      const first = await interactive;
      expect(first.status).toBe(409);
      expect((await readJson(first)).error.code).toBe("source_conflict");
    } finally {
      conn.release();
    }
  });
  test("refresh reviews a schema race before the first save and separates source and version conflicts", async () => {
    const file = join(app.dataDir, "refresh_sales.duckdb");
    await makeDb(file, [
      "CREATE TABLE sales (sale_id INTEGER PRIMARY KEY, amount DOUBLE, units DOUBLE)",
      "INSERT INTO sales VALUES (1, 12.5, 2), (2, 7.5, 3)",
    ]);
    await app.sources.run();
    const source = await sourceByPath(app, "refresh_sales.duckdb");
    const original: DraftResponse = await readJson(await draft([{ sourceId: source.id }]));
    const amount = original.definition.measures.find((m) => m.column === "amount");
    const units = original.definition.measures.find((m) => m.column === "units");
    if (!amount || !units) throw new Error("Expected both sales measures");
    amount.label = "Net sales";
    const dismissed = semanticItemKey(
      { kind: "measures", item: units },
      original.definition,
      original.sources,
    );
    original.review.dismissed.push(dismissed);
    original.definition.measures = original.definition.measures.filter((m) => m.id !== units.id);

    const noStamps = await create(
      "Manual creation is still allowed",
      original.sources,
      reviewAll(original.definition),
    );
    expect(noStamps.status).toBe(201);
    const missingStamps = await app.req("/api/models", {
      json: {
        name: "Incomplete review",
        sources: original.sources,
        definition: reviewAll(original.definition),
        review: original.review,
      },
      cookie: app.admin,
    });
    expect((await readJson(missingStamps)).error.details.problems[0].code).toBe(
      "incomplete_source_review",
    );

    await makeDb(file, ["ALTER TABLE sales ADD COLUMN discount DOUBLE"]);
    await app.sources.run();
    const firstSave = await interactiveCreate("Refreshed sale", original);
    expect(firstSave.status).toBe(409);
    expect((await readJson(firstSave)).error).toMatchObject({
      code: "source_conflict",
      details: {
        changes: [{ alias: "refresh_sales", sourceId: source.id, reason: "schema_changed" }],
      },
    });
    for (const status of ["pending", "missing", "error"]) {
      await app.sql`UPDATE sources SET status = ${status} WHERE id = ${source.id}`;
      const unavailable = await refresh(original);
      expect(unavailable.status).toBe(400);
      expect((await readJson(unavailable)).error.details.problems[0].message).toContain(
        `refresh_sales.duckdb is ${status}`,
      );
    }
    await app.sources.run();

    const reviewed: RefreshModelResponse = await readJson(await refresh(original));
    expect(reviewed.definition.measures).toContainEqual(
      expect.objectContaining({ id: amount.id, label: "Net sales" }),
    );
    expect(reviewed.definition.measures).toContainEqual(
      expect.objectContaining({ column: "discount" }),
    );
    expect(reviewed.definition.measures.some((m) => m.column === "units")).toBe(false);
    expect(reviewed.review.dismissed).toContain(dismissed);
    expect(reviewed.suggestions).toContainEqual(expect.objectContaining({ key: dismissed }));

    const saving = await interactiveCreate("Refreshed sale", reviewed);
    expect(saving.status).toBe(201);
    const saved = await readJson(saving);
    expect(saved.version.version).toBe(1);
    expect(saved.version.review).toEqual(reviewed.review);
    const id = saved.model.id;
    const base = { modelId: id, expectedVersion: 1 };
    const savedDraft = { ...reviewed, definition: saved.version.definition };

    await makeDb(file, ["ALTER TABLE sales DROP COLUMN units"]);
    await app.sources.run();
    const staleSource = await update(id, {
      ...savedDraft,
      name: "Refreshed sale",
      expectedVersion: 1,
    });
    expect(staleSource.status).toBe(409);
    expect((await readJson(staleSource)).error.code).toBe("source_conflict");
    const detached: RefreshModelResponse = await readJson(await refresh({ ...savedDraft, base }));
    expect(detached.review.dismissed).toContain(dismissed);
    expect(detached.suggestions.some((s) => s.key === dismissed)).toBe(false);

    // A manual save against the latest source preserves the previous review inventory.
    await makeDb(file, [
      "ALTER TABLE sales ADD COLUMN units DOUBLE",
      "ALTER TABLE sales ADD COLUMN tax DOUBLE",
    ]);
    await app.sources.run();
    const v2 = await update(id, {
      name: "Refreshed sale",
      sources: savedDraft.sources,
      definition: savedDraft.definition,
      expectedVersion: 1,
    });
    expect(v2.status).toBe(200);
    expect((await readJson(v2)).version.review).toEqual(reviewed.review);

    const staleVersion = await update(id, {
      ...savedDraft,
      name: "Refreshed sale",
      expectedVersion: 1,
    });
    expect(staleVersion.status).toBe(409);
    expect((await readJson(staleVersion)).error).toMatchObject({
      code: "model_version_conflict",
      details: { currentVersion: 2 },
    });
    const staleRefresh = await refresh({ ...savedDraft, base });
    expect(staleRefresh.status).toBe(409);
    const latest: RefreshModelResponse = await readJson(
      await refresh({
        sources: savedDraft.sources,
        definition: savedDraft.definition,
        base: { ...base, expectedVersion: 2 },
      }),
    );
    expect(latest.definition.measures).toContainEqual(expect.objectContaining({ column: "tax" }));
    expect(latest.definition.measures.some((m) => m.column === "units")).toBe(false);
    expect(latest.suggestions).toContainEqual(expect.objectContaining({ key: dismissed }));
  }, 20_000);

  test("same-alias replacement cannot claim current or historical field IDs", async () => {
    for (const file of ["primary_sales.duckdb", "replacement_sales.duckdb"]) {
      await makeDb(join(app.dataDir, file), [
        "CREATE TABLE sales (sale_id INTEGER PRIMARY KEY, amount DOUBLE, units DOUBLE)",
        "INSERT INTO sales VALUES (1, 12.5, 2), (2, 7.5, 3)",
      ]);
    }
    await app.sources.run();
    const primary = await sourceByPath(app, "primary_sales.duckdb");
    const replacement = await sourceByPath(app, "replacement_sales.duckdb");
    const initial = await reviewedDraft([{ sourceId: primary.id, alias: "sales" }]);
    const v1 = await readJson(await create("Replace source", initial.sources, initial.definition));
    expect(v1.version.review).toBeUndefined();
    const id = v1.model.id;
    const historical = initial.definition.measures.find((m) => m.column === "units")?.id;
    if (!historical) throw new Error("Expected a historical sales measure");
    const current = structuredClone(initial.definition);
    current.measures = current.measures.filter((m) => m.id !== historical);
    const v2 = await update(id, {
      ...initial,
      definition: current,
      name: "Replace source",
      expectedVersion: 1,
    });
    expect(v2.status).toBe(200);

    const replacementDraft: DraftResponse = await readJson(
      await draft([{ sourceId: replacement.id, alias: "sales" }]),
    );
    const oldStamp = await update(id, {
      ...replacementDraft,
      name: "Replace source",
      expectedVersion: 2,
      stamps: replacementDraft.stamps.map((stamp) => ({ ...stamp, sourceId: primary.id })),
      definition: reviewAll(replacementDraft.definition),
    });
    expect((await readJson(oldStamp)).error.details.problems[0].code).toBe(
      "incomplete_source_review",
    );
    const staleIds = await update(id, {
      ...replacementDraft,
      name: "Replace source",
      expectedVersion: 2,
      definition: reviewAll(replacementDraft.definition),
    });
    expect(staleIds.status).toBe(400);
    expect((await readJson(staleIds)).error.details.problems).toContainEqual(
      expect.objectContaining({ code: "published_id_source_changed", itemId: historical }),
    );

    const refreshed: RefreshModelResponse = await readJson(
      await refresh({
        definition: current,
        sources: replacementDraft.sources,
        base: { modelId: id, expectedVersion: 2 },
      }),
    );
    const readopted = refreshed.definition.measures.find((m) => m.column === "units");
    expect(readopted?.id).toBeDefined();
    expect(readopted?.id).not.toBe(historical);
    expect(
      (
        await update(id, {
          ...refreshed,
          name: "Replace source",
          expectedVersion: 2,
          definition: reviewAll(refreshed.definition),
        })
      ).status,
    ).toBe(200);
  });
});
