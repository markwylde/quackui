import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  MAX_QUERY_BATCH_REQUEST_BYTES,
  MAX_QUERY_BATCH_SPECS,
  type ModelDefinition,
  QueryBatchResponseSchema,
  type QueryResult,
  type QuerySpecInput,
  QuerySpecSchema,
} from "@quackui/shared";
import { createWebServer } from "../../web/server.ts";
import { HttpError } from "../src/http.ts";
import {
  cacheRequests,
  cacheWrites,
  queryDuration,
  queryExecutions,
  queryQueueWait,
} from "../src/metrics.ts";
import { QueryService, runQueryWorker, workerStats } from "../src/query/service.ts";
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
const category = D("dim_product", "category");
const year = D("dim_date", "year");
const salesQty = M("sales", "quantity", "sum");
const S = (x: QuerySpecInput) => QuerySpecSchema.parse(x);
const threads = () => readdirSync("/proc/self/task").length;
/** Direct service calls act as an admin. */
const SYSTEM = { id: "00000000-0000-0000-0000-000000000000", role: "admin" as const };

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof HttpError ? e.code : String(e);
  }
}

async function until(condition: () => boolean) {
  for (let i = 0; i < 500 && !condition(); i++) await Bun.sleep(10);
  expect(condition()).toBe(true);
}

describe.skipIf(!hasDb)("query engine API", () => {
  let app: SourcesApp;
  let viewer: string;
  let retailModel: string;
  let shopModel: string;
  let shopSource: { id: string };
  const shopFile = () => join(app.dataDir, "shop.duckdb");

  const run = (id: string, body: unknown, cookie = viewer) =>
    app.req(`/api/models/${id}/query`, { json: body, cookie });

  async function createModel(name: string, sourceId: string) {
    const d = await readJson(
      await app.req("/api/models/draft", { json: { sources: [{ sourceId }] }, cookie: app.admin }),
    );
    const r = await app.req("/api/models", {
      json: { name, sources: d.sources, definition: reviewAll(d.definition) as ModelDefinition },
      cookie: app.admin,
    });
    expect(r.status).toBe(201);
    const id = (await readJson(r)).model.id as string;
    await shareModel(app, id);
    return id;
  }

  beforeAll(async () => {
    app = await startSourcesApp();
    await makeDb(join(app.dataDir, "shop.duckdb"), [
      // kind_id is not declared unique: the join relies on the statistics.
      "CREATE TABLE dim_kind (kind_id INTEGER, kind_name VARCHAR)",
      "CREATE TABLE fact_sale (sale_id INTEGER PRIMARY KEY, kind_id INTEGER, amount DOUBLE)",
      "INSERT INTO dim_kind VALUES (1, 'a'), (2, 'b')",
      "INSERT INTO fact_sale VALUES (1, 1, 10), (2, 2, 20), (3, 2, 5)",
    ]);
    await app.sources.run();
    viewer = await createUser(app, "viewer");
    retailModel = await createModel(
      "Retail",
      (await sourceByPath(app, "samples/retail.duckdb")).id,
    );
    shopSource = await sourceByPath(app, "shop.duckdb");
    shopModel = await createModel("Shop", shopSource.id);
  });
  afterAll(() => app.close());

  test("values returned as strings filter the same field exactly", async () => {
    await makeDb(join(app.dataDir, "big.duckdb"), [
      "CREATE TABLE fact_big (id BIGINT, price DECIMAL(20,4), ratio DOUBLE)",
      `INSERT INTO fact_big VALUES (9007199254740992, 1234567890123456.0001, 1),
        (9007199254740993, 1234567890123456.0002, 'NaN'), (9007199254740994, 5, 'Infinity')`,
    ]);
    await app.sources.run();
    const source = await sourceByPath(app, "big.duckdb");
    const draft = await readJson(
      await app.req("/api/models/draft", {
        json: { sources: [{ sourceId: source.id }] },
        cookie: app.admin,
      }),
    );
    const { alias } = draft.sources[0];
    const table = { alias, schema: "main", table: "fact_big" };
    const definition = {
      tables: [{ id: "t:big", ref: table, role: "fact", label: "Big" }],
      measures: [
        {
          id: "m:n",
          label: "n",
          table,
          column: null,
          aggregation: "count",
          additivity: { kind: "additive" },
        },
      ],
      joins: [],
      dimensions: ["id", "price", "ratio"].map((column) => ({
        id: `d:${column}`,
        label: column,
        table,
        column,
        kind: "number",
      })),
      hierarchies: [],
    };
    const r = await app.req("/api/models", {
      json: { name: "Big", sources: draft.sources, definition },
      cookie: app.admin,
    });
    expect(r.status).toBe(201);
    const id = (await readJson(r)).model.id as string;
    await shareModel(app, id);
    for (const field of ["d:id", "d:price", "d:ratio"]) {
      const all = (await readJson(await run(id, { spec: { dimensions: [field] } })))
        .rows as unknown[][];
      expect(all).toHaveLength(3);
      expect(all.flat().some((v) => typeof v === "string")).toBe(true);
      for (const [value] of all)
        for (const op of ["eq", "in"]) {
          const body = { dimensions: [field], filters: [{ field, op, values: [value] }] };
          expect((await readJson(await run(id, { spec: body }))).rows).toEqual([[value]]);
        }
      const values = all.flat();
      const body = { dimensions: [field], filters: [{ field, op: "in", values }] };
      expect((await readJson(await run(id, { spec: body }))).rows).toEqual(all);
    }
    const bad = await run(id, {
      spec: { dimensions: ["d:id"], filters: [{ field: "d:id", op: "eq", values: ["1e20"] }] },
    });
    expect(bad.status).toBe(400);
    expect((await readJson(bad)).error.code).toBe("invalid_query");
  });

  const service = (over: Partial<SourcesApp["config"]["query"]> = {}) =>
    new QueryService(app.sql, { ...app.config.query, ...over }, app.sources);
  const batchPath = () => `/api/models/${retailModel}/query/batch`;
  const batchBody = (specs = [S({ measures: [salesQty] })]) => ({
    expectedModelVersion: 1,
    specs,
  });
  const batch = (body = batchBody()) => app.req(batchPath(), { json: body, cookie: viewer });

  test("report batch enforces access, model version and spec count", async () => {
    expect((await app.req(batchPath(), { json: batchBody() })).status).toBe(401);
    expect(
      (
        await app.req(batchPath(), {
          json: batchBody(),
          cookie: viewer,
          headers: { origin: "https://unrelated.example" },
        })
      ).status,
    ).toBe(403);
    const mismatch = await batch({ ...batchBody(), expectedModelVersion: 2 });
    expect(mismatch.status).toBe(409);
    expect((await readJson(mismatch)).error).toMatchObject({
      code: "model_version_mismatch",
      details: { currentVersion: 1 },
    });
    expect(
      (
        await batch(
          batchBody(
            Array.from({ length: MAX_QUERY_BATCH_SPECS + 1 }, () => S({ measures: [salesQty] })),
          ),
        )
      ).status,
    ).toBe(400);
    expect((await batch(batchBody([]))).status).toBe(400);
  });

  test("report batch rejects oversized JSON before parsing fixed-length or streamed bodies", async () => {
    const bytes = new Uint8Array(MAX_QUERY_BATCH_REQUEST_BYTES + 1).fill(32);
    for (const body of [
      bytes,
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (let i = 0; i < bytes.length; i += 64 * 1024) {
            controller.enqueue(bytes.subarray(i, i + 64 * 1024));
          }
          controller.close();
        },
      }),
    ]) {
      const res = await app.req(batchPath(), {
        method: "POST",
        body,
        cookie: viewer,
        headers: { "content-type": "application/json" },
      });
      expect(res.status).toBe(413);
      expect((await readJson(res)).error.code).toBe("too_large");
    }
  });

  test("report batch uses fresh ordered results alongside multiple local errors", async () => {
    const qty = S({ measures: [salesQty] });
    await run(retailModel, { spec: qty });
    expect((await readJson(await run(retailModel, { spec: qty }))).cached).toBe(true);
    const res = await batch(
      batchBody([
        S({ measures: ["bad-one"] }),
        qty,
        S({ dimensions: [year] }),
        S({ measures: ["bad-two"] }),
      ]),
    );
    expect(res.status).toBe(200);
    const parsed = QueryBatchResponseSchema.parse(await readJson(res));
    expect(parsed.outcomes).toMatchObject([
      { error: { code: "invalid_query" } },
      { result: { cached: false, modelVersion: 1, columns: [{ id: salesQty }] } },
      { result: { cached: false, modelVersion: 1, columns: [{ id: year }] } },
      { error: { code: "invalid_query" } },
    ]);
    for (const outcome of parsed.outcomes) {
      if ("result" in outcome) expect(parsed.completedAt >= outcome.result.ranAt).toBe(true);
    }
  });

  test("report batch distinguishes per-query and combined result sizes", async () => {
    const spec = S({ measures: [salesQty] });
    const wide = S({ dimensions: [D("dim_product", "product_name")] });
    const local = QueryBatchResponseSchema.parse(
      JSON.parse(
        await service({ maxResultBytes: 50 }).runBatch(
          SYSTEM,
          retailModel,
          batchBody([spec, wide]),
        ),
      ),
    );
    expect(local.outcomes).toMatchObject([
      { result: { rowCount: 1 } },
      { error: { code: "query_too_large" } },
    ]);
    const sample = JSON.parse(await service().runBatch(SYSTEM, retailModel, batchBody([spec])));
    const limit = Buffer.byteLength(JSON.stringify(sample)) + 20;
    const svc = service({ batchMaxResultBytes: limit });
    const error = await svc
      .runBatch(SYSTEM, retailModel, batchBody([spec, spec]))
      .catch((error) => error);
    expect(error).toMatchObject({
      code: "batch_result_too_large",
      details: { limitBytes: limit },
    });
    // Largest first; a result holds its duration, so either query may be a byte larger.
    const largest = error.details.largest as { index: number; bytes: number }[];
    expect(largest.map((l) => l.index).sort()).toEqual([0, 1]);
    expect(largest[0]?.bytes).toBeGreaterThanOrEqual(largest[1]?.bytes as number);
  });

  test("a query that runs out of memory names the limit and fails alone", async () => {
    const svc = service({ memoryMb: 8, threads: 1, concurrency: 1, cacheTtlMs: 0 });
    const light = S({ measures: [salesQty] });
    // One row returned, but every product and customer pair is grouped and sorted for it.
    const heavy = S({
      dimensions: [D("dim_product", "product_name"), D("dim_customer", "last_name")],
      measures: [salesQty],
      limit: 1,
    });
    const error = {
      code: "query_out_of_memory",
      message:
        "The query needs more memory than its limit of 8 MB; add filters or use fewer fields",
    };
    await expect(svc.run(SYSTEM, retailModel, heavy)).rejects.toMatchObject({
      ...error,
      status: 422,
    });
    expect(svc.limiter.running).toBe(0);
    expect((await svc.run(SYSTEM, retailModel, light)).rowCount).toBe(1);
    const { outcomes } = QueryBatchResponseSchema.parse(
      JSON.parse(await svc.runBatch(SYSTEM, retailModel, batchBody([light, heavy, light]))),
    );
    expect(outcomes).toMatchObject([
      { result: { rowCount: 1 } },
      { error },
      { result: { rowCount: 1 } },
    ]);
  }, 60_000);

  test("report batch rejects a source replacement or changed WAL between queries", async () => {
    const file = join(app.dataDir, "samples", "retail.duckdb");
    const backup = `${file}.backup`;
    const wal = `${file}.wal`;
    const spec = S({ measures: [salesQty] });
    for (const change of [
      () => {
        renameSync(file, backup);
        copyFileSync(backup, file);
      },
      () => writeFileSync(wal, "changed WAL"),
    ]) {
      const svc = service();
      const execute = svc.execute.bind(svc);
      const spy = spyOn(svc, "execute").mockImplementation(async (...args) => {
        const result = await execute(...args);
        change();
        return result;
      });
      try {
        expect(await code(svc.runBatch(SYSTEM, retailModel, batchBody([spec, spec])))).toBe(
          "source_changed",
        );
        expect(spy).toHaveBeenCalledTimes(1);
      } finally {
        if (await Bun.file(backup).exists()) renameSync(backup, file);
        rmSync(wal, { force: true });
      }
    }
  });

  test("public batch route allows slow requests, then enforces deadline and disconnect cancellation", async () => {
    const proxy = createWebServer({ apiUrl: app.base, staticDir: app.dataDir, port: 0 });
    const origin = `http://127.0.0.1:${proxy.port}`;
    const send = (signal?: AbortSignal) =>
      fetch(`${origin}${batchPath()}`, {
        method: "POST",
        headers: { origin, cookie: viewer, "content-type": "application/json" },
        body: JSON.stringify(batchBody()),
        signal,
      });
    const previousTimeout = app.config.query.batchTimeoutMs;
    const execute = app.queries.execute.bind(app.queries);
    const spy = spyOn(app.queries, "execute");
    try {
      spy.mockImplementationOnce(async (...args) => {
        await Bun.sleep(10_200);
        return execute(...args);
      });
      expect((await send()).status).toBe(200);

      spy.mockImplementation((loaded, compiled, signal) =>
        execute(
          loaded,
          { ...compiled, sql: "SELECT sum(sin(i)) FROM range(10000000000) t(i)" },
          signal,
        ),
      );
      app.config.query.batchTimeoutMs = 300;
      const timed = await send();
      expect(timed.status).toBe(504);
      expect((await readJson(timed)).error.code).toBe("query_timeout");
      expect(app.queries.limiter.running).toBe(0);
      app.config.query.batchTimeoutMs = previousTimeout;

      const slots = Array.from({ length: app.config.query.concurrency });
      for (const queued of [false, true]) {
        const releases = queued
          ? await Promise.all(slots.map(() => app.queries.limiter.acquire()))
          : [];
        try {
          const ctl = new AbortController();
          const pending = send(ctl.signal).catch(() => null);
          await until(() =>
            queued ? app.queries.limiter.queued === 1 : app.queries.limiter.running === 1,
          );
          ctl.abort();
          expect(await pending).toBeNull();
          await until(() =>
            queued ? app.queries.limiter.queued === 0 : app.queries.limiter.running === 0,
          );
        } finally {
          for (const release of releases) release();
        }
      }
    } finally {
      app.config.query.batchTimeoutMs = previousTimeout;
      spy.mockRestore();
      proxy.stop(true);
    }
  }, 30_000);

  test("a report batch that becomes busy partway preserves Retry-After", async () => {
    const spy = spyOn(app.queries, "execute");
    const execute = QueryService.prototype.execute.bind(app.queries);
    spy.mockImplementationOnce(execute).mockRejectedValueOnce(new HttpError(503, "busy", "Busy"));
    try {
      const spec = S({ measures: [salesQty] });
      const res = await batch(batchBody([spec, spec]));
      expect(res.status).toBe(503);
      expect(res.headers.get("retry-after")).toBe("5");
      expect(await readJson(res)).toEqual({
        error: {
          code: "busy",
          message: "Busy",
          details: { queryIndex: 1 },
        },
      });
    } finally {
      spy.mockRestore();
    }
  });

  test("the report batch deadline also covers pending model metadata", async () => {
    const svc = service({ batchTimeoutMs: 50 });
    const gate = Promise.withResolvers<never>();
    const load = spyOn(svc, "load").mockReturnValue(gate.promise);
    try {
      expect(await code(svc.runBatch(SYSTEM, retailModel, batchBody()))).toBe("query_timeout");
      expect(load).toHaveBeenCalledTimes(1);
      expect(svc.limiter.running).toBe(0);
    } finally {
      gate.reject(new Error("Metadata lookup ended"));
      load.mockRestore();
    }
  });

  test("a viewer runs a query: typed columns, rows, SQL; the repeat is cached", async () => {
    await app.sql`DELETE FROM query_cache`;
    const body = { spec: { dimensions: [year], measures: [salesQty] } };
    const r = await run(retailModel, body);
    expect(r.status).toBe(200);
    const first = (await readJson(r)) as QueryResult;
    expect(first.columns.map((c) => [c.id, c.role, c.kind])).toEqual([
      [year, "dimension", "number"],
      [salesQty, "measure", "number"],
    ]);
    expect(first.columns[0]?.type).toBe("SMALLINT");
    expect(first.rows.length).toBe(3);
    expect(first.rows.every((row) => row.every((v) => typeof v === "number"))).toBe(true);
    expect(first.cached).toBe(false);
    expect(first.truncated).toBe(false);
    expect(first.sql).toContain("WITH p0 AS");
    expect(first.modelVersion).toBe(1);
    const second = (await readJson(await run(retailModel, body))) as QueryResult;
    expect(second.cached).toBe(true);
    expect(second.rows).toEqual(first.rows);
    expect(second.columns).toEqual(first.columns);
    const refreshed = (await readJson(
      await run(retailModel, { ...body, cache: "refresh" }),
    )) as QueryResult;
    expect(refreshed.cached).toBe(false);
  });

  test("metrics: executions, a miss and a write, then a hit; refresh looks nothing up", async () => {
    await app.sql`DELETE FROM query_cache`;
    const body = { spec: { dimensions: [year], measures: [salesQty] } };
    const before = {
      ok: queryExecutions.get({ outcome: "ok" }),
      okTimed: queryDuration.count({ outcome: "ok" }),
      waits: queryQueueWait.count({}),
      hit: cacheRequests.get({ result: "hit" }),
      miss: cacheRequests.get({ result: "miss" }),
      writes: cacheWrites.get({}),
    };
    expect((await run(retailModel, body)).status).toBe(200);
    expect(queryExecutions.get({ outcome: "ok" })).toBe(before.ok + 1);
    expect(queryDuration.count({ outcome: "ok" })).toBe(before.okTimed + 1);
    expect(queryQueueWait.count({})).toBe(before.waits + 1);
    expect(cacheRequests.get({ result: "miss" })).toBe(before.miss + 1);
    expect(cacheWrites.get({})).toBe(before.writes + 1);
    expect((await readJson(await run(retailModel, body))).cached).toBe(true);
    expect(cacheRequests.get({ result: "hit" })).toBe(before.hit + 1);
    expect(queryExecutions.get({ outcome: "ok" })).toBe(before.ok + 1);
    expect((await run(retailModel, { ...body, cache: "refresh" })).status).toBe(200);
    expect(cacheRequests.get({ result: "hit" }) + cacheRequests.get({ result: "miss" })).toBe(
      before.hit + before.miss + 2,
    );
    expect(queryExecutions.get({ outcome: "ok" })).toBe(before.ok + 2);
  });

  test("metrics: a query stopped by the timeout counts as timeout", async () => {
    const loaded = await app.queries.load(SYSTEM, retailModel);
    const { compiled } = app.queries.compile(loaded, S({ measures: [salesQty] }));
    const previous = app.config.query.timeoutMs;
    const before = queryExecutions.get({ outcome: "timeout" });
    app.config.query.timeoutMs = 300;
    try {
      const err = await app.queries
        .execute(loaded, { ...compiled, sql: "SELECT sum(sin(i)) FROM range(10000000000) t(i)" })
        .catch((e) => e);
      expect(err).toBeInstanceOf(HttpError);
      expect((err as HttpError).code).toBe("query_timeout");
    } finally {
      app.config.query.timeoutMs = previous;
    }
    expect(queryExecutions.get({ outcome: "timeout" })).toBe(before + 1);
    expect(queryDuration.count({ outcome: "timeout" })).toBeGreaterThan(0);
  });

  const orderDate = D("dim_date", "full_date");
  const period = (token: string) => ({
    field: orderDate,
    op: "in_period" as const,
    values: [token],
  });

  test("a text filter ignores case when asked, with its own cache entry", async () => {
    await app.sql`DELETE FROM query_cache`;
    const ask = async (filter: object) => {
      const r = await run(retailModel, {
        spec: {
          dimensions: [category],
          filters: [{ field: category, op: "contains", values: ["TOY"], ...filter }],
        },
      });
      expect(r.status).toBe(200);
      return (await readJson(r)) as QueryResult;
    };
    const sensitive = await ask({});
    expect(sensitive.rows).toEqual([]);
    expect(sensitive.cached).toBe(false);
    const any = await ask({ ignoreCase: true });
    expect(any.cached).toBe(false);
    expect(any.rows).toEqual([["Toys"]]);
    expect(any.params).toEqual(["TOY"]);
    // False means the same as leaving it out, so it reads the first entry.
    const off = await ask({ ignoreCase: false });
    expect(off.cached).toBe(true);
    expect(off.rows).toEqual([]);
    expect((await ask({ ignoreCase: true })).cached).toBe(true);

    const bad = await run(retailModel, {
      spec: {
        dimensions: [category],
        filters: [{ field: category, op: "eq", values: ["Toys"], ignoreCase: true }],
      },
    });
    expect(bad.status).toBe(400);
    const err = (await readJson(bad)).error;
    expect(err.code).toBe("invalid_query");
    expect(JSON.stringify(err)).toContain(category);
  });

  test("periods resolve per request; the cache follows the dates, never their description", async () => {
    await app.sql`DELETE FROM query_cache`;
    const svc = service();
    const spec = S({ measures: [salesQty], filters: [period("previous:month")] });
    const day1 = new Date("2024-06-15T12:00:00Z");
    const first = await svc.run(SYSTEM, retailModel, spec, { asOf: day1 });
    expect(first.cached).toBe(false);
    expect(first.resolvedPeriods).toEqual([
      {
        field: orderDate,
        period: "previous:month",
        timeZone: "UTC",
        start: "2024-05-01",
        end: "2024-05-31",
      },
    ]);
    const again = await svc.run(SYSTEM, retailModel, spec, {
      asOf: new Date("2024-06-30T23:59:00Z"),
    });
    expect(again.cached).toBe(true);
    expect(again.resolvedPeriods?.[0]?.end).toBe("2024-05-31");
    // The next month rolls over: a new key, so no stale rows.
    const rolled = await svc.run(SYSTEM, retailModel, spec, {
      asOf: new Date("2024-07-01T00:00:00Z"),
    });
    expect(rolled.cached).toBe(false);
    expect(rolled.resolvedPeriods?.[0]).toMatchObject({ start: "2024-06-01", end: "2024-06-30" });
    // A plain between on those dates shares the rows but not the period description.
    const plain = await svc.run(
      SYSTEM,
      retailModel,
      S({
        measures: [salesQty],
        filters: [{ field: orderDate, op: "between", values: ["2024-06-01", "2024-06-30"] }],
      }),
    );
    expect(plain.cached).toBe(true);
    expect(plain.resolvedPeriods).toBeUndefined();
    expect(plain.rows).toEqual(rolled.rows);
    const [stored] = await app.sql`SELECT result FROM query_cache LIMIT 1`;
    expect(JSON.stringify(stored.result)).not.toContain("resolvedPeriods");
  });

  test("the zone decides today; unknown zones and text fields are refused", async () => {
    const svc = service();
    const at = new Date("2024-06-15T20:00:00Z");
    const sydney = await svc.run(
      SYSTEM,
      retailModel,
      S({ measures: [salesQty], filters: [period("today")], timeZone: "Australia/Sydney" }),
      { asOf: at },
    );
    expect(sydney.resolvedPeriods?.[0]).toMatchObject({
      timeZone: "Australia/Sydney",
      start: "2024-06-16",
    });
    const zone = await run(retailModel, {
      spec: { measures: [salesQty], filters: [period("today")], timeZone: "Mars/Olympus" },
    });
    expect(zone.status).toBe(400);
    const text = await run(retailModel, {
      spec: {
        measures: [salesQty],
        filters: [{ field: category, op: "in_period", values: ["today"] }],
      },
    });
    expect(text.status).toBe(400);
    const err = (await readJson(text)).error;
    expect(err.code).toBe("invalid_query");
    expect(err.details.problems[0].itemId).toBe(category);
  });

  test("preview states the dates it would use now", async () => {
    const r = await app.req(`/api/models/${retailModel}/query/sql`, {
      json: { spec: { measures: [salesQty], filters: [period("today")] } },
      cookie: viewer,
    });
    expect(r.status).toBe(200);
    const body = await readJson(r);
    const today = new Date().toISOString().slice(0, 10);
    expect(body.resolvedPeriods).toEqual([
      { field: orderDate, period: "today", timeZone: "UTC", start: today, end: today },
    ]);
    expect(body.params).toContain(today);
  });

  test("a batch resolves every query from one instant and one zone", async () => {
    const specs = [
      S({ measures: [salesQty], filters: [period("today")] }),
      S({ dimensions: [category], measures: [salesQty], filters: [period("last:7:day")] }),
    ];
    const body = JSON.parse(
      await service().runBatch(
        SYSTEM,
        retailModel,
        batchBody(specs),
        undefined,
        new Date("2024-06-15T23:59:59.900Z"),
      ),
    );
    const ends = body.outcomes.map(
      (o: { result: QueryResult }) => o.result.resolvedPeriods?.[0]?.end,
    );
    expect(ends).toEqual(["2024-06-15", "2024-06-15"]);
    const mixed = await batch(
      batchBody([
        S({ measures: [salesQty], filters: [period("today")], timeZone: "Europe/London" }),
        S({ measures: [salesQty], filters: [period("today")] }),
      ]),
    );
    expect(mixed.status).toBe(400);
  });

  test("access: anonymous 401, foreign origin 403, unknown model 404", async () => {
    const body = { spec: { measures: [salesQty] } };
    expect((await app.req(`/api/models/${retailModel}/query`, { json: body })).status).toBe(401);
    expect(
      (
        await app.req(`/api/models/${retailModel}/query`, {
          json: body,
          cookie: viewer,
          headers: { origin: "http://evil.example" },
        })
      ).status,
    ).toBe(403);
    expect((await run(crypto.randomUUID(), body)).status).toBe(404);
  });

  test("malformed bodies are bad_request; semantic problems are invalid_query", async () => {
    const bad = await run(retailModel, { spec: { measures: "nope" } });
    expect(bad.status).toBe(400);
    expect((await readJson(bad)).error.code).toBe("bad_request");
    const invalid = await run(retailModel, {
      spec: { dimensions: ["d:web.main.sessions.device"], measures: [salesQty, "m:nope"] },
    });
    expect(invalid.status).toBe(400);
    const err = (await readJson(invalid)).error;
    expect(err.code).toBe("invalid_query");
    expect(err.details.problems.map((p: { itemId: string }) => p.itemId)).toContain("m:nope");
  });

  test("folded queries: Other rows, fold metadata, own cache entries and refusals", async () => {
    await app.sql`DELETE FROM query_cache`;
    const product = D("dim_product", "product_name");
    const spec = {
      dimensions: [product],
      measures: [salesQty],
      sort: [{ field: salesQty, dir: "desc" }],
    };
    const all = (await readJson(await run(retailModel, { spec }))) as QueryResult;
    expect(all.folds).toBeUndefined();
    const fold = (count: number) =>
      run(retailModel, { spec: { ...spec, folds: [{ field: product, count }] } });
    const r = await fold(3);
    expect(r.status).toBe(200);
    const three = (await readJson(r)) as QueryResult;
    expect(three.rows.slice(0, 3)).toEqual(all.rows.slice(0, 3));
    expect(three.rows).toHaveLength(4);
    expect(three.rows[3]?.[0]).toBeNull();
    const rest = all.rows.slice(3).reduce((s, row) => s + Number(row[1]), 0);
    expect(Number(three.rows[3]?.[1])).toBe(rest);
    expect(three.folds).toEqual([
      { field: product, rows: [{ row: 3, values: all.rows.length - 3 }] },
    ]);
    expect(three.columns).toHaveLength(2);
    // Folds are part of the cache key.
    expect(((await readJson(await fold(3))) as QueryResult).cached).toBe(true);
    const five = (await readJson(await fold(5))) as QueryResult;
    expect(five.cached).toBe(false);
    expect(five.rows).toHaveLength(6);
    // Nothing to fold: the list is there, with no rows.
    const many = (await readJson(await fold(1000))) as QueryResult;
    expect(many.rows).toEqual(all.rows);
    expect(many.folds).toEqual([{ field: product, rows: [] }]);
    // Preview shows the folded SQL.
    const preview = await app.req(`/api/models/${retailModel}/query/sql`, {
      json: { spec: { ...spec, folds: [{ field: product, count: 3 }] } },
      cookie: viewer,
    });
    expect((await readJson(preview)).sql).toContain("fullrows AS (");

    const refused = async (body: unknown) => {
      const res = await run(retailModel, { spec: body });
      expect(res.status).toBe(400);
      return (await readJson(res)).error;
    };
    const onMeasure = await refused({ ...spec, folds: [{ field: salesQty, count: 3 }] });
    expect(onMeasure.code).toBe("invalid_query");
    expect(onMeasure.details.problems.map((p: { itemId: string }) => p.itemId)).toEqual([salesQty]);
    const onPartition = await refused({
      ...spec,
      partition: category,
      folds: [{ field: category, count: 3 }],
    });
    expect(onPartition.code).toBe("invalid_query");
    expect(onPartition.details.problems[0].itemId).toBe(category);
    expect((await refused({ ...spec, limit: 5, folds: [{ field: product, count: 3 }] })).code).toBe(
      "invalid_query",
    );
    const three3 = [product, category, year].map((field) => ({ field, count: 2 }));
    expect(
      (await refused({ ...spec, dimensions: [product, category, year], folds: three3 })).code,
    ).toBe("bad_request");
    expect((await refused({ ...spec, folds: [{ field: product, count: 0 }] })).code).toBe(
      "bad_request",
    );
  });

  test("a folded query cut by the row cap: truncated, Other indexes only of returned rows", async () => {
    const product = D("dim_product", "product_name");
    const store = D("dim_store", "store_name");
    const spec = S({
      dimensions: [product],
      measures: [salesQty],
      sort: [{ field: salesQty, dir: "desc" }],
      partition: store,
      folds: [{ field: product, count: 2 }],
    });
    const full = await service({ cacheTtlMs: 0 }).run(SYSTEM, retailModel, spec);
    expect(full.truncated).toBe(false);
    const otherRows = full.folds?.[0]?.rows ?? [];
    // Each store: two named products and Other.
    expect(otherRows.length).toBeGreaterThan(2);
    const cap = (otherRows[1]?.row as number) + 2;
    const cut = await service({ maxRows: cap, cacheTtlMs: 0 }).run(SYSTEM, retailModel, spec);
    expect(cut.truncated).toBe(true);
    expect(cut.rows).toHaveLength(cap);
    expect(cut.rows).toEqual(full.rows.slice(0, cap));
    expect(cut.folds?.[0]?.rows).toEqual(otherRows.filter((o) => o.row < cap));
    expect(cut.folds?.[0]?.rows.every((o) => o.row < cut.rows.length)).toBe(true);
  });

  test("preview returns SQL without running or caching", async () => {
    await app.sql`DELETE FROM query_cache`;
    const r = await app.req(`/api/models/${retailModel}/query/sql`, {
      json: {
        spec: {
          dimensions: [category],
          measures: [salesQty, M("returns", "return_quantity", "sum")],
        },
      },
      cookie: viewer,
    });
    expect(r.status).toBe(200);
    const body = await readJson(r);
    expect(body.sql.match(/\bp\d AS \(/g)).toHaveLength(2);
    expect(body.rows).toBeUndefined();
    const [{ n }] = await app.sql`SELECT count(*)::int AS n FROM query_cache`;
    expect(n).toBe(0);
  });

  test("equivalent specs share a cache entry; TTL 0 and oversize results aren't cached", async () => {
    await app.sql`DELETE FROM query_cache`;
    const f1 = { field: category, op: "in", values: ["Toys", "Home"] };
    const f2 = { field: year, op: "gte", values: [2024] };
    await run(retailModel, {
      spec: { dimensions: [category], measures: [salesQty], filters: [f1, f2] },
    });
    const again = await readJson(
      await run(retailModel, {
        spec: {
          dimensions: [category],
          measures: [salesQty],
          filters: [f2, { ...f1, values: ["Home", "Toys", "Home"] }],
        },
      }),
    );
    expect(again.cached).toBe(true);

    await app.sql`DELETE FROM query_cache`;
    const spec = { dimensions: [category], measures: [salesQty] };
    const off = service({ cacheTtlMs: 0 });
    expect((await off.run(SYSTEM, retailModel, S(spec))).cached).toBe(false);
    expect((await off.run(SYSTEM, retailModel, S(spec))).cached).toBe(false);
    await service({ cacheMaxBytes: 10 }).run(SYSTEM, retailModel, S(spec));
    const [{ n }] = await app.sql`SELECT count(*)::int AS n FROM query_cache`;
    expect(n).toBe(0);
  });

  test("a data change invalidates the cache even before a rescan", async () => {
    const spec = { dimensions: [], measures: ["m:shop.main.fact_sale.amount.sum"] };
    const a = (await readJson(await run(shopModel, { spec }))) as QueryResult;
    expect(a.rows).toEqual([[35]]);
    expect(((await readJson(await run(shopModel, { spec }))) as QueryResult).cached).toBe(true);
    await makeDb(shopFile(), ["INSERT INTO fact_sale VALUES (4, 1, 100)"]);
    const b = (await readJson(await run(shopModel, { spec }))) as QueryResult;
    expect(b.cached).toBe(false);
    expect(b.rows).toEqual([[135]]);
    const fresh = QueryBatchResponseSchema.parse(
      JSON.parse(await service().runBatch(SYSTEM, shopModel, batchBody([S(spec), S(spec)]))),
    );
    expect(fresh.outcomes).toMatchObject([
      { result: { rows: [[135]], cached: false } },
      { result: { rows: [[135]], cached: false } },
    ]);
  });

  /** Commits without checkpointing, so the change stays in the WAL after the writer closes. */
  const commitToWal = (file: string, statement: string) =>
    makeDb(file, ["PRAGMA disable_checkpoint_on_shutdown", statement]);

  async function walModel(name: string, target?: string) {
    const path = join(app.dataDir, `${name}.duckdb`);
    const dir = join(app.dataDir, `.${name}`);
    if (target) mkdirSync(dir);
    const file = target ? join(dir, `${target}.duckdb`) : path;
    await makeDb(file, [
      "CREATE TABLE dim_kind (kind_id INTEGER, kind_name VARCHAR)",
      "CREATE TABLE fact_sale (sale_id INTEGER PRIMARY KEY, kind_id INTEGER, amount DOUBLE)",
      "INSERT INTO dim_kind VALUES (1, 'a'), (2, 'b')",
      "INSERT INTO fact_sale VALUES (1, 1, 1)",
    ]);
    if (target) symlinkSync(file, path);
    await app.sources.run();
    const model = await createModel(name, (await sourceByPath(app, `${name}.duckdb`)).id);
    const spec = S({ measures: [`m:${name}.main.fact_sale.amount.sum`] });
    // DuckDB inserts the suffix before a `?` in the path.
    const wal = target?.endsWith("?") ? file.replace("?", ".wal?") : `${file}.wal`;
    return { file, wal, model, spec };
  }

  for (const [source, name, target] of [
    ["a plain source", "wal"],
    ["a symlinked source", "wal_linked", "target"],
    ["a source with ? in its path", "wal_question", "target?"],
  ] as const) {
    test(`a change only in the WAL invalidates the cache of ${source}`, async () => {
      const { file, wal, model, spec } = await walModel(name, target);
      const query = async () => {
        const r = (await readJson(await run(model, { spec }))) as QueryResult;
        return [r.rows, r.cached];
      };
      expect(await query()).toEqual([[[1]], false]);
      expect(await query()).toEqual([[[1]], true]);
      const { size, mtimeMs } = statSync(file);
      // The second commit changes a WAL that already exists.
      for (const [id, total] of [
        [2, 3],
        [3, 6],
      ] as const) {
        await commitToWal(file, `INSERT INTO fact_sale VALUES (${id}, 1, ${id})`);
        expect(statSync(file)).toMatchObject({ size, mtimeMs });
        expect(existsSync(wal)).toBe(true);
        expect(await query()).toEqual([[[total]], false]);
        expect(await query()).toEqual([[[total]], true]);
      }
      // Without its WAL alone, the file is back at its first state, which is still cached.
      renameSync(wal, `${wal}.kept`);
      expect(await query()).toEqual([[[1]], true]);
      renameSync(`${wal}.kept`, wal);
      await makeDb(file, ["CHECKPOINT"]);
      expect(existsSync(wal)).toBe(false);
      expect(await query()).toEqual([[[6]], false]);
    });
  }

  test("a result whose WAL changed while it ran is returned but not cached", async () => {
    const { file, wal, model, spec } = await walModel("wal_race");
    const changes: [total: number, stored: number, change: () => Promise<void>][] = [
      [1, 1, async () => {}],
      [1, 0, () => commitToWal(file, "INSERT INTO fact_sale VALUES (2, 1, 2)")],
      [3, 0, () => commitToWal(file, "INSERT INTO fact_sale VALUES (3, 1, 3)")],
      [6, 0, async () => rmSync(wal)],
    ];
    for (const [total, stored, change] of changes) {
      await app.sql`DELETE FROM query_cache`;
      const svc = service();
      const execute = svc.execute.bind(svc);
      spyOn(svc, "execute").mockImplementation(async (...args) => {
        const result = await execute(...args);
        await change();
        return result;
      });
      expect((await svc.run(SYSTEM, model, spec)).rows).toEqual([[total]]);
      const [{ n }] = await app.sql`SELECT count(*)::int AS n FROM query_cache`;
      expect(n).toBe(stored);
    }
  });

  test("an unreadable WAL never matches a result cached without one", async () => {
    const { wal, model, spec } = await walModel("wal_unreadable");
    expect((await service().run(SYSTEM, model, spec)).cached).toBe(false);
    expect((await service().run(SYSTEM, model, spec)).cached).toBe(true);
    symlinkSync(wal, wal); // stat fails with ELOOP
    try {
      expect(await code(service().run(SYSTEM, model, spec))).toBe("source_not_ready");
    } finally {
      rmSync(wal);
    }
  });

  test("a result whose file changed while it ran is returned but not cached", async () => {
    await app.sql`DELETE FROM query_cache`;
    class Racy extends QueryService {
      calls = 0;
      protected override async fileState(loaded: Parameters<QueryService["fileState"]>[0]) {
        const state = await super.fileState(loaded);
        return this.calls++ === 0 ? state : state.map((s) => s.with(4, 1));
      }
    }
    const racy = new Racy(app.sql, app.config.query, app.sources);
    const r = await racy.run(SYSTEM, retailModel, S({ dimensions: [], measures: [salesQty] }));
    expect(r.rows.length).toBe(1);
    const [{ n }] = await app.sql`SELECT count(*)::int AS n FROM query_cache`;
    expect(n).toBe(0);
  });

  test("purge removes expired entries and trims to the total size", async () => {
    await app.sql`DELETE FROM query_cache`;
    const put = (key: string, bytes: number, expires: string, created: string) => app.sql`
      INSERT INTO query_cache (key, model_id, model_version, result, bytes, created_at, expires_at)
      VALUES (${key}, ${retailModel}, 1, '{}'::jsonb, ${bytes}, now() + ${created}::interval, now() + ${expires}::interval)`;
    await put("old", 10, "-1 minute", "-2 hours");
    await put("a", 600, "1 hour", "-3 minutes");
    await put("b", 600, "1 hour", "-2 minutes");
    await put("c", 600, "1 hour", "-1 minutes");
    const out = await service({ cacheTotalBytes: 1300 }).purge();
    expect(out).toEqual({ expired: 1, trimmed: 1 });
    const keys = (await app.sql`SELECT key FROM query_cache ORDER BY key`).map(
      (r: { key: string }) => r.key,
    );
    expect(keys).toEqual(["b", "c"]);
  });

  test("queries are answered during a refresh and refused after a structure change", async () => {
    const spec = { spec: { measures: ["m:shop.main.fact_sale.amount.sum"] } };
    const total = async () => {
      const r = await run(shopModel, spec);
      const body = await readJson(r);
      return r.status === 200 ? body.rows : [r.status, body.error.code];
    };
    const introspectOne = app.sources.introspectOne.bind(app.sources);
    const during: unknown[] = [];
    const refresh = spyOn(app.sources, "introspectOne").mockImplementation(async (id) => {
      if (id === shopSource.id) during.push(await total());
      return introspectOne(id);
    });
    try {
      const [[before]] = await total();
      expect((await readJson(await run(shopModel, spec))).cached).toBe(true);
      await makeDb(shopFile(), ["INSERT INTO fact_sale VALUES (90, 1, 1000)"]);
      await app.sources.run();
      expect(during.splice(0)).toEqual([[[before + 1000]]]);
      expect(await total()).toEqual([[before + 1000]]);

      await makeDb(shopFile(), ["CREATE TABLE extra (id INTEGER)"]);
      await app.sources.run();
      expect(during.splice(0)).toEqual([[409, "source_not_ready"]]);
      expect(await total()).toEqual([409, "model_needs_review"]);

      await makeDb(shopFile(), ["DROP TABLE extra", "DELETE FROM fact_sale WHERE sale_id = 90"]);
      await app.sources.run();
      expect(await total()).toEqual([[before]]);
    } finally {
      refresh.mockRestore();
    }
  }, 30_000);

  test("source_not_ready comes before model_needs_review; a broken key needs review", async () => {
    const spec = { spec: { measures: ["m:shop.main.fact_sale.amount.sum"] } };
    await app.sql`UPDATE sources SET status = 'error', fingerprint = 'x' WHERE id = ${shopSource.id}`;
    let r = await run(shopModel, spec);
    expect([r.status, (await readJson(r)).error.code]).toEqual([409, "source_not_ready"]);
    await app.sql`UPDATE sources SET status = 'pending' WHERE id = ${shopSource.id}`;
    await app.sources.run();
    r = await run(shopModel, spec);
    expect(r.status).toBe(200);

    // A duplicate key: the data-only change keeps the fingerprint, but the join is unsafe now.
    await makeDb(shopFile(), ["INSERT INTO dim_kind VALUES (2, 'b again')"]);
    await app.sources.run();
    r = await run(shopModel, {
      spec: {
        dimensions: ["d:shop.main.dim_kind.kind_name"],
        measures: ["m:shop.main.fact_sale.amount.sum"],
      },
    });
    const err = (await readJson(r)).error;
    expect([r.status, err.code]).toEqual([409, "model_needs_review"]);
    expect(err.details.problems.map((p: { code: string }) => p.code)).toContain(
      "join_target_not_unique",
    );

    await app.sql`UPDATE sources SET fingerprint = 'changed' WHERE id = ${shopSource.id}`;
    r = await run(shopModel, spec);
    expect((await readJson(r)).error.details.changes).toEqual([
      { alias: "shop", sourceId: shopSource.id, reason: "schema_changed" },
    ]);
  });

  test("timeouts answer 504 and free the slot; later queries still run", async () => {
    const quick = service({ timeoutMs: 30 });
    expect(
      await code(
        quick.run(SYSTEM, retailModel, S({ dimensions: [category], measures: [salesQty] })),
      ),
    ).toBe("query_timeout");
    expect(quick.limiter.running).toBe(0);
    const ok = await service({ cacheTtlMs: 0 }).run(
      SYSTEM,
      retailModel,
      S({
        measures: [salesQty],
        dimensions: [],
      }),
    );
    expect(ok.rows.length).toBe(1);
  });

  test("a full queue answers busy at once; an aborted caller frees its place", async () => {
    const until = async (cond: () => boolean) => {
      for (let i = 0; i < 500 && !cond(); i++) await Bun.sleep(10);
      expect(cond()).toBe(true);
    };
    const spec = S({ dimensions: [category], measures: [salesQty] });

    const one = service({ concurrency: 1, queue: 0, cacheTtlMs: 0 });
    const release = await one.limiter.acquire();
    expect(await code(one.run(SYSTEM, retailModel, spec))).toBe("busy");
    release();

    const queued = service({ concurrency: 1, queue: 1, cacheTtlMs: 0 });
    const hold = await queued.limiter.acquire();
    const ctl = new AbortController();
    const waiting = queued.run(SYSTEM, retailModel, spec, { signal: ctl.signal });
    await until(() => queued.limiter.queued === 1);
    ctl.abort();
    expect(await code(waiting)).toBe("cancelled");
    expect(queued.limiter.queued).toBe(0);
    hold();
    expect(queued.limiter.running).toBe(0);

    // Aborting a running query stops it and frees the slot.
    const slowSpec = S({
      dimensions: [D("dim_product", "product_name"), D("dim_customer", "last_name")],
      measures: [salesQty],
    });
    const ctl2 = new AbortController();
    const live = queued.run(SYSTEM, retailModel, slowSpec, { signal: ctl2.signal });
    await until(() => queued.limiter.running === 1);
    ctl2.abort();
    expect(["cancelled", "ok"]).toContain(await code(live));
    expect(queued.limiter.running).toBe(0);
  });

  test("a queued query gives up at its deadline; an already-aborted signal never runs", async () => {
    const svc = service({ concurrency: 1, queue: 1, timeoutMs: 150, cacheTtlMs: 0 });
    const hold = await svc.limiter.acquire();
    const started = performance.now();
    expect(await code(svc.run(SYSTEM, retailModel, S({ measures: [salesQty] })))).toBe(
      "query_timeout",
    );
    expect(performance.now() - started).toBeLessThan(1000);
    expect(svc.limiter.queued).toBe(0);
    hold();

    const ctl = new AbortController();
    ctl.abort();
    const r = await runQueryWorker(
      {
        attachments: [],
        sql: "SELECT 1",
        params: [],
        readRows: 2,
        maxBytes: 1000,
        memoryMb: 256,
        threads: 1,
      },
      { timeoutMs: 10_000, signal: ctl.signal },
    );
    expect(r.ok ? "ok" : r.code).toBe("aborted");
  });

  test("the HTTP busy answer carries Retry-After", async () => {
    const limiter = app.queries.limiter;
    const releases: (() => void)[] = [];
    for (let i = 0; i < app.config.query.concurrency; i++) releases.push(await limiter.acquire());
    const body = { spec: { dimensions: [], measures: [salesQty] }, cache: "refresh" };
    const waiters = Array.from({ length: app.config.query.queue }, () => run(retailModel, body));
    while (limiter.queued < app.config.query.queue) await Bun.sleep(10);
    const r = await run(retailModel, body);
    expect(r.status).toBe(503);
    expect(r.headers.get("retry-after")).toBe("5");
    for (const release of releases) release();
    expect((await Promise.all(waiters)).map((w) => w.status).every((st) => st === 200)).toBe(true);
  }, 60_000);

  test("source files are never modified by queries", async () => {
    const file = join(app.dataDir, "samples", "retail.duckdb");
    const before = {
      hash: createHash("sha256").update(readFileSync(file)).digest("hex"),
      mtime: statSync(file).mtimeMs,
    };
    await service({ cacheTtlMs: 0 }).run(
      SYSTEM,
      retailModel,
      S({
        dimensions: [category],
        measures: [salesQty],
      }),
    );
    expect(createHash("sha256").update(readFileSync(file)).digest("hex")).toBe(before.hash);
    expect(statSync(file).mtimeMs).toBe(before.mtime);
  });
});

describe("query worker", () => {
  const job = (sql: string) => ({
    attachments: [],
    sql,
    params: [],
    readRows: 100,
    maxBytes: 1_000_000,
    memoryMb: 256,
    threads: 2,
  });

  test("converts every value type", async () => {
    const r = await runQueryWorker(
      job(`SELECT true, 1::TINYINT, 9007199254740993::BIGINT, 42::UBIGINT, 1.5::DOUBLE, 'nan'::DOUBLE,
                  12.34::DECIMAL(10,2), 123456789012345678.12::DECIMAL(38,2), DATE '2024-01-02',
                  TIMESTAMP '2024-01-02 03:04:05.123456', TIMESTAMPTZ '2024-01-02 03:04:05+00', 'x', NULL::INTEGER`),
      { timeoutMs: 30_000 },
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.rows).toEqual([
      [
        true,
        1,
        "9007199254740993",
        42,
        1.5,
        "NaN",
        12.34,
        "123456789012345678.12",
        "2024-01-02",
        "2024-01-02T03:04:05.123456",
        "2024-01-02T03:04:05Z",
        "x",
        null,
      ],
    ]);
    expect(r.types.slice(0, 3)).toEqual(["BOOLEAN", "TINYINT", "BIGINT"]);
  });

  test("the byte budget counts UTF-8 and JSON escaping", async () => {
    const r = await runQueryWorker(
      { ...job("SELECT repeat(chr(10), 60)"), maxBytes: 100 },
      { timeoutMs: 30_000 },
    );
    expect(r.ok ? "ok" : r.code).toBe("too_large");
    const accented = await runQueryWorker(
      { ...job("SELECT repeat('é', 60)"), maxBytes: 100 },
      { timeoutMs: 30_000 },
    );
    expect(accented.ok ? "ok" : accented.code).toBe("too_large");
  });

  test("results over the byte budget are refused", async () => {
    const r = await runQueryWorker(
      { ...job("SELECT repeat('x', 1000) FROM range(100)"), maxBytes: 10_000 },
      { timeoutMs: 30_000 },
    );
    expect(r.ok ? "ok" : r.code).toBe("too_large");
  });

  test("running out of memory is not a result that is too large", async () => {
    for (const sql of [
      "SELECT count(DISTINCT i) FROM range(50000000) t(i)",
      "SELECT hash(i) AS h FROM range(50000000) t(i) ORDER BY h LIMIT 30000000",
      "SELECT length(string_agg(i::VARCHAR, ',')) FROM range(50000000) t(i)",
    ]) {
      const r = await runQueryWorker({ ...job(sql), memoryMb: 64 }, { timeoutMs: 60_000 });
      expect([sql, r.ok ? "ok" : r.code]).toEqual([sql, "out_of_memory"]);
    }
  }, 200_000);

  test("another error that quotes the words is not out of memory", async () => {
    for (const sql of [
      "SELECT 'out of memory'::INTEGER",
      "SELECT 'Out of Memory Error: x'::INTEGER",
      "SELECT error('memory limit')",
    ]) {
      const r = await runQueryWorker(job(sql), { timeoutMs: 30_000 });
      expect([sql, r.ok ? "ok" : r.code]).toEqual([sql, "failed"]);
    }
  }, 120_000);

  test("repeated timeouts stop the query and leave no threads behind", async () => {
    const slow = job("SELECT count(*) FROM range(100000000000) a");
    await runQueryWorker(job("SELECT 1"), { timeoutMs: 30_000 });
    const baseline = threads();
    const forced = workerStats.forcedTerminations;
    for (let i = 0; i < 20; i++) {
      const r = await runQueryWorker(slow, { timeoutMs: 100 });
      expect(r.ok ? "ok" : r.code).toBe("timeout");
    }
    // Every worker stopped on interrupt (none needed a forced terminate, which leaks), and the
    // thread count did not grow the way leaked DuckDB instances make it grow (~50 per worker).
    expect(workerStats.forcedTerminations).toBe(forced);
    // Threads from earlier tests may still be winding down; a leak would add ~1000 here.
    await Bun.sleep(1000);
    expect(threads()).toBeLessThan(baseline + 250);
  }, 120_000);
});
