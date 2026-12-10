import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Aggregate,
  ALL_COLUMNS,
  type ColumnAccess,
  type ModelDefinition,
  type QueryResult,
  type QuerySpecInput,
  QuerySpecSchema,
  type RowFilter,
} from "@quackui/shared";
import type { Loaded } from "../src/query/service.ts";
import {
  createUser,
  makeDb,
  reviewAll,
  type SourcesApp,
  shareModel,
  sourceByPath,
  startSourcesApp,
} from "./fixtures.ts";
import { hasDb, readJson } from "./harness.ts";

const D = (t: string, c: string) => `d:retail.main.${t}.${c}`;
const M = (t: string, c: string, a: string) => `m:retail.main.${t}.${c}.${a}`;
const T = (table: string) => ({ alias: "retail", schema: "main", table });
const year = D("dim_date", "year");
const month = D("dim_date", "month");
const fullDate = D("dim_date", "full_date");
const country = D("dim_store", "country");
const store = D("dim_store", "store_name");
const category = D("dim_product", "category");
const qty = M("sales", "quantity", "sum");
const net = M("sales", "net_amount", "sum");
const price = M("sales", "unit_price", "avg");
const rows = M("sales", "*", "count");
const customers = M("sales", "customer_id", "count_distinct");
const returned = M("returns", "return_quantity", "sum");
const onHand = M("inventory_snapshots", "on_hand_qty", "sum");
/** Direct service calls act as an admin. */
const SYSTEM = { id: "00000000-0000-0000-0000-000000000000", role: "admin" as const };

const salesBody = {
  label: "Sales by month, country and category",
  table: T("sales"),
  grain: [year, month, country, category],
  measures: [qty, net, price, rows, customers],
};

describe.skipIf(!hasDb)("aggregate tables", () => {
  let app: SourcesApp;
  let editor: string;
  let viewer: string;
  let model: string;
  const retail = () => join(app.dataDir, "samples", "retail.duckdb");
  const base = () => `/api/models/${model}/aggregates`;
  const service = () => app.queries.aggregates;

  const create = (body: unknown, cookie = app.admin) => app.req(base(), { json: body, cookie });
  const update = (id: string, body: unknown, cookie = app.admin) =>
    app.req(`${base()}/${id}`, { method: "PUT", json: body, cookie });
  const get = async (id: string): Promise<Aggregate> =>
    readJson(await app.req(`${base()}/${id}`, { cookie: app.admin }));
  const query = async (spec: QuerySpecInput, cookie = viewer): Promise<QueryResult> => {
    const r = await app.req(`/api/models/${model}/query`, {
      json: { spec, cache: "refresh" },
      cookie,
    });
    expect(r.status).toBe(200);
    return readJson(r);
  };
  /** Run every waiting build, as the job would. */
  async function buildAll() {
    const waiting: { id: string }[] = await app.sql`
      SELECT id FROM aggregate_builds WHERE status = 'queued' ORDER BY requested_at`;
    for (const w of waiting) await service().processBuild(w.id);
  }
  async function define(body: Record<string, unknown>): Promise<string> {
    const r = await create(body);
    expect(r.status).toBe(201);
    const id = (await readJson(r)).id as string;
    await buildAll();
    return id;
  }
  /** Pretend every build ended long ago, so automatic requests aren't held back a minute. */
  const age = () =>
    app.sql`UPDATE aggregate_builds SET ended_at = ended_at - interval '2 minutes'
            WHERE ended_at IS NOT NULL`;
  /** Change the sales file's data (and so its identity). */
  const touchSales = () =>
    makeDb(retail(), ["UPDATE sales SET quantity = quantity + 1 WHERE rowid < 3"]);

  beforeAll(async () => {
    app = await startSourcesApp();
    await app.sources.run();
    editor = await createUser(app, "editor");
    viewer = await createUser(app, "viewer");
    const sourceId = (await sourceByPath(app, "samples/retail.duckdb")).id;
    const d = await readJson(
      await app.req("/api/models/draft", { json: { sources: [{ sourceId }] }, cookie: app.admin }),
    );
    const r = await app.req("/api/models", {
      json: {
        name: "Retail",
        sources: d.sources,
        definition: reviewAll(d.definition) as ModelDefinition,
      },
      cookie: app.admin,
    });
    expect(r.status).toBe(201);
    model = (await readJson(r)).model.id;
    await shareModel(app, model);
  }, 120_000);
  afterAll(() => app?.close());

  describe("administration", () => {
    test("only admins, through a session, manage aggregates", async () => {
      expect((await app.req(base(), { cookie: editor })).status).toBe(403);
      expect((await create(salesBody, editor)).status).toBe(403);
      expect((await app.req(base(), { cookie: viewer })).status).toBe(403);
      const t = await app.req("/api/tokens", {
        json: { name: "script", expiresInDays: 30 },
        cookie: app.admin,
      });
      const { secret } = await readJson(t);
      const r = await fetch(`${app.base}${base()}`, {
        headers: { authorization: `Bearer ${secret}` },
      });
      expect(r.status).toBe(403);
    });

    test("unknown models and aggregates are 404", async () => {
      const none = crypto.randomUUID();
      expect((await app.req(`/api/models/${none}/aggregates`, { cookie: app.admin })).status).toBe(
        404,
      );
      expect((await app.req(`${base()}/${none}`, { cookie: app.admin })).status).toBe(404);
      expect((await update(none, { label: "x" })).status).toBe(404);
      expect(
        (await app.req(`${base()}/${none}`, { method: "DELETE", cookie: app.admin })).status,
      ).toBe(404);
    });

    test("malformed bodies are 400 bad_request; invalid ones name their problems", async () => {
      const dup = await create({ ...salesBody, grain: [year, year] });
      expect(dup.status).toBe(400);
      expect((await readJson(dup)).error.code).toBe("bad_request");
      const semi = await create({
        label: "Stock by store",
        table: T("inventory_snapshots"),
        grain: [store],
        measures: [onHand],
      });
      expect(semi.status).toBe(400);
      const body = await readJson(semi);
      expect(body.error.code).toBe("invalid_aggregate");
      expect(body.error.details.problems[0].item).toBe(onHand);
      const dim = await create({ ...salesBody, table: T("dim_store") });
      expect((await readJson(dim)).error.code).toBe("invalid_aggregate");
    });

    test("labels are unique ignoring case, at most 20 per model, and changes are audited", async () => {
      const id = await define({ ...salesBody, label: "Audited" });
      expect((await create({ ...salesBody, label: "AUDITED" })).status).toBe(409);
      expect((await readJson(await create({ ...salesBody, label: "audited" }))).error.code).toBe(
        "aggregate_label_taken",
      );
      // A no-op update records nothing; a label change keeps the build.
      expect((await update(id, { label: "Audited" })).status).toBe(200);
      const renamed = await readJson(await update(id, { label: "Audited renamed" }));
      expect(renamed.status).toBe("ready");
      const audit: { action: string; details: unknown }[] = await app.sql`
        SELECT action, details FROM audit_log WHERE target_id = ${id} ORDER BY at`;
      expect(audit.map((a) => a.action)).toEqual(["aggregate.create", "aggregate.update"]);
      expect(audit[0]?.details).toEqual({ model: "Retail", modelId: model });
      expect(audit[1]?.details).toEqual({
        model: "Retail",
        modelId: model,
        changes: { label: { from: "Audited", to: "Audited renamed" } },
      });

      const existing: { n: number }[] = await app.sql`
        SELECT count(*)::int AS n FROM model_aggregates WHERE model_id = ${model}`;
      const fill = 20 - (existing[0]?.n ?? 0);
      for (let i = 0; i < fill - 1; i++)
        await app.sql`INSERT INTO model_aggregates (model_id, label, definition)
          VALUES (${model}, ${`filler ${i}`}, ${JSON.stringify({ ...salesBody, label: undefined })}::jsonb)`;
      // Two at once with one place left: one wins.
      const both = await Promise.all([
        create({ ...salesBody, label: "Race A", enabled: false }),
        create({ ...salesBody, label: "Race B", enabled: false }),
      ]);
      expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
      const refused = both.find((r) => r.status === 409) as Response;
      expect((await readJson(refused)).error.code).toBe("too_many_aggregates");
      await app.sql`DELETE FROM model_aggregates WHERE model_id = ${model} AND label <> 'Audited renamed'`;
      const del = await app.req(`${base()}/${id}`, { method: "DELETE", cookie: app.admin });
      expect(del.status).toBeLessThan(300);
      const trash = await app.sql`SELECT 1 FROM aggregate_trash WHERE aggregate_id = ${id}`;
      expect(trash.length).toBe(1);
      const after: { action: string }[] = await app.sql`
        SELECT action FROM audit_log WHERE target_id = ${id} ORDER BY at`;
      expect(after.at(-1)?.action).toBe("aggregate.delete");
    });
  });

  describe("builds and use", () => {
    let sales: string;
    beforeAll(async () => {
      await app.sql`DELETE FROM model_aggregates WHERE model_id = ${model}`;
      sales = await define(salesBody);
    });

    test("a built aggregate is ready, shows its reduction and answers queries", async () => {
      const a = await get(sales);
      expect(a.status).toBe("ready");
      expect(a.building).toBe(false);
      expect(a.lastBuild?.rows).toBeGreaterThan(0);
      expect(a.lastBuild?.factRows).toBeGreaterThan(a.lastBuild?.rows ?? 0);
      expect(a.lastBuild?.bytes).toBeGreaterThan(0);
      const r = await query({ dimensions: [year], measures: [qty, price] });
      expect(r.aggregates).toEqual([sales]);
      expect(r.sql).toContain("_agg0");
      await Bun.sleep(50);
      expect((await get(sales)).hits).toBe(1);
      expect((await get(sales)).lastUsedAt).not.toBeNull();
    });

    test("cached results list their aggregates but count no hits", async () => {
      const spec = { dimensions: [category], measures: [net] };
      const first = await app.req(`/api/models/${model}/query`, { json: { spec }, cookie: viewer });
      expect((await readJson(first)).aggregates).toEqual([sales]);
      await Bun.sleep(50);
      const hits = (await get(sales)).hits;
      const again = await readJson(
        await app.req(`/api/models/${model}/query`, { json: { spec }, cookie: viewer }),
      );
      expect(again.cached).toBe(true);
      expect(again.aggregates).toEqual([sales]);
      await Bun.sleep(50);
      expect((await get(sales)).hits).toBe(hits);
    });

    test("dimensions outside the grain and coarser distinct counts read base rows", async () => {
      expect((await query({ dimensions: [store], measures: [qty] })).aggregates).toBeUndefined();
      expect(
        (await query({ dimensions: [year], measures: [customers] })).aggregates,
      ).toBeUndefined();
    });

    test("preview shows the aggregate read and never requests builds", async () => {
      await touchSales();
      const before = await app.sql`SELECT id FROM aggregate_builds WHERE status = 'queued'`;
      expect(before.length).toBe(0);
      const p = await readJson(
        await app.req(`/api/models/${model}/query/sql`, {
          json: { spec: { dimensions: [year], measures: [qty] } },
          cookie: viewer,
        }),
      );
      expect(p.sql).not.toContain("_agg0");
      const after = await app.sql`SELECT id FROM aggregate_builds WHERE status = 'queued'`;
      expect(after.length).toBe(0);
    });

    test("a stale aggregate reads base rows and requests a build; once built, it is used again", async () => {
      // The sales file changed in the previous test.
      await age();
      const a = await get(sales);
      expect(a.status).toBe("stale");
      const r = await query({ dimensions: [year], measures: [qty] });
      expect(r.aggregates).toBeUndefined();
      await Bun.sleep(100);
      const queued = await app.sql`
        SELECT id FROM aggregate_builds WHERE aggregate_id = ${sales} AND status = 'queued'`;
      expect(queued.length).toBe(1);
      // Ten more skips still leave one waiting build.
      await Promise.all(
        Array.from({ length: 10 }, () => query({ dimensions: [year], measures: [qty] })),
      );
      await Bun.sleep(100);
      const still = await app.sql`
        SELECT id FROM aggregate_builds WHERE aggregate_id = ${sales} AND status = 'queued'`;
      expect(still.length).toBe(1);
      expect((await get(sales)).status).toBe("building");
      await buildAll();
      expect((await get(sales)).status).toBe("ready");
      const fresh = await query({ dimensions: [year], measures: [qty] });
      expect(fresh.aggregates).toEqual([sales]);
      const preview = await readJson(
        await app.req(`/api/models/${model}/query/sql`, {
          json: { spec: { dimensions: [year], measures: [qty] } },
          cookie: viewer,
        }),
      );
      expect(preview.sql).toContain("_agg0");
    });

    test("a missing aggregate file falls back to base rows", async () => {
      const [b]: { file: string }[] = await app.sql`
        SELECT file FROM aggregate_builds WHERE aggregate_id = ${sales} AND status = 'ready'`;
      const file = join(service().dir, sales, (b as { file: string }).file);
      const moved = `${file}.moved`;
      Bun.spawnSync(["mv", file, moved]);
      try {
        const spec = { dimensions: [year], measures: [qty] };
        const r = await query(spec);
        expect(r.aggregates).toBeUndefined();
        expect(r.rowCount).toBeGreaterThan(0);
      } finally {
        Bun.spawnSync(["mv", moved, file]);
      }
    });

    test("a batch over a source changed before it started reads base rows", async () => {
      await touchSales();
      await age();
      const r = await app.req(`/api/models/${model}/query/batch`, {
        json: {
          expectedModelVersion: 1,
          specs: [
            { dimensions: [year], measures: [qty] },
            { dimensions: [category], measures: [net] },
          ],
        },
        cookie: viewer,
      });
      expect(r.status).toBe(200);
      const body = await readJson(r);
      for (const o of body.outcomes) expect(o.result.aggregates).toBeUndefined();
      await Bun.sleep(100);
      await buildAll();
      const again = await readJson(
        await app.req(`/api/models/${model}/query/batch`, {
          json: { expectedModelVersion: 1, specs: [{ dimensions: [year], measures: [qty] }] },
          cookie: viewer,
        }),
      );
      expect(again.outcomes[0].result.aggregates).toEqual([sales]);
    });

    test("a report run's queries read aggregates chosen once for the run", async () => {
      const loaded = await app.queries.loadPinned(SYSTEM, model);
      const prepared = app.queries.prepare(
        loaded,
        QuerySpecSchema.parse({ dimensions: [year, country], measures: [qty, rows] }),
      );
      expect(prepared.sql).toContain("_agg0");
      expect((await prepared.run()).aggregates).toEqual([sales]);
      // A source changing during the run: later queries read base rows, not the old build.
      const later = app.queries.prepare(
        loaded,
        QuerySpecSchema.parse({ dimensions: [year], measures: [qty] }),
      );
      expect(await service().stillFresh(loaded)).toBe(true);
      await touchSales();
      expect(await service().stillFresh(loaded)).toBe(false);
      const r = await later.run();
      expect(r.aggregates).toBeUndefined();
      const [base] = (await query({ dimensions: [year], measures: [qty] })).rows;
      expect(r.rows[0]).toEqual(base as (typeof r.rows)[number]);
      await age();
      await buildAll();
    });

    test("a grain change makes the build unusable and requests a new one; disabled is disabled", async () => {
      const changed = await readJson(await update(sales, { grain: [year, month, country] }));
      expect(changed.status).toBe("building");
      expect((await query({ dimensions: [year], measures: [qty] })).aggregates).toBeUndefined();
      await buildAll();
      expect((await get(sales)).status).toBe("ready");
      const off = await readJson(await update(sales, { enabled: false }));
      expect(off.status).toBe("disabled");
      expect((await query({ dimensions: [year], measures: [qty] })).aggregates).toBeUndefined();
      const on = await readJson(await update(sales, { enabled: true }));
      expect(on.status).toBe("ready");
      await app.sql`UPDATE model_aggregates SET definition = ${JSON.stringify({
        table: T("sales"),
        grain: [year],
        measures: ["m:gone"],
      })}::jsonb WHERE id = ${sales}`;
      const invalid = await get(sales);
      expect(invalid.status).toBe("invalid");
      expect(invalid.problems[0]?.item).toBe("m:gone");
      expect((await query({ dimensions: [year], measures: [qty] })).aggregates).toBeUndefined();
      await update(sales, {
        grain: [year, month, country, category],
        measures: salesBody.measures,
      });
      await buildAll();
      expect((await get(sales)).status).toBe("ready");
    });

    test("auto refresh off leaves a stale aggregate alone; re-enabling a stale one rebuilds it", async () => {
      await update(sales, { autoRefresh: false });
      await touchSales();
      await age();
      expect((await query({ dimensions: [year], measures: [qty] })).aggregates).toBeUndefined();
      await Bun.sleep(100);
      expect(await service().refreshStale()).toBe(0);
      const waiting = await app.sql`
        SELECT 1 FROM aggregate_builds WHERE aggregate_id = ${sales} AND status = 'queued'`;
      expect(waiting.length).toBe(0);
      expect((await get(sales)).status).toBe("stale");
      await update(sales, { autoRefresh: true, enabled: false });
      const on = await readJson(await update(sales, { enabled: true }));
      expect(on.status).toBe("building");
      await buildAll();
      expect((await get(sales)).status).toBe("ready");
    });
  });

  describe("build failures and cleanup", () => {
    let id: string;
    beforeAll(async () => {
      await app.sql`DELETE FROM model_aggregates WHERE model_id = ${model}`;
      id = await define({ ...salesBody, label: "Failures" });
    });
    const limits = () =>
      app.config.query.aggregates as { maxRows: number; timeoutMs: number; graceMs: number };

    test("over the row cap fails, keeps the previous build and isn't retried automatically", async () => {
      const cap = limits().maxRows;
      limits().maxRows = 2;
      try {
        await touchSales();
        await app.queries.aggregates.requestBuild(id, { force: true });
        await buildAll();
        const a = await get(id);
        expect(a.status).toBe("failed");
        expect(a.lastError).toContain("more than 2 rows");
        expect(a.lastBuild).not.toBeNull();
        await age();
        const view = await service().view(model);
        const refreshed = await service().refreshStale();
        expect(view?.snapshot).not.toBeNull();
        expect(refreshed).toBe(0);
        // An admin can still ask.
        const r = await app.req(`${base()}/${id}/refresh`, { method: "POST", cookie: app.admin });
        expect(r.status).toBe(202);
        expect((await readJson(r)).building).toBe(true);
      } finally {
        limits().maxRows = cap;
      }
      await buildAll();
      expect((await get(id)).status).toBe("ready");
    });

    test("a build past its timeout fails", async () => {
      const timeout = limits().timeoutMs;
      limits().timeoutMs = 1;
      try {
        await service().requestBuild(id, { force: true });
        await buildAll();
        const [b]: { error_code: string }[] = await app.sql`
          SELECT error_code FROM aggregate_builds WHERE aggregate_id = ${id}
          ORDER BY requested_at DESC LIMIT 1`;
        expect(b?.error_code).toBe("timeout");
      } finally {
        limits().timeoutMs = timeout;
      }
    });

    test("a source changing during a build fails it as changed", async () => {
      await service().requestBuild(id, { force: true });
      service().afterWorker = () => touchSales();
      try {
        await buildAll();
      } finally {
        service().afterWorker = null;
      }
      const [b]: { status: string; error_code: string }[] = await app.sql`
        SELECT status, error_code FROM aggregate_builds WHERE aggregate_id = ${id}
        ORDER BY requested_at DESC LIMIT 1`;
      expect(b).toEqual({ status: "failed", error_code: "source_changed" });
      const leftovers = readdirSync(join(service().dir, id)).filter((f) => f.endsWith(".tmp"));
      expect(leftovers).toEqual([]);
    });

    test("an edit during a build discards it, and a build of the new grain follows", async () => {
      await service().requestBuild(id, { force: true });
      service().afterWorker = async () => {
        service().afterWorker = null;
        await update(id, { grain: [year, country] });
      };
      await buildAll();
      const builds: { status: string }[] = await app.sql`
        SELECT status FROM aggregate_builds WHERE aggregate_id = ${id}
        ORDER BY requested_at DESC LIMIT 2`;
      expect(builds.map((b) => b.status)).toEqual(["queued", "discarded"]);
      await buildAll();
      const a = await get(id);
      expect(a.status).toBe("ready");
      expect(a.grain).toEqual([year, country]);
    });

    test("a build left running by a stopped process is ended as interrupted", async () => {
      const [b]: { id: string }[] = await app.sql`
        INSERT INTO aggregate_builds (aggregate_id, status, started_at)
        VALUES (${id}, 'building', now() - interval '1 day') RETURNING id`;
      const out = await service().reconcile();
      expect(out.interrupted).toBe(1);
      const [after]: { status: string; error_code: string }[] = await app.sql`
        SELECT status, error_code FROM aggregate_builds WHERE id = ${b?.id as string}`;
      expect(after).toEqual({ status: "failed", error_code: "interrupted" });
      await app.sql`DELETE FROM aggregate_builds WHERE id = ${b?.id as string}`;
    });

    test("purge keeps old files through the grace period, then removes them", async () => {
      const old: { file: string }[] = await app.sql`
        SELECT file FROM aggregate_builds WHERE aggregate_id = ${id}
          AND status IN ('superseded', 'discarded') AND file IS NOT NULL`;
      expect(old.length).toBeGreaterThan(0);
      const files = () => old.filter((b) => existsSync(join(service().dir, id, b.file))).length;
      expect(files()).toBe(old.length);
      await service().purge();
      expect(files()).toBe(old.length);
      const grace = limits().graceMs;
      limits().graceMs = 0;
      try {
        await Bun.sleep(10);
        await service().purge();
        expect(files()).toBe(0);
        // The ready build stays.
        expect((await get(id)).status).toBe("ready");
      } finally {
        limits().graceMs = grace;
      }
    });

    test("deleting the model removes its aggregates now and their files after the grace period", async () => {
      const sourceId = (await sourceByPath(app, "samples/retail.duckdb")).id;
      const d = await readJson(
        await app.req("/api/models/draft", {
          json: { sources: [{ sourceId }] },
          cookie: app.admin,
        }),
      );
      const m = (
        await readJson(
          await app.req("/api/models", {
            json: { name: "Doomed", sources: d.sources, definition: reviewAll(d.definition) },
            cookie: app.admin,
          }),
        )
      ).model.id;
      const r = await app.req(`/api/models/${m}/aggregates`, {
        json: { ...salesBody, label: "Doomed" },
        cookie: app.admin,
      });
      const aid = (await readJson(r)).id;
      await buildAll();
      expect(existsSync(join(service().dir, aid))).toBe(true);
      expect(
        (await app.req(`/api/models/${m}`, { method: "DELETE", cookie: app.admin })).status,
      ).toBeLessThan(300);
      expect((await app.sql`SELECT 1 FROM model_aggregates WHERE id = ${aid}`).length).toBe(0);
      expect(
        (await app.sql`SELECT 1 FROM aggregate_trash WHERE aggregate_id = ${aid}`).length,
      ).toBe(1);
      await service().purge();
      expect(existsSync(join(service().dir, aid))).toBe(true);
      const grace = limits().graceMs;
      limits().graceMs = 0;
      try {
        await Bun.sleep(10);
        await service().purge();
      } finally {
        limits().graceMs = grace;
      }
      expect(existsSync(join(service().dir, aid))).toBe(false);
    });
  });

  describe("equivalence with base rows", () => {
    let loaded: Loaded;
    const stock = {
      label: "Stock by date and store",
      table: T("inventory_snapshots"),
      grain: [fullDate, store, country],
      measures: [onHand],
    };
    beforeAll(async () => {
      await app.sql`DELETE FROM model_aggregates WHERE model_id = ${model}`;
      await define(salesBody);
      await define({ ...salesBody, label: "Sales by year", grain: [year], measures: [qty, rows] });
      await define(stock);
      loaded = await app.queries.loadPinned(SYSTEM, model);
      expect(loaded.aggregates?.candidates.length).toBe(3);
    });

    async function both(
      spec: QuerySpecInput,
      access: { filter?: RowFilter; columns?: ColumnAccess } = {},
    ) {
      const l: Loaded = {
        ...loaded,
        rows: {
          ...loaded.rows,
          filter: access.filter ?? loaded.rows.filter,
          columns: access.columns ?? ALL_COLUMNS,
        },
      };
      const parsed = QuerySpecSchema.parse(spec);
      const fast = app.queries.compile(l, parsed).compiled;
      const plain = app.queries.compile(l, parsed, new Date(), true).compiled;
      const a = await app.queries.execute(l, fast);
      const b = await app.queries.execute(l, plain);
      expect(a.columns.map((c) => c.type)).toEqual(b.columns.map((c) => c.type));
      expect(a.rows.length).toBe(b.rows.length);
      a.rows.forEach((row, i) => {
        row.forEach((v, j) => {
          const w = b.rows[i]?.[j];
          if (typeof v === "number" && typeof w === "number" && !Number.isInteger(v))
            expect(Math.abs(v - w)).toBeLessThanOrEqual(Math.abs(w) * 1e-9 + 1e-9);
          else expect(v).toEqual(w as typeof v);
        });
      });
      expect(b.aggregates).toBeUndefined();
      return a;
    }

    const rule = (values: string[]): RowFilter => ({
      kind: "anyOf",
      rules: [
        [{ dimension: country, table: T("dim_store"), column: "country", kind: "text", values }],
      ],
      openTables: [],
    });

    test("filters, including negative ones with unknowns", async () => {
      const r = await both({
        dimensions: [year, country],
        measures: [qty, net, price, rows],
        filters: [
          { field: category, op: "not_in", values: ["Electronics"] },
          { field: month, op: "ne", values: [6] },
        ],
        sort: [{ field: year, dir: "asc" }],
      });
      expect(r.aggregates?.length).toBe(1);
    });

    test("the smallest fitting aggregate is used", async () => {
      const r = await both({ dimensions: [year], measures: [qty, rows] });
      const [byYear]: { id: string }[] = await app.sql`
        SELECT id FROM model_aggregates WHERE label = 'Sales by year'`;
      expect(r.aggregates).toEqual([byYear?.id as string]);
    });

    test("rule-limited users, and users allowed no rows", async () => {
      const countries = await both({ dimensions: [country], measures: [qty] });
      const first = countries.rows[0]?.[0] as string;
      const r = await both({ dimensions: [year], measures: [qty, net] }, { filter: rule([first]) });
      expect(r.aggregates?.length).toBe(1);
      const none = await both(
        { dimensions: [year], measures: [qty] },
        { filter: { kind: "none" } },
      );
      expect(none.rows).toEqual([]);
      expect(none.aggregates).toBeUndefined();
      await both({ measures: [onHand] }, { filter: rule([first]) });
    });

    test("semi-additive measures with and without the date", async () => {
      const r = await both({ dimensions: [store], measures: [onHand] });
      expect(r.aggregates?.length).toBe(1);
      await both({ dimensions: [fullDate], measures: [onHand] });
      await both({ dimensions: [country], measures: [onHand] });
      await both({ measures: [onHand] });
    });

    test("folds with Other, partitions with a limit, overrides and two facts", async () => {
      await both({
        dimensions: [category],
        measures: [qty, price],
        sort: [{ field: qty, dir: "desc" }],
        folds: [{ field: category, count: 2 }],
      });
      await both({
        dimensions: [category],
        measures: [qty],
        partition: year,
        limit: 2,
        sort: [{ field: qty, dir: "desc" }],
      });
      const o = await both({ dimensions: [year], measures: [`${price}~sum`, `${price}~count`] });
      expect(o.aggregates?.length).toBe(1);
      const two = await both({ dimensions: [year], measures: [qty, returned] });
      expect(two.aggregates?.length).toBe(1);
    });

    test("measure and analytic calculations", async () => {
      const r = await both({
        dimensions: [year],
        measures: ["rc:ratio", "rc:share"],
        calculations: [
          { id: "rc:ratio", label: "Ratio", role: "measure", formula: `[${net}] / [${qty}]` },
          {
            id: "rc:share",
            label: "Share",
            role: "measure",
            formula: `percent_of_total([${net}])`,
          },
        ],
      });
      expect(r.aggregates?.length).toBe(1);
    });

    test("masked columns, and distinct counts with a masked grain dimension", async () => {
      const masked = (table: string, column: string): ColumnAccess => ({
        hidden: [],
        masked: [{ ...T(table), column }],
      });
      const m = await both(
        { dimensions: [year], measures: [qty, net] },
        { columns: masked("sales", "net_amount") },
      );
      expect(m.aggregates?.length).toBe(1);
      const exact = { dimensions: [year, month, country, category], measures: [customers] };
      expect((await both(exact)).aggregates?.length).toBe(1);
      const d = await both(exact, { columns: masked("dim_store", "country") });
      expect(d.aggregates).toBeUndefined();
    });

    test("an ungrouped count over no rows is 0", async () => {
      const r = await both({
        measures: [rows],
        filters: [{ field: year, op: "eq", values: [1900] }],
      });
      expect(r.rows).toEqual([[0]]);
      expect(r.aggregates?.length).toBe(1);
    });
  });

  describe("CSV sources", () => {
    let csvModel: string;
    let csvSource: string;
    let aggregate: string;
    const file = () => join(app.dataDir, "csv", "orders.csv");
    const csvQuery = async () =>
      (await readJson(
        await app.req(`/api/models/${csvModel}/query`, {
          json: { spec: { dimensions: ["d:kind"], measures: ["m:amount"] }, cache: "refresh" },
          cookie: app.admin,
        }),
      )) as QueryResult;

    beforeAll(async () => {
      mkdirSync(join(app.dataDir, "csv"), { recursive: true });
      writeFileSync(file(), "id,kind,amount\n1,a,10\n2,b,20\n3,b,5\n4,,7\n");
      await app.sources.run();
      csvSource = (await sourceByPath(app, "csv/orders.csv")).id;
      const d = await readJson(
        await app.req("/api/models/draft", {
          json: { sources: [{ sourceId: csvSource }] },
          cookie: app.admin,
        }),
      );
      const { alias } = d.sources[0];
      const table = { alias, schema: "main", table: d.definition.tables[0].ref.table };
      const definition = {
        ...reviewAll(d.definition),
        tables: [{ id: "t:o", ref: table, role: "fact", label: "Orders" }],
        measures: [
          {
            id: "m:amount",
            label: "Amount",
            table,
            column: "amount",
            aggregation: "sum",
            additivity: { kind: "additive" },
          },
        ],
        joins: [],
        dimensions: [{ id: "d:kind", label: "Kind", table, column: "kind", kind: "text" }],
      };
      const r = await app.req("/api/models", {
        json: { name: "Orders CSV", sources: d.sources, definition },
        cookie: app.admin,
      });
      expect(r.status).toBe(201);
      csvModel = (await readJson(r)).model.id;
      const a = await app.req(`/api/models/${csvModel}/aggregates`, {
        json: { label: "By kind", table, grain: ["d:kind"], measures: ["m:amount"] },
        cookie: app.admin,
      });
      expect(a.status).toBe(201);
      aggregate = (await readJson(a)).id;
      await buildAll();
    });

    test("a CSV aggregate answers queries until the source's read settings change", async () => {
      const r = await csvQuery();
      expect(r.aggregates).toEqual([aggregate]);
      expect(r.rows).toContainEqual([null, 7]);
      const s = await app.req(`/api/sources/${csvSource}/csv-settings`, {
        method: "PUT",
        json: { settings: { nullString: "-" } },
        cookie: app.admin,
      });
      expect(s.status).toBeLessThan(300);
      await app.sources.run();
      await age();
      const after = await csvQuery();
      expect(after.aggregates).toBeUndefined();
      await buildAll();
      expect((await csvQuery()).aggregates).toEqual([aggregate]);
    });
  });
});

// Keep the directory helper import used when the suite is skipped.
void rmSync;
