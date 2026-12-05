import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import type { ModelDefinition, QueryResult } from "@quackui/shared";
import { runQueryWorker } from "../src/query/service.ts";
import type { QueryJob } from "../src/query/worker.ts";
import {
  createUser,
  everyoneId,
  listSources,
  makeDb,
  reviewAll,
  type SourcesApp,
  sharedFolder,
  shareModel,
  sourceByPath,
  startSourcesApp,
  upload,
} from "./fixtures.ts";
import { hasDb, readJson } from "./harness.ts";

const ORDERS = `SELECT * FROM (VALUES (1, 1, 10.0::DOUBLE, 'secret-a'), (2, 2, 20.0, 'secret-b'),
                (3, 2, 5.0, 'secret-c')) t(order_id, kind_id, amount, note)`;

async function writeParquet(path: string, select: string): Promise<void> {
  const db = await DuckDBInstance.create(":memory:");
  const con = await db.connect();
  try {
    await con.run(`COPY (${select}) TO '${path}' (FORMAT parquet)`);
  } finally {
    con.closeSync();
    db.closeSync();
  }
}

/** The same aggregation read straight from the file. */
async function direct(sql: string): Promise<unknown[][]> {
  const db = await DuckDBInstance.create(":memory:");
  const con = await db.connect();
  try {
    return (await con.runAndReadAll(sql)).getRowsJson();
  } finally {
    con.closeSync();
    db.closeSync();
  }
}

const D = (c: string) => `d:orders.main.orders.${c}`;
const amount = "m:orders.main.orders.amount.sum";
const kindName = "d:kinds.main.dim_kind.kind_name";
const state = (path: string) => [
  createHash("sha256").update(readFileSync(path)).digest("hex"),
  statSync(path).mtimeMs,
];

const job = (sql: string, attachments: QueryJob["attachments"]): QueryJob => ({
  attachments,
  sql,
  params: [],
  readRows: 10,
  maxBytes: 10_000,
  memoryMb: 256,
  threads: 1,
});

test("the query sandbox runs one SELECT and nothing that could write", async () => {
  const dir = mkdtempSync(join(tmpdir(), "quackui-sandbox-"));
  const file = join(dir, "orders.parquet");
  const sibling = join(dir, "sibling.parquet");
  await writeParquet(file, ORDERS);
  await writeParquet(sibling, ORDERS);
  const before = [state(file), state(sibling)];
  const run = (sql: string) =>
    runQueryWorker(job(sql, [{ alias: "o", path: file, roots: [dir] }]), { timeoutMs: 30_000 });
  const ok = await run("WITH x AS (SELECT sum(amount) AS s FROM o.main.orders) SELECT s FROM x");
  expect(ok.ok && ok.rows).toEqual([[35]]);
  for (const sql of [
    `COPY (SELECT 1 AS x) TO '${file}' (FORMAT parquet, USE_TMP_FILE false)`,
    `COPY (SELECT 1 AS x) TO '${sibling}' (FORMAT parquet, USE_TMP_FILE false)`,
    "ATTACH ':memory:' AS other",
    "CREATE TABLE o.main.t (x INTEGER)",
    "DROP VIEW o.main.orders",
    "SELECT 1; SELECT 2",
    `SELECT 1; COPY (SELECT 1 AS x) TO '${file}' (FORMAT parquet, USE_TMP_FILE false)`,
    `COPY (SELECT 1 AS x) TO '${file}' (FORMAT parquet, USE_TMP_FILE false); SELECT 1`,
    `SELECT * FROM query('COPY (SELECT 1 AS x) TO ''${file}'' (FORMAT parquet, USE_TMP_FILE false)')`,
    `EXPLAIN ANALYZE COPY (SELECT 1 AS x) TO '${file}' (FORMAT parquet, USE_TMP_FILE false)`,
    `SELECT * FROM read_parquet('${sibling}')`,
  ])
    expect([sql, (await run(sql)).ok]).toEqual([sql, false]);
  expect([state(file), state(sibling)]).toEqual(before);
});

describe.skipIf(!hasDb)("Parquet sources", () => {
  let app: SourcesApp;
  let viewer: string;
  let model: string;
  let source: string;
  const file = () => join(app.dataDir, "finance/orders.parquet");

  const query = async (spec: unknown, cookie = viewer) =>
    readJson(await app.req(`/api/models/${model}/query`, { json: { spec }, cookie }));
  const put = async (path: string, json: unknown) => {
    const r = await app.req(path, { method: "PUT", json, cookie: app.admin });
    if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(await readJson(r))}`);
    return r;
  };

  beforeAll(async () => {
    app = await startSourcesApp({ QUACKUI_SAMPLES: "false" }, false, { jobs: true });
    mkdirSync(join(app.dataDir, "finance"));
    await writeParquet(file(), ORDERS);
    await makeDb(join(app.dataDir, "kinds.duckdb"), [
      "CREATE TABLE dim_kind (kind_id INTEGER PRIMARY KEY, kind_name VARCHAR)",
      "INSERT INTO dim_kind VALUES (1, 'a'), (2, 'b')",
    ]);
    await app.sources.run();
    viewer = await createUser(app, "viewer");
    source = (await sourceByPath(app, "finance/orders.parquet")).id;
    const kinds = await sourceByPath(app, "kinds.duckdb");
    const d = await readJson(
      await app.req("/api/models/draft", {
        json: { sources: [{ sourceId: source }, { sourceId: kinds.id }] },
        cookie: app.admin,
      }),
    );
    const r = await app.req("/api/models", {
      json: {
        name: "Orders",
        sources: d.sources,
        definition: reviewAll(d.definition) as ModelDefinition,
      },
      cookie: app.admin,
    });
    expect(r.status).toBe(201);
    model = (await readJson(r)).model.id;
    await shareModel(app, model);
  }, 60_000);
  afterAll(() => app?.close());

  test("a scan finds the file; its catalog is one table", async () => {
    const s = await sourceByPath(app, "finance/orders.parquet");
    expect(s).toMatchObject({ status: "ready", tableCount: 1, location: "data" });
    const d = await readJson(await app.req(`/api/sources/${source}`, { cookie: app.admin }));
    expect(d.catalog.tables).toMatchObject([{ schema: "main", name: "orders", rowCount: 3 }]);
  });

  test("queries match the file, join other formats and leave it untouched", async () => {
    const before = state(file());
    const byKind = (await query({ dimensions: [D("note")], measures: [amount] })) as QueryResult;
    expect(byKind.rows as unknown[][]).toEqual(
      await direct(`SELECT note, sum(amount) FROM '${file()}' GROUP BY 1 ORDER BY 1`),
    );
    const joined = await query({ dimensions: [kindName], measures: [amount] });
    expect(joined.rows).toEqual([
      ["a", 10],
      ["b", 25],
    ]);
    expect(state(file())).toEqual(before);
  });

  test("a report runs and exports", async () => {
    const folder = await sharedFolder(app);
    const made = await app.req("/api/reports", {
      json: {
        name: "Orders",
        modelId: model,
        folderId: folder,
        definition: {
          filters: [],
          blocks: [{ id: "t", type: "table", title: "Kinds", columns: [kindName, amount] }],
        },
      },
      cookie: app.admin,
    });
    expect(made.status).toBe(201);
    const id = (await readJson(made)).report.id;
    const started = await readJson(
      await app.req(`/api/reports/${id}/runs`, { json: { answers: {} }, cookie: viewer }),
    );
    let run = started.run;
    for (let i = 0; i < 200 && ["queued", "running"].includes(run.status); i++) {
      await Bun.sleep(100);
      run = (await readJson(await app.req(`/api/runs/${run.id}`, { cookie: viewer }))).run;
    }
    expect(run.status).toBe("succeeded");
    const csv = await app.req(`/api/reports/${id}/export`, {
      json: { format: "csv", blockId: "t" },
      cookie: viewer,
    });
    expect(csv.status).toBe(200);
    expect((await csv.text()).trim().split("\r\n").slice(1)).toEqual(["a,10", "b,25"]);
  }, 60_000);

  test("hidden columns are withheld", async () => {
    const protect = (grants: unknown) =>
      put(`/api/sources/${source}/column-security`, {
        schema: "main",
        table: "orders",
        column: "note",
        grants,
      });
    await protect([]);
    try {
      const r = await query({ dimensions: [D("note")], measures: [amount] });
      expect(r.error.details.problems[0].code).toBe("unknown_field");
      const s = await app.req(`/api/sources/${source}`, { cookie: viewer });
      expect(await s.text()).not.toContain("secret-");
    } finally {
      await protect(null);
    }
  });

  test("row rules filter across formats, per caller, and withhold statistics", async () => {
    const everyone = await everyoneId(app);
    await put(`/api/models/${model}/row-rules/${everyone}`, {
      conditions: [{ dimension: kindName, values: ["b"] }],
    });
    await put(`/api/models/${model}/row-security`, { enabled: true });
    try {
      expect((await query({ measures: [amount] })).rows).toEqual([[25]]);
      const s = await readJson(await app.req(`/api/sources/${source}`, { cookie: viewer }));
      expect(s.catalog.tables[0].rowCount).toBeUndefined();
      expect(s.withheldStats).toEqual(["main.orders"]);
    } finally {
      await put(`/api/models/${model}/row-security`, { enabled: false });
    }
    expect((await query({ measures: [amount] })).rows).toEqual([[35]]);
  });

  test("a changed file isn't served from cache", async () => {
    const spec = { measures: [amount] };
    await query(spec);
    expect((await query(spec)).cached).toBe(true);
    await writeParquet(file(), `${ORDERS} UNION ALL SELECT 4, 1, 100.0, 'secret-d'`);
    const fresh = await query(spec);
    expect(fresh).toMatchObject({ cached: false, rows: [[135]] });
    const introspectOne = app.sources.introspectOne.bind(app.sources);
    let during = "";
    const refresh = spyOn(app.sources, "introspectOne").mockImplementation(async (id) => {
      during = (await sourceByPath(app, "finance/orders.parquet")).status;
      return introspectOne(id);
    });
    await app.sources.run().finally(() => refresh.mockRestore());
    expect(during).toBe("ready");
    expect(await sourceByPath(app, "finance/orders.parquet")).toMatchObject({ status: "ready" });
    expect((await query(spec)).rows).toEqual([[135]]);
  });

  test("a file swapped for an escaping link is not read", async () => {
    const outside = mkdtempSync(join(tmpdir(), "quackui-outside-"));
    await writeParquet(join(outside, "orders.parquet"), ORDERS);
    renameSync(file(), `${file()}.away`);
    symlinkSync(join(outside, "orders.parquet"), file());
    const r = await query({ measures: [amount], dimensions: [D("note")], limit: 2 });
    expect(r.error.code).toBe("source_not_ready");
    await app.sql`UPDATE sources SET status = 'pending' WHERE id = ${source}`;
    await app.sources.introspectOne(source);
    const s = await sourceByPath(app, "finance/orders.parquet");
    expect([s.status, s.error]).toEqual(["error", "File is outside the allowed folders"]);
    rmSync(file());
    renameSync(`${file()}.away`, file());
    await app.sources.run();
    expect((await sourceByPath(app, "finance/orders.parquet")).status).toBe("ready");
  });

  test("a structural change needs review", async () => {
    await writeParquet(file(), `SELECT * EXCLUDE (note) FROM (${ORDERS})`);
    await app.sources.run();
    expect((await query({ measures: [amount] })).error.code).toBe("model_needs_review");
    await writeParquet(file(), ORDERS);
    await app.sources.run();
    expect((await query({ measures: [amount] })).rows).toEqual([[35]]);
  });

  test("a missing file comes back; pattern characters and corruption are errors", async () => {
    renameSync(file(), `${file()}.away`);
    await app.sources.run();
    expect((await sourceByPath(app, "finance/orders.parquet")).status).toBe("missing");
    renameSync(`${file()}.away`, file());
    const odd = join(app.dataDir, "odd[1].parquet");
    writeFileSync(odd, readFileSync(file()));
    const broken = join(app.dataDir, "broken.parquet");
    writeFileSync(broken, `PAR1${"x".repeat(100)}PAR1`);
    await app.sources.run();
    expect((await sourceByPath(app, "finance/orders.parquet")).status).toBe("ready");
    const oddSource = await sourceByPath(app, "odd[1].parquet");
    expect(oddSource.status).toBe("error");
    expect(oddSource.error).toContain("Rename it");
    const brokenSource = await sourceByPath(app, "broken.parquet");
    expect(brokenSource.status).toBe("error");
    expect(brokenSource.error).toContain("Parquet");
    rmSync(odd);
    rmSync(broken);
  });

  test("upload, browse and delete; the contents decide the name", async () => {
    const bytes = readFileSync(file());
    for (const [sent, kept, table] of [
      ["Sales 2024.parquet", "Sales 2024.parquet", "sales_2024"],
      ["data.duckdb", "data.duckdb.parquet", "data_duckdb"],
    ] as const) {
      const r = await upload(app, sent, bytes);
      expect(r.status).toBe(201);
      const { source: s } = await readJson(r);
      expect(s).toMatchObject({ name: kept, location: "uploads" });
      expect(existsSync(join(app.uploadsDir, s.id, kept))).toBe(true);
      await app.sources.run();
      const d = await readJson(await app.req(`/api/sources/${s.id}`, { cookie: app.admin }));
      expect(d.source.status).toBe("ready");
      expect(d.catalog.tables.map((t: { name: string }) => t.name)).toEqual([table]);
      const del = await app.req(`/api/sources/${s.id}`, { method: "DELETE", cookie: app.admin });
      expect(del.status).toBe(204);
    }
  });

  test("uploads that can't be read are refused and leave nothing behind", async () => {
    const before = (await listSources(app)).length;
    const bytes = readFileSync(file());
    const footer = Buffer.from(bytes);
    footer.fill(0xff, bytes.length - 60, bytes.length - 8);
    const data = Buffer.from(bytes);
    data.fill(0xff, 4, 60);
    for (const [body, why] of [
      [Buffer.from("id,name\n1,a\n2,b\n"), "not a DuckDB database, Parquet file or CSV file"],
      [bytes.subarray(0, bytes.length - 5), "not a DuckDB database, Parquet file or CSV file"],
      [footer, "could not be opened as a Parquet file"],
      [data, "could not be opened as a Parquet file"],
    ] as const) {
      const r = await upload(app, "data.parquet", body);
      expect(r.status).toBe(400);
      expect((await readJson(r)).error.message).toContain(why);
    }
    expect(readdirSync(app.uploadsDir).filter((f) => f !== ".incoming")).toEqual([]);
    expect(readdirSync(join(app.uploadsDir, ".incoming"))).toEqual([]);
    expect((await listSources(app)).length).toBe(before);
  });
});
