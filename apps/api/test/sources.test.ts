import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CATALOG_EVIDENCE_VERSION } from "@quackui/shared";
import { sanitizeUploadName } from "../src/sources/routes.ts";
import { SourcesService, sweepIncoming } from "../src/sources/service.ts";
import {
  createUser,
  listSources,
  makeDb,
  type SourcesApp,
  sampleFiles,
  sourceByPath,
  startSourcesApp,
  upload,
} from "./fixtures.ts";
import { hasDb, readJson } from "./harness.ts";

test("upload names are sanitised", () => {
  expect(sanitizeUploadName("Sales 2024.duckdb", "duckdb")).toBe("Sales 2024.duckdb");
  expect(sanitizeUploadName("../../etc/passwd", "duckdb")).toBe("passwd.duckdb");
  expect(sanitizeUploadName(".hidden.db", "duckdb")).toBe("hidden.db");
  expect(sanitizeUploadName("", "duckdb")).toBe("upload.duckdb");
  expect(sanitizeUploadName(`${"x".repeat(300)}.duckdb`, "duckdb")).toHaveLength(200);
  expect(sanitizeUploadName("Orders [1]*.PARQUET", "parquet")).toBe("Orders _1__.PARQUET");
  expect(sanitizeUploadName("", "parquet")).toBe("upload.parquet");
  // The contents decide, whatever the name claims.
  expect(sanitizeUploadName("data.duckdb", "parquet")).toBe("data.duckdb.parquet");
  expect(sanitizeUploadName("data.parquet", "duckdb")).toBe("data.parquet.duckdb");
  expect(sanitizeUploadName("x".repeat(300), "parquet")).toMatch(/^x{192}\.parquet$/);
});

test("the incoming sweep removes only old partial uploads", () => {
  const dir = mkdtempSync(join(tmpdir(), "quackui-sweep-"));
  const inc = join(dir, ".incoming");
  require("node:fs").mkdirSync(inc);
  writeFileSync(join(inc, "old"), "x");
  writeFileSync(join(inc, "new"), "x");
  const past = new Date(Date.now() - 2 * 3600_000);
  require("node:fs").utimesSync(join(inc, "old"), past, past);
  expect(sweepIncoming(dir)).toBe(1);
  expect(readdirSync(inc)).toEqual(["new"]);
});

describe.skipIf(!hasDb)("sources", () => {
  let app: SourcesApp;
  beforeAll(async () => {
    app = await startSourcesApp({ QUACKUI_SAMPLES: "false" });
    await app.sources.run();
  });
  afterAll(() => app.close());

  test("a scan registers and introspects the data folder (samples disabled)", async () => {
    const list = await readJson(await app.req("/api/sources", { cookie: app.admin }));
    expect(list.scanning).toBe(false);
    const byPath = Object.fromEntries(
      list.sources.map((s: { relativePath: string }) => [s.relativePath, s]),
    );
    expect(byPath["samples/retail.duckdb"]).toMatchObject({
      status: "ready",
      tableCount: 8,
      location: "data",
    });
    expect(byPath["samples/web_analytics.duckdb"]).toMatchObject({
      status: "ready",
      tableCount: 2,
    });
  });

  test("source detail has the catalog and statistics", async () => {
    const s = await sourceByPath(app, "samples/retail.duckdb");
    const d = await readJson(await app.req(`/api/sources/${s.id}`, { cookie: app.admin }));
    const sales = d.catalog.tables.find((t: { name: string }) => t.name === "sales");
    expect(sales.columns.map((c: { name: string }) => c.name)).toContain("unit_price");
    expect(sales.foreignKeys.some((f: { refTable: string }) => f.refTable === "dim_product")).toBe(
      true,
    );
    expect(d.stats.columns["main.dim_product"].product_id.unique).toBe(true);
  });

  test("missing files are kept and come back when the file reappears", async () => {
    const file = join(app.dataDir, "samples/web_analytics.duckdb");
    renameSync(file, `${file}.away`);
    await app.sources.run();
    const gone = await sourceByPath(app, "samples/web_analytics.duckdb");
    expect(gone.status).toBe("missing");
    const kept = await readJson(await app.req(`/api/sources/${gone.id}`, { cookie: app.admin }));
    expect(kept.catalog.tables).toHaveLength(2);
    renameSync(`${file}.away`, file);
    await app.sources.run();
    const back = await sourceByPath(app, "samples/web_analytics.duckdb");
    expect(back.status).toBe("ready");
    expect(back.id).toBe(gone.id);
  });

  test("a modified file is introspected again", async () => {
    const file = join(app.dataDir, "small.duckdb");
    await makeDb(file, ["CREATE TABLE a (id INTEGER PRIMARY KEY, v DOUBLE)"]);
    await app.sources.run();
    const first = await sourceByPath(app, "small.duckdb");
    expect(first).toMatchObject({ status: "ready", tableCount: 1 });
    await makeDb(file, ["CREATE TABLE b (id INTEGER)"]);
    await app.sources.run();
    const second = await sourceByPath(app, "small.duckdb");
    expect(second.tableCount).toBe(2);
    expect(second.fingerprint).not.toBe(first.fingerprint);
  });

  test("an errored source is retried on the next scan even if unchanged", async () => {
    const s = await sourceByPath(app, "small.duckdb");
    await app.sql`UPDATE sources SET status = 'error', error = 'locked by another process' WHERE id = ${s.id}`;
    await app.sources.run();
    expect(await sourceByPath(app, "small.duckdb")).toMatchObject({ status: "ready", error: null });
  });

  test("an evidence upgrade preserves unchanged size, mtime and fingerprint, including after a retry", async () => {
    const file = join(app.dataDir, "upgrade.duckdb");
    await makeDb(file, [
      "CREATE TABLE sales (customer_country VARCHAR, customer_region VARCHAR, net_amount DOUBLE)",
      "INSERT INTO sales VALUES ('CA', 'West', 45.5)",
    ]);
    await app.sources.run();
    const before = await sourceByPath(app, "upgrade.duckdb");
    const fileBefore = statSync(file);
    const ageEvidence = () => app.sql`
      UPDATE source_catalogs SET stats = (stats #>> '{}')::jsonb - 'evidenceVersion' - 'dependencies' ||
        '{"dependencies":[]}'::jsonb WHERE source_id = ${before.id}`;
    const readDetail = async () =>
      readJson(await app.req(`/api/sources/${before.id}`, { cookie: app.admin }));

    await ageEvidence();
    expect((await readDetail()).stats.evidenceVersion).toBeUndefined();
    const failing = new SourcesService(
      app.sql,
      { dataDir: app.dataDir, uploadsDir: app.uploadsDir },
      { introspectTimeoutMs: 0 },
    );
    await failing.run();
    const failed = await readDetail();
    expect(failed.source).toMatchObject({
      status: "error",
      error: "timed out",
      fingerprint: before.fingerprint,
    });
    expect(failed.catalog.tables).toHaveLength(1);
    expect(failed.stats.evidenceVersion).toBeUndefined();

    expect((await app.req("/api/sources/scan", { method: "POST", cookie: app.admin })).status).toBe(
      202,
    );
    await app.sources.run();
    const { source, stats } = await readDetail();
    expect(source).toMatchObject({
      status: "ready",
      error: null,
      fingerprint: before.fingerprint,
      sizeBytes: before.sizeBytes,
    });
    expect(stats.evidenceVersion).toBe(CATALOG_EVIDENCE_VERSION);
    expect(stats.dependencies).toContainEqual(
      expect.objectContaining({ child: "customer_region", parent: "customer_country" }),
    );
    expect(statSync(file).mtimeMs).toBe(fileBefore.mtimeMs);
    expect(statSync(file).size).toBe(fileBefore.size);
  });

  describe("refreshing a changed ready source", () => {
    const file = (name: string) => join(app.dataDir, name);
    const folders = () => ({ dataDir: app.dataDir, uploadsDir: app.uploadsDir });
    const status = async (path: string) => (await sourceByPath(app, path)).status;
    const flagged = async (path: string): Promise<boolean> =>
      (await app.sql`SELECT needs_refresh FROM sources WHERE relative_path = ${path}`)[0]
        .needs_refresh;
    const rows = async (path: string) => {
      const { id } = await sourceByPath(app, path);
      const d = await readJson(await app.req(`/api/sources/${id}`, { cookie: app.admin }));
      return d.catalog.tables[0].rowCount;
    };

    /** Scan, calling `before` ahead of each introspection; returns the paths introspected. */
    async function scan(
      before: (path: string) => unknown = () => {},
      statistics = new SourcesService(app.sql, folders()),
    ) {
      const seen: string[] = [];
      class Watched extends SourcesService {
        override async introspectOne(id: string) {
          const [row] = await app.sql`SELECT relative_path FROM sources WHERE id = ${id}`;
          seen.push(row.relative_path);
          await before(row.relative_path);
          return statistics.introspectOne(id);
        }
      }
      await new Watched(app.sql, folders()).run();
      return seen;
    }

    beforeAll(async () => {
      for (const name of ["r1.duckdb", "r2.duckdb"])
        await makeDb(file(name), ["CREATE TABLE t (id INTEGER)", "INSERT INTO t VALUES (1)"]);
      await app.sources.run();
    });
    afterAll(async () => {
      for (const name of ["r1.duckdb", "r2.duckdb"]) rmSync(file(name), { force: true });
      await app.sources.run();
    });

    test("the same structure stays ready with the last catalog until the new one is in", async () => {
      const { fingerprint } = await sourceByPath(app, "r1.duckdb");
      await makeDb(file("r1.duckdb"), ["INSERT INTO t VALUES (2)"]);
      const during: unknown[] = [];
      await scan(async (path) => during.push([path, await status(path), await rows(path)]));
      expect(during).toEqual([["r1.duckdb", "ready", 1]]);
      expect(await sourceByPath(app, "r1.duckdb")).toMatchObject({ status: "ready", fingerprint });
      expect(await rows("r1.duckdb")).toBe(2);
      expect(await scan()).toEqual([]);
    });

    test("a changed structure is pending, and goes before refreshes", async () => {
      await makeDb(file("r1.duckdb"), ["INSERT INTO t VALUES (3)"]);
      await makeDb(file("r2.duckdb"), ["CREATE TABLE u (id INTEGER)"]);
      const during: unknown[] = [];
      await scan(async (path) =>
        during.push([path, await status("r1.duckdb"), await status("r2.duckdb")]),
      );
      expect(during).toEqual([
        ["r2.duckdb", "ready", "pending"],
        ["r1.duckdb", "ready", "ready"],
      ]);
      expect((await sourceByPath(app, "r2.duckdb")).tableCount).toBe(2);
    });

    test("an interrupted refresh is done by the next scan, structure check included", async () => {
      await makeDb(file("r1.duckdb"), ["INSERT INTO t VALUES (4)"]);
      class Stopped extends SourcesService {
        override async introspectOne() {} // the API stops before any introspection
      }
      const stopped = new Stopped(app.sql, folders());
      await stopped.run();
      expect([await status("r1.duckdb"), await flagged("r1.duckdb")]).toEqual(["ready", true]);
      await stopped.run(); // the file didn't change again
      expect(await flagged("r1.duckdb")).toBe(true);
      await app.sql`UPDATE sources SET fingerprint = 'old' WHERE relative_path = 'r1.duckdb'`;
      let during = "";
      await scan(async (path) => {
        during = await status(path);
      });
      expect(during).toBe("pending");
      expect([await status("r1.duckdb"), await flagged("r1.duckdb")]).toEqual(["ready", false]);
      expect(await rows("r1.duckdb")).toBe(4);
    });

    test("a refresh that throws is an error and doesn't stop the others", async () => {
      for (const name of ["r1.duckdb", "r2.duckdb"])
        await makeDb(file(name), ["INSERT INTO t VALUES (40)"]);
      const seen = await scan((path) => {
        if (path === "r1.duckdb") throw new Error("can't be stored");
      });
      expect(seen).toEqual(["r1.duckdb", "r2.duckdb"]);
      expect(await sourceByPath(app, "r1.duckdb")).toMatchObject({
        status: "error",
        error: "can't be stored",
      });
      expect([await status("r2.duckdb"), await flagged("r2.duckdb")]).toEqual(["ready", false]);
      await scan();
      expect(await status("r1.duckdb")).toBe("ready");
      await makeDb(file("r1.duckdb"), ["DELETE FROM t WHERE id = 40"]);
      await scan();
    });

    test("a file that disappears before its refresh comes back through pending", async () => {
      await app.sql`UPDATE sources SET needs_refresh = true WHERE relative_path = 'r1.duckdb'`;
      renameSync(file("r1.duckdb"), `${file("r1.duckdb")}.away`);
      expect(await scan()).toEqual([]);
      expect(await status("r1.duckdb")).toBe("missing");
      renameSync(`${file("r1.duckdb")}.away`, file("r1.duckdb"));
      expect(await scan()).toEqual(["r1.duckdb"]);
      expect([await status("r1.duckdb"), await flagged("r1.duckdb")]).toEqual(["ready", false]);
    });

    test("failed statistics are an error that keeps the last catalog and is retried", async () => {
      await makeDb(file("r1.duckdb"), ["INSERT INTO t VALUES (5)"]);
      let during = "";
      await scan(
        async (path) => {
          during = await status(path);
        },
        new SourcesService(app.sql, folders(), { introspectTimeoutMs: 0 }),
      );
      expect(during).toBe("ready");
      expect(await sourceByPath(app, "r1.duckdb")).toMatchObject({
        status: "error",
        error: "timed out",
      });
      expect(await rows("r1.duckdb")).toBe(4);
      expect(await scan()).toEqual(["r1.duckdb"]);
      expect(await status("r1.duckdb")).toBe("ready");
      expect(await rows("r1.duckdb")).toBe(5);
    });

    test("a file that can't be opened is an error; one that isn't a data file is missing", async () => {
      const good = readFileSync(file("r1.duckdb"));
      const broken = Buffer.concat([good.subarray(0, 4096), Buffer.alloc(8192, 0xff)]);
      writeFileSync(file("r1.duckdb"), broken);
      let during = "";
      await scan(async (path) => {
        during = await status(path);
      });
      expect([during, await status("r1.duckdb")]).toEqual(["pending", "error"]);
      expect(await scan()).toEqual(["r1.duckdb"]);
      writeFileSync(file("r1.duckdb"), "no longer a database");
      expect(await scan()).toEqual([]);
      expect(await status("r1.duckdb")).toBe("missing");
    });
  });

  test("a corrupt file goes to error without affecting the others", async () => {
    const good = readFileSync(join(app.dataDir, "small.duckdb"));
    writeFileSync(
      join(app.dataDir, "broken.duckdb"),
      Buffer.concat([good.subarray(0, 4096), Buffer.alloc(8192, 0xff)]),
    );
    await app.sources.run();
    const broken = await sourceByPath(app, "broken.duckdb");
    expect(broken.status).toBe("error");
    expect(broken.error).toBeTruthy();
    expect((await sourceByPath(app, "samples/retail.duckdb")).status).toBe("ready");
    rmSync(join(app.dataDir, "broken.duckdb"));
  });

  test("a file swapped for an escaping symlink before introspection is refused", async () => {
    const outside = mkdtempSync(join(tmpdir(), "quackui-outside-"));
    const file = join(app.dataDir, "swap.duckdb");
    await makeDb(file, ["CREATE TABLE s (id INTEGER)"]);
    await app.sources.run();
    const s = await sourceByPath(app, "swap.duckdb");
    copyFileSync(file, join(outside, "secret.duckdb"));
    rmSync(file);
    symlinkSync(join(outside, "secret.duckdb"), file);
    await app.sql`UPDATE sources SET status = 'pending' WHERE id = ${s.id}`;
    await app.sources.introspectOne(s.id);
    const after = await sourceByPath(app, "swap.duckdb");
    expect(after.status).toBe("error");
    expect(after.error).toContain("outside");
    rmSync(file);
  });

  test("viewers see only sources behind models they use; editors and viewers cannot mutate", async () => {
    const viewer = await createUser(app, "viewer");
    const editor = await createUser(app, "editor");
    const s = await sourceByPath(app, "samples/retail.duckdb");
    const list = await app.req("/api/sources", { cookie: viewer });
    expect(list.status).toBe(200);
    expect((await readJson(list)).sources).toEqual([]);
    expect((await app.req(`/api/sources/${s.id}`, { cookie: viewer })).status).toBe(404);
    for (const cookie of [viewer, editor]) {
      expect((await app.req("/api/sources/scan", { method: "POST", cookie })).status).toBe(403);
      expect((await app.req(`/api/sources/${s.id}`, { method: "DELETE", cookie })).status).toBe(
        403,
      );
      expect((await upload(app, "x.duckdb", "x", cookie)).status).toBe(403);
    }
  });

  test("ids only: paths and non-uuids are rejected; data-folder sources can't be deleted", async () => {
    expect(
      (await app.req("/api/sources/samples%2Fretail.duckdb", { cookie: app.admin })).status,
    ).toBe(404);
    expect(
      (await app.req("/api/sources/..%2F..%2Fetc%2Fpasswd", { cookie: app.admin })).status,
    ).toBe(404);
    expect((await app.req("/api/sources/not-a-uuid", { cookie: app.admin })).status).toBe(404);
    const s = await sourceByPath(app, "samples/retail.duckdb");
    expect(
      (await app.req(`/api/sources/${s.id}`, { method: "DELETE", cookie: app.admin })).status,
    ).toBe(409);
    expect((await app.req("/api/sources/scan", { method: "POST", cookie: app.admin })).status).toBe(
      202,
    );
    await app.sources.run();
  });

  test("upload, browse, lose and delete an uploaded database", async () => {
    const r = await upload(
      app,
      "Sales 2024.duckdb",
      readFileSync(join(await sampleFiles(), "web_analytics.duckdb")),
    );
    expect(r.status).toBe(201);
    const { source } = await readJson(r);
    expect(source).toMatchObject({
      name: "Sales 2024.duckdb",
      location: "uploads",
      status: "pending",
    });
    expect(existsSync(join(app.uploadsDir, source.id, "Sales 2024.duckdb"))).toBe(true);
    await app.sources.run();
    const ready = (await listSources(app)).find((x) => x.id === source.id);
    expect(ready).toMatchObject({ status: "ready", tableCount: 2 });

    rmSync(join(app.uploadsDir, source.id, "Sales 2024.duckdb"));
    await app.sources.run();
    expect((await listSources(app)).find((x) => x.id === source.id)?.status).toBe("missing");

    expect(
      (await app.req(`/api/sources/${source.id}`, { method: "DELETE", cookie: app.admin })).status,
    ).toBe(204);
    expect((await listSources(app)).some((x) => x.id === source.id)).toBe(false);
    expect(existsSync(join(app.uploadsDir, source.id))).toBe(false);
  });

  test("a failed scan request returns the registered source and retries the same upload", async () => {
    app.sources.enqueue = async () => {
      throw new Error("queue unavailable");
    };
    let registeredId: string;
    try {
      const response = await upload(
        app,
        "retry-scan.duckdb",
        readFileSync(join(app.dataDir, "small.duckdb")),
      );
      expect(response.status).toBe(201);
      const { source, scanWarning } = await readJson(response);
      registeredId = source.id;
      expect(scanWarning).toMatch(/scan could not be queued/i);
      expect(source.status).toBe("pending");
      expect((await listSources(app)).filter((x) => x.name === "retry-scan.duckdb")).toMatchObject([
        { id: source.id, status: "pending" },
      ]);
    } finally {
      app.sources.enqueue = undefined;
    }
    expect((await app.req("/api/sources/scan", { method: "POST", cookie: app.admin })).status).toBe(
      202,
    );
    await app.sources.run();
    const matches = (await listSources(app)).filter((x) => x.name === "retry-scan.duckdb");
    expect(matches).toMatchObject([{ id: registeredId, status: "ready" }]);
    expect(
      (await app.req(`/api/sources/${registeredId}`, { method: "DELETE", cookie: app.admin }))
        .status,
    ).toBe(204);
  });

  test("disconnecting during a transfer cleans its partial file without registering a source", async () => {
    const before = await listSources(app);
    const database = readFileSync(join(app.dataDir, "small.duckdb"));
    const { hostname, host, port } = new URL(app.base);
    const socket = createConnection({ host: hostname, port: Number(port) });
    socket.on("error", () => {});
    const incoming = join(app.uploadsDir, ".incoming");
    socket.write(
      [
        "POST /api/sources/upload?name=interrupted.duckdb HTTP/1.1",
        `Host: ${host}`,
        `Origin: ${app.base}`,
        `Cookie: ${app.admin}`,
        "Content-Type: application/octet-stream",
        `Content-Length: ${database.length * 2}`,
        "",
        "",
      ].join("\r\n"),
    );
    socket.write(database);
    const waitForFiles = async (count: number) => {
      for (let i = 0; i < 100 && readdirSync(incoming).length !== count; i++) await Bun.sleep(10);
      expect(readdirSync(incoming)).toHaveLength(count);
    };
    try {
      await waitForFiles(1);
    } finally {
      socket.destroy();
    }
    await waitForFiles(0);
    expect((await listSources(app)).map((s) => s.id)).toEqual(before.map((s) => s.id));
    const retry = await upload(app, "interrupted.duckdb", database);
    expect(retry.status).toBe(201);
    const { source } = await readJson(retry);
    await app.sources.run();
    expect(
      (await app.req(`/api/sources/${source.id}`, { method: "DELETE", cookie: app.admin })).status,
    ).toBe(204);
  });

  test("an upload directory replaced by an escaping symlink is refused", async () => {
    const r = await upload(app, "dir.duckdb", readFileSync(join(app.dataDir, "small.duckdb")));
    const { source } = await readJson(r);
    await app.sources.run();
    const outside = mkdtempSync(join(tmpdir(), "quackui-outside-"));
    await makeDb(join(outside, "dir.duckdb"), ["CREATE TABLE secret (id INTEGER)"]);
    rmSync(join(app.uploadsDir, source.id), { recursive: true });
    symlinkSync(outside, join(app.uploadsDir, source.id));
    await app.sql`UPDATE sources SET status = 'pending' WHERE id = ${source.id}`;
    await app.sources.introspectOne(source.id);
    const after = (await listSources(app)).find((x) => x.id === source.id);
    expect(after.status).toBe("error");
    expect(after.error).toContain("outside");
    // A scan treats it as gone rather than reading it.
    await app.sources.run();
    expect((await listSources(app)).find((x) => x.id === source.id).status).toBe("missing");
    rmSync(join(app.uploadsDir, source.id));
    expect(
      (await app.req(`/api/sources/${source.id}`, { method: "DELETE", cookie: app.admin })).status,
    ).toBe(204);
  });

  test("uppercase ids address the same upload and delete its files", async () => {
    const { source } = await readJson(
      await upload(app, "upper.duckdb", readFileSync(join(app.dataDir, "small.duckdb"))),
    );
    await app.sources.run();
    const upper = source.id.toUpperCase();
    expect((await app.req(`/api/sources/${upper}`, { cookie: app.admin })).status).toBe(200);
    expect(
      (await app.req(`/api/sources/${upper}`, { method: "DELETE", cookie: app.admin })).status,
    ).toBe(204);
    expect(existsSync(join(app.uploadsDir, source.id))).toBe(false);
  });

  test("a file that is not DuckDB is rejected and leaves nothing behind", async () => {
    const before = (await listSources(app)).length;
    const r = await upload(app, "data.duckdb", "id,name\n1,a\n");
    expect(r.status).toBe(400);
    expect((await readJson(r)).error.message).toContain("not a DuckDB");
    expect(readdirSync(app.uploadsDir).filter((f) => f !== ".incoming")).toEqual([]);
    expect(readdirSync(join(app.uploadsDir, ".incoming"))).toEqual([]);
    expect((await listSources(app)).length).toBe(before);
  });
});

describe.skipIf(!hasDb)("scan state", () => {
  let app: SourcesApp;
  beforeAll(async () => {
    app = await startSourcesApp({}, false);
  });
  afterAll(() => app.close());

  test("a queued scan reads as scanning until a run that started after it finishes", async () => {
    // Stand-in for pg-boss: the request is queued but nothing runs it yet.
    app.sources.enqueue = async () => {};
    expect((await readJson(await app.req("/api/sources", { cookie: app.admin }))).scanning).toBe(
      false,
    );
    expect((await app.req("/api/sources/scan", { method: "POST", cookie: app.admin })).status).toBe(
      202,
    );
    expect((await readJson(await app.req("/api/sources", { cookie: app.admin }))).scanning).toBe(
      true,
    );
    await app.sources.run();
    expect((await readJson(await app.req("/api/sources", { cookie: app.admin }))).scanning).toBe(
      false,
    );
    app.sources.enqueue = undefined;
  });
});

describe.skipIf(!hasDb)("upload limits", () => {
  let app: SourcesApp;
  beforeAll(async () => {
    app = await startSourcesApp({ QUACKUI_MAX_UPLOAD_MB: "1" }, false);
  });
  afterAll(() => app.close());

  test("uploads over the limit are 413 and leave no file", async () => {
    const big = new Uint8Array(2 * 1024 * 1024);
    const r = await upload(app, "big.duckdb", big);
    expect(r.status).toBe(413);
    // Streamed (no content-length): the handler counts bytes itself.
    const stream = new ReadableStream({
      start(c) {
        for (let i = 0; i < 4; i++) c.enqueue(new Uint8Array(512 * 1024));
        c.close();
      },
    });
    const r2 = await upload(app, "big.duckdb", stream);
    expect(r2.status).toBe(413);
    expect(readdirSync(app.uploadsDir).filter((f) => f !== ".incoming")).toEqual([]);
    const inc = join(app.uploadsDir, ".incoming");
    expect(existsSync(inc) ? readdirSync(inc) : []).toEqual([]);
  });
});
