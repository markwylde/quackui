import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { copyFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONDITIONAL_PALETTE } from "@quackui/report";
import {
  decodeExportNotices,
  EXPORT_NOTICES_HEADER,
  type ModelDefinition,
  type RenderPayload,
} from "@quackui/shared";
import ExcelJS from "exceljs";
import * as rowAccess from "../src/access/rows.ts";
import type { PdfRenderer } from "../src/export/renderer.ts";
import { HttpError } from "../src/http.ts";
import {
  createUser,
  reviewAll,
  type SourcesApp,
  sharedFolder,
  shareModel,
  sourceByPath,
  startSourcesApp,
} from "./fixtures.ts";
import { hasDb, readJson, settlePasswords } from "./harness.ts";

const D = (t: string, c: string) => `d:retail.main.${t}.${c}`;
const M = (t: string, c: string, a: string) => `m:retail.main.${t}.${c}.${a}`;
const category = D("dim_product", "category");
const country = D("dim_customer", "country");
const year = D("dim_date", "year");
const qty = M("sales", "quantity", "sum");
const UK = "United Kingdom";

const until = async <T>(fn: () => Promise<T | null | undefined | false> | T, ms = 20_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out waiting");
    await Bun.sleep(50);
  }
};

const definition = {
  filters: [
    { id: "p1", field: year, op: "eq", values: [], prompt: { label: "Year", required: false } },
  ],
  blocks: [
    {
      id: "t",
      type: "table",
      title: "Sales / category",
      columns: [{ field: category, label: "=Category" }, { field: year }, { field: qty }],
      sort: [{ field: qty, dir: "desc" }],
      pageSize: 10,
      layout: { x: 0, y: 0, w: 400, h: 300 },
    },
    {
      id: "x",
      type: "crosstab",
      title: "By year",
      rows: [category],
      columns: [year],
      measures: [qty],
      totals: { rows: true, columns: true, grand: true },
      layout: { x: 0, y: 400, w: 400, h: 300 },
    },
    {
      id: "c",
      type: "chart",
      title: "Chart",
      chart: "column",
      category: category,
      measures: [qty],
      layout: { x: 500, y: 0, w: 400, h: 300 },
    },
  ],
};

async function sheets(res: { arrayBuffer(): Promise<ArrayBuffer> }) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await res.arrayBuffer()) as ArrayBuffer);
  const out: Record<string, unknown[][]> = {};
  for (const ws of wb.worksheets) {
    const rows: unknown[][] = [];
    ws.eachRow((r) => {
      rows.push((r.values as unknown[]).slice(1));
    });
    out[ws.name] = rows;
  }
  return out;
}

const noticesOf = (res: Response) => decodeExportNotices(res.headers.get(EXPORT_NOTICES_HEADER));

describe.skipIf(!hasDb)("report export", () => {
  let app: SourcesApp;
  let viewer: string;
  let editor: string;
  let limited: string;
  let outsider: string;
  let modelId: string;
  let reportId: string;
  let privateReport: string;
  let calendar: { id: string; levels: string[] };
  let rendered: RenderPayload[] = [];
  let renderer: PdfRenderer = async (payload) => {
    rendered.push(payload);
    return new TextEncoder().encode("%PDF-1.7 fake");
  };

  const exportReport = (body: object, cookie = viewer, id = reportId) =>
    app.req(`/api/reports/${id}/export`, { json: body, cookie });
  const exportRun = (id: string, body: object, cookie = viewer) =>
    app.req(`/api/runs/${id}/export`, { json: body, cookie });
  const errorOf = async (res: Response) => (await readJson(res)).error;

  beforeAll(async () => {
    app = await startSourcesApp(
      { QUACKUI_EXPORT_CONCURRENCY: "1", QUACKUI_EXPORT_QUEUE: "0" },
      true,
      { jobs: true, renderer: (p, o) => renderer(p, o) },
    );
    await app.sources.run();
    viewer = await createUser(app, "viewer");
    editor = await createUser(app, "editor");
    outsider = await createUser(app, "viewer");
    const retail = await sourceByPath(app, "samples/retail.duckdb");
    const d = await readJson(
      await app.req("/api/models/draft", {
        json: { sources: [{ sourceId: retail.id }] },
        cookie: app.admin,
      }),
    );
    const model = reviewAll(d.definition) as ModelDefinition;
    const m = await app.req("/api/models", {
      json: { name: "Retail", sources: d.sources, definition: model },
      cookie: app.admin,
    });
    modelId = (await readJson(m)).model.id;
    calendar = model.hierarchies.find((h) => h.levels[0] === year) as typeof calendar;
    expect(calendar).toBeTruthy();
    await shareModel(app, modelId);
    const team = await sharedFolder(app, "Team", "view");
    const r = await app.req("/api/reports", {
      json: { name: "Sales report", modelId, folderId: team, definition },
      cookie: app.admin,
    });
    expect(r.status).toBe(201);
    reportId = (await readJson(r)).report.id;
    const p = await app.req("/api/reports", {
      json: { name: "Mine", modelId, definition },
      cookie: editor,
    });
    privateReport = (await readJson(p)).report.id;

    // A viewer whose rows are limited to the UK.
    const email = `limited-${crypto.randomUUID().slice(0, 8)}@x.io`;
    const u = await readJson(
      await app.req("/api/users", {
        json: { email, displayName: "Limited", role: "viewer", password: "password-123" },
        cookie: app.admin,
      }),
    );
    await settlePasswords(app.sql);
    limited = (await app.login(email, "password-123")).cookie ?? "";
    const g = await readJson(
      await app.req("/api/groups", { json: { name: "UK" }, cookie: app.admin }),
    );
    await app.req(`/api/groups/${g.group.id}/members`, {
      json: { userId: u.user.id },
      cookie: app.admin,
    });
    const free = await readJson(
      await app.req("/api/groups", { json: { name: "All rows" }, cookie: app.admin }),
    );
    await app.req(`/api/models/${modelId}/row-rules/${g.group.id}`, {
      method: "PUT",
      json: { conditions: [{ dimension: country, values: [UK] }] },
      cookie: app.admin,
    });
    await app.req(`/api/models/${modelId}/row-rules/${free.group.id}`, {
      method: "PUT",
      json: { unrestricted: true },
      cookie: app.admin,
    });
    // Everyone else in the unrestricted group.
    for (const cookie of [viewer, editor, outsider]) {
      const me = await readJson(await app.req("/api/auth/me", { cookie }));
      await app.req(`/api/groups/${free.group.id}/members`, {
        json: { userId: me.user.id },
        cookie: app.admin,
      });
    }
    const sec = await app.req(`/api/models/${modelId}/row-security`, {
      method: "PUT",
      json: { enabled: true },
      cookie: app.admin,
    });
    expect(sec.status).toBe(200);
  }, 120_000);
  afterAll(() => app?.close());

  describe("access", () => {
    test("a report the caller can't see is 404 and runs no query", async () => {
      const spy = spyOn(app.queries, "execute");
      try {
        expect((await exportReport({ format: "xlsx" }, outsider, privateReport)).status).toBe(404);
        expect(
          (await exportReport({ format: "xlsx" }, viewer, "00000000-0000-0000-0000-000000000000"))
            .status,
        ).toBe(404);
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });

    test("a viewer submitting a changed definition is refused with 403", async () => {
      const draft = { ...definition, blocks: definition.blocks.slice(0, 1) };
      const res = await exportReport({ format: "xlsx", definition: draft });
      expect(res.status).toBe(403);
      // The saved definition itself is fine.
      expect((await exportReport({ format: "csv", blockId: "t", definition })).status).toBe(200);
    });

    test("an editor's draft is used and validated against the model", async () => {
      const draft = {
        ...definition,
        blocks: [{ ...definition.blocks[0], title: "Draft title" }],
      };
      const ok = await exportReport({ format: "xlsx", definition: draft }, editor, privateReport);
      expect(ok.status).toBe(200);
      expect(Object.keys(await sheets(ok))).toEqual(["Information", "Draft title"]);
      const bad = {
        ...definition,
        blocks: [{ ...definition.blocks[0], columns: ["d:nope"] }],
      };
      const res = await exportReport({ format: "xlsx", definition: bad }, editor, privateReport);
      expect(res.status).toBe(400);
      expect((await errorOf(res)).code).toBe("invalid_report");
    });

    test("a row-limited caller gets only their rows, and is told", async () => {
      const csv = await exportReport({ format: "csv", blockId: "t" }, limited);
      expect(csv.status).toBe(200);
      expect(noticesOf(csv).map((n) => n.code)).toContain("rows_limited");
      const book = await sheets(await exportReport({ format: "xlsx" }, limited));
      expect(JSON.stringify(book.Information)).toContain("Limited by your data access");
      // Their total is the UK total, not everyone's.
      const total = async (cookie: string) => {
        const r = await app.req(`/api/models/${modelId}/query`, {
          json: { spec: { measures: [qty] } },
          cookie,
        });
        return (await readJson(r)).rows[0][0];
      };
      const sum = (rows: unknown[][]) =>
        rows.slice(1).reduce((s, r) => s + Number(r.at(-1) ?? 0), 0);
      expect(sum(book["Sales category"] as unknown[][])).toBe(await total(limited));
      expect(await total(limited)).toBeLessThan(await total(viewer));
    });
  });

  describe("files", () => {
    test("a table as CSV: every row, in sort order, guarded header", async () => {
      const res = await exportReport({ format: "csv", blockId: "t" });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
      expect(res.headers.get("content-disposition")).toContain(
        `filename="Sales report - Sales category.csv"`,
      );
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
      const text = new TextDecoder().decode(bytes);
      expect(text.startsWith(`"'=Category",`)).toBe(true);
      const lines = text.trim().split("\r\n").slice(1);
      // More rows than the page size of 10.
      const q = await readJson(
        await app.req(`/api/models/${modelId}/query`, {
          json: {
            spec: {
              dimensions: [category, year],
              measures: [qty],
              sort: [{ field: qty, dir: "desc" }],
            },
          },
          cookie: viewer,
        }),
      );
      expect(lines.length).toBe(q.rowCount);
      expect(lines.length).toBeGreaterThan(10);
      const values = lines.map((l) => Number(l.split(",").at(-1)));
      expect(values).toEqual([...values].sort((a, b) => b - a));
    });

    test("the whole report as XLSX: a sheet per block in reading order and an information sheet", async () => {
      const res = await exportReport({ format: "xlsx" });
      expect(res.status).toBe(200);
      const book = await sheets(res);
      expect(Object.keys(book)).toEqual(["Information", "Sales category", "Chart", "By year"]);
      const info = JSON.stringify(book.Information);
      expect(info).toContain("Sales report");
      expect(info).toContain("Live report");
      const xt = book["By year"] as unknown[][];
      expect(xt[1]?.[0]).toBe("Category");
      expect(xt.at(-1)?.[0]).toBe("Total");
    });

    test("prompted and drilled data is exported at the drilled level and recorded", async () => {
      const years = await readJson(
        await app.req(`/api/models/${modelId}/query`, {
          json: { spec: { dimensions: [year], sort: [{ field: year, dir: "desc" }] } },
          cookie: viewer,
        }),
      );
      const y = years.rows[0][0];
      const drillTable = {
        ...definition,
        blocks: [{ ...definition.blocks[0], columns: [{ field: year }, { field: qty }] }],
      };
      const res = await exportReport(
        {
          format: "xlsx",
          definition: drillTable,
          answers: { p1: [y] },
          drill: {
            t: {
              hierarchyId: calendar.id,
              field: year,
              startIndex: 0,
              steps: [{ value: y, filters: [{ field: year, value: y }] }],
            },
          },
        },
        editor,
        privateReport,
      );
      expect(res.status).toBe(200);
      const book = await sheets(res);
      const sheet = Object.values(book)[1] as unknown[][];
      const nextLevel = calendar.levels[1] as string;
      const header = sheet[0] as string[];
      expect(header[0]).not.toBe("Year");
      expect(nextLevel).toBeTruthy();
      // The drilled level's column is exported, with values, next to the measure.
      expect(header).toHaveLength(2);
      expect((sheet[1] as unknown[])[0]).not.toBeNull();
      const info = JSON.stringify(book.Information);
      expect(info).toContain(`Prompt: Year`);
      expect(info).toContain(String(y));
      expect(info).toContain("Drill:");
    });

    test("cross-filter selections filter the export as on screen and are recorded", async () => {
      const crossed = {
        ...definition,
        blocks: definition.blocks.map((b) => (b.id === "c" ? { ...b, crossFilter: true } : b)),
      };
      const create = (writeFeatures?: string[]) =>
        app.req("/api/reports", {
          json: {
            name: `Crossed ${crypto.randomUUID()}`,
            modelId,
            definition: crossed,
            ...(writeFeatures ? { writeFeatures } : {}),
          },
          cookie: app.admin,
        });
      const refused = await create(["relativeDates"]);
      expect(refused.status).toBe(409);
      expect((await errorOf(refused)).details).toMatchObject({ missing: ["crossFilters"] });
      const saved = await create(["relativeDates", "crossFilters"]);
      expect(saved.status).toBe(201);
      const id = (await readJson(saved)).report.id;
      const cats = await readJson(
        await app.req(`/api/models/${modelId}/query`, {
          json: { spec: { dimensions: [category], sort: [{ field: category, dir: "asc" }] } },
          cookie: app.admin,
        }),
      );
      const picked = cats.rows[0][0] as string;
      const csv = async (selections: object) => {
        const res = await exportReport({ format: "csv", blockId: "t", selections }, app.admin, id);
        expect(res.status).toBe(200);
        return (await res.text()).trim().split("\r\n").slice(1);
      };
      const all = await csv({});
      const some = await csv({ c: [{ field: category, value: picked }] });
      expect(some.length).toBeGreaterThan(0);
      expect(some.length).toBeLessThan(all.length);
      expect(some.every((line) => line.startsWith(picked))).toBe(true);
      // A selection in a block that doesn't send is ignored.
      expect(await csv({ t: [{ field: category, value: picked }] })).toEqual(all);
      const book = await sheets(
        await exportReport(
          { format: "xlsx", selections: { c: [{ field: category, value: picked }] } },
          app.admin,
          id,
        ),
      );
      const info = JSON.stringify(book.Information);
      expect(info).toContain("Selection: Chart");
      expect(info).toContain(picked);
    });

    test("an unanswered required prompt makes its blocks unavailable", async () => {
      const required = {
        ...definition,
        filters: [{ ...definition.filters[0], prompt: { label: "Year", required: true } }],
      };
      const all = await exportReport(
        { format: "xlsx", definition: required },
        editor,
        privateReport,
      );
      expect(all.status).toBe(422);
      expect((await errorOf(all)).code).toBe("nothing_to_export");
      const one = await exportReport(
        { format: "csv", blockId: "t", definition: required },
        editor,
        privateReport,
      );
      expect(one.status).toBe(422);
      const e = await errorOf(one);
      expect(e.code).toBe("block_not_exportable");
      expect(e.message).toContain('Waiting for "Year"');
    });

    test("one failing block: the file is produced and names it", async () => {
      const execute = app.queries.execute.bind(app.queries);
      const spy = spyOn(app.queries, "execute");
      let n = 0;
      spy.mockImplementation(async (...args) => {
        if (++n === 1) throw new HttpError(422, "query_too_large", "The result is too large");
        return execute(...args);
      });
      try {
        const res = await exportReport({ format: "xlsx" });
        expect(res.status).toBe(200);
        const failed = noticesOf(res).find((x) => x.code === "block_failed");
        expect(failed).toMatchObject({ blockId: "t" });
        const book = await sheets(res);
        expect(Object.keys(book)).not.toContain("Sales category");
        expect(JSON.stringify(book.Information)).toContain("The result is too large");
      } finally {
        spy.mockRestore();
      }
    });

    test("a DuckDB failure in one block keeps the others", async () => {
      const execute = app.queries.execute.bind(app.queries);
      const spy = spyOn(app.queries, "execute");
      let n = 0;
      spy.mockImplementation(async (...args) => {
        if (++n === 1) throw new HttpError(500, "query_failed", "The query failed");
        return execute(...args);
      });
      try {
        const res = await exportReport({ format: "xlsx" });
        expect(res.status).toBe(200);
        expect(noticesOf(res).find((x) => x.code === "block_failed")).toMatchObject({
          blockId: "t",
        });
      } finally {
        spy.mockRestore();
      }
    });

    test("results over the batch limit answer export_too_large", async () => {
      const spy = spyOn(app.queries, "pinnedBatch").mockRejectedValue(
        new HttpError(422, "batch_result_too_large", "The combined results are too large"),
      );
      try {
        const res = await exportReport({ format: "xlsx" });
        expect(res.status).toBe(413);
        expect((await readJson(res)).error.code).toBe("export_too_large");
      } finally {
        spy.mockRestore();
      }
    });

    test("the query row cap marks the CSV incomplete and warns", async () => {
      const before = app.config.query.maxRows;
      app.config.query.maxRows = 3;
      try {
        const res = await exportReport({ format: "csv", blockId: "t" });
        expect(res.status).toBe(200);
        expect(res.headers.get("content-disposition")).toContain("-incomplete.csv");
        const n = noticesOf(res).find((x) => x.code === "query_row_limit");
        expect(n?.message).toContain("first 3 rows");
        expect((await res.text()).trim().split("\r\n")).toHaveLength(4);
      } finally {
        app.config.query.maxRows = before;
      }
    });

    test("a source or WAL change during export fails with source_changed", async () => {
      const file = join(app.dataDir, "samples", "retail.duckdb");
      const backup = `${file}.backup`;
      const wal = `${file}.wal`;
      for (const change of [
        () => {
          renameSync(file, backup);
          copyFileSync(backup, file);
        },
        () => writeFileSync(wal, "changed WAL"),
      ]) {
        const execute = app.queries.execute.bind(app.queries);
        const spy = spyOn(app.queries, "execute").mockImplementationOnce(async (...args) => {
          const r = await execute(...args);
          change();
          return r;
        });
        try {
          const res = await exportReport({ format: "xlsx" });
          expect(res.status).toBe(409);
          expect((await errorOf(res)).code).toBe("source_changed");
        } finally {
          spy.mockRestore();
          if (await Bun.file(backup).exists()) renameSync(backup, file);
          rmSync(wal, { force: true });
        }
      }
      await app.sources.run();
    });

    test("a model publish during export: every query uses the version it started with", async () => {
      const execute = app.queries.execute.bind(app.queries);
      const versions: number[] = [];
      const spy = spyOn(app.queries, "execute").mockImplementation(async (loaded, ...rest) => {
        versions.push(loaded.version);
        if (versions.length === 1) {
          const cur = await readJson(
            await app.req(`/api/models/${modelId}`, { cookie: app.admin }),
          );
          const saved = await app.req(`/api/models/${modelId}`, {
            method: "PUT",
            json: {
              name: cur.model.name,
              description: "republished",
              sources: cur.version.sources.map((s: { alias: string; sourceId: string }) => ({
                alias: s.alias,
                sourceId: s.sourceId,
              })),
              definition: cur.version.definition,
              expectedVersion: cur.model.currentVersion,
            },
            cookie: app.admin,
          });
          expect(saved.status).toBe(200);
        }
        return execute(loaded, ...rest);
      });
      try {
        const res = await exportReport({ format: "xlsx" });
        expect(res.status).toBe(200);
        expect(new Set(versions).size).toBe(1);
        expect(versions.length).toBeGreaterThan(1);
      } finally {
        spy.mockRestore();
      }
    });

    test("an export longer than 10 seconds still completes", async () => {
      const execute = app.queries.execute.bind(app.queries);
      const spy = spyOn(app.queries, "execute").mockImplementationOnce(async (...args) => {
        await Bun.sleep(10_500);
        return execute(...args);
      });
      try {
        const res = await exportReport({ format: "csv", blockId: "t" });
        expect(res.status).toBe(200);
      } finally {
        spy.mockRestore();
      }
    }, 30_000);
  });

  describe("PDF", () => {
    test("the renderer gets the definition, results and limits, never credentials", async () => {
      rendered = [];
      const res = await exportReport({ format: "pdf" });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("application/pdf");
      expect(await res.text()).toBe("%PDF-1.7 fake");
      const p = rendered[0] as RenderPayload;
      expect(p.title).toBe("Sales report");
      expect(p.maxRows).toBe(app.config.exports.pdfMaxRows);
      expect(Object.keys(p.blocks).sort()).toEqual(["c", "t", "x"]);
      expect(p.blocks.c).toMatchObject({ status: "ok" });
      expect(p.labels[qty]).toBeTruthy();
      expect(JSON.stringify(p)).not.toContain(viewer.split("=")[1] as string);
      // No SQL or bound parameters leave the API.
      expect(JSON.stringify(p)).not.toMatch(/SELECT/i);
      expect((await exportReport({ format: "pdf", blockId: "t" })).status).toBe(400);
    });

    test("the PDF row limit is stated", async () => {
      const before = app.config.exports.pdfMaxRows;
      app.config.exports.pdfMaxRows = 2;
      try {
        const res = await exportReport({ format: "pdf" });
        expect(noticesOf(res).find((n) => n.code === "pdf_row_limit")?.blockId).toBe("t");
      } finally {
        app.config.exports.pdfMaxRows = before;
      }
    });

    test("renderer down: PDF is unavailable while XLSX works", async () => {
      const previous = renderer;
      const { httpRenderer } = await import("../src/export/renderer.ts");
      renderer = httpRenderer({
        ...app.config.exports,
        rendererUrl: "http://127.0.0.1:1",
        rendererToken: "x".repeat(32),
      });
      try {
        const res = await exportReport({ format: "pdf" });
        expect(res.status).toBe(503);
        expect((await errorOf(res)).code).toBe("renderer_unavailable");
        expect((await exportReport({ format: "xlsx" })).status).toBe(200);
      } finally {
        renderer = previous;
      }
    });
  });

  describe("limits", () => {
    test("a full queue answers 503 with Retry-After; a disconnect frees the slot", async () => {
      const previous = renderer;
      let started = 0;
      renderer = (_p, { signal }) =>
        new Promise((_resolve, reject) => {
          started++;
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      const ctl = new AbortController();
      try {
        const hanging = app.req(`/api/reports/${reportId}/export`, {
          json: { format: "pdf" },
          cookie: viewer,
          signal: ctl.signal,
        });
        void hanging.catch(() => null);
        await until(() => started >= 1 && app.exports.limiter.running === 1);
        const busy = await exportReport({ format: "xlsx" });
        expect(busy.status).toBe(503);
        expect(busy.headers.get("retry-after")).toBeTruthy();
        expect((await errorOf(busy)).code).toBe("export_busy");
      } finally {
        ctl.abort();
        renderer = previous;
      }
    });

    test("a cancelled download stops its work and frees its slot", async () => {
      await until(() => app.exports.limiter.running === 0);
      const previous = renderer;
      let aborted = false;
      let rendering = false;
      renderer = (_p, { signal }) =>
        new Promise((_resolve, reject) => {
          rendering = true;
          signal.addEventListener(
            "abort",
            () => {
              aborted = true;
              reject(signal.reason);
            },
            { once: true },
          );
        });
      try {
        const ctl = new AbortController();
        const pending = app
          .req(`/api/reports/${reportId}/export`, {
            json: { format: "pdf" },
            cookie: viewer,
            signal: ctl.signal,
          })
          .catch(() => null);
        await until(() => rendering && app.exports.limiter.running === 1);
        ctl.abort();
        await pending;
        await until(() => aborted && app.exports.limiter.running === 0);
      } finally {
        renderer = previous;
      }
    });

    test("over the size limit: export_too_large, no file", async () => {
      await until(() => app.exports.limiter.running === 0);
      const before = app.config.exports.maxBytes;
      app.config.exports.maxBytes = 200;
      try {
        const res = await exportReport({ format: "xlsx" });
        expect(res.status).toBe(413);
        expect((await errorOf(res)).code).toBe("export_too_large");
      } finally {
        app.config.exports.maxBytes = before;
      }
    });

    test("over the time limit: export_timeout", async () => {
      const before = app.config.exports.timeoutMs;
      const previous = renderer;
      renderer = (_p, { signal }) =>
        new Promise((_r, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
      app.config.exports.timeoutMs = 1500;
      try {
        const res = await exportReport({ format: "pdf" });
        expect(res.status).toBe(504);
        expect((await errorOf(res)).code).toBe("export_timeout");
        await until(() => app.exports.limiter.running === 0);
      } finally {
        app.config.exports.timeoutMs = before;
        renderer = previous;
      }
    });
  });

  describe("period dates", () => {
    const orderDate = D("dim_date", "full_date");
    const periodReport = async (name: string) => {
      const r = await app.req("/api/reports", {
        json: {
          name,
          modelId,
          writeFeatures: ["relativeDates"],
          definition: {
            filters: [
              { id: "when", field: orderDate, op: "in_period", values: ["previous:month"] },
            ],
            blocks: [
              {
                id: "t",
                type: "table",
                title: "Recent",
                columns: [category, qty],
                filters: [{ field: orderDate, op: "in_period", values: ["today"] }],
                layout: { x: 0, y: 0, w: 400, h: 300 },
              },
              {
                id: "x",
                type: "table",
                title: "Month",
                columns: [category, qty],
                layout: { x: 0, y: 400, w: 400, h: 300 },
              },
            ],
          },
        },
        cookie: editor,
      });
      expect(r.status).toBe(201);
      return (await readJson(r)).report.id as string;
    };

    test("one instant for every query; dates that moved past midnight are stated and flagged", async () => {
      const id = await periodReport("Periods live");
      const prepare = app.queries.prepare.bind(app.queries);
      const asOfs: number[] = [];
      const spy = spyOn(app.queries, "prepare").mockImplementation((loaded, spec, asOf) => {
        asOfs.push(asOf?.getTime() ?? Number.NaN);
        return prepare(loaded, spec, asOf);
      });
      const today = new Date().toISOString().slice(0, 10);
      const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
      try {
        const res = await exportReport(
          {
            format: "xlsx",
            screenPeriods: [
              {
                field: orderDate,
                period: "today",
                timeZone: "UTC",
                start: yesterday,
                end: yesterday,
              },
            ],
          },
          editor,
          id,
        );
        expect(res.status).toBe(200);
        expect(asOfs.length).toBe(2);
        expect(new Set(asOfs).size).toBe(1);
        const differ = noticesOf(res).find((n) => n.code === "periods_differ");
        expect(differ?.message).toContain(today);
        const info = JSON.stringify((await sheets(res)).Information);
        expect(info).toContain(`today: ${today} to ${today} (UTC)`);
        expect(info).toContain("previous:month");
        // Same dates as the screen: no notice.
        const same = await exportReport(
          {
            format: "csv",
            blockId: "t",
            screenPeriods: [
              { field: orderDate, period: "today", timeZone: "UTC", start: today, end: today },
            ],
          },
          editor,
          id,
        );
        expect(noticesOf(same).map((n) => n.code)).not.toContain("periods_differ");
      } finally {
        spy.mockRestore();
      }
    });

    test("an old run states its recorded dates and keeps its rows", async () => {
      const id = await periodReport("Periods run");
      const r = await app.req(`/api/reports/${id}/runs`, { json: {}, cookie: editor });
      const runId = (await readJson(r)).run.id as string;
      await until(async () => {
        const run = (await readJson(await app.req(`/api/runs/${runId}`, { cookie: editor }))).run;
        return run.status !== "queued" && run.status !== "running";
      });
      // As if it ran two months ago.
      const recorded = [
        {
          field: orderDate,
          period: "previous:month",
          timeZone: "UTC",
          start: "2020-01-01",
          end: "2020-01-31",
        },
      ];
      await app.sql`UPDATE report_runs SET resolved_periods = ${JSON.stringify(recorded)}::jsonb,
        as_of = '2020-02-15T00:00:00Z' WHERE id = ${runId}`;
      const spy = spyOn(app.queries, "execute");
      try {
        const res = await exportRun(runId, { format: "xlsx" }, editor);
        expect(res.status).toBe(200);
        const info = JSON.stringify((await sheets(res)).Information);
        expect(info).toContain("previous:month: 2020-01-01 to 2020-01-31 (UTC)");
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });
  });

  describe("calculated fields", () => {
    const calc = (label: string, formula: string) => ({
      id: "rc:double",
      label,
      role: "measure",
      formula,
    });
    const calcDefinition = (label: string, formula: string) => ({
      filters: [],
      calculations: [calc(label, formula)],
      blocks: [
        {
          id: "t",
          type: "table",
          title: "Doubled",
          columns: [{ field: category }, { field: qty }, { field: "rc:double" }],
          sort: [{ field: category, dir: "asc" }],
          layout: { x: 0, y: 0, w: 400, h: 300 },
        },
      ],
    });
    const FORMULA = `[${qty}] * 2`;
    const LABEL = "=Twice";
    let id: string;

    beforeAll(async () => {
      const r = await app.req("/api/reports", {
        json: {
          name: "Calculated",
          modelId,
          writeFeatures: ["calculations"],
          definition: calcDefinition(LABEL, FORMULA),
        },
        cookie: editor,
      });
      expect(r.status).toBe(201);
      id = (await readJson(r)).report.id;
    });

    const expectDoubled = (book: Record<string, unknown[][]>) => {
      const [header, ...rows] = book.Doubled as unknown[][];
      // The formula-like label is the plain text of a text cell; values are numbers.
      expect((header as unknown[])[2]).toBe(LABEL);
      expect(rows.length).toBeGreaterThan(1);
      for (const row of rows) {
        expect(typeof row[2]).toBe("number");
        expect(row[2] as number).toBeCloseTo((row[1] as number) * 2, 6);
      }
    };

    test("live CSV, XLSX and PDF hold computed values under the label", async () => {
      const csv = await exportReport({ format: "csv", blockId: "t" }, editor, id);
      expect(csv.status).toBe(200);
      const [header, first] = (await csv.text()).replace(/^\uFEFF/, "").split("\r\n");
      expect(header).toEndWith(`"'=Twice"`);
      const cells = (first as string).split(",");
      expect(Number(cells[2])).toBeCloseTo(Number(cells[1]) * 2, 6);

      const xlsx = await exportReport({ format: "xlsx" }, editor, id);
      expect(xlsx.status).toBe(200);
      expectDoubled(await sheets(xlsx));

      rendered = [];
      expect((await exportReport({ format: "pdf" }, editor, id)).status).toBe(200);
      const payload = rendered[0] as RenderPayload;
      expect(payload.labels["rc:double"]).toBe(LABEL);
      const block = payload.blocks.t;
      if (block?.status !== "ok") throw new Error("no results in the payload");
      expect(block.results.main?.columns.map((c) => c.label)).toContain(LABEL);
    });

    test("a draft's formulas are validated and used", async () => {
      const draft = (formula: string) => ({
        format: "xlsx",
        definition: calcDefinition(LABEL, formula),
      });
      const bad = await exportReport(draft("[d:nope] * 2"), editor, id);
      expect(bad.status).toBe(400);
      expect((await errorOf(bad)).code).toBe("invalid_report");
      const ok = await exportReport(draft(`[${qty}] * 3`), editor, id);
      const rows = (await sheets(ok)).Doubled as unknown[][];
      expect(rows[1]?.[2] as number).toBeCloseTo((rows[1]?.[1] as number) * 3, 6);
    });

    test("a run keeps its values and labels after the formula changes", async () => {
      const r = await app.req(`/api/reports/${id}/runs`, { json: {}, cookie: editor });
      const runId = (await readJson(r)).run.id as string;
      await until(async () => {
        const run = (await readJson(await app.req(`/api/runs/${runId}`, { cookie: editor }))).run;
        return run.status !== "queued" && run.status !== "running";
      });
      const put = await app.req(`/api/reports/${id}`, {
        method: "PUT",
        json: {
          name: "Calculated",
          revision: 1,
          writeFeatures: ["calculations"],
          definition: calcDefinition("Changed", `[${qty}] * 100`),
        },
        cookie: editor,
      });
      expect(put.status).toBe(200);
      const res = await exportRun(runId, { format: "xlsx" }, editor);
      expect(res.status).toBe(200);
      expectDoubled(await sheets(res));
      rendered = [];
      expect((await exportRun(runId, { format: "pdf" }, editor)).status).toBe(200);
      expect(rendered[0]?.labels["rc:double"]).toBe(LABEL);
    });
  });

  describe("runs", () => {
    let runId: string;
    const finished = (id: string) =>
      until(async () => {
        const r = (await readJson(await app.req(`/api/runs/${id}`, { cookie: viewer }))).run;
        return r.status !== "queued" && r.status !== "running" ? r : null;
      });

    beforeAll(async () => {
      const r = await app.req(`/api/reports/${reportId}/runs`, { json: {}, cookie: viewer });
      expect(r.status).toBe(202);
      runId = (await readJson(r)).run.id;
      expect((await finished(runId)).status).toBe("succeeded");
    }, 60_000);

    test("exports the stored results without running a query", async () => {
      const spy = spyOn(app.queries, "execute");
      try {
        const res = await exportRun(runId, { format: "csv", blockId: "t" });
        expect(res.status).toBe(200);
        const stored = await readJson(
          await app.req(`/api/runs/${runId}/results`, { cookie: viewer }),
        );
        const main = stored.results.find(
          (x: { blockId: string; part: string }) => x.blockId === "t" && x.part === "main",
        ).result;
        const lines = (await res.text()).trim().split("\r\n").slice(1);
        expect(lines).toHaveLength(main.rowCount);
        const xlsx = await exportRun(runId, { format: "xlsx" });
        expect(xlsx.status).toBe(200);
        expect(JSON.stringify((await sheets(xlsx)).Information)).toContain("Run");
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });

    test("conditional formatting in live and run files; a run keeps what it ran with", async () => {
      const formatted = (tone: string) => ({
        filters: [],
        blocks: [
          {
            id: "t",
            type: "table",
            title: "Sales",
            columns: [
              category,
              {
                field: qty,
                conditional: {
                  rules: [
                    { id: "r1", op: "gte", values: [0], tone, icon: "up", note: `Note ${tone}` },
                  ],
                },
              },
            ],
          },
        ],
      });
      const cell = async (res: Response) => {
        expect(res.status).toBe(200);
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(await res.arrayBuffer());
        return wb.getWorksheet("Sales")?.getCell("B2") as ExcelJS.Cell;
      };
      const fill = (tone: "positive" | "negative") => ({
        fgColor: { argb: `FF${CONDITIONAL_PALETTE.light.tones[tone].fill.slice(1).toUpperCase()}` },
      });
      const made = await app.req("/api/reports", {
        json: {
          name: "Formatted export",
          modelId,
          folderId: await sharedFolder(app, "Formatted", "view"),
          writeFeatures: ["conditionalFormatting"],
          definition: formatted("positive"),
        },
        cookie: app.admin,
      });
      expect(made.status).toBe(201);
      const { report } = await readJson(made);
      const live = await cell(await exportReport({ format: "xlsx" }, app.admin, report.id));
      expect(live.type).toBe(ExcelJS.ValueType.Number);
      expect(live.fill).toMatchObject(fill("positive"));
      expect(JSON.stringify(live.note)).toContain("Note positive");

      const started = await app.req(`/api/reports/${report.id}/runs`, {
        json: {},
        cookie: app.admin,
      });
      const { run } = await readJson(started);
      await until(async () => {
        const r = (await readJson(await app.req(`/api/runs/${run.id}`, { cookie: app.admin }))).run;
        return r.status === "succeeded" ? r : null;
      });
      const put = await app.req(`/api/reports/${report.id}`, {
        method: "PUT",
        json: {
          name: report.name,
          revision: report.revision,
          writeFeatures: ["conditionalFormatting"],
          definition: formatted("negative"),
        },
        cookie: app.admin,
      });
      expect(put.status).toBe(200);
      const after = await cell(await exportReport({ format: "xlsx" }, app.admin, report.id));
      expect(after.fill).toMatchObject(fill("negative"));
      const ran = await cell(await exportRun(run.id, { format: "xlsx" }, app.admin));
      expect(ran.value).toBe(live.value);
      expect(ran.fill).toMatchObject(fill("positive"));
      const csv = await exportRun(run.id, { format: "csv", blockId: "t" }, app.admin);
      expect(await csv.text()).not.toContain("Note");
    });

    test("rows not kept and failed blocks are reported; alone they are refused", async () => {
      const [{ id: copy }] = await app.sql`
        INSERT INTO report_runs (report_id, report_name, trigger, requested_by, status, definition,
          answers, labels, report_revision, model_id, model_version, access_key, queued_at,
          started_at, finished_at, period_zone, as_of)
        SELECT report_id, report_name, trigger, requested_by, 'partial', definition, answers,
          labels, report_revision, model_id, model_version, access_key, queued_at, started_at,
          finished_at, period_zone, as_of
        FROM report_runs WHERE id = ${runId} RETURNING id`;
      await app.sql`
        INSERT INTO run_queries (run_id, seq, block_id, part, status, sql, params, started_at,
          duration_ms, row_count, truncated, result, result_omitted, error_code, error)
        SELECT ${copy}, seq, block_id, part,
          CASE WHEN block_id = 'c' THEN 'error' ELSE status END, sql, params, started_at,
          duration_ms, row_count, truncated,
          CASE WHEN block_id = 'c' OR block_id = 't' THEN NULL ELSE result END,
          block_id = 't', error_code,
          CASE WHEN block_id = 'c' THEN 'Boom' ELSE error END
        FROM run_queries WHERE run_id = ${runId}`;
      const one = await exportRun(copy, { format: "csv", blockId: "t" });
      expect(one.status).toBe(422);
      expect((await errorOf(one)).message).toContain("rows were not kept");
      const failed = await exportRun(copy, { format: "xlsx", blockId: "c" });
      expect((await errorOf(failed)).code).toBe("block_not_exportable");
      const all = await exportRun(copy, { format: "xlsx" });
      expect(all.status).toBe(200);
      const codes = noticesOf(all).map((n) => n.code);
      expect(codes).toContain("rows_not_kept");
      expect(codes).toContain("block_failed");
      expect(Object.keys(await sheets(all))).toEqual(["Information", "By year"]);
    });

    test("an active run can't be exported yet", async () => {
      await app.sql`UPDATE report_runs SET status = 'running' WHERE id = ${runId}`;
      try {
        const res = await exportRun(runId, { format: "xlsx" });
        expect(res.status).toBe(409);
        expect((await errorOf(res)).code).toBe("run_active");
      } finally {
        await app.sql`UPDATE report_runs SET status = 'succeeded' WHERE id = ${runId}`;
      }
    });

    test("hidden runs are 404; runs computed with other rows are 403", async () => {
      const mine = await app.req(`/api/reports/${privateReport}/runs`, {
        json: {},
        cookie: editor,
      });
      const hidden = (await readJson(mine)).run.id;
      await finished(hidden).catch(() => null);
      expect((await exportRun(hidden, { format: "xlsx" }, outsider)).status).toBe(404);
      const res = await exportRun(runId, { format: "xlsx" }, limited);
      expect(res.status).toBe(403);
    });

    test("access is checked again once the export has its slot", async () => {
      const real = rowAccess.runDataChecker;
      let calls = 0;
      // Allowed when the request arrives, revoked while it waits for a slot.
      const spy = spyOn(rowAccess, "runDataChecker").mockImplementation((sql, user) => {
        const check = real(sql, user);
        return async (run) => (++calls === 1 ? check(run) : false);
      });
      try {
        const res = await exportRun(runId, { format: "xlsx" }, viewer);
        expect(res.status).toBe(403);
        expect(calls).toBeGreaterThan(1);
      } finally {
        spy.mockRestore();
      }
    });
  });
});
