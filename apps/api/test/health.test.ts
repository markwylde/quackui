import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { SQL } from "bun";
import { createRoutes, notFound } from "../src/app.ts";
import { PasswordResetService } from "../src/auth/password-reset.ts";
import { cleanupSessions } from "../src/auth/session.ts";
import { loadConfig } from "../src/config.ts";
import { holdAdvisoryLock, LOCKS } from "../src/db.ts";
import { DestinationService } from "../src/delivery/destinations.ts";
import { DeliveryService } from "../src/delivery/service.ts";
import { ExportService } from "../src/export/service.ts";
import { CLEANUP_QUEUE, SCAN_QUEUE, startJobs } from "../src/jobs.ts";
import { QueryService } from "../src/query/service.ts";
import { ScheduleService } from "../src/runs/schedules.ts";
import { RunService } from "../src/runs/service.ts";
import { startSamples } from "../src/samples.ts";
import { SourcesService } from "../src/sources/service.ts";
import { ADMIN, hasDb, readJson, startApp, type TestApp } from "./harness.ts";

describe.skipIf(!hasDb)("health", () => {
  let app: TestApp;
  beforeAll(async () => {
    app = await startApp();
  });
  afterAll(() => app.close());

  test("200 with per-dependency status and sample status", async () => {
    app.samples.state = { status: "generating" };
    const r = await app.req("/api/health");
    expect(r.status).toBe(200);
    expect(await readJson(r)).toEqual({
      status: "ok",
      checks: { database: { status: "ok" } },
      samples: { status: "generating" },
    });
  });

  test("login works while samples are generating", async () => {
    app.samples.state = { status: "generating" };
    expect((await app.login(ADMIN.email, ADMIN.password)).res.status).toBe(200);
  });
});

function depsFor(sql: SQL) {
  const config = loadConfig({});
  const sources = new SourcesService(sql, config);
  const queries = new QueryService(sql, config.query, sources);
  const runs = new RunService(sql, config.runs, queries);
  const exports = new ExportService(sql, config.exports, queries);
  const destinations = new DestinationService(sql, config);
  const deliveries = new DeliveryService(sql, config, destinations, exports);
  const schedules = new ScheduleService(sql, runs);
  const passwordResets = new PasswordResetService(sql, config, destinations);
  return {
    sources,
    queries,
    runs,
    schedules,
    exports,
    destinations,
    deliveries,
    passwordResets,
  };
}

test("health is 503 when the database is unreachable", async () => {
  const sql = new SQL("postgres://quackui:quackui@127.0.0.1:1/none", {
    max: 1,
    connectionTimeout: 1,
  });
  const server = Bun.serve({
    port: 0,
    routes: createRoutes({
      sql,
      config: loadConfig({}),
      samples: () => ({ status: "disabled" }),
      ...depsFor(sql),
    }),
    fetch: (req) => notFound(req),
  });
  try {
    const r = await fetch(`http://127.0.0.1:${server.port}/api/health`);
    expect(r.status).toBe(503);
    const body = await readJson(r);
    expect(body.status).toBe("error");
    expect(body.checks.database.status).toBe("error");
  } finally {
    server.stop(true);
    await sql.close().catch(() => {});
  }
});

test("unknown API paths are 404 JSON", async () => {
  const sql = new SQL("postgres://x:y@127.0.0.1:1/none", { max: 1 });
  const server = Bun.serve({
    port: 0,
    routes: createRoutes({
      sql,
      config: loadConfig({}),
      samples: () => ({ status: "disabled" }),
      ...depsFor(sql),
    }),
    fetch: (req) => notFound(req),
  });
  try {
    const r = await fetch(`http://127.0.0.1:${server.port}/api/nope`);
    expect(r.status).toBe(404);
    expect((await readJson(r)).error.code).toBe("not_found");
  } finally {
    server.stop(true);
  }
});

describe("samples controller", () => {
  test("disabled when QUACKUI_SAMPLES=false", async () => {
    const c = startSamples(loadConfig({ QUACKUI_SAMPLES: "false" }));
    await c.done;
    expect(c.state()).toEqual({ status: "disabled" });
  });

  test("reports generating then ready", async () => {
    const dir = `/tmp/samples-ctl-${crypto.randomUUID()}`;
    const c = startSamples(loadConfig({ QUACKUI_DATA_DIR: dir, QUACKUI_SAMPLE_SCALE: "small" }));
    expect(c.state().status).toBe("generating");
    await c.done;
    expect(c.state()).toEqual({ status: "ready" });
  }, 120_000);

  test("reports failed with the error", async () => {
    const c = startSamples(
      loadConfig({ QUACKUI_DATA_DIR: "/proc/forbidden", QUACKUI_SAMPLE_SCALE: "small" }),
    );
    await c.done;
    expect(c.state().status).toBe("failed");
    expect(c.state().error).toBeTruthy();
  }, 60_000);
});

describe.skipIf(!hasDb)("samples under the Postgres advisory lock", () => {
  let app: TestApp;
  beforeAll(async () => {
    app = await startApp();
  });
  afterAll(() => app.close());

  test("two API instances share one generation; a stale .lock file does not block", async () => {
    const dataDir = `/tmp/samples-lock-${crypto.randomUUID()}`;
    mkdirSync(`${dataDir}/samples`, { recursive: true });
    // Left behind by a container that was killed and recreated (different hostname).
    writeFileSync(
      `${dataDir}/samples/.lock`,
      JSON.stringify({ pid: 1, host: "gone", startedAt: Date.now() }),
    );
    const config = loadConfig({ QUACKUI_DATA_DIR: dataDir, QUACKUI_SAMPLE_SCALE: "small" });
    const acquireLock = () => holdAdvisoryLock(app.sql, LOCKS.samples);
    const a = startSamples(config, { acquireLock });
    const b = startSamples(config, { acquireLock });
    await Promise.all([a.done, b.done]);
    expect(a.state()).toEqual({ status: "ready" });
    expect(b.state()).toEqual({ status: "ready" });
    expect(existsSync(`${dataDir}/samples/.lock`)).toBe(false);
    const [{ held }] = await app.sql`
      SELECT count(*)::int AS held FROM pg_locks
      WHERE locktype = 'advisory' AND objid = ${LOCKS.samples}`;
    expect(held).toBe(0);
  }, 120_000);
});

describe.skipIf(!hasDb)("jobs", () => {
  let app: TestApp;
  beforeAll(async () => {
    app = await startApp();
  });
  afterAll(() => app.close());

  test("cleanup removes expired sessions, stale-epoch sessions and old attempts only", async () => {
    await app.login(ADMIN.email, ADMIN.password);
    await app.login(ADMIN.email, ADMIN.password);
    await app.login(ADMIN.email, ADMIN.password);
    const ids = (await app.sql`SELECT id FROM sessions ORDER BY created_at`).map(
      (r: { id: string }) => r.id,
    );
    await app.sql`UPDATE sessions SET last_seen_at = now() - interval '20 days' WHERE id = ${ids[0]}`;
    await app.sql`UPDATE sessions SET auth_epoch = auth_epoch - 1 WHERE id = ${ids[1]}`;
    await app.sql`INSERT INTO login_attempts (key, attempted_at) VALUES ('email:old@x.io', now() - interval '2 days'), ('email:new@x.io', now())`;
    await cleanupSessions(app.sql);
    const left = (await app.sql`SELECT id FROM sessions`).map((r: { id: string }) => r.id);
    expect(left).toEqual([ids[2]]);
    const keys = (await app.sql`SELECT key FROM login_attempts`).map((r: { key: string }) => r.key);
    expect(keys).toContain("email:new@x.io");
    expect(keys).not.toContain("email:old@x.io");
  });

  test("pg-boss runs the scheduled cleanup job via the queue", async () => {
    await app.sql`UPDATE sessions SET last_seen_at = now() - interval '20 days'`;
    const boss = await startJobs(
      app.sql,
      app.sources,
      app.queries,
      app.runs,
      app.schedules,
      app.deliveries,
      app.passwordResets,
    );
    try {
      const schedules = await boss.getSchedules();
      expect(schedules.map((s) => s.name)).toContain(CLEANUP_QUEUE);
      expect(schedules.map((s) => s.name)).toContain(SCAN_QUEUE);
      await boss.send(CLEANUP_QUEUE, {});
      const deadline = Date.now() + 20_000;
      let n = -1;
      while (Date.now() < deadline) {
        [{ n }] = await app.sql`SELECT count(*)::int AS n FROM sessions`;
        if (n === 0) break;
        await Bun.sleep(250);
      }
      expect(n).toBe(0);
    } finally {
      await boss.stop({ graceful: false, timeout: 2000 });
    }
  }, 30_000);
});
