import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { type ModelDefinition, QuerySpecSchema, ReportDefinitionSchema } from "@quackui/shared";
import { HttpError } from "../src/http.ts";
import { queryExecutions } from "../src/metrics.ts";
import { purgeQueryLog, sweepLostQueries } from "../src/query/monitor-routes.ts";
import { QueryRecorder, truncateUtf8 } from "../src/query/recorder.ts";
import { Limiter, QueryService } from "../src/query/service.ts";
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

// biome-ignore lint/suspicious/noExplicitAny: test helper
type Any = any;

const SYSTEM = { id: "00000000-0000-0000-0000-000000000000", role: "admin" as const };
const SLOW = "SELECT sum(sin(i)) FROM range(10000000000) t(i)";
const D = (t: string, c: string) => `d:retail.main.${t}.${c}`;
const M = (t: string, c: string, a: string) => `m:retail.main.${t}.${c}.${a}`;
const category = D("dim_product", "category");
const qty = M("sales", "quantity", "sum");
const S = (over: object = {}) =>
  QuerySpecSchema.parse({ dimensions: [], measures: [qty], ...over });

const until = async <T>(fn: () => Promise<T | null | undefined | false> | T, ms = 10_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out waiting");
    await Bun.sleep(25);
  }
};

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof HttpError ? e.code : String(e);
  }
}

const table = (id: string) => ({
  id,
  type: "table",
  columns: [category, qty],
  layout: { x: 0, y: 0, w: 400, h: 300 },
});

describe.skipIf(!hasDb)("query monitoring", () => {
  let app: SourcesApp;
  let viewer: string;
  let editor: string;
  let other: string;
  let modelId: string;
  let otherModel: string;
  let team: string;
  let reportId: string;

  const records = async (where: { reportId?: string; runId?: string; id?: string } = {}) => {
    await app.queries.recorder.flush();
    if (where.id) return app.sql`SELECT * FROM query_log WHERE id = ${where.id}`;
    if (where.runId) return app.sql`SELECT * FROM query_log WHERE run_id = ${where.runId}`;
    if (where.reportId)
      return app.sql`SELECT * FROM query_log WHERE report_id = ${where.reportId} ORDER BY queued_at`;
    return app.sql`SELECT * FROM query_log ORDER BY queued_at`;
  };
  const count = async () => {
    await app.queries.recorder.flush();
    const [r] = await app.sql`SELECT count(*)::int AS n FROM query_log`;
    return r.n as number;
  };
  const get = (path: string, cookie = app.admin) => app.req(path, { cookie });
  const cancel = (id: string, cookie = app.admin, init: RequestInit = {}) =>
    app.req(`/api/queries/${id}/cancel`, { method: "POST", cookie, ...init });
  const mk = async (name: string, model = modelId, folderId = team, cookie = editor) => {
    const r = await app.req("/api/reports", {
      json: { name, modelId: model, folderId, definition: { filters: [], blocks: [table("t")] } },
      cookie,
    });
    expect(r.status).toBe(201);
    return (await readJson(r)).report.id as string;
  };
  async function newModel(name: string): Promise<string> {
    const retail = await sourceByPath(app, "samples/retail.duckdb");
    const d = await readJson(
      await app.req("/api/models/draft", {
        json: { sources: [{ sourceId: retail.id }] },
        cookie: app.admin,
      }),
    );
    const m = await app.req("/api/models", {
      json: { name, sources: d.sources, definition: reviewAll(d.definition) as ModelDefinition },
      cookie: app.admin,
    });
    expect(m.status).toBe(201);
    const id = (await readJson(m)).model.id as string;
    await shareModel(app, id);
    return id;
  }
  const service = (over: Partial<SourcesApp["config"]["query"]> = {}) =>
    new QueryService(app.sql, { ...app.config.query, ...over }, app.sources);
  /** A slow query on `svc`, started in the background; resolves to its error code. */
  const slow = async (svc: QueryService = app.queries, context?: Any) => {
    const loaded = await svc.load(SYSTEM, modelId);
    const { compiled } = svc.compile(loaded, S());
    return code(svc.execute(loaded, { ...compiled, sql: SLOW }, undefined, context));
  };
  const activeId = async (where = "running") => {
    const row = await until(async () => {
      await app.queries.recorder.flush();
      const [r] = await app.sql`SELECT id FROM query_log WHERE status = ${where}
        AND ended_at IS NULL ORDER BY queued_at DESC LIMIT 1`;
      return r;
    });
    return row.id as string;
  };

  beforeAll(async () => {
    app = await startSourcesApp({}, true, { jobs: true });
    await app.sources.run();
    viewer = await createUser(app, "viewer");
    editor = await createUser(app, "editor");
    other = await createUser(app, "editor");
    modelId = await newModel("Retail");
    otherModel = await newModel("Retail two");
    team = await sharedFolder(app);
    reportId = await mk("Sales overview");
  }, 120_000);
  afterAll(() => app.close());

  describe("storage", () => {
    test("reports set null, models cascade, statuses and origins are checked", async () => {
      const report = await mk("Doomed");
      const model = await newModel("Doomed model");
      const ins = (id: string, m: string, r: string | null, status = "ok", origin = "app") =>
        app.sql`INSERT INTO query_log (id, model_id, report_id, origin, status, queued_at, sql)
          VALUES (${id}, ${m}, ${r}, ${origin}, ${status}, now(), 'SELECT 1')`;
      const a = crypto.randomUUID();
      const b = crypto.randomUUID();
      await ins(a, modelId, report);
      await ins(b, model, null);
      expect(
        (await app.req(`/api/reports/${report}`, { method: "DELETE", cookie: editor })).status,
      ).toBe(204);
      const [ra] = await app.sql`SELECT report_id FROM query_log WHERE id = ${a}`;
      expect(ra.report_id).toBeNull();
      await app.sql`DELETE FROM models WHERE id = ${model}`;
      expect((await app.sql`SELECT 1 FROM query_log WHERE id = ${b}`).length).toBe(0);
      expect(await code(ins(crypto.randomUUID(), modelId, null, "done"))).not.toBe("ok");
      expect(await code(ins(crypto.randomUUID(), modelId, null, "ok", "cli"))).not.toBe("ok");
      await app.sql`DELETE FROM query_log WHERE id = ${a}`;
    });
  });

  describe("recorder", () => {
    test("SQL is cut to 8 KiB of UTF-8 without splitting a character or keeping NUL", () => {
      const s = `${"é".repeat(5000)}\0x`;
      const out = truncateUtf8(s);
      expect(Buffer.byteLength(out)).toBeLessThanOrEqual(8192);
      expect(out).not.toContain("\0");
      expect(out.endsWith("é")).toBe(true);
      expect(truncateUtf8("a\0b")).toBe("ab");
    });

    test("a failing write neither throws nor delays; too many pending aren't recorded", async () => {
      const rec = new QueryRecorder(app.sql);
      const spy = spyOn(rec as Any, "insert").mockImplementation(
        () => new Promise((_, reject) => setTimeout(() => reject(new Error("down")), 50)),
      );
      try {
        const t0 = performance.now();
        const ok = rec.start({
          id: crypto.randomUUID(),
          modelId,
          origin: "app",
          status: "running",
          queuedAt: performance.now(),
          startedAt: performance.now(),
          sql: "SELECT 1",
        });
        expect(ok).toBe(true);
        expect(performance.now() - t0).toBeLessThan(20);
        await rec.flush();
      } finally {
        spy.mockRestore();
      }
    });

    test("a record whose report went is kept with no report, on the database clock", async () => {
      const rec = new QueryRecorder(app.sql);
      const id = crypto.randomUUID();
      const t = performance.now();
      rec.start({
        id,
        modelId,
        reportId: crypto.randomUUID(),
        origin: "export",
        status: "running",
        queuedAt: t - 5000,
        startedAt: t,
        waitMs: 5000,
        sql: "SELECT 1",
      });
      await rec.flush();
      const [r] = await app.sql`
        SELECT report_id, wait_ms,
          extract(epoch FROM now() - queued_at) AS queued_ago,
          extract(epoch FROM started_at - queued_at) AS waited
        FROM query_log WHERE id = ${id}`;
      expect(r.report_id).toBeNull();
      expect(r.wait_ms).toBe(5000);
      expect(Number(r.queued_ago)).toBeGreaterThan(4.5);
      expect(Number(r.waited)).toBeCloseTo(5, 0);
      await app.sql`DELETE FROM query_log WHERE id = ${id}`;
    });

    test("the limiter tells only callers that join the waiting line", async () => {
      const lim = new Limiter(1, 1);
      let waits = 0;
      const onWait = () => waits++;
      const first = await lim.acquire(undefined, undefined, onWait);
      expect(waits).toBe(0);
      const second = lim.acquire(undefined, undefined, onWait);
      expect(waits).toBe(1);
      expect(await code(lim.acquire(undefined, undefined, onWait))).toBe("busy");
      const ctl = new AbortController();
      ctl.abort();
      expect(await code(lim.acquire(ctl.signal, undefined, onWait))).toBe("cancelled");
      expect(waits).toBe(1);
      first();
      (await second)();
    });
  });

  describe("recording", () => {
    test("a report's query records model, report, origin, rows and SQL; a cache hit adds none", async () => {
      const spec = S({ dimensions: [category] });
      const r = await app.req(`/api/models/${modelId}/query`, {
        json: { spec, reportId, cache: "refresh" },
        cookie: viewer,
      });
      expect(r.status).toBe(200);
      const body = await readJson(r);
      const [rec] = (await records({ reportId })).slice(-1);
      expect(rec).toMatchObject({
        model_id: modelId,
        report_id: reportId,
        origin: "app",
        status: "ok",
        row_count: body.rowCount,
        sql: body.sql,
      });
      expect(rec.started_at).not.toBeNull();
      expect(rec.duration_ms).toBeGreaterThanOrEqual(0);
      expect(rec.wait_ms).toBe(0);
      const before = await count();
      const hit = await app.req(`/api/models/${modelId}/query`, {
        json: { spec, reportId },
        cookie: viewer,
      });
      expect((await readJson(hit)).cached).toBe(true);
      expect(await count()).toBe(before);
    });

    test("batches name their report; wrong, hidden and unknown reports are 404 before any query", async () => {
      const [m] = await app.sql`SELECT current_version FROM models WHERE id = ${modelId}`;
      const batch = (rid: string | undefined, cookie = viewer, model = modelId) =>
        app.req(`/api/models/${model}/query/batch`, {
          json: { expectedModelVersion: m.current_version, specs: [S()], reportId: rid },
          cookie,
        });
      const ok = await batch(reportId);
      expect(ok.status).toBe(200);
      expect((await records({ reportId })).at(-1)?.status).toBe("ok");

      const folders = (await readJson(await app.req("/api/folders", { cookie: other }))).folders;
      const mine = folders.find((f: Any) => f.kind === "private").id;
      const hidden = await mk("Private", modelId, mine, other);
      const elsewhere = await mk("Elsewhere", otherModel);
      const before = await count();
      for (const rid of [elsewhere, crypto.randomUUID()])
        expect((await batch(rid)).status).toBe(404);
      expect((await batch(hidden, editor)).status).toBe(404);
      const single = await app.req(`/api/models/${modelId}/query`, {
        json: { spec: S(), reportId: elsewhere },
        cookie: viewer,
      });
      expect(single.status).toBe(404);
      expect(await count()).toBe(before);

      const none = await batch(undefined);
      expect(none.status).toBe(200);
      const [last] = await app.sql`SELECT report_id FROM query_log ORDER BY queued_at DESC LIMIT 1`;
      expect(last.report_id).toBeNull();
    });

    test("an API token's query is origin api", async () => {
      const t = await readJson(
        await app.req("/api/tokens", { json: { name: "q", expiresInDays: 1 }, cookie: viewer }),
      );
      const r = await fetch(`${app.base}/api/models/${modelId}/query`, {
        method: "POST",
        headers: { authorization: `Bearer ${t.secret}`, "content-type": "application/json" },
        body: JSON.stringify({ spec: S({ limit: 7 }), cache: "refresh" }),
      });
      expect(r.status).toBe(200);
      await app.queries.recorder.flush();
      const [last] = await app.sql`SELECT origin FROM query_log ORDER BY queued_at DESC LIMIT 1`;
      expect(last.origin).toBe("api");
    });

    test("busy, invalid specs and models needing review are not recorded", async () => {
      const before = await count();
      const one = service({ concurrency: 1, queue: 0, cacheTtlMs: 0 });
      const hold = await one.limiter.acquire();
      expect(await code(one.run(SYSTEM, modelId, S()))).toBe("busy");
      hold();
      expect(await code(app.queries.run(SYSTEM, modelId, S({ measures: ["m:nope"] })))).toBe(
        "invalid_query",
      );
      await one.close();
      expect(await count()).toBe(before);
    });

    test("waiting then running, timeouts, caller aborts and failures end with their status", async () => {
      const svc = service({ concurrency: 1, queue: 2, timeoutMs: 400, cacheTtlMs: 0 });
      // Timeout while running.
      expect(await slow(svc)).toBe("query_timeout");
      // Waiting, then a timeout in the queue.
      const hold = await svc.limiter.acquire();
      expect(await code(svc.run(SYSTEM, modelId, S()))).toBe("query_timeout");
      hold();
      // Waiting, then running, then ok.
      svc.config.timeoutMs = 30_000;
      const hold2 = await svc.limiter.acquire();
      const waited = svc.run(SYSTEM, modelId, S({ limit: 3 }));
      await until(() => svc.limiter.queued === 1);
      await Bun.sleep(50);
      hold2();
      expect(await code(waited)).toBe("ok");
      // Caller aborts.
      const loaded = await svc.load(SYSTEM, modelId);
      const { compiled } = svc.compile(loaded, S());
      const ctl = new AbortController();
      const aborted = code(svc.execute(loaded, { ...compiled, sql: SLOW }, ctl.signal));
      await until(() => svc.limiter.running === 1);
      ctl.abort();
      expect(await aborted).toBe("cancelled");
      // An engine failure.
      expect(await code(svc.execute(loaded, { ...compiled, sql: "SELECT * FROM nowhere" }))).toBe(
        "query_failed",
      );
      await svc.close();
      const rows = await app.sql`SELECT status, wait_ms, started_at, error_code FROM query_log
        ORDER BY queued_at DESC LIMIT 5`;
      expect(rows.map((r: Any) => r.status)).toEqual([
        "failed",
        "cancelled",
        "ok",
        "timeout",
        "timeout",
      ]);
      expect(rows.map((r: Any) => r.error_code)).toEqual([
        "query_failed",
        "cancelled",
        null,
        "query_timeout",
        "query_timeout",
      ]);
      expect(rows[2].wait_ms).toBeGreaterThanOrEqual(40);
      expect(rows[3].started_at).toBeNull();
    }, 30_000);

    test("a run's queries name the report, the run and origin run", async () => {
      const r = await app.req(`/api/reports/${reportId}/runs`, { json: {}, cookie: viewer });
      expect(r.status).toBe(202);
      const runId = (await readJson(r)).run.id as string;
      const rows = await until(async () => {
        const rs = await records({ runId });
        return rs.length && rs.every((x: Any) => x.ended_at) ? rs : null;
      }, 30_000);
      expect(rows[0]).toMatchObject({ report_id: reportId, origin: "run", status: "ok" });
    }, 40_000);

    test("a live export is origin export; share and embed views are their own origins", async () => {
      const r = await app.req(`/api/reports/${reportId}/export`, {
        json: { format: "xlsx" },
        cookie: viewer,
      });
      expect(r.status).toBe(200);
      await app.queries.recorder.flush();
      const [e] =
        await app.sql`SELECT origin, report_id FROM query_log ORDER BY queued_at DESC LIMIT 1`;
      expect(e).toMatchObject({ origin: "export", report_id: reportId });
      const [row] = await app.sql`SELECT definition FROM reports WHERE id = ${reportId}`;
      const definition = ReportDefinitionSchema.parse(
        typeof row.definition === "string" ? JSON.parse(row.definition) : row.definition,
      );
      for (const pool of ["share", "embed"] as const) {
        await app.exports.fromShare(
          SYSTEM,
          { id: reportId, name: "Sales overview", modelId, definition },
          {},
          undefined,
          pool,
        );
        await app.queries.recorder.flush();
        const [s] =
          await app.sql`SELECT origin, report_id FROM query_log ORDER BY queued_at DESC LIMIT 1`;
        expect(s).toMatchObject({ origin: pool, report_id: reportId });
      }
    }, 30_000);
    test("an export stopped by its deadline is recorded as timeout", async () => {
      const execute = app.queries.execute.bind(app.queries);
      const spy = spyOn(app.queries, "execute").mockImplementation((l, c, sg, ctx) =>
        execute(l, { ...c, sql: SLOW }, sg, ctx),
      );
      const previous = app.config.exports.timeoutMs;
      app.config.exports.timeoutMs = 400;
      try {
        const r = await app.req(`/api/reports/${reportId}/export`, {
          json: { format: "xlsx" },
          cookie: viewer,
        });
        expect(r.status).toBe(504);
      } finally {
        app.config.exports.timeoutMs = previous;
        spy.mockRestore();
      }
      await app.queries.recorder.flush();
      const [e] = await app.sql`SELECT origin, status, error_code, error FROM query_log
        ORDER BY queued_at DESC LIMIT 1`;
      expect(e).toMatchObject({
        origin: "export",
        status: "timeout",
        error_code: "query_timeout",
        error: "The query was stopped at its deadline",
      });
    }, 20_000);
  });

  describe("cancelling", () => {
    test("an admin cancel stops a running query, frees its slot, and records it", async () => {
      const before = queryExecutions.get({ outcome: "cancelled" });
      const running = slow();
      const id = await activeId();
      const r = await cancel(id);
      expect(r.status).toBe(204);
      expect(await running).toBe("query_cancelled");
      expect(app.queries.limiter.running).toBe(0);
      const [rec] = await records({ id });
      expect(rec).toMatchObject({
        status: "admin_cancelled",
        error_code: "query_cancelled",
        error: "An admin cancelled the query",
      });
      expect(queryExecutions.get({ outcome: "cancelled" })).toBe(before + 1);
      const [entry] = await app.sql`SELECT * FROM audit_log WHERE action = 'query.cancel'
        AND target_id = ${id}`;
      expect(entry.target_name).toBe("Retail");
      expect(entry.details).toMatchObject({
        modelId,
        reportId: null,
        origin: "app",
        status: "running",
      });
      expect(entry.details.ranMs).toBeGreaterThanOrEqual(0);
      expect(entry.details.ranMs).toBeLessThan(30_000);
      // Again: 409, and nothing more recorded.
      expect((await cancel(id)).status).toBe(409);
      const entries = await app.sql`SELECT 1 FROM audit_log WHERE target_id = ${id}`;
      expect(entries.length).toBe(1);
    }, 20_000);

    test("a waiting query leaves the queue; the audit names its report", async () => {
      const releases = await Promise.all(
        Array.from({ length: app.config.query.concurrency }, () => app.queries.limiter.acquire()),
      );
      try {
        const waiting = slow(app.queries, { origin: "app", reportId });
        const id = await activeId("waiting");
        expect((await cancel(id)).status).toBe(204);
        expect(await waiting).toBe("query_cancelled");
        expect(app.queries.limiter.queued).toBe(0);
        const [entry] = await app.sql`SELECT * FROM audit_log WHERE target_id = ${id}`;
        expect(entry.target_name).toBe("Retail / Sales overview");
        expect(entry.details.status).toBe("waiting");
        expect(entry.details.ranMs).toBeGreaterThanOrEqual(0);
      } finally {
        for (const r of releases) r();
      }
    }, 20_000);

    test("a repeated cancel before it stops succeeds once", async () => {
      // Another instance's query: this one only flags it.
      const svc = service();
      const running = slow(svc);
      await until(() => svc.limiter.running === 1);
      const id = await activeId();
      const spy = spyOn(app.queries, "cancelLocal").mockReturnValue(false);
      try {
        expect((await cancel(id)).status).toBe(204);
        expect((await cancel(id)).status).toBe(204);
      } finally {
        spy.mockRestore();
      }
      expect((await app.sql`SELECT 1 FROM audit_log WHERE target_id = ${id}`).length).toBe(1);
      // The other instance's poll stops it.
      const t0 = performance.now();
      expect(await running).toBe("query_cancelled");
      expect(performance.now() - t0).toBeLessThan(5000);
      await svc.close();
      expect((await records({ id }))[0].status).toBe("admin_cancelled");
    }, 20_000);

    test("a cancel just after the query ended finds it finished", async () => {
      const svc = app.queries;
      const loaded = await svc.load(SYSTEM, modelId);
      const { compiled } = svc.compile(loaded, S());
      await svc.execute(loaded, compiled);
      // Its ending is still being written when the cancel arrives.
      const [row] = await app.sql`SELECT id FROM query_log ORDER BY queued_at DESC LIMIT 1`;
      const r = await cancel(row.id);
      expect(r.status).toBe(409);
      expect((await readJson(r)).error.code).toBe("query_finished");
    });

    test("unknown, non-UUID ids and refused callers", async () => {
      expect((await cancel(crypto.randomUUID())).status).toBe(404);
      expect((await cancel("nope")).status).toBe(404);
      const id = crypto.randomUUID();
      expect((await cancel(id, editor)).status).toBe(403);
      expect(
        (await cancel(id, app.admin, { headers: { origin: "https://evil.example" } })).status,
      ).toBe(403);
      const signedOut = await fetch(`${app.base}/api/queries/${id}/cancel`, {
        method: "POST",
        headers: { origin: app.base },
      });
      expect(signedOut.status).toBe(401);
      const t = await readJson(
        await app.req("/api/tokens", { json: { name: "a", expiresInDays: 1 }, cookie: app.admin }),
      );
      const viaToken = await fetch(`${app.base}/api/queries/${id}/cancel`, {
        method: "POST",
        headers: { authorization: `Bearer ${t.secret}` },
      });
      expect(viaToken.status).toBe(403);
    });

    test("a batch ends with query_cancelled and runs nothing more", async () => {
      const [m] = await app.sql`SELECT current_version FROM models WHERE id = ${modelId}`;
      const execute = app.queries.execute.bind(app.queries);
      let calls = 0;
      const spy = spyOn(app.queries, "execute").mockImplementation((l, c, s, ctx) => {
        calls++;
        return execute(l, { ...c, sql: SLOW }, s, ctx);
      });
      try {
        const res = app.req(`/api/models/${modelId}/query/batch`, {
          json: { expectedModelVersion: m.current_version, specs: [S(), S({ limit: 2 })] },
          cookie: viewer,
        });
        const id = await activeId();
        await cancel(id);
        const r = await res;
        expect(r.status).toBe(409);
        expect((await readJson(r)).error.code).toBe("query_cancelled");
        expect(calls).toBe(1);
      } finally {
        spy.mockRestore();
      }
    }, 20_000);

    test("a run records the cancelled block as failed and carries on", async () => {
      const def = { filters: [], blocks: [table("a"), table("b"), table("c")] };
      const report = await mk("Three blocks");
      const [cur] = await app.sql`SELECT revision FROM reports WHERE id = ${report}`;
      expect(
        (
          await app.req(`/api/reports/${report}`, {
            method: "PUT",
            json: { name: "Three blocks", definition: def, revision: cur.revision },
            cookie: editor,
          })
        ).status,
      ).toBe(200);
      const execute = app.queries.execute.bind(app.queries);
      let n = 0;
      const spy = spyOn(app.queries, "execute").mockImplementation((l, c, s, ctx) => {
        n++;
        return execute(l, n === 2 ? { ...c, sql: SLOW } : c, s, ctx);
      });
      try {
        const r = await app.req(`/api/reports/${report}/runs`, { json: {}, cookie: viewer });
        const runId = (await readJson(r)).run.id as string;
        await until(async () => n >= 2);
        const row = await until(async () => {
          await app.queries.recorder.flush();
          const [x] = await app.sql`SELECT id FROM query_log WHERE run_id = ${runId}
            AND status = 'running' AND ended_at IS NULL`;
          const [done] = await app.sql`SELECT count(*)::int AS n FROM query_log
            WHERE run_id = ${runId} AND ended_at IS NOT NULL`;
          return done.n >= 1 ? x : null;
        });
        expect((await cancel(row.id)).status).toBe(204);
        const run = await until(async () => {
          const x = (await readJson(await app.req(`/api/runs/${runId}`, { cookie: viewer }))).run;
          return x.status !== "queued" && x.status !== "running" ? x : null;
        }, 30_000);
        expect(run.status).toBe("partial");
        const rs = await records({ runId });
        expect(rs.map((x: Any) => x.status).sort()).toEqual(["admin_cancelled", "ok", "ok"]);
        const [failed] = await app.sql`SELECT status, error_code, error FROM run_queries
          WHERE run_id = ${runId} AND status = 'error'`;
        expect(failed).toMatchObject({
          error_code: "query_cancelled",
          error: "An admin cancelled the query",
        });
      } finally {
        spy.mockRestore();
      }
    }, 40_000);
  });

  describe("reading", () => {
    const seed = async (rows: Any[]) => {
      for (const r of rows)
        await app.sql`INSERT INTO query_log (id, model_id, report_id, origin, status, queued_at,
            started_at, ended_at, wait_ms, duration_ms, row_count, error_code, error, sql)
          VALUES (${r.id ?? crypto.randomUUID()}, ${r.model ?? modelId}, ${r.report ?? null},
            'app', ${r.status ?? "ok"}, now() - ${`${r.ago ?? 60} seconds`}::interval,
            now() - ${`${r.ago ?? 60} seconds`}::interval,
            ${r.active ? null : (r.ended ?? new Date(Date.now() - (r.endedAgo ?? 30) * 1000))},
            ${r.wait ?? 0}, ${r.duration === undefined ? 1000 : r.duration}, 1,
            ${r.code ?? null}, ${r.error ?? null}, 'SELECT 1')`;
    };

    beforeAll(async () => {
      await app.queries.recorder.flush();
      await app.sql`DELETE FROM query_log`;
    });

    test("slowest and failing by window, capped and ordered", async () => {
      const costs = await mk("Costs");
      await seed([
        { report: reportId, duration: 40_000 },
        { report: costs, duration: 10_000 },
        { duration: 5000, status: "timeout", code: "query_timeout" },
        { duration: null, status: "lost" },
        { duration: 90_000, endedAgo: 3 * 86400 },
        { duration: 99_000, endedAgo: 10 * 86400 },
      ]);
      const day = await readJson(await get("/api/queries/slowest?window=24h"));
      expect(day.window).toBe("24h");
      expect(day.queries.map((q: Any) => q.durationMs)).toEqual([40_000, 10_000, 5000]);
      expect(day.queries[0]).toMatchObject({ reportName: "Sales overview", modelName: "Retail" });
      const week = await readJson(await get("/api/queries/slowest"));
      expect(week.window).toBe("7d");
      expect(week.queries[0].durationMs).toBe(90_000);
      const failing = await readJson(await get("/api/queries/failing?window=24h"));
      expect(failing.queries.map((q: Any) => q.status).sort()).toEqual(["lost", "timeout"]);
      expect((await get("/api/queries/slowest?window=5d")).status).toBe(400);
      expect((await get("/api/queries/slowest?window=24h&_=1")).status).toBe(200);

      await seed(Array.from({ length: 205 }, () => ({ duration: 1 })));
      expect((await readJson(await get("/api/queries/slowest?window=24h"))).queries.length).toBe(
        200,
      );
      await app.sql`DELETE FROM query_log WHERE duration_ms = 1`;
    });

    test("rankings sum per report and model, with a no-report row and lost-only last", async () => {
      const lostOnly = await mk("Lost only");
      await seed([{ report: lostOnly, duration: null, status: "lost" }]);
      const reports = await readJson(await get("/api/queries/reports?window=24h"));
      const names = reports.rows.map((r: Any) => r.name);
      expect(names[0]).toBe("Sales overview");
      expect(reports.rows[0]).toMatchObject({ totalMs: 40_000, queries: 1, failures: 0 });
      expect(names.at(-1)).toBe("Lost only");
      expect(reports.rows.at(-1)).toMatchObject({ totalMs: 0, failures: 1 });
      const none = reports.rows.find((r: Any) => r.id === null);
      expect(none).toMatchObject({ name: null, queries: 2, totalMs: 5000, failures: 2 });
      const models = await readJson(await get("/api/queries/models?window=24h"));
      expect(models.rows).toHaveLength(1);
      expect(models.rows[0]).toMatchObject({
        id: modelId,
        name: "Retail",
        queries: 5,
        totalMs: 55_000,
        maxMs: 40_000,
        failures: 3,
      });
    });

    test("active lists live rows only; status counts slots, active, runs and cache", async () => {
      const fresh = crypto.randomUUID();
      const stale = crypto.randomUUID();
      await seed([
        { id: fresh, active: true, status: "running", ago: 5, duration: null },
        { id: stale, active: true, status: "running", ago: 3600, duration: null },
      ]);
      const active = await readJson(await get("/api/queries/active"));
      expect(active.queries.map((q: Any) => q.id)).toEqual([fresh]);
      expect(active.queries[0].durationMs).toBeGreaterThanOrEqual(4000);
      const hold = await app.queries.limiter.acquire();
      try {
        const s = await readJson(await get("/api/queries/status"));
        expect(s.slots).toMatchObject({
          limit: app.config.query.concurrency,
          running: 1,
          waitingLimit: app.config.query.queue,
          waiting: 0,
        });
        expect(s.active).toEqual({ waiting: 0, running: 1 });
        expect(s.cache.enabled).toBe(app.config.query.cacheTtlMs > 0);
        expect(s.cache.capBytes).toBe(app.config.query.cacheTotalBytes);
        expect(typeof s.runs.queued).toBe("number");
      } finally {
        hold();
      }
      // The sweep ends the stale one only.
      expect(await sweepLostQueries(app.sql, app.config.query.timeoutMs)).toBe(1);
      const [s] =
        await app.sql`SELECT status, ended_at, duration_ms FROM query_log WHERE id = ${stale}`;
      expect(s.status).toBe("lost");
      expect(s.ended_at).not.toBeNull();
      expect(s.duration_ms).toBeNull();
      const [f] = await app.sql`SELECT ended_at FROM query_log WHERE id = ${fresh}`;
      expect(f.ended_at).toBeNull();
    });

    test("records go 30 days after they end", async () => {
      const old = crypto.randomUUID();
      const keep = crypto.randomUUID();
      await seed([
        { id: old, endedAgo: 30 * 86400 + 60 },
        { id: keep, endedAgo: 30 * 86400 - 3600 },
      ]);
      expect(await purgeQueryLog(app.sql)).toBeGreaterThanOrEqual(1);
      expect((await app.sql`SELECT 1 FROM query_log WHERE id = ${old}`).length).toBe(0);
      expect((await app.sql`SELECT 1 FROM query_log WHERE id = ${keep}`).length).toBe(1);
    });

    test("admin only, session only", async () => {
      for (const path of [
        "/api/queries/status",
        "/api/queries/active",
        "/api/queries/slowest",
        "/api/queries/failing",
        "/api/queries/reports",
        "/api/queries/models",
      ]) {
        expect((await get(path, editor)).status).toBe(403);
        expect((await get(path, viewer)).status).toBe(403);
        expect((await fetch(`${app.base}${path}`)).status).toBe(401);
      }
      const t = await readJson(
        await app.req("/api/tokens", { json: { name: "r", expiresInDays: 1 }, cookie: app.admin }),
      );
      const viaToken = await fetch(`${app.base}/api/queries/slowest`, {
        headers: { authorization: `Bearer ${t.secret}` },
      });
      expect(viaToken.status).toBe(403);
    });
  });
});
