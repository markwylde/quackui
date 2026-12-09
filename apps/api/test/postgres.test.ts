import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import type { ModelDefinition } from "@quackui/shared";
import {
  hasPostgres,
  type PgSource,
  postgresSource,
  seedShop,
} from "../../../packages/catalog/test/pg-fixture.ts";
import { runQueryWorker } from "../src/query/service.ts";
import { SECRET_KEY } from "./delivery-fixture.ts";
import {
  createUser,
  everyoneId,
  reviewAll,
  type SourcesApp,
  sharedFolder,
  shareModel,
  startSourcesApp,
} from "./fixtures.ts";
import { hasDb, readJson } from "./harness.ts";

const amount = "m:shop.public.sales.amount.sum";
const category = "d:shop.public.products.category";

describe.skipIf(!hasDb || !hasPostgres)("Postgres sources", () => {
  let app: SourcesApp;
  let pg: PgSource;
  let viewer: string;
  let source: string;
  let model: string;

  const create = (json: unknown, cookie = app.admin) =>
    app.req("/api/sources/postgres", { json, cookie });
  const detail = async (id: string, cookie = app.admin) =>
    readJson(await app.req(`/api/sources/${id}`, { cookie }));
  const query = async (spec: unknown, cookie = viewer) =>
    app.req(`/api/models/${model}/query`, { json: { spec }, cookie });
  const audits = async (action: string) =>
    (await app.sql`SELECT * FROM audit_log WHERE action = ${action} ORDER BY id`) as {
      outcome: string;
      details: Record<string, unknown>;
    }[];

  beforeAll(async () => {
    pg = await postgresSource(seedShop);
    await pg.sql.unsafe(`REVOKE SELECT ON secret_stuff FROM ${pg.connection.username}`);
    app = await startSourcesApp(
      { QUACKUI_SAMPLES: "false", QUACKUI_SECRET_KEY: SECRET_KEY },
      false,
    );
    viewer = await createUser(app, "viewer");
    const r = await create({ name: "Shop", connection: pg.connection, password: pg.password });
    expect(r.status).toBe(201);
    source = (await readJson(r)).source.id;
    await app.sources.run();
    const d = await readJson(
      await app.req("/api/models/draft", {
        json: { sources: [{ sourceId: source }] },
        cookie: app.admin,
      }),
    );
    const m = await app.req("/api/models", {
      json: {
        name: "Shop",
        sources: d.sources,
        definition: reviewAll(d.definition) as ModelDefinition,
      },
      cookie: app.admin,
    });
    expect(m.status).toBe(201);
    model = (await readJson(m)).model.id;
    await shareModel(app, model);
  }, 120_000);
  afterAll(async () => {
    await app?.close();
    await pg?.drop();
  });

  test("a saved connection is read: tables, views and keys, never the unreadable table", async () => {
    const d = await detail(source);
    expect(d.source).toMatchObject({ status: "ready", location: "postgres", format: "postgres" });
    const names = d.catalog.tables.map(
      (t: { schema: string; name: string }) => `${t.schema}.${t.name}`,
    );
    expect(names).toEqual(
      expect.arrayContaining([
        "public.products",
        "public.sales",
        "public.sales_by_product",
        "public.daily",
        "reporting.targets",
      ]),
    );
    expect(names).not.toContain("public.secret_stuff");
    expect(d.postgres).toMatchObject({
      host: pg.connection.host,
      database: pg.connection.database,
      username: pg.connection.username,
      passwordSet: true,
    });
    expect(JSON.stringify(d)).not.toContain(pg.password);
  });

  test("the password is sealed at rest and never in the audit log", async () => {
    const [row] =
      await app.sql`SELECT password_sealed FROM postgres_connections WHERE source_id = ${source}`;
    expect(row.password_sealed).not.toContain(pg.password);
    const [entry] = await audits("source.postgres.create");
    expect(entry?.details).toMatchObject({ database: pg.connection.database });
    const all = await app.sql`SELECT details::text AS d FROM audit_log`;
    for (const { d } of all) expect(d ?? "").not.toContain(pg.password);
  });

  test("viewers see no connection details", async () => {
    const d = await detail(source, viewer);
    expect(d.postgres ?? null).toBeNull();
  });

  test("queries read live data, read-only", async () => {
    const r = await query({ dimensions: [category], measures: [amount] });
    expect(r.status).toBe(200);
    const body = await readJson(r);
    const direct: { category: string; total: string }[] = await pg.sql`
      SELECT category, sum(amount)::text AS total FROM sales JOIN products ON products.id = product_id
      GROUP BY 1 ORDER BY 1`;
    expect(body.rows.map((x: unknown[]) => [x[0], Number(x[1])])).toEqual(
      direct.map((x) => [x.category, Number(x.total)]),
    );
  });

  test("row rules apply to Postgres sources", async () => {
    const put = (path: string, json: unknown) =>
      app.req(path, { method: "PUT", json, cookie: app.admin });
    await put(`/api/models/${model}/row-rules/${await everyoneId(app)}`, {
      conditions: [{ dimension: category, values: ["Even"] }],
    });
    await put(`/api/models/${model}/row-security`, { enabled: true });
    try {
      const body = await readJson(await query({ dimensions: [category], measures: [amount] }));
      expect(body.rows.map((x: unknown[]) => x[0])).toEqual(["Even"]);
    } finally {
      await put(`/api/models/${model}/row-security`, { enabled: false });
    }
  });

  test("an unreachable server is a 502 with a category, never the password", async () => {
    const [saved] =
      await app.sql`SELECT port FROM postgres_connections WHERE source_id = ${source}`;
    await app.sql`UPDATE postgres_connections SET port = 1 WHERE source_id = ${source}`;
    try {
      const r = await query({ measures: [amount] }, viewer);
      expect(r.status).toBe(502);
      const text = await r.text();
      expect(JSON.parse(text).error).toMatchObject({
        code: "source_unavailable",
        details: { alias: "shop", category: "connection_refused" },
      });
      expect(text).not.toContain(pg.password);
    } finally {
      await app.sql`UPDATE postgres_connections SET port = ${saved.port} WHERE source_id = ${source}`;
    }
  });

  test("a report run with the server down fails its blocks, without credentials", async () => {
    const folder = await sharedFolder(app);
    const made = await app.req("/api/reports", {
      json: {
        name: "Shop sales",
        modelId: model,
        folderId: folder,
        definition: {
          filters: [],
          blocks: [{ id: "t", type: "table", title: "By category", columns: [category, amount] }],
        },
      },
      cookie: app.admin,
    });
    expect(made.status).toBe(201);
    const id = (await readJson(made)).report.id;
    const [saved] =
      await app.sql`SELECT port FROM postgres_connections WHERE source_id = ${source}`;
    await app.sql`UPDATE postgres_connections SET port = 1 WHERE source_id = ${source}`;
    try {
      // No job queue in this app: queue the run with a stand-in and execute it here.
      app.runs.boss = { send: async () => crypto.randomUUID() } as never;
      const made = await app.req(`/api/reports/${id}/runs`, {
        json: { answers: {} },
        cookie: app.admin,
      });
      app.runs.boss = null;
      expect(made.status).toBe(202);
      const { run } = await readJson(made);
      await app.runs.execute(run.id);
      const [done] = await app.sql`SELECT status FROM report_runs WHERE id = ${run.id}`;
      expect(done.status).toBe("failed");
      const [row] =
        await app.sql`SELECT error_code, row_to_json(r)::text AS result FROM report_runs r WHERE id = ${run.id}`;
      expect(row.error_code).toBe("blocks_failed");
      expect(row.result).not.toContain(pg.password);
    } finally {
      await app.sql`UPDATE postgres_connections SET port = ${saved.port} WHERE source_id = ${source}`;
    }
  }, 60_000);

  test("a caller's abort cancels the statement on the server", async () => {
    await pg.sql.unsafe(`
      CREATE VIEW sleepy AS SELECT 1 AS n FROM pg_sleep(30);
      GRANT SELECT ON sleepy TO ${pg.connection.username}`);
    try {
      const ac = new AbortController();
      const started = Date.now();
      const reply = runQueryWorker(
        {
          attachments: [
            {
              kind: "postgres",
              alias: "shop",
              connection: pg.connection,
              password: pg.password,
              timeoutMs: 60_000,
            },
          ],
          sql: "SELECT n FROM shop.public.sleepy",
          params: [],
          readRows: 10,
          maxBytes: 10_000,
          memoryMb: 256,
          threads: 1,
        },
        { timeoutMs: 60_000, signal: ac.signal },
      );
      const sleeping = async () =>
        (
          (await pg.sql`SELECT count(*)::int AS n FROM pg_stat_activity
                        WHERE query LIKE '%sleepy%' AND state = 'active' AND pid <> pg_backend_pid()`) as {
            n: number;
          }[]
        )[0]?.n ?? 0;
      for (let i = 0; i < 50 && (await sleeping()) === 0; i++) await Bun.sleep(100);
      expect(await sleeping()).toBeGreaterThan(0);
      ac.abort();
      expect((await reply).ok).toBe(false);
      for (let i = 0; i < 50 && (await sleeping()) > 0; i++) await Bun.sleep(100);
      expect(await sleeping()).toBe(0);
      expect(Date.now() - started).toBeLessThan(20_000);
    } finally {
      await pg.sql.unsafe("DROP VIEW sleepy");
    }
  }, 60_000);

  test("bad details are refused with a category and nothing is saved", async () => {
    const r = await create({
      name: "Wrong",
      connection: pg.connection,
      password: "not-the-password",
    });
    expect(r.status).toBe(400);
    const body = await readJson(r);
    expect(body.error).toMatchObject({
      code: "postgres_connection_failed",
      details: { category: "auth_failed" },
    });
    const [n] = await app.sql`SELECT count(*)::int AS n FROM sources WHERE name = 'Wrong'`;
    expect(n.n).toBe(0);
  });

  test("a schema the database doesn't have is refused by name", async () => {
    const r = await create({
      name: "Nope",
      connection: { ...pg.connection, schemas: ["public", "nope"] },
      password: pg.password,
    });
    expect(r.status).toBe(400);
    const body = await readJson(r);
    expect(body.error.details).toMatchObject({ category: "unknown_schema" });
    expect(body.error.message).toContain('"nope"');
  });

  test("names are unique and QuackUI's own database is refused", async () => {
    const dup = await create({ name: "shop", connection: pg.connection, password: pg.password });
    expect(dup.status).toBe(409);
    const own = new URL(app.config.databaseUrl);
    const r = await create({
      name: "Own",
      connection: {
        ...pg.connection,
        host: own.hostname,
        port: Number(own.port || 5432),
        database: own.pathname.slice(1),
      },
      password: pg.password,
    });
    expect(r.status).toBe(400);
    expect((await readJson(r)).error.message).toContain("own database");
    // Spelled as an address instead of the name: still refused.
    const [addr] = await (await import("node:dns/promises")).lookup(own.hostname, { all: true });
    const byIp = await create({
      name: "Own by address",
      connection: {
        ...pg.connection,
        host: addr?.address ?? own.hostname,
        port: Number(own.port || 5432),
        database: own.pathname.slice(1),
      },
      password: pg.password,
    });
    expect(byIp.status).toBe(400);
  });

  test("testing reports the category and is audited; a moved host needs the password again", async () => {
    const ok = await readJson(
      await app.req("/api/sources/postgres/test", {
        json: { sourceId: source, connection: pg.connection },
        cookie: app.admin,
      }),
    );
    expect(ok).toMatchObject({ ok: true });
    const bad = await readJson(
      await app.req("/api/sources/postgres/test", {
        json: { connection: { ...pg.connection, port: 1 }, password: "x" },
        cookie: app.admin,
      }),
    );
    expect(bad).toMatchObject({ ok: false, category: "connection_refused" });
    const outcomes = (await audits("source.postgres.test")).map((a) => a.outcome);
    expect(outcomes).toEqual(expect.arrayContaining(["success", "failure"]));
    const moved = await app.req("/api/sources/postgres/test", {
      json: { sourceId: source, connection: { ...pg.connection, host: "127.0.0.2" } },
      cookie: app.admin,
    });
    expect(moved.status).toBe(400);
    const weaker = await app.req(`/api/sources/${source}/postgres`, {
      method: "PUT",
      json: { name: "Shop", connection: { ...pg.connection, sslMode: "disable" } },
      cookie: app.admin,
    });
    // Already "disable": not weaker, so the stored password is used.
    expect(weaker.status).toBe(200);
  });

  test("viewers and editors can't manage Postgres sources", async () => {
    const editor = await createUser(app, "editor");
    for (const cookie of [viewer, editor]) {
      const r = await create(
        { name: "X", connection: pg.connection, password: pg.password },
        cookie,
      );
      expect(r.status).toBe(403);
    }
  });

  test("tokens: managing needs admin:write, connection details need admin:read", async () => {
    const mint = async (scopes: string[]) => {
      const r = await app.req("/api/tokens", {
        json: { name: "script", expiresInDays: 1, scopes },
        cookie: app.admin,
      });
      return (await readJson(r)).secret as string;
    };
    const call = (secret: string, path: string, json?: unknown) =>
      fetch(`${app.base}${path}`, {
        method: json === undefined ? "GET" : "POST",
        headers: {
          authorization: `Bearer ${secret}`,
          ...(json === undefined ? {} : { "content-type": "application/json" }),
        },
        body: json === undefined ? undefined : JSON.stringify(json),
      });
    const reader = await mint(["models:read", "models:write"]);
    const d = await readJson(await call(reader, `/api/sources/${source}`));
    expect(d.source.id).toBe(source);
    expect(d.postgres ?? null).toBeNull();
    const body = { name: "Tok", connection: pg.connection, password: pg.password };
    expect((await call(reader, "/api/sources/postgres", body)).status).toBe(403);
    const admin = await mint(["models:read", "admin:read", "admin:write"]);
    expect((await readJson(await call(admin, `/api/sources/${source}`))).postgres).toMatchObject({
      passwordSet: true,
    });
    const made = await call(admin, "/api/sources/postgres", body);
    expect(made.status).toBe(201);
    const id = (await readJson(made)).source.id;
    const remove = (secret: string) =>
      fetch(`${app.base}/api/sources/${id}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${secret}` },
      });
    expect((await remove(reader)).status).toBe(403);
    const adminOnly = await mint(["admin:write"]);
    expect((await remove(adminOnly)).status).toBe(204);
  });

  test("CSV read settings are refused on a Postgres source named like a CSV file", async () => {
    const r = await create({ name: "sales.csv", connection: pg.connection, password: pg.password });
    expect(r.status).toBe(201);
    const id = (await readJson(r)).source.id;
    try {
      const put = await app.req(`/api/sources/${id}/csv-settings`, {
        method: "PUT",
        json: { settings: {} },
        cookie: app.admin,
      });
      expect(put.status).toBe(409);
      expect((await detail(id)).source.format).toBe("postgres");
    } finally {
      await app.req(`/api/sources/${id}`, { method: "DELETE", cookie: app.admin });
    }
  });

  test("results are cached by connection version; a refresh sees new rows", async () => {
    const spec = { measures: [amount] };
    const first = await readJson(await query(spec));
    expect((await readJson(await query(spec))).cached).toBe(true);
    await pg.sql`INSERT INTO sales (id, product_id, amount) VALUES (100000, 1, 1000)`;
    try {
      expect((await readJson(await query(spec))).cached).toBe(true);
      const fresh = await readJson(
        await app.req(`/api/models/${model}/query`, {
          json: { spec, cache: "refresh" },
          cookie: viewer,
        }),
      );
      expect(Number(fresh.rows[0][0])).toBe(Number(first.rows[0][0]) + 1000);
      await app.sql`UPDATE postgres_connections SET version = version + 1 WHERE source_id = ${source}`;
      expect((await readJson(await query(spec))).cached).toBe(false);
    } finally {
      await pg.sql`DELETE FROM sales WHERE id = 100000`;
    }
  });

  test("a failed structure check keeps the source ready; a changed structure asks for a re-read", async () => {
    const [saved] =
      await app.sql`SELECT port FROM postgres_connections WHERE source_id = ${source}`;
    await app.sql`UPDATE postgres_connections SET port = 1 WHERE source_id = ${source}`;
    try {
      await app.sources.run();
      expect((await detail(source)).source.status).toBe("ready");
    } finally {
      await app.sql`UPDATE postgres_connections SET port = ${saved.port} WHERE source_id = ${source}`;
    }
    await pg.sql.unsafe("ALTER TABLE products ADD COLUMN colour text");
    try {
      await app.sources.run();
      const d = await detail(source);
      expect(d.source.status).toBe("ready");
      const products = d.catalog.tables.find((t: { name: string }) => t.name === "products");
      expect(products.columns.map((c: { name: string }) => c.name)).toContain("colour");
    } finally {
      await pg.sql.unsafe("ALTER TABLE products DROP COLUMN colour");
      await app.sources.run();
    }
  });

  test("a failed read recovers on the next scan", async () => {
    await app.sql`UPDATE sources SET status = 'error', error = 'The database server refused the connection'
                  WHERE id = ${source}`;
    await app.sources.run();
    expect((await detail(source)).source).toMatchObject({ status: "ready", error: null });
  });

  test("a source with a slow view: the statement timeout is a 504", async () => {
    // Slow only once switched on, so reading the catalog isn't.
    await pg.sql.unsafe(`
      CREATE TABLE slow_switch (on_ boolean);
      INSERT INTO slow_switch VALUES (false);
      CREATE FUNCTION slow_n() RETURNS int LANGUAGE plpgsql AS $$
        BEGIN IF (SELECT on_ FROM slow_switch) THEN PERFORM pg_sleep(30); END IF; RETURN 1; END $$;
      CREATE VIEW slow AS SELECT slow_n() AS n;
      GRANT SELECT ON slow, slow_switch TO ${pg.connection.username}`);
    const slow = await startSourcesApp(
      { QUACKUI_SAMPLES: "false", QUACKUI_SECRET_KEY: SECRET_KEY, QUACKUI_QUERY_TIMEOUT_S: "2" },
      false,
    );
    try {
      const r = await slow.req("/api/sources/postgres", {
        json: { name: "Slow", connection: pg.connection, password: pg.password },
        cookie: slow.admin,
      });
      const id = (await readJson(r)).source.id;
      await slow.sources.run();
      const d = await readJson(
        await slow.req("/api/models/draft", {
          json: { sources: [{ sourceId: id }] },
          cookie: slow.admin,
        }),
      );
      const m = await slow.req("/api/models", {
        json: { name: "Slow", sources: d.sources, definition: reviewAll(d.definition) },
        cookie: slow.admin,
      });
      const mid = (await readJson(m)).model.id;
      await pg.sql`UPDATE slow_switch SET on_ = true`;
      const started = Date.now();
      const q = await slow.req(`/api/models/${mid}/query`, {
        json: { spec: { dimensions: ["d:slow.public.slow.n"] } },
        cookie: slow.admin,
      });
      expect(q.status).toBe(504);
      expect(Date.now() - started).toBeLessThan(20_000);
      const running: unknown[] = await pg.sql`
        SELECT 1 FROM pg_stat_activity WHERE query LIKE '%pg_sleep%' AND pid <> pg_backend_pid()
          AND state = 'active'`;
      expect(running.length).toBe(0);
    } finally {
      await slow.close();
      await pg.sql.unsafe("DROP VIEW slow; DROP FUNCTION slow_n(); DROP TABLE slow_switch");
    }
  }, 60_000);

  test("compiled SQL never reaches the server's own query functions", async () => {
    const r = await app.req(`/api/models/${model}/query/sql`, {
      json: { spec: { dimensions: [category], measures: [amount] } },
      cookie: app.admin,
    });
    expect(r.status).toBe(200);
    expect((await r.text()).toLowerCase()).not.toMatch(/postgres_(query|execute|scan)/);
  });

  test("a batch with the server down is a 502 with no outcomes", async () => {
    const { model: m } = await readJson(
      await app.req(`/api/models/${model}`, { cookie: app.admin }),
    );
    const [saved] =
      await app.sql`SELECT port FROM postgres_connections WHERE source_id = ${source}`;
    await app.sql`UPDATE postgres_connections SET port = 1 WHERE source_id = ${source}`;
    try {
      const r = await app.req(`/api/models/${model}/query/batch`, {
        json: {
          expectedModelVersion: m.currentVersion,
          specs: [{ measures: [amount], cache: "refresh" }],
        },
        cookie: app.admin,
      });
      expect(r.status).toBe(502);
      const text = await r.text();
      expect(JSON.parse(text).error.code).toBe("source_unavailable");
      expect(text).not.toContain(pg.password);
    } finally {
      await app.sql`UPDATE postgres_connections SET port = ${saved.port} WHERE source_id = ${source}`;
    }
  });

  test("editing needs the password again for a new host or weaker TLS, and audits field names only", async () => {
    const put = (json: unknown) =>
      app.req(`/api/sources/${source}/postgres`, { method: "PUT", json, cookie: app.admin });
    const moved = await put({ name: "Shop", connection: { ...pg.connection, host: "127.0.0.2" } });
    expect(moved.status).toBe(400);
    expect((await readJson(moved)).error.message).toContain("password again");
    await app.sql`UPDATE postgres_connections SET ssl_mode = 'require' WHERE source_id = ${source}`;
    try {
      const weaker = await put({
        name: "Shop",
        connection: { ...pg.connection, sslMode: "disable" },
      });
      expect(weaker.status).toBe(400);
      // With the password it saves, and the entry names what changed, never values.
      const ok = await put({
        name: "Shop",
        connection: { ...pg.connection, sslMode: "disable" },
        password: pg.password,
      });
      expect(ok.status).toBe(200);
      const entries = await audits("source.postgres.update");
      const last = entries.at(-1);
      expect(last?.details).toEqual({ changed: ["sslMode", "password"] });
    } finally {
      await app.sources.run();
    }
  });

  test("a stored password the key can't open: error for admins, plain for viewers, 502 for queries", async () => {
    const [saved] =
      await app.sql`SELECT password_sealed FROM postgres_connections WHERE source_id = ${source}`;
    await app.sql`UPDATE postgres_connections SET password_sealed = 'v1.garbage' WHERE source_id = ${source}`;
    try {
      await app.sources.run();
      const forAdmin = (await detail(source)).source;
      expect(forAdmin.status).toBe("error");
      expect(forAdmin.error).toContain("QUACKUI_SECRET_KEY");
      const list = await readJson(await app.req("/api/sources", { cookie: viewer }));
      const forViewer = list.sources.find((x: { id: string }) => x.id === source);
      if (forViewer) expect(forViewer.error).not.toContain("QUACKUI_SECRET_KEY");
      const q = await query({ measures: [amount] });
      expect([409, 502]).toContain(q.status);
      expect(await q.text()).not.toContain("QUACKUI_SECRET_KEY");
    } finally {
      await app.sql`UPDATE postgres_connections SET password_sealed = ${saved.password_sealed}
                    WHERE source_id = ${source}`;
      await app.sources.run();
    }
    expect((await detail(source)).source.status).toBe("ready");
  });

  test("a source a model uses can't be deleted", async () => {
    const r = await app.req(`/api/sources/${source}`, { method: "DELETE", cookie: app.admin });
    expect(r.status).toBe(409);
  });

  test("an edit during introspection discards the read made with the old details", async () => {
    await app.sql`UPDATE sources SET status = 'pending' WHERE id = ${source}`;
    const original = app.sources.postgresTarget.bind(app.sources);
    const spy = spyOn(app.sources, "postgresTarget").mockImplementation(async (id, timeoutMs) => {
      // The admin saves new details just after the read took the old ones.
      const read = await original(id, timeoutMs);
      await app.sql`UPDATE postgres_connections SET version = version + 1 WHERE source_id = ${id}`;
      return read;
    });
    try {
      await app.sources.introspectOne(source);
    } finally {
      spy.mockRestore();
    }
    expect((await detail(source)).source.status).toBe("pending");
    await app.sources.run();
    expect((await detail(source)).source.status).toBe("ready");
  });

  test("editing schemas re-reads the source; deleting removes the connection", async () => {
    const r = await app.req(`/api/sources/${source}/postgres`, {
      method: "PUT",
      json: { name: "Shop", connection: { ...pg.connection, schemas: ["reporting"] } },
      cookie: app.admin,
    });
    expect(r.status).toBe(200);
    expect((await readJson(r)).source.status).toBe("pending");
    await app.sources.run();
    const d = await detail(source);
    expect(d.catalog.tables.map((t: { name: string }) => t.name)).toEqual(["targets"]);
    const other = await create({ name: "Other", connection: pg.connection, password: pg.password });
    const id = (await readJson(other)).source.id;
    const del = await app.req(`/api/sources/${id}`, { method: "DELETE", cookie: app.admin });
    expect(del.status).toBe(204);
    const left = await app.sql`SELECT 1 FROM postgres_connections WHERE source_id = ${id}`;
    expect(left.length).toBe(0);
  });
});

describe.skipIf(!hasDb || !hasPostgres)("Postgres sources without a secret key", () => {
  test("adding one is refused", async () => {
    const app = await startSourcesApp({ QUACKUI_SAMPLES: "false" }, false);
    try {
      const r = await app.req("/api/sources/postgres", {
        json: {
          name: "X",
          connection: { host: "db", database: "x", username: "u" },
          password: "p",
        },
        cookie: app.admin,
      });
      expect(r.status).toBe(409);
      expect((await readJson(r)).error.message).toContain("Postgres sources");
    } finally {
      await app.close();
    }
  });
});
