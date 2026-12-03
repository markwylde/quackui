import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { join } from "node:path";
import {
  CHART_WRITE_VERSION,
  decodeExportNotices,
  EXPORT_NOTICES_HEADER,
  MAX_IMAGE_BYTES,
  MAX_REPORT_IMAGES,
  type ModelDefinition,
  type RenderPayload,
  WRITE_FEATURES,
} from "@quackui/shared";
import ExcelJS from "exceljs";
import { makeDb } from "../../../packages/query/test/fixtures.ts";
import { createWebServer } from "../../web/server.ts";
import { purgeImages, sniffImage } from "../src/reports/images.ts";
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

const item = "d:shop.main.sales.item";
const region = "d:shop.main.sales.region";
const code = "d:shop.main.sales.code";
const qty = "m:shop.main.sales.qty.sum";
const WRITE = { chartWriteVersion: CHART_WRITE_VERSION, writeFeatures: [...WRITE_FEATURES] };

/** A PNG header of a given size, padded to `bytes`; enough for the type and dimension checks. */
function png(width = 4, height = 3, bytes = 64): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(bytes);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const v = new DataView(b.buffer);
  v.setUint32(16, width);
  v.setUint32(20, height);
  return b;
}

const table = (id: string, tabId: string, extra: object = {}) => ({
  id,
  tabId,
  type: "table",
  title: `Table ${id}`,
  columns: [item, qty],
  sort: [{ field: qty, dir: "desc" }],
  layout: { x: 0, y: 0, w: 400, h: 300 },
  ...extra,
});
const text = (id: string, tabId: string) => ({
  id,
  tabId,
  type: "text",
  markdown: "# Notes",
  layout: { x: 0, y: 400, w: 400, h: 100 },
});
const image = (id: string, tabId: string, imageId: string | null) => ({
  id,
  tabId,
  type: "image",
  imageId,
  alt: "Logo",
  layout: { x: 400, y: 400, w: 200, h: 100 },
});

const until = async <T>(fn: () => Promise<T | null | undefined | false>, ms = 20_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out waiting");
    await Bun.sleep(50);
  }
};

describe("image type checks", () => {
  test("the content decides, not the name", () => {
    expect(sniffImage(png(10, 20))).toEqual({ mime: "image/png", width: 10, height: 20 });
    const jpeg = Uint8Array.from([
      0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 1, 0xff, 0xc0, 0, 11, 8, 0, 30, 0, 40, 3, 0, 0, 0,
    ]);
    expect(sniffImage(jpeg)).toEqual({ mime: "image/jpeg", width: 40, height: 30 });
    const vp8x = new Uint8Array(30);
    vp8x.set(new TextEncoder().encode("RIFF"), 0);
    vp8x.set(new TextEncoder().encode("WEBPVP8X"), 8);
    vp8x.set([99, 0, 0, 49, 0, 0], 24);
    expect(sniffImage(vp8x)).toEqual({ mime: "image/webp", width: 100, height: 50 });
    for (const bad of ["<svg xmlns='http://www.w3.org/2000/svg'/>", "GIF89a", "", "\xff\xd8\xff"])
      expect(sniffImage(new TextEncoder().encode(bad))).toBeNull();
    // Truncated and looping headers end.
    expect(
      sniffImage(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])),
    ).toBeNull();
  });
});

describe.skipIf(!hasDb)("report tabs and content", () => {
  let app: SourcesApp;
  let editor: string;
  let editor2: string;
  let viewer: string;
  let modelId: string;
  let team: string;
  let rendered: RenderPayload[] = [];

  const save = (cookie: string, json: object, id?: string) =>
    app.req(id ? `/api/reports/${id}` : "/api/reports", {
      method: id ? "PUT" : "POST",
      json: {
        name: `R ${crypto.randomUUID()}`,
        ...WRITE,
        ...(id ? {} : { modelId, folderId: team }),
        ...json,
      },
      cookie,
    });
  const create = async (definition: object, json: object = {}) => {
    const r = await save(editor, { definition, ...json });
    const b = await readJson(r);
    if (r.status !== 201) throw new Error(JSON.stringify(b));
    return b.report.id as string;
  };
  const update = async (id: string, definition: object) => {
    const cur = (await readJson(await app.req(`/api/reports/${id}`, { cookie: editor }))).report;
    return save(editor, { definition, revision: cur.revision }, id);
  };
  const form = (bytes: Uint8Array<ArrayBuffer> | string, type = "image/png", name = "a.png") => {
    const f = new FormData();
    f.append("file", new File([bytes], name, { type }));
    return f;
  };
  const upload = (id: string, body: FormData = form(png()), cookie = editor, init: object = {}) =>
    app.req(`/api/reports/${id}/images`, { method: "POST", body, cookie, ...init });
  const uploaded = async (id: string, bytes = png()) => {
    const r = await upload(id, form(bytes));
    const b = await readJson(r);
    if (r.status !== 201) throw new Error(JSON.stringify(b));
    return b.image.id as string;
  };
  const get = (id: string, imageId: string, cookie = viewer) =>
    app.req(`/api/reports/${id}/images/${imageId}`, { cookie });
  const stored = async (id: string) =>
    (await app.sql`SELECT id FROM report_images WHERE report_id = ${id} ORDER BY id`).map(
      (r: { id: string }) => r.id,
    );
  const codeOf = async (r: Response) => (await readJson(r)).error?.code;
  const run = async (id: string, cookie = viewer) => {
    const { run: r } = await readJson(
      await app.req(`/api/reports/${id}/runs`, { json: {}, cookie }),
    );
    return until(async () => {
      const out = (await readJson(await app.req(`/api/runs/${r.id}`, { cookie }))).run;
      return out.status !== "queued" && out.status !== "running" ? out : null;
    });
  };
  const exportOf = (kind: "reports" | "runs", id: string, json: object, cookie = viewer) =>
    app.req(`/api/${kind}/${id}/export`, { json, cookie });
  const notices = (r: Response) => decodeExportNotices(r.headers.get(EXPORT_NOTICES_HEADER));
  const sheets = async (r: Response) => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await r.arrayBuffer());
    return Object.fromEntries(
      wb.worksheets.map((ws) => {
        const rows: unknown[][] = [];
        ws.eachRow((row) => {
          rows.push((row.values as unknown[]).slice(1));
        });
        return [ws.name, rows];
      }),
    ) as Record<string, unknown[][]>;
  };

  beforeAll(async () => {
    app = await startSourcesApp({ QUACKUI_RUN_MAX_MB: "1" }, false, {
      jobs: true,
      renderer: async (p) => {
        rendered.push(p);
        return new TextEncoder().encode("%PDF-1.7 fake");
      },
    });
    await makeDb(join(app.dataDir, "shop.duckdb"), [
      "CREATE TABLE sales (region VARCHAR, item VARCHAR, code VARCHAR, qty INTEGER)",
      // Three regions (one empty) with three items each, and 130 codes.
      `INSERT INTO sales SELECT ['North', 'South', NULL][1 + i % 3], 'Item ' || (i // 3) % 3,
         'C' || lpad((i % 130)::VARCHAR, 3, '0'), i FROM range(390) t(i)`,
    ]);
    await app.sources.run();
    editor = await createUser(app, "editor");
    editor2 = await createUser(app, "editor");
    viewer = await createUser(app, "viewer");
    const { sources } = await readJson(await app.req("/api/sources", { cookie: app.admin }));
    const d = await readJson(
      await app.req("/api/models/draft", {
        json: { sources: [{ sourceId: sources[0].id }] },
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
    modelId = (await readJson(m)).model.id;
    await shareModel(app, modelId);
    team = await sharedFolder(app);
  }, 60_000);
  afterAll(() => app?.close());

  describe("saving", () => {
    test("a client that doesn't declare report content can't save over it", async () => {
      const old = WRITE.writeFeatures.filter((f) => f !== "reportContent");
      const plain = { blocks: [table("a", "tab1")] };
      const id = await create({ ...plain, blocks: [...plain.blocks, text("t", "tab1")] });
      const cur = (await readJson(await app.req(`/api/reports/${id}`, { cookie: editor }))).report;
      const r = await save(
        editor,
        { definition: plain, revision: cur.revision, writeFeatures: old },
        id,
      );
      expect([r.status, await codeOf(r)]).toEqual([409, "unsupported_write_features"]);
      // A report without any of it is still saved by such a client.
      const simple = await create({ blocks: [table("a", "tab1")] });
      const s = (await readJson(await app.req(`/api/reports/${simple}`, { cookie: editor })))
        .report;
      expect(
        (
          await save(
            editor,
            { definition: plain, revision: s.revision, writeFeatures: old },
            simple,
          )
        ).status,
      ).toBe(200);
    });

    test("limits and an image of another report are refused", async () => {
      const full = Array.from({ length: 21 }, (_, i) => table(`b${i}`, "tab1"));
      expect((await save(editor, { definition: { blocks: full } })).status).toBe(400);
      const other = await create({ blocks: [] });
      const theirs = await uploaded(other);
      const mine = await create({ blocks: [] });
      const r = await update(mine, { blocks: [image("i", "tab1", theirs)] });
      expect(r.status).toBe(400);
      expect(JSON.stringify(await readJson(r))).toContain("unknown_image");
    });

    test("a report of 60 blocks on three tabs refreshes in one batch", async () => {
      const tabs = ["tab1", "tab2", "tab3"].map((id, i) => ({ id, name: `P${i}` }));
      const blocks = tabs.flatMap((t) =>
        Array.from({ length: 20 }, (_, i) => table(`${t.id}-${i}`, t.id, { limit: i + 1 })),
      );
      await create({ tabs, blocks });
      const specs = blocks.map((b, i) => ({
        dimensions: [item],
        measures: [qty],
        limit: i + 1,
      }));
      const r = await app.req(`/api/models/${modelId}/query/batch`, {
        json: { expectedModelVersion: 1, specs },
        cookie: viewer,
      });
      expect(r.status).toBe(200);
      const { outcomes } = await readJson(r);
      expect(outcomes).toHaveLength(60);
      expect(outcomes.every((o: { result?: object }) => o.result)).toBe(true);
    }, 60_000);
  });

  describe("images", () => {
    test("roles and folders decide before the report is looked up", async () => {
      const id = await create({ blocks: [] });
      const hidden = await readJson(
        await app.req("/api/reports", {
          json: {
            name: `Mine ${crypto.randomUUID()}`,
            modelId,
            definition: { blocks: [] },
            ...WRITE,
          },
          cookie: editor,
        }),
      );
      const statuses = async (report: string, cookie: string) =>
        (await upload(report, form(png()), cookie)).status;
      expect(await statuses(id, viewer)).toBe(403);
      expect(await statuses(crypto.randomUUID(), viewer)).toBe(403);
      expect(await statuses(id, "")).toBe(401);
      expect(await statuses(hidden.report.id, editor2)).toBe(404);
      expect(await statuses(crypto.randomUUID(), editor)).toBe(404);
      expect(await statuses("nope", editor)).toBe(404);

      const imageId = await uploaded(id);
      expect((await get(id, imageId)).status).toBe(200);
      expect((await get(id, imageId, "")).status).toBe(401);
      expect((await get(hidden.report.id, imageId)).status).toBe(404);
      // Another report's image isn't served under this one.
      const other = await create({ blocks: [] });
      expect((await get(other, imageId)).status).toBe(404);

      // An editor who may only view the folder.
      const readOnly = (
        await readJson(
          await app.req("/api/folders", { json: { name: "Read only" }, cookie: app.admin }),
        )
      ).folder.id;
      await app.req(`/api/folders/${readOnly}/grants`, {
        method: "PUT",
        json: { grants: [{ groupId: await everyoneId(app), level: "view" }] },
        cookie: app.admin,
      });
      const ro = (
        await readJson(
          await app.req("/api/reports", {
            json: { name: "RO", modelId, folderId: readOnly, definition: { blocks: [] }, ...WRITE },
            cookie: app.admin,
          }),
        )
      ).report.id;
      expect(await statuses(ro, editor)).toBe(403);
    });

    test("cross-site uploads are refused", async () => {
      const id = await create({ blocks: [] });
      const r = await upload(id, form(png()), editor, { headers: { origin: "https://evil.test" } });
      expect(r.status).toBe(403);
      expect(await stored(id)).toEqual([]);
    });

    test("only PNG, JPEG and WebP within the limits", async () => {
      const id = await create({ blocks: [] });
      const svg = await upload(id, form("<svg onload='x()'/>", "image/png", "a.png"));
      expect([svg.status, await codeOf(svg)]).toEqual([400, "unsupported_image"]);
      const big = await upload(id, form(png(4, 3, MAX_IMAGE_BYTES + 1)));
      expect([big.status, await codeOf(big)]).toEqual([413, "image_too_large"]);
      const huge = await upload(id, form(png(4, 3, 4 * MAX_IMAGE_BYTES)));
      expect([huge.status, await codeOf(huge)]).toEqual([413, "image_too_large"]);
      const wide = await upload(id, form(png(5000, 10)));
      expect([wide.status, await codeOf(wide)]).toEqual([400, "image_dimensions"]);
      const none = await upload(id, new FormData());
      expect(none.status).toBe(400);
      const json = await app.req(`/api/reports/${id}/images`, { json: {}, cookie: editor });
      expect(json.status).toBe(400);
      expect(await stored(id)).toEqual([]);
      expect((await upload(id, form(png(4, 3, MAX_IMAGE_BYTES)))).status).toBe(201);
    });

    test("simultaneous uploads can't pass the count or size limit", async () => {
      const id = await create({ blocks: [] });
      const [first] = await Promise.all([uploaded(id)]);
      await app.sql`
        INSERT INTO report_images (report_id, mime, bytes, width, height, size)
        SELECT report_id, mime, bytes, width, height, size FROM report_images,
          generate_series(1, ${MAX_REPORT_IMAGES - 2}) WHERE id = ${first}`;
      const all = await Promise.all(Array.from({ length: 5 }, () => upload(id)));
      expect(all.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409]);
      expect(await stored(id)).toHaveLength(MAX_REPORT_IMAGES);

      const sized = await create({ blocks: [] });
      const bytes = png(4, 3, MAX_IMAGE_BYTES);
      const some = await Promise.all(Array.from({ length: 13 }, () => upload(sized, form(bytes))));
      expect(some.filter((r) => r.status === 201)).toHaveLength(10);
      expect(await codeOf(some.find((r) => r.status === 409) as Response)).toBe("image_quota");
    }, 30_000);

    test("served privately, with its own type and nothing to run", async () => {
      const id = await create({ blocks: [] });
      const bytes = png(8, 8);
      const r = await get(id, await uploaded(id, bytes));
      expect(new Uint8Array(await r.arrayBuffer())).toEqual(bytes);
      expect(r.headers.get("content-type")).toBe("image/png");
      expect(r.headers.get("content-disposition")).toBe("inline");
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
      expect(r.headers.get("content-security-policy")).toContain("sandbox");
      expect(r.headers.get("cache-control")).toStartWith("private");
    });

    test("kept while the report or a kept run uses it, and a day otherwise", async () => {
      const id = await create({ blocks: [table("a", "tab1")] });
      const [inUse, inRun, draft, old] = [
        await uploaded(id),
        await uploaded(id),
        await uploaded(id),
        await uploaded(id),
      ] as [string, string, string, string];
      const def = (imageId: string) => ({
        blocks: [table("a", "tab1"), image("i", "tab1", imageId)],
      });
      expect((await update(id, def(inRun))).status).toBe(200);
      const r = await run(id);
      expect(r.status).toBe("succeeded");
      expect((await update(id, def(inUse))).status).toBe(200);
      await app.sql`UPDATE report_images SET created_at = now() - interval '25 hours'
        WHERE report_id = ${id} AND id <> ${draft}`;
      await purgeImages(app.sql);
      expect(new Set(await stored(id))).toEqual(new Set([inUse, inRun, draft]));
      expect((await get(id, old)).status).toBe(404);
      await app.sql`DELETE FROM report_runs WHERE id = ${r.id}`;
      // The revision that used it is still kept.
      await purgeImages(app.sql);
      expect(new Set(await stored(id))).toEqual(new Set([inUse, inRun, draft]));
      await app.sql`DELETE FROM report_revisions WHERE report_id = ${id}
        AND revision < (SELECT revision FROM reports WHERE id = ${id})`;
      await purgeImages(app.sql);
      expect(new Set(await stored(id))).toEqual(new Set([inUse, draft]));
    });

    test("a kept revision keeps its image, so restoring it shows the image", async () => {
      const id = await create({ blocks: [table("a", "tab1")] });
      const logo = await uploaded(id);
      expect(
        (await update(id, { blocks: [table("a", "tab1"), image("i", "tab1", logo)] })).status,
      ).toBe(200);
      expect((await update(id, { blocks: [table("a", "tab1")] })).status).toBe(200);
      await app.sql`UPDATE report_images SET created_at = now() - interval '25 hours'
        WHERE report_id = ${id}`;
      await purgeImages(app.sql);
      expect(await stored(id)).toEqual([logo]);
      const restored = await app.req(`/api/reports/${id}/revisions/2/restore`, {
        json: { baseRevision: 3 },
        cookie: editor,
      });
      expect(restored.status).toBe(200);
      const blocks = (await readJson(restored)).report.definition.blocks;
      expect(blocks.find((b: { type: string }) => b.type === "image").imageId).toBe(logo);
      expect((await get(id, logo)).status).toBe(200);
    });

    test("images kept only for history don't count toward the upload limits", async () => {
      const id = await create({ blocks: [] });
      const first = await uploaded(id);
      await app.sql`
        INSERT INTO report_images (report_id, mime, bytes, width, height, size)
        SELECT report_id, mime, bytes, width, height, size FROM report_images,
          generate_series(1, ${MAX_REPORT_IMAGES - 1}) WHERE id = ${first}`;
      expect(await codeOf(await upload(id))).toBe("image_quota");
      // Past the grace period, unused by the report: only history could keep them.
      await app.sql`UPDATE report_images SET created_at = now() - interval '25 hours'
        WHERE report_id = ${id}`;
      expect((await upload(id)).status).toBe(201);
    });

    test("a copy of a report has the images it uses; deleting a report deletes its own", async () => {
      const id = await create({ blocks: [] });
      const used = await uploaded(id);
      await uploaded(id);
      await update(id, { blocks: [image("i", "tab1", used)] });
      const copy = (
        await readJson(await app.req(`/api/reports/${id}/duplicate`, { json: {}, cookie: editor }))
      ).report.id;
      expect(await stored(copy)).toEqual([used]);
      expect((await app.req(`/api/reports/${id}`, { method: "DELETE", cookie: editor })).ok).toBe(
        true,
      );
      expect(await stored(id)).toEqual([]);
      expect((await get(copy, used, editor)).status).toBe(200);
    });

    test("uploads pass through the web server's proxy", async () => {
      const id = await create({ blocks: [] });
      const proxy = createWebServer({ apiUrl: app.base, staticDir: app.dataDir, port: 0 });
      try {
        const origin = `http://127.0.0.1:${proxy.port}`;
        const r = await fetch(`${origin}/api/reports/${id}/images`, {
          method: "POST",
          headers: { origin, cookie: editor },
          body: form(png(4, 3, MAX_IMAGE_BYTES)),
        });
        expect(r.status).toBe(201);
        const { image: saved } = await readJson(r);
        expect(saved).toMatchObject({ mime: "image/png", width: 4, height: 3 });
        const back = await fetch(`${origin}/api/reports/${id}/images/${saved.id}`, {
          headers: { cookie: viewer },
        });
        expect((await back.arrayBuffer()).byteLength).toBe(MAX_IMAGE_BYTES);
      } finally {
        proxy.stop(true);
      }
    });
  });

  const tabs = [
    { id: "tab1", name: "All" },
    { id: "tab2", name: "By region", section: { field: region, dir: "asc" } },
  ];

  describe("runs", () => {
    test("every tab runs in order; text and images run no query and don't count", async () => {
      const id = await create({
        tabs,
        blocks: [
          table("s", "tab2", { limit: 2 }),
          text("t", "tab1"),
          table("a", "tab1"),
          image("i", "tab1", null),
        ],
      });
      const r = await run(id);
      expect(r.status).toBe("succeeded");
      expect(r.queries.map((q: { blockId: string }) => q.blockId)).toEqual(["a", "s"]);
      expect(r.definition.tabs).toEqual(tabs);
      expect(r.definition.blocks).toHaveLength(4);
      const [a, s] = r.queries;
      expect(a.limitedPartitions).toBeNull();
      // Three items per region, two kept; the server's own limit cut nothing.
      expect(new Set(s.limitedPartitions)).toEqual(new Set(["North", "South", null]));
      expect(s.truncated).toBe(false);
      const { results } = await readJson(
        await app.req(`/api/runs/${r.id}/results`, { cookie: viewer }),
      );
      const main = results.find((x: { blockId: string }) => x.blockId === "s").result;
      expect(main.rows).toHaveLength(6);
      expect(main.columns[0].id).toBe(region);
    });

    test("a report of only text and images has nothing to run", async () => {
      const id = await create({ blocks: [text("t", "tab1")] });
      const r = await run(id);
      expect([r.status, r.errorCode]).toEqual(["failed", "nothing_to_run"]);
    });
  });

  describe("exports", () => {
    let id: string;
    const read = async (kind: "reports" | "runs", target: string) => {
      const r = await exportOf(kind, target, { format: "xlsx" });
      expect(r.status).toBe(200);
      return sheets(r);
    };
    beforeAll(async () => {
      id = await create({
        tabs,
        blocks: [
          table("a", "tab1"),
          text("t", "tab1"),
          table("s", "tab2", { limit: 1 }),
          {
            id: "x",
            tabId: "tab2",
            type: "crosstab",
            title: "Cross",
            rows: [item],
            columns: [code],
            measures: [qty],
            totals: { rows: true, columns: false, grand: false },
            filters: [{ field: code, op: "in", values: ["C000", "C001", "C002"] }],
            layout: { x: 0, y: 500, w: 400, h: 300 },
          },
        ],
      });
    });

    test("live and recorded files agree: every tab, sections as the first column", async () => {
      const r = await run(id);
      const [live, recorded] = [await read("reports", id), await read("runs", r.id)];
      expect(Object.keys(live)).toEqual(Object.keys(recorded));
      expect(live).toMatchObject({
        "Table a": recorded["Table a"],
        "Table s": recorded["Table s"],
        Cross: recorded.Cross,
      });
      const s = live["Table s"] as unknown[][];
      expect(s[0]?.[0]).toBe("Region");
      expect(s.slice(1).map((x) => x[0] ?? null)).toHaveLength(3);
      expect(s.slice(1).map((x) => x[0] ?? null)).toContain("North");
      expect(live.Cross?.flat()).toContain("North");
      expect(Object.keys(live).some((n) => /notes|text/i.test(n))).toBe(false);
      expect(JSON.stringify(live)).toContain("By region");
      // CSV works for a block on a tab that was never opened, not for text.
      const csv = await exportOf("reports", id, { format: "csv", blockId: "s" });
      expect((await csv.text()).split(/\r?\n/)[0]).toContain("Region");
      const textCsv = await exportOf("reports", id, { format: "csv", blockId: "t" });
      expect([textCsv.status, await codeOf(textCsv)]).toEqual([422, "block_not_exportable"]);
    });

    test("data files hold every section; the PDF says how many it shows", async () => {
      const many = await create({
        tabs: [{ id: "tab1", name: "Codes", section: { field: code, dir: "asc" } }],
        blocks: [table("a", "tab1", { columns: [item, qty] })],
      });
      const rows = (await read("reports", many))["Table a"] as unknown[][];
      expect(new Set(rows.slice(1).map((r) => r[0])).size).toBe(130);
      rendered = [];
      const pdf = await exportOf("reports", many, { format: "pdf" });
      expect(pdf.status).toBe(200);
      expect(notices(pdf)).toContainEqual(expect.objectContaining({ code: "sections_limited" }));
      expect(rendered[0]?.definition.tabs[0]?.section?.field).toBe(code);
    });

    test("the PDF row limit is told per section, and only when it cuts one", async () => {
      const notice = async (max: number) => {
        (app.exports as unknown as { config: { pdfMaxRows: number } }).config.pdfMaxRows = max;
        const r = await exportOf("reports", id, { format: "pdf" });
        return notices(r).filter((n) => n.code === "pdf_row_limit");
      };
      const config = (app.exports as unknown as { config: { pdfMaxRows: number } }).config;
      const before = config.pdfMaxRows;
      try {
        // "a" has three rows; "s" one row and "x" three rows in each of three sections.
        expect(await notice(3)).toEqual([]);
        expect((await notice(2)).map((n) => n.blockId)).toEqual(["a", "x"]);
      } finally {
        config.pdfMaxRows = before;
      }
    });

    test("a report of only text: a PDF, but no data file", async () => {
      const only = await create({ blocks: [text("t", "tab1")] });
      expect((await exportOf("reports", only, { format: "pdf" })).status).toBe(200);
      const xlsx = await exportOf("reports", only, { format: "xlsx" });
      expect([xlsx.status, await codeOf(xlsx)]).toEqual([422, "nothing_to_export"]);
    });

    test("a run's PDF keeps an image the report no longer has; others' images stay out", async () => {
      const rep = await create({ tabs, blocks: [] });
      const bytes = png(6, 6);
      const imageId = await uploaded(rep, bytes);
      await update(rep, {
        tabs,
        blocks: [table("a", "tab2"), image("i", "tab2", imageId)],
      });
      const r = await run(rep);
      await update(rep, { tabs, blocks: [table("a", "tab2")] });
      await app.sql`UPDATE report_images SET created_at = now() - interval '3 days' WHERE report_id = ${rep}`;
      await purgeImages(app.sql);
      rendered = [];
      expect((await exportOf("runs", r.id, { format: "pdf" })).status).toBe(200);
      expect(rendered[0]?.assets).toEqual({
        [imageId]: { type: "image/png", data: Buffer.from(bytes).toString("base64") },
      });
      // The live report's file has no images.
      await exportOf("reports", rep, { format: "pdf" });
      expect(rendered[1]?.assets).toEqual({});
      // A draft can't name another report's image.
      const other = await create({ blocks: [table("a", "tab1")] });
      const draft = { blocks: [table("a", "tab1"), image("i", "tab1", imageId)] };
      const no = await exportOf("reports", other, { format: "pdf", definition: draft }, editor);
      expect(no.status).toBe(400);
      expect(rendered).toHaveLength(2);
    });

    test("20 MiB of images fit the renderer's limit, read once access is checked", async () => {
      const rep = await create({ blocks: [] });
      const ids: string[] = [];
      for (let i = 0; i < 10; i++) ids.push(await uploaded(rep, png(4, 3, MAX_IMAGE_BYTES)));
      await update(rep, {
        blocks: [table("a", "tab1"), ...ids.map((x, i) => image(`i${i}`, "tab1", x))],
      });
      rendered = [];
      expect((await exportOf("reports", rep, { format: "pdf" })).status).toBe(200);
      expect(Object.keys(rendered[0]?.assets ?? {})).toHaveLength(10);
      expect(JSON.stringify(rendered[0]).length).toBeGreaterThan(26 * 1024 * 1024);
      const spy = spyOn(app.queries, "execute");
      const hidden = await exportOf("reports", crypto.randomUUID(), { format: "pdf" });
      expect(hidden.status).toBe(404);
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }, 60_000);

    test("rows a run didn't keep say so for their block", async () => {
      const r = await run(id);
      await app.sql`UPDATE run_queries SET result = NULL, result_omitted = true
        WHERE run_id = ${r.id} AND block_id = 's'`;
      rendered = [];
      expect((await exportOf("runs", r.id, { format: "pdf" })).status).toBe(200);
      expect(rendered[0]?.blocks.s).toMatchObject({ status: "unavailable", omitted: true });
    });
  });
});
