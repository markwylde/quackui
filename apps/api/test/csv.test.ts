import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { introspect } from "@quackui/catalog";
import type { ModelDefinition, QueryResult } from "@quackui/shared";
import { runQueryWorker } from "../src/query/service.ts";
import type { QueryJob } from "../src/query/worker.ts";
import {
  createUser,
  listSources,
  makeDb,
  reviewAll,
  type SourcesApp,
  shareModel,
  sourceByPath,
  startSourcesApp,
  upload,
} from "./fixtures.ts";
import { hasDb, readJson } from "./harness.ts";

const ORDERS = "order_id,kind_id,amount,note\n1,1,10.5,secret-a\n2,2,20,secret-b\n3,2,5,secret-c\n";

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

test("the query sandbox reads CSV with its recorded dialect, joins formats and writes nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "quackui-csv-sandbox-"));
  const file = join(dir, "orders.csv");
  const sibling = join(dir, "sibling.csv");
  writeFileSync(file, ORDERS);
  writeFileSync(sibling, ORDERS);
  await direct(
    `COPY (SELECT 2 AS kind_id, 'b' AS kind) TO '${join(dir, "k.parquet")}' (FORMAT parquet)`,
  );
  await makeDb(join(dir, "k.duckdb"), [
    "CREATE TABLE dim (kind_id INTEGER, label VARCHAR)",
    "INSERT INTO dim VALUES (2, 'two')",
  ]);
  const { csvDialect } = await introspect(file, { roots: [dir], format: "csv" });
  if (!csvDialect) throw new Error("no dialect");
  const before = [state(file), state(sibling)];
  const attachments: QueryJob["attachments"] = [
    { alias: "o", path: file, roots: [dir], format: "csv", dialect: csvDialect },
    { alias: "p", path: join(dir, "k.parquet"), roots: [dir] },
    { alias: "d", path: join(dir, "k.duckdb"), roots: [dir] },
  ];
  const run = (sql: string) => runQueryWorker(job(sql, attachments), { timeoutMs: 30_000 });
  const ok = await run(
    `SELECT kind, label, sum(amount) FROM o.main.orders JOIN p.main.k USING (kind_id)
     JOIN d.main.dim USING (kind_id) GROUP BY ALL`,
  );
  expect(ok.ok && ok.rows).toEqual([["b", "two", 25]]);
  for (const sql of [
    `COPY (SELECT 1 AS x) TO '${file}' (FORMAT csv, USE_TMP_FILE false)`,
    `COPY (SELECT 1 AS x) TO '${sibling}' (FORMAT csv)`,
    `SELECT * FROM read_csv('${sibling}')`,
    `SELECT * FROM read_csv('${dir}/*.csv')`,
    "SELECT * FROM read_csv('/etc/passwd')",
  ])
    expect([sql, (await run(sql)).ok]).toEqual([sql, false]);
  expect([state(file), state(sibling)]).toEqual(before);

  // A dialect that no longer fits is reported as such, even when the row says "interrupted".
  writeFileSync(file, `${ORDERS}x,1,1,service interrupted\n`);
  const stale = await run("SELECT sum(order_id) FROM o.main.orders");
  expect(stale).toMatchObject({ ok: false, code: "source_changed" });
  expect(JSON.stringify(stale)).not.toContain("service interrupted");

  // Without a recorded dialect the worker refuses rather than detect one itself.
  const undetected = await runQueryWorker(
    job(
      "SELECT 1",
      attachments.map((a) => ({ ...a, dialect: undefined })),
    ),
    { timeoutMs: 30_000 },
  );
  expect(undetected).toMatchObject({ ok: false, code: "containment" });
});

describe.skipIf(!hasDb)("CSV sources", () => {
  let app: SourcesApp;
  let viewer: string;
  let editor: string;
  let model: string;
  let source: string;
  const file = () => join(app.dataDir, "finance/orders.csv");

  const query = async (spec: unknown, cookie = viewer) =>
    readJson(await app.req(`/api/models/${model}/query`, { json: { spec }, cookie }));
  const detail = async (cookie = app.admin) =>
    readJson(await app.req(`/api/sources/${source}`, { cookie }));
  const settings = (body: unknown, cookie = app.admin, id = source) =>
    app.req(`/api/sources/${id}/csv-settings`, { method: "PUT", json: body, cookie });

  beforeAll(async () => {
    app = await startSourcesApp({ QUACKUI_SAMPLES: "false" }, false, { jobs: true });
    mkdirSync(join(app.dataDir, "finance"));
    writeFileSync(file(), ORDERS);
    await makeDb(join(app.dataDir, "kinds.duckdb"), [
      "CREATE TABLE dim_kind (kind_id INTEGER PRIMARY KEY, kind_name VARCHAR)",
      "INSERT INTO dim_kind VALUES (1, 'a'), (2, 'b')",
    ]);
    await app.sources.run();
    viewer = await createUser(app, "viewer");
    editor = await createUser(app, "editor");
    source = (await sourceByPath(app, "finance/orders.csv")).id;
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

  test("a scan finds the file; its catalog is one table with the detected dialect", async () => {
    const s = await sourceByPath(app, "finance/orders.csv");
    expect(s).toMatchObject({ status: "ready", tableCount: 1, location: "data", format: "csv" });
    expect((await sourceByPath(app, "kinds.duckdb")).format).toBe("duckdb");
    const d = await detail();
    expect(d.catalog.tables).toMatchObject([{ schema: "main", name: "orders", rowCount: 3 }]);
    expect(d.csv.settings).toEqual({});
    expect(d.csv.dialect).toMatchObject({ delimiter: ",", header: true, encoding: "utf-8" });
    expect(d.csv.dialect.columns).toBeUndefined();
    const k = await readJson(
      await app.req(`/api/sources/${(await sourceByPath(app, "kinds.duckdb")).id}`, {
        cookie: app.admin,
      }),
    );
    expect(k.csv).toBeNull();
  });

  test("queries match the file, join other formats and leave it untouched", async () => {
    const before = state(file());
    const byNote = (await query({ dimensions: [D("note")], measures: [amount] })) as QueryResult;
    expect(byNote.rows as unknown[][]).toEqual(
      await direct(`SELECT note, sum(amount) FROM '${file()}' GROUP BY 1 ORDER BY 1`),
    );
    expect((await query({ dimensions: [kindName], measures: [amount] })).rows).toEqual([
      ["a", 10.5],
      ["b", 25],
    ]);
    expect(state(file())).toEqual(before);
  });

  test("hidden columns are withheld from the catalog and the dialect", async () => {
    const protect = (grants: unknown) =>
      app.req(`/api/sources/${source}/column-security`, {
        method: "PUT",
        json: { schema: "main", table: "orders", column: "note", grants },
        cookie: app.admin,
      });
    expect((await protect([])).status).toBe(200);
    try {
      const s = await app.req(`/api/sources/${source}`, { cookie: viewer });
      const text = await s.text();
      expect(text).not.toContain('"note"');
      expect(text).not.toContain("secret-");
      expect(JSON.parse(text).csv.dialect.delimiter).toBe(",");
    } finally {
      await protect(null);
    }
  });

  test("a changed file isn't served from cache", async () => {
    const spec = { measures: [amount] };
    await query(spec);
    expect((await query(spec)).cached).toBe(true);
    writeFileSync(file(), `${ORDERS}4,1,100,secret-d\n`);
    expect(await query(spec)).toMatchObject({ cached: false, rows: [[135.5]] });
    // A file still being written: the next scan reads the rows there are by then.
    await app.sources.run();
    expect((await sourceByPath(app, "finance/orders.csv")).status).toBe("ready");
    expect((await detail()).catalog.tables[0].rowCount).toBe(4);
    writeFileSync(file(), ORDERS);
    await app.sources.run();
  });

  test("a file that no longer fits the recorded types answers source_not_ready and rescans", async () => {
    writeFileSync(file(), `${ORDERS}4,1,oops,secret-z\n`);
    const scan = spyOn(app.sources, "requestScan");
    try {
      const r = await query({ measures: [amount] });
      expect(r.error.code).toBe("source_not_ready");
      expect(r.error.message).toContain("Line 5 has a value that doesn't fit");
      expect(r.error.message).not.toContain("amount");
      expect(JSON.stringify(r)).not.toContain("secret-z");
      expect(scan).toHaveBeenCalled();
    } finally {
      scan.mockRestore();
    }
    // The rescan detects the column as text now: a structural change.
    await app.sources.run();
    const d = await detail();
    expect(d.source.status).toBe("ready");
    expect(d.catalog.tables[0].columns[2]).toMatchObject({ name: "amount", type: "VARCHAR" });
    expect((await query({ measures: [amount] })).error.code).toBe("model_needs_review");
    writeFileSync(file(), ORDERS);
    await app.sources.run();
    expect((await sourceByPath(app, "finance/orders.csv")).status).toBe("ready");
  });

  test("an unusable recorded dialect sends the source to be read again", async () => {
    await app.sql`UPDATE source_catalogs SET csv_dialect = ${{ delimiter: "ab" }}::jsonb
                  WHERE source_id = ${source}`;
    const r = await query({ measures: [amount] });
    expect(r.error.code).toBe("source_not_ready");
    expect((await sourceByPath(app, "finance/orders.csv")).status).toBe("pending");
    await app.sources.run();
    expect((await query({ measures: [amount] })).rows).toEqual([[35.5]]);
  });

  test("only admins change valid settings of CSV sources", async () => {
    expect((await settings({ settings: {} }, viewer)).status).toBe(403);
    expect((await settings({ settings: {} }, editor)).status).toBe(403);
    for (const bad of [
      { delimiter: "ab" },
      { quote: "\n" },
      { delimiter: ";", quote: ";" },
      { skipRows: 5000 },
      { other: 1 },
    ])
      expect((await settings({ settings: bad })).status).toBe(400);
    const kinds = (await sourceByPath(app, "kinds.duckdb")).id;
    const [kindsBefore] = await app.sql`SELECT status, updated_at FROM sources WHERE id = ${kinds}`;
    expect((await settings({ settings: {} }, app.admin, kinds)).status).toBe(409);
    expect((await app.sql`SELECT status, updated_at FROM sources WHERE id = ${kinds}`)[0]).toEqual(
      kindsBefore,
    );
    expect(
      await app.sql`SELECT 1 FROM audit_log WHERE action = 'source.csv_settings'
                    AND target_id = ${kinds}`,
    ).toHaveLength(0);
    expect(
      (await settings({ settings: {} }, app.admin, "00000000-0000-4000-8000-000000000000")).status,
    ).toBe(404);
    expect((await detail()).csv.settings).toEqual({});
  });

  test("saved settings re-read the source, are audited, kept across rescans and bust the cache", async () => {
    const spec = { dimensions: [D("note")], measures: [amount] };
    const nulls = (r: QueryResult) => r.rows.filter((row) => row[0] === null).length;
    await query(spec);
    expect((await query(spec)).cached).toBe(true);
    const r = await settings({ settings: { nullString: "secret-a" } });
    expect(r.status).toBe(200);
    expect((await readJson(r)).source.status).toBe("pending");
    expect((await query(spec)).error.code).toBe("source_not_ready");
    await app.sources.run();
    const d = await detail();
    expect(d.source.status).toBe("ready");
    expect(d.csv).toMatchObject({
      settings: { nullString: "secret-a" },
      dialect: { nullString: "secret-a" },
    });
    const fresh = await query(spec);
    expect(fresh.cached).toBe(false);
    expect(nulls(fresh)).toBe(1);
    const [entry] = await app.sql`
      SELECT details, target_name FROM audit_log
      WHERE action = 'source.csv_settings' AND target_id = ${source}`;
    expect(entry).toEqual({
      target_name: "orders.csv",
      details: { settings: { nullString: "secret-a" } },
    });

    writeFileSync(file(), `${ORDERS}4,1,1.5,secret-a\n`);
    await app.sources.run();
    expect((await query(spec)).rows).toContainEqual([null, 12]);
    expect((await settings({ settings: {} })).status).toBe(200);
    writeFileSync(file(), ORDERS);
    await app.sources.run();
    expect(nulls(await query(spec))).toBe(0);
  });

  test("settings that rename columns change the fingerprint and need review", async () => {
    expect((await settings({ settings: { header: false } })).status).toBe(200);
    await app.sources.run();
    const d = await detail();
    expect(d.source.status).toBe("ready");
    expect(d.catalog.tables[0].columns.map((c: { name: string }) => c.name)).toEqual([
      "column0",
      "column1",
      "column2",
      "column3",
    ]);
    expect((await query({ measures: [amount] })).error.code).toBe("model_needs_review");
    expect((await settings({ settings: {} })).status).toBe(200);
    await app.sources.run();
    expect((await query({ measures: [amount] })).rows).toEqual([[35.5]]);
  });

  test("settings saved during an introspection discard its result", async () => {
    await app.sql`UPDATE sources SET status = 'pending' WHERE id = ${source}`;
    const [{ introspected_at: before }] =
      await app.sql`SELECT introspected_at FROM sources WHERE id = ${source}`;
    const opening = app.sources.openingOf.bind(app.sources);
    let saved: Promise<Response> | undefined;
    const spy = spyOn(app.sources, "openingOf").mockImplementation((row) => {
      // The introspection has read the row; an admin saves while its worker runs.
      saved = settings({ settings: { delimiter: "," } });
      return opening(row);
    });
    try {
      await app.sources.introspectOne(source);
    } finally {
      spy.mockRestore();
    }
    expect((await saved)?.status).toBe(200);
    const [after] = await app.sql`SELECT status, introspected_at FROM sources WHERE id = ${source}`;
    expect(after).toEqual({ status: "pending", introspected_at: before });
    await app.sources.run();
    expect((await detail()).source.status).toBe("ready");
    expect((await settings({ settings: {} })).status).toBe(200);
    await app.sources.run();
  });

  test("settings saved during an introspection that fails leave it pending, not in error", async () => {
    await app.sql`UPDATE sources SET status = 'pending' WHERE id = ${source}`;
    const opening = app.sources.openingOf.bind(app.sources);
    let saved: Promise<Response> | undefined;
    const spy = spyOn(app.sources, "openingOf").mockImplementation((row) => {
      saved = settings({ settings: { delimiter: "," } });
      return { ...opening(row), path: join(app.dataDir, "finance/gone.csv") };
    });
    try {
      await app.sources.introspectOne(source);
    } finally {
      spy.mockRestore();
    }
    expect((await saved)?.status).toBe(200);
    expect((await detail()).source).toMatchObject({ status: "pending", error: null });
    expect((await settings({ settings: {} })).status).toBe(200);
    await app.sources.run();
    expect((await detail()).source.status).toBe("ready");
  });

  test("a missing file keeps its settings and status", async () => {
    const away = `${file()}.away`;
    renameSync(file(), away);
    await app.sources.run();
    expect((await settings({ settings: { delimiter: "," } })).status).toBe(200);
    expect((await sourceByPath(app, "finance/orders.csv")).status).toBe("missing");
    renameSync(away, file());
    await app.sources.run();
    const d = await detail();
    expect(d.source.status).toBe("ready");
    expect(d.csv.settings).toEqual({ delimiter: "," });
    expect((await settings({ settings: {} })).status).toBe(200);
    await app.sources.run();
  });

  test("upload CSV and TSV; contents still decide DuckDB and Parquet", async () => {
    const parquet = join(mkdtempSync(join(tmpdir(), "quackui-csv-up-")), "p.parquet");
    await direct(`COPY (SELECT 1 AS a) TO '${parquet}' (FORMAT parquet)`);
    for (const [sent, body, kept, table, format] of [
      ["Budget 2025.csv", ORDERS, "Budget 2025.csv", "budget_2025", "csv"],
      ["Visits.TSV", "a\tb\n1\t2\n", "Visits.TSV", "visits", "csv"],
      ["data.csv", readFileSync(parquet), "data.csv.parquet", "data_csv", "parquet"],
    ] as const) {
      const r = await upload(app, sent, body);
      expect(r.status).toBe(201);
      const { source: s } = await readJson(r);
      expect(s).toMatchObject({ name: kept, location: "uploads", format });
      expect(existsSync(join(app.uploadsDir, s.id, kept))).toBe(true);
      await app.sources.run();
      const d = await readJson(await app.req(`/api/sources/${s.id}`, { cookie: app.admin }));
      expect(d.source.status).toBe("ready");
      expect(d.catalog.tables.map((t: { name: string }) => t.name)).toEqual([table]);
      const del = await app.req(`/api/sources/${s.id}`, { method: "DELETE", cookie: app.admin });
      expect(del.status).toBe(204);
    }
  });

  test("uploads that aren't CSV by name, or can't be read, leave nothing behind", async () => {
    const before = (await listSources(app)).length;
    for (const [name, body, why] of [
      ["notes.txt", "id,name\n1,a\n", "CSV files must end in .csv or .tsv"],
      [
        "bad.csv",
        Buffer.from([0x61, 0x2c, 0x62, 0x0a, 0xff, 0xfe, 0xfd, 0x2c, 0x80, 0x0a]),
        "could not be opened as a CSV file",
      ],
    ] as const) {
      const r = await upload(app, name, body);
      expect(r.status).toBe(400);
      expect((await readJson(r)).error.message).toContain(why);
    }
    expect((await upload(app, "x.csv", ORDERS, editor)).status).toBe(403);
    expect(readdirSync(app.uploadsDir).filter((f) => f !== ".incoming")).toEqual([]);
    expect(readdirSync(join(app.uploadsDir, ".incoming"))).toEqual([]);
    expect((await listSources(app)).length).toBe(before);
  });
});
