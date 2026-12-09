import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelDefinition } from "@quackui/shared";
import { MIGRATIONS_DIR } from "../src/migrate.ts";
import { ScheduleService } from "../src/runs/schedules.ts";
import { RunService } from "../src/runs/service.ts";
import { purgeUsage } from "../src/usage/routes.ts";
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

const D = (t: string, c: string) => `d:retail.main.${t}.${c}`;
const M = (t: string, c: string, a: string) => `m:retail.main.${t}.${c}.${a}`;
const category = D("dim_product", "category");
const year = D("dim_date", "year");
const qty = M("sales", "quantity", "sum");

const table = {
  id: "t",
  type: "table",
  columns: [category, qty],
  layout: { x: 0, y: 0, w: 400, h: 300 },
};
const definition = (required = false) => ({
  filters: [{ id: "p1", field: year, op: "eq", values: [], prompt: { label: "Year", required } }],
  blocks: [table],
});

describe.skipIf(!hasDb)("usage statistics", () => {
  let app: SourcesApp;
  let viewer: string;
  let editor: string;
  let other: string;
  let modelId: string;
  let team: string;
  let reportId: string;

  const usage = () => app.runs.usage;
  const dayRows = async (id: string) => {
    await usage().flush();
    const [r] = await app.sql`
      SELECT COALESCE(sum(views), 0)::int AS views, COALESCE(sum(runs), 0)::int AS runs
      FROM report_usage_days WHERE report_id = ${id}`;
    return { views: r.views as number, runs: r.runs as number };
  };
  const queries = async (id = modelId) => {
    await usage().flush();
    const [r] = await app.sql`
      SELECT COALESCE(sum(queries), 0)::int AS n FROM model_usage_days WHERE model_id = ${id}`;
    return r.n as number;
  };
  const mk = async (name: string, def: object = definition(), folderId = team, cookie = editor) => {
    const r = await app.req("/api/reports", {
      json: { name, modelId, folderId, definition: def },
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
  const views = (id: string, cookie: string, init: RequestInit = {}) =>
    app.req(`/api/reports/${id}/views`, { method: "POST", cookie, ...init });

  beforeAll(async () => {
    app = await startSourcesApp({}, true, { jobs: true });
    await app.sources.run();
    viewer = await createUser(app, "viewer");
    editor = await createUser(app, "editor");
    other = await createUser(app, "editor");
    modelId = await newModel("Retail");
    team = await sharedFolder(app);
    reportId = await mk("Sales overview");
  }, 120_000);
  afterAll(() => app.close());

  describe("views", () => {
    test("recording a view counts one and sets the last-viewed time", async () => {
      const id = await mk("Viewed");
      const r = await views(id, viewer);
      expect(r.status).toBe(204);
      expect(await dayRows(id)).toEqual({ views: 1, runs: 0 });
      await views(id, viewer);
      expect((await dayRows(id)).views).toBe(2);
      const [u] = await app.sql`SELECT last_viewed_at, last_run_at FROM report_usage
        WHERE report_id = ${id}`;
      expect(u.last_viewed_at).not.toBeNull();
      expect(u.last_run_at).toBeNull();
    });

    test("hidden and unknown reports answer 404 and count nothing", async () => {
      const folders = (await readJson(await app.req("/api/folders", { cookie: other }))).folders;
      const mine = folders.find((f: Any) => f.kind === "private").id;
      const hidden = await mk("Other's private", definition(), mine, other);
      const a = await views(hidden, editor);
      const b = await views(crypto.randomUUID(), editor);
      expect([a.status, b.status]).toEqual([404, 404]);
      expect(await a.text()).toBe(await b.text());
      expect((await dayRows(hidden)).views).toBe(0);
    });

    test("signed out, cross-origin and API tokens are refused", async () => {
      const signedOut = await fetch(`${app.base}/api/reports/${reportId}/views`, {
        method: "POST",
        headers: { origin: app.base },
      });
      expect(signedOut.status).toBe(401);
      const cross = await views(reportId, viewer, { headers: { origin: "https://evil.example" } });
      expect(cross.status).toBe(403);
      const t = await readJson(
        await app.req("/api/tokens", { json: { name: "s", expiresInDays: 1 }, cookie: viewer }),
      );
      const viaToken = await fetch(`${app.base}/api/reports/${reportId}/views`, {
        method: "POST",
        headers: { authorization: `Bearer ${t.secret}` },
      });
      expect(viaToken.status).toBe(403);
      expect((await dayRows(reportId)).views).toBe(0);
    });

    test("a count that can't be stored doesn't fail the view", async () => {
      const id = await mk("Down");
      const spy = spyOn(usage() as Any, "write").mockImplementation(() =>
        Promise.reject(new Error("database down")),
      );
      try {
        expect((await views(id, viewer)).status).toBe(204);
      } finally {
        spy.mockRestore();
      }
      expect((await dayRows(id)).views).toBe(0);
    });
  });

  describe("runs", () => {
    test("a manual run counts once; a refused one doesn't", async () => {
      const id = await mk("Run me");
      const req = await mk("Needs a year", definition(true));
      const ok = await app.req(`/api/reports/${id}/runs`, {
        json: { answers: { p1: [2024] } },
        cookie: viewer,
      });
      expect(ok.status).toBe(202);
      const refused = await app.req(`/api/reports/${req}/runs`, { json: {}, cookie: viewer });
      expect(refused.status).toBe(400);
      expect(await dayRows(id)).toEqual({ views: 0, runs: 1 });
      expect((await dayRows(req)).runs).toBe(0);
      const [u] = await app.sql`SELECT last_run_at FROM report_usage WHERE report_id = ${id}`;
      expect(u.last_run_at).not.toBeNull();
    });

    test("a run is queued even when its count can't be stored", async () => {
      const id = await mk("Run while down");
      const spy = spyOn(usage() as Any, "write").mockImplementation(() =>
        Promise.reject(new Error("database down")),
      );
      try {
        const r = await app.req(`/api/reports/${id}/runs`, { json: {}, cookie: viewer });
        expect(r.status).toBe(202);
      } finally {
        spy.mockRestore();
      }
      expect((await dayRows(id)).runs).toBe(0);
      const [n] = await app.sql`SELECT count(*)::int AS n FROM report_runs WHERE report_id = ${id}`;
      expect(n.n).toBe(1);
    });

    test("scheduled turns count when queued, not when skipped or the owner can't run them", async () => {
      const id = await mk("Scheduled");
      const s = (
        await readJson(
          await app.req(`/api/reports/${id}/schedules`, {
            json: { name: "Fire", cron: "0 7 * * *", timezone: "UTC", answers: {} },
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
      const runsOf = async () => {
        await runs.usage.flush();
        return (await dayRows(id)).runs;
      };
      expect(await sched.fire(`job-${crypto.randomUUID()}`, s.id)).toBe("started");
      expect(await runsOf()).toBe(1);
      expect(await sched.fire(`job-${crypto.randomUUID()}`, s.id)).toBe("skipped");
      expect(await runsOf()).toBe(1);
      await app.sql`UPDATE report_runs SET status = 'cancelled' WHERE report_id = ${id}`;
      const [owner] = await app.sql`SELECT owner_id FROM report_schedules WHERE id = ${s.id}`;
      await app.sql`UPDATE users SET role = 'viewer' WHERE id = ${owner.owner_id}`;
      try {
        expect(await sched.fire(`job-${crypto.randomUUID()}`, s.id)).toBe("owner_unavailable");
      } finally {
        await app.sql`UPDATE users SET role = 'editor' WHERE id = ${owner.owner_id}`;
      }
      expect(await runsOf()).toBe(1);
    });
  });

  describe("queries", () => {
    const spec = { dimensions: [category], measures: [qty] };

    test("a query with a result counts one; a SQL preview none", async () => {
      const before = await queries();
      const r = await app.req(`/api/models/${modelId}/query`, { json: { spec }, cookie: viewer });
      expect(r.status).toBe(200);
      expect(await queries()).toBe(before + 1);
      const p = await app.req(`/api/models/${modelId}/query/sql`, {
        json: { spec },
        cookie: viewer,
      });
      expect(p.status).toBe(200);
      const bad = await app.req(`/api/models/${modelId}/query`, {
        json: { spec: { measures: ["nope"] } },
        cookie: viewer,
      });
      expect(bad.status).toBe(400);
      expect(await queries()).toBe(before + 1);
      const [u] =
        await app.sql`SELECT last_queried_at FROM model_usage WHERE model_id = ${modelId}`;
      expect(u.last_queried_at).not.toBeNull();
    });

    test("a batch counts only the queries with a result", async () => {
      const before = await queries();
      const r = await app.req(`/api/models/${modelId}/query/batch`, {
        json: { expectedModelVersion: 1, specs: [spec, { measures: ["nope"] }, spec] },
        cookie: viewer,
      });
      expect(r.status).toBe(200);
      const outcomes = (await readJson(r)).outcomes;
      expect(outcomes.map((o: Any) => ("result" in o ? "result" : "error"))).toEqual([
        "result",
        "error",
        "result",
      ]);
      expect(await queries()).toBe(before + 2);
    });

    test("queries asked with an API token count too", async () => {
      const before = await queries();
      const t = await readJson(
        await app.req("/api/tokens", {
          json: { name: "reader", expiresInDays: 1, scopes: ["data:read"] },
          cookie: viewer,
        }),
      );
      const r = await fetch(`${app.base}/api/models/${modelId}/query`, {
        method: "POST",
        headers: { authorization: `Bearer ${t.secret}`, "content-type": "application/json" },
        body: JSON.stringify({ spec }),
      });
      expect(r.status).toBe(200);
      expect(await queries()).toBe(before + 1);
    });

    test("a model the caller can't use counts nothing", async () => {
      const before = await queries();
      await app.req(`/api/models/${modelId}/grants`, {
        method: "PUT",
        json: { groupIds: [] },
        cookie: app.admin,
      });
      try {
        const r = await app.req(`/api/models/${modelId}/query`, { json: { spec }, cookie: viewer });
        expect(r.status).toBe(404);
      } finally {
        await shareModel(app, modelId);
      }
      expect(await queries()).toBe(before);
    });
  });

  describe("reading usage", () => {
    const get = (path: string, cookie: string) => app.req(path, { cookie });

    test("admins only, with a session; bad windows are refused", async () => {
      for (const path of ["/api/usage/reports", "/api/usage/models"]) {
        expect((await get(path, viewer)).status).toBe(403);
        expect((await get(path, editor)).status).toBe(403);
        expect((await fetch(`${app.base}${path}`)).status).toBe(401);
        expect((await get(`${path}?days=12`, app.admin)).status).toBe(400);
        expect((await get(path, app.admin)).status).toBe(200);
      }
      const t = await readJson(
        await app.req("/api/tokens", {
          json: { name: "admin script", expiresInDays: 1 },
          cookie: app.admin,
        }),
      );
      const viaToken = await fetch(`${app.base}/api/usage/reports`, {
        headers: { authorization: `Bearer ${t.secret}` },
      });
      expect(viaToken.status).toBe(403);
    });

    test("windows sum day counts; unused needs no use and an older report", async () => {
      const model = await newModel("Counted");
      const mkOn = async (name: string) => {
        const r = await app.req("/api/reports", {
          json: { name, modelId: model, folderId: team, definition: definition() },
          cookie: editor,
        });
        return (await readJson(r)).report.id as string;
      };
      const a = await mkOn("Busy");
      const b = await mkOn("Quiet");
      const c = await mkOn("Brand new");
      // All three are old except c, created on the 30-day window's first day.
      await app.sql`UPDATE reports SET created_at = now() - interval '2 years' WHERE id IN (${a}, ${b})`;
      await app.sql`UPDATE models SET created_at = now() - interval '2 years' WHERE id = ${model}`;
      await app.sql`UPDATE reports SET created_at =
        (((now() AT TIME ZONE 'UTC')::date - 29)::timestamp AT TIME ZONE 'UTC') + interval '1 hour'
        WHERE id = ${c}`;
      await app.sql`INSERT INTO report_usage_days (report_id, day, views, runs) VALUES
        (${a}, (now() AT TIME ZONE 'UTC')::date, 3, 1),
        (${a}, (now() AT TIME ZONE 'UTC')::date - 6, 2, 0),
        (${a}, (now() AT TIME ZONE 'UTC')::date - 20, 5, 2),
        (${b}, (now() AT TIME ZONE 'UTC')::date - 40, 7, 0)`;
      await app.sql`INSERT INTO report_usage (report_id, last_viewed_at, last_run_at) VALUES
        (${a}, now(), now() - interval '20 days'), (${b}, now() - interval '40 days', NULL)`;
      await app.sql`INSERT INTO model_usage_days (model_id, day, queries) VALUES
        (${model}, (now() AT TIME ZONE 'UTC')::date - 1, 4),
        (${model}, (now() AT TIME ZONE 'UTC')::date - 2, 6)`;

      const reports = async (days?: number) => {
        const r = await readJson(
          await get(`/api/usage/reports${days ? `?days=${days}` : ""}`, app.admin),
        );
        return r;
      };
      const week = await reports(7);
      const row = (res: Any, id: string) => res.reports.find((x: Any) => x.id === id);
      expect(week.days).toBe(7);
      expect(row(week, a)).toMatchObject({ views: 5, runs: 1, unused: false, modelId: model });
      expect(row(week, b)).toMatchObject({ views: 0, runs: 0, unused: true });
      expect(row(week, b).lastViewedAt).not.toBeNull();
      // Created 29 days ago: older than the 7-day window.
      expect(row(week, c)).toMatchObject({ views: 0, unused: true });

      const month = await reports();
      expect(month.days).toBe(30);
      expect(row(month, a)).toMatchObject({ views: 10, runs: 3 });
      expect(row(month, b).unused).toBe(true);
      // Created on the window's first day: not unused.
      expect(row(month, c).unused).toBe(false);
      expect(typeof month.recordingSince).toBe("string");
      expect(month.from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(row(await reports(90), b)).toMatchObject({ views: 7, unused: false });

      // Models: each source summed once, however many reports and days.
      const models = await readJson(await get("/api/usage/models?days=30", app.admin));
      const m = models.models.find((x: Any) => x.id === model);
      expect(m).toMatchObject({ reports: 3, views: 10, runs: 3, queries: 10, unused: false });
      expect(m.lastUsedAt).not.toBeNull();
      // No direct queries in 7 days... but a report was used, so the model isn't unused.
      await app.sql`DELETE FROM model_usage_days WHERE model_id = ${model}`;
      const w = (await readJson(await get("/api/usage/models?days=7", app.admin))).models.find(
        (x: Any) => x.id === model,
      );
      expect(w).toMatchObject({ queries: 0, views: 5, unused: false });
      // Nothing at all: unused.
      await app.sql`DELETE FROM report_usage_days WHERE report_id IN (${a}, ${b}, ${c})`;
      const idle = (await readJson(await get("/api/usage/models?days=7", app.admin))).models.find(
        (x: Any) => x.id === model,
      );
      expect(idle).toMatchObject({ views: 0, runs: 0, queries: 0, unused: true });
    });

    test("last-used times never move back; a model's last use is its latest", async () => {
      const model = await newModel("Latest");
      const r = await app.req("/api/reports", {
        json: { name: "Latest report", modelId: model, folderId: team, definition: definition() },
        cookie: editor,
      });
      const id = (await readJson(r)).report.id as string;
      await app.sql`INSERT INTO report_usage (report_id, last_viewed_at)
        VALUES (${id}, now() + interval '1 hour')`;
      await app.sql`INSERT INTO model_usage (model_id, last_queried_at)
        VALUES (${model}, now() - interval '7 days')`;
      await views(id, viewer);
      await usage().flush();
      const [u] = await app.sql`SELECT last_viewed_at > now() AS future FROM report_usage
        WHERE report_id = ${id}`;
      expect(u.future).toBe(true);
      const res = await readJson(await get("/api/usage/models?days=7", app.admin));
      const m = res.models.find((x: Any) => x.id === model);
      expect(Date.parse(m.lastUsedAt)).toBeGreaterThan(Date.now());
    });

    test("other query parameters are ignored", async () => {
      expect((await get("/api/usage/reports?days=7&_=123", app.admin)).status).toBe(200);
    });

    test("reports in private folders and their subfolders are listed for admins", async () => {
      const folders = (await readJson(await app.req("/api/folders", { cookie: editor }))).folders;
      const mine = folders.find((f: Any) => f.kind === "private").id;
      const sub = (
        await readJson(
          await app.req("/api/folders", {
            json: { name: "Drafts", parentId: mine },
            cookie: editor,
          }),
        )
      ).folder.id;
      const id = await mk("Private draft", definition(), sub);
      const res = await readJson(await get("/api/usage/reports", app.admin));
      expect(res.reports.find((r: Any) => r.id === id)).toMatchObject({ folderId: sub });
    });
  });

  describe("retention and lifecycle", () => {
    test("day counts older than 400 days go; last-used times stay", async () => {
      const id = await mk("Old counts");
      await app.sql`INSERT INTO report_usage_days (report_id, day, views) VALUES
        (${id}, (now() AT TIME ZONE 'UTC')::date - 400, 1),
        (${id}, (now() AT TIME ZONE 'UTC')::date - 401, 1)`;
      await app.sql`INSERT INTO model_usage_days (model_id, day, queries) VALUES
        (${modelId}, (now() AT TIME ZONE 'UTC')::date - 401, 1)
        ON CONFLICT DO NOTHING`;
      await app.sql`INSERT INTO report_usage (report_id, last_viewed_at)
        VALUES (${id}, now() - interval '401 days')`;
      expect(await purgeUsage(app.sql)).toBeGreaterThanOrEqual(2);
      const left = await app.sql`SELECT ((now() AT TIME ZONE 'UTC')::date - day)::int AS age
        FROM report_usage_days WHERE report_id = ${id}`;
      expect(left.map((r: Any) => r.age)).toEqual([400]);
      const [m] = await app.sql`SELECT count(*)::int AS n FROM model_usage_days
        WHERE day < (now() AT TIME ZONE 'UTC')::date - 400`;
      expect(m.n).toBe(0);
      const [u] = await app.sql`SELECT last_viewed_at FROM report_usage WHERE report_id = ${id}`;
      expect(u.last_viewed_at).not.toBeNull();
    });

    test("deleting a report deletes its usage", async () => {
      const id = await mk("Doomed");
      await views(id, viewer);
      await dayRows(id);
      expect(
        (await app.req(`/api/reports/${id}`, { method: "DELETE", cookie: editor })).status,
      ).toBe(204);
      const left = await app.sql`
        SELECT 1 FROM report_usage_days WHERE report_id = ${id}
        UNION ALL SELECT 1 FROM report_usage WHERE report_id = ${id}`;
      expect(left).toEqual([]);
    });

    test("deleting a model deletes its usage", async () => {
      const id = await newModel("Short-lived");
      await app.sql`INSERT INTO model_usage_days (model_id, day, queries)
        VALUES (${id}, (now() AT TIME ZONE 'UTC')::date, 1)`;
      await app.sql`INSERT INTO model_usage (model_id, last_queried_at) VALUES (${id}, now())`;
      const r = await app.req(`/api/models/${id}`, { method: "DELETE", cookie: app.admin });
      expect(r.status).toBe(204);
      const left = await app.sql`
        SELECT 1 FROM model_usage_days WHERE model_id = ${id}
        UNION ALL SELECT 1 FROM model_usage WHERE model_id = ${id}`;
      expect(left).toEqual([]);
    });

    test("the upgrade fills run counts from queued runs only", async () => {
      const id = await mk("Backfilled");
      await app.sql`DELETE FROM report_usage_days WHERE report_id = ${id}`;
      await app.sql`DELETE FROM report_usage WHERE report_id = ${id}`;
      const ins = (status: string, job: string | null, age: string, code: string | null = null) =>
        app.sql`INSERT INTO report_runs (report_id, report_name, trigger, status, error_code,
          definition, report_revision, model_id, job_id, queued_at)
          SELECT id, name, 'schedule', ${status}, ${code}, definition, revision, model_id, ${job},
            now() - ${age}::interval
          FROM reports WHERE id = ${id}`;
      await ins("succeeded", "j1", "1 day");
      await ins("failed", "j2", "1 day");
      await ins("skipped", null, "1 day");
      await ins("failed", null, "1 day", "owner_unavailable");
      await ins("succeeded", "j3", "500 days");
      const file = readFileSync(join(MIGRATIONS_DIR, "0026_usage.sql"), "utf8");
      const backfill = file.slice(file.indexOf("-- Runs still stored"));
      // Only this report: the others already have rows.
      await app.sql.unsafe(
        backfill
          .replaceAll(
            "FROM report_runs\nWHERE job_id IS NOT NULL",
            `FROM report_runs\nWHERE job_id IS NOT NULL AND report_id = '${id}'`,
          )
          .replace(
            "FROM report_runs WHERE job_id IS NOT NULL GROUP BY 1",
            `FROM report_runs WHERE job_id IS NOT NULL AND report_id = '${id}' GROUP BY 1`,
          ),
      );
      const rows = await app.sql`SELECT ((now() AT TIME ZONE 'UTC')::date - day)::int AS age, runs
        FROM report_usage_days WHERE report_id = ${id} ORDER BY day`;
      expect(rows.map((r: Any) => r.runs).reduce((a: number, b: number) => a + b, 0)).toBe(2);
      expect(rows.every((r: Any) => r.age <= 400)).toBe(true);
      const [u] = await app.sql`SELECT (now() - last_run_at) > interval '499 days' AS old
        FROM report_usage WHERE report_id = ${id}`;
      // The latest queued run sets the last-run time.
      expect(u.old).toBe(false);
      const [s] = await app.sql`SELECT recording_since FROM usage_settings`;
      expect(s.recording_since).not.toBeNull();
    });
  });
});
