import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { ModelDefinition } from "@quackui/shared";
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

const D = (t: string, c: string) => `d:retail.main.${t}.${c}`;
const M = (t: string, c: string, a: string) => `m:retail.main.${t}.${c}.${a}`;
const category = D("dim_product", "category");
const year = D("dim_date", "year");
const qty = M("sales", "quantity", "sum");

const definition = {
  filters: [
    { id: "p1", field: year, op: "eq", values: [], prompt: { label: "Year", required: false } },
  ],
  blocks: [
    {
      id: "t",
      type: "table",
      columns: [category, qty],
      sort: [{ field: qty, dir: "desc" }],
      limit: 5,
    },
    { id: "c", type: "chart", chart: "column", category: year, measures: [qty], width: "half" },
    {
      id: "x",
      type: "crosstab",
      rows: [category],
      columns: [year],
      measures: [qty],
      totals: { rows: true, columns: true, grand: true },
      width: "half",
    },
  ],
};

describe.skipIf(!hasDb)("reports API", () => {
  let app: SourcesApp;
  let viewer: string;
  let editor: string;
  let modelId: string;

  async function createModel(name: string) {
    const retail = await sourceByPath(app, "samples/retail.duckdb");
    const d = await readJson(
      await app.req("/api/models/draft", {
        json: { sources: [{ sourceId: retail.id }] },
        cookie: app.admin,
      }),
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

  let team: string;
  // Reports go in a folder Everyone can edit unless a test says otherwise.
  const create = (body: object, cookie = editor) =>
    app.req("/api/reports", { json: { folderId: team, ...body }, cookie });
  const put = (id: string, body: object, cookie = editor) =>
    app.req(`/api/reports/${id}`, { method: "PUT", json: body, cookie });

  beforeAll(async () => {
    app = await startSourcesApp();
    await app.sources.run();
    viewer = await createUser(app, "viewer");
    editor = await createUser(app, "editor");
    modelId = await createModel("Retail");
    team = await sharedFolder(app);
  });
  afterAll(() => app.close());

  test("an editor creates, reads, saves and deletes a report; viewers only read", async () => {
    const r = await create({ name: "Sales overview", modelId });
    expect(r.status).toBe(201);
    const created = (await readJson(r)).report;
    expect(created).toMatchObject({
      name: "Sales overview",
      model: { id: modelId, name: "Retail" },
      folder: { id: team, name: "Team" },
      permission: "edit",
      revision: 1,
      blockCount: 0,
      modelVersion: 1,
      definition: { filters: [], layout: { mode: "free", snap: true }, blocks: [] },
    });
    expect(created.createdBy.displayName).toBe("A editor");

    const saved = await put(created.id, {
      name: "Sales overview",
      description: "Top products",
      definition,
      revision: 1,
    });
    expect(saved.status).toBe(200);
    const body = (await readJson(saved)).report;
    expect(body.revision).toBe(2);
    expect(body.blockCount).toBe(3);
    // Legacy widths are laid out: the full-width table, then two halves side by side.
    expect(body.definition.blocks.map((b: { layout: object }) => b.layout)).toEqual([
      { x: 0, y: 0, w: 1120, h: 360 },
      { x: 0, y: 376, w: 552, h: 360 },
      { x: 568, y: 376, w: 552, h: 360 },
    ]);
    expect(body.definition.blocks[1]).toMatchObject({ id: "c", series: null });
    expect(body.definition.blocks[1].width).toBeUndefined();

    const list = await readJson(await app.req("/api/reports", { cookie: viewer }));
    expect(list.reports.map((x: { name: string }) => x.name)).toContain("Sales overview");
    expect(list.reports[0].definition).toBeUndefined();
    expect((await app.req(`/api/reports/${created.id}`, { cookie: viewer })).status).toBe(200);

    // Viewers can't write.
    expect((await create({ name: "Nope", modelId }, viewer)).status).toBe(403);
    expect((await put(created.id, { name: "x", definition, revision: 2 }, viewer)).status).toBe(
      403,
    );
    expect(
      (await app.req(`/api/reports/${created.id}`, { method: "DELETE", cookie: viewer })).status,
    ).toBe(403);
    expect(
      (await app.req(`/api/reports/${created.id}/duplicate`, { method: "POST", cookie: viewer }))
        .status,
    ).toBe(403);

    // Anonymous and cross-origin requests are refused.
    expect((await app.req("/api/reports")).status).toBe(401);
    expect(
      (
        await app.req("/api/reports", {
          json: { name: "X", modelId },
          cookie: editor,
          headers: { origin: "http://evil.example" },
        })
      ).status,
    ).toBe(403);

    expect(
      (await app.req(`/api/reports/${created.id}`, { method: "DELETE", cookie: editor })).status,
    ).toBe(204);
    expect((await app.req(`/api/reports/${created.id}`, { cookie: viewer })).status).toBe(404);
  });

  test("versionless charts can be created, added and saved again, while new current charts default to Automatic", async () => {
    const chart = { id: "chart", type: "chart", chart: "column", category: year, measures: [qty] };
    const createLegacy = await create({
      name: "Legacy chart writes",
      modelId,
      definition: { blocks: [chart] },
    });
    expect(createLegacy.status).toBe(201);
    const legacy = (await readJson(createLegacy)).report;
    expect(legacy.definition.blocks[0].chartConfig).toBeUndefined();

    const second = { ...chart, id: "another", chart: "line" };
    const versionless = {
      name: legacy.name,
      definition: { blocks: [chart, second] },
      revision: legacy.revision,
    };
    const add = await put(legacy.id, versionless);
    expect(add.status).toBe(200);
    const added = (await readJson(add)).report;
    expect(added.definition.blocks.every((b: { chartConfig?: unknown }) => !b.chartConfig)).toBe(
      true,
    );
    expect((await put(legacy.id, { ...versionless, revision: added.revision })).status).toBe(200);

    const current = await create({
      name: "Current chart writes",
      modelId,
      chartWriteVersion: 1,
      definition: { blocks: [chart, { id: "converted", type: "table" }] },
    });
    expect(current.status).toBe(201);
    const created = (await readJson(current)).report;
    expect(created.definition.blocks[0].chartConfig).toEqual({
      version: 1,
      templateRevision: 1,
      preset: "automatic",
    });

    const convert = await put(created.id, {
      name: created.name,
      revision: created.revision,
      chartWriteVersion: 1,
      definition: { blocks: [created.definition.blocks[0], { ...chart, id: "converted" }] },
    });
    expect(convert.status).toBe(200);
    const converted = (await readJson(convert)).report;
    expect(converted.definition.blocks[1].chartConfig).toEqual({
      version: 1,
      templateRevision: 1,
      preset: "automatic",
    });
  });

  test("a chart write conflict preserves the saved body and revision even when an old writer removes charts", async () => {
    const chartConfig = {
      version: 1,
      templateRevision: 1,
      preset: "orchid",
      overrides: { animation: false },
    };
    const def = { blocks: [{ id: "chart", type: "chart", chart: "column", chartConfig }] };
    const versionless = await create({ name: "Refused chart write", modelId, definition: def });
    expect(versionless.status).toBe(409);
    expect((await readJson(versionless)).error).toMatchObject({ code: "chart_write_version" });
    const saved = await create({
      name: "Protected chart",
      modelId,
      chartWriteVersion: 1,
      definition: def,
    });
    expect(saved.status).toBe(201);
    const original = (await readJson(saved)).report;
    for (const chartWriteVersion of [undefined, 2]) {
      const update = await put(original.id, {
        name: original.name,
        revision: original.revision,
        chartWriteVersion,
        definition: { blocks: [] },
      });
      expect(update.status).toBe(409);
      expect((await readJson(update)).error).toMatchObject({ code: "chart_write_version" });
    }
    const read = await readJson(await app.req(`/api/reports/${original.id}`, { cookie: editor }));
    expect(read.report).toEqual(original);
    const duplicate = await app.req(`/api/reports/${original.id}/duplicate`, {
      method: "POST",
      cookie: editor,
    });
    expect(duplicate.status).toBe(201);
    expect((await readJson(duplicate)).report.definition).toEqual(original.definition);
  });

  test("unsupported stored charts are readable and cannot be overwritten by a compatible-version writer", async () => {
    const createReport = await create({ name: "Future chart", modelId });
    const original = (await readJson(createReport)).report;
    const layout = { x: 16, y: 24, w: 480, h: 240 };
    const stored = {
      blocks: [
        {
          id: "future",
          type: "chart",
          chart: "column",
          layout,
          title: "Future chart",
          chartConfig: { version: 5 },
        },
      ],
    };
    await app.sql`UPDATE reports SET definition = ${JSON.stringify(stored)}::jsonb WHERE id = ${original.id}`;
    const response = await app.req(`/api/reports/${original.id}`, { cookie: viewer });
    expect(response.status).toBe(200);
    expect((await readJson(response)).report.definition.blocks[0]).toMatchObject({
      id: "future",
      title: "Future chart",
      layout,
      unavailableChart: { reason: "configuration" },
    });
    const update = await put(original.id, {
      name: original.name,
      revision: original.revision,
      chartWriteVersion: 1,
      definition: { blocks: [] },
    });
    expect(update.status).toBe(409);
    expect((await readJson(update)).error).toMatchObject({ code: "unsupported_chart" });
    const [row] = await app.sql`SELECT definition, revision FROM reports WHERE id = ${original.id}`;
    expect(row.revision).toBe(original.revision);
    expect(JSON.parse(row.definition)).toEqual(stored);
  });

  test("filters that ignore case need the caseInsensitiveFilters write feature and survive a round trip", async () => {
    const contains = { field: category, op: "contains", values: ["toy"] };
    const definition = {
      filters: [{ id: "f", ...contains, ignoreCase: true }],
      blocks: [
        {
          id: "t",
          type: "table",
          columns: [category],
          filters: [{ ...contains, op: "starts_with", ignoreCase: true }],
        },
      ],
    };
    const refused = await create({ name: "Undeclared case", modelId, definition });
    expect(refused.status).toBe(409);
    expect((await readJson(refused)).error).toMatchObject({
      code: "unsupported_write_features",
      details: { missing: ["caseInsensitiveFilters"] },
    });
    const blockOnly = await create({
      name: "Undeclared block case",
      modelId,
      definition: { ...definition, filters: [] },
    });
    expect(blockOnly.status).toBe(409);

    const saved = await create({
      name: "Declared case",
      modelId,
      writeFeatures: ["caseInsensitiveFilters"],
      definition,
    });
    expect(saved.status).toBe(201);
    const report = (await readJson(saved)).report;
    expect(report.definition.filters[0]).toMatchObject({ op: "contains", ignoreCase: true });
    expect(report.definition.blocks[0].filters[0]).toMatchObject({
      op: "starts_with",
      ignoreCase: true,
    });

    // An outdated editor strips the setting it doesn't know; its save over the report is refused.
    const [before] =
      await app.sql`SELECT definition, revision FROM reports WHERE id = ${report.id}`;
    const old = await put(report.id, {
      name: report.name,
      revision: report.revision,
      definition: {
        filters: [{ id: "f", ...contains }],
        blocks: [{ id: "t", type: "table", columns: [category], filters: [] }],
      },
    });
    expect(old.status).toBe(409);
    expect((await readJson(old)).error.code).toBe("unsupported_write_features");
    const [after] = await app.sql`SELECT definition, revision FROM reports WHERE id = ${report.id}`;
    expect(after).toEqual(before);
    const read = await readJson(await app.req(`/api/reports/${report.id}`, { cookie: viewer }));
    expect(read.report.definition.filters[0].ignoreCase).toBe(true);

    // The setting on another operator is a problem of the filter, not a silent no-op.
    const wrong = await create({
      name: "Case on is",
      modelId,
      writeFeatures: ["caseInsensitiveFilters"],
      definition: {
        filters: [{ id: "f", field: category, op: "eq", values: ["Toys"], ignoreCase: true }],
        blocks: [],
      },
    });
    expect(wrong.status).toBe(400);

    // Reports without it save as before, false included.
    const plain = await create({
      name: "Plain contains",
      modelId,
      definition: { filters: [{ id: "f", ...contains, ignoreCase: false }], blocks: [] },
    });
    expect(plain.status).toBe(201);
  });

  test("relative dates need the relativeDates write feature; older editors can't save over them", async () => {
    const orderDate = "d:retail.main.dim_date.full_date";
    const periodDef = {
      timeZone: "Europe/London",
      filters: [{ id: "p", field: orderDate, op: "in_period", values: ["last:30:day"] }],
      blocks: [],
    };
    const refused = await create({ name: "Undeclared period", modelId, definition: periodDef });
    expect(refused.status).toBe(409);
    expect((await readJson(refused)).error).toMatchObject({
      code: "unsupported_write_features",
      details: { missing: ["relativeDates"] },
    });
    const zoneOnly = await create({
      name: "Undeclared zone",
      modelId,
      definition: { timeZone: "UTC", blocks: [] },
    });
    expect(zoneOnly.status).toBe(409);
    const blockPeriod = await create({
      name: "Undeclared block period",
      modelId,
      definition: {
        blocks: [
          {
            id: "t",
            type: "table",
            columns: [orderDate],
            filters: [{ field: orderDate, op: "in_period", values: ["today"] }],
          },
        ],
      },
    });
    expect(blockPeriod.status).toBe(409);

    const saved = await create({
      name: "Declared period",
      modelId,
      writeFeatures: ["relativeDates", "somethingNewer"],
      definition: periodDef,
    });
    expect(saved.status).toBe(201);
    const report = (await readJson(saved)).report;
    expect(report.definition.timeZone).toBe("Europe/London");
    expect(report.definition.filters[0]).toMatchObject({
      op: "in_period",
      values: ["last:30:day"],
    });

    // An outdated editor strips what it doesn't know; its save over the report is refused.
    const old = await put(report.id, {
      name: report.name,
      revision: report.revision,
      definition: { filters: [], blocks: [] },
    });
    expect(old.status).toBe(409);
    expect((await readJson(old)).error.code).toBe("unsupported_write_features");
    // Even with an older revision, the editor learns it can't save this report at all.
    const older = await put(report.id, {
      name: report.name,
      revision: report.revision - 1 || 99,
      definition: { filters: [], blocks: [] },
    });
    expect((await readJson(older)).error.code).toBe("unsupported_write_features");
    const read = await readJson(await app.req(`/api/reports/${report.id}`, { cookie: viewer }));
    expect(read.report.revision).toBe(report.revision);
    expect(read.report.definition.filters).toHaveLength(1);

    const declared = await put(report.id, {
      name: report.name,
      revision: report.revision,
      writeFeatures: ["relativeDates"],
      definition: { ...periodDef, filters: [] },
    });
    expect(declared.status).toBe(200);

    // Reports without the feature save as before, with or without a declaration.
    const legacy = await create({ name: "Legacy dates", modelId, definition: { blocks: [] } });
    expect(legacy.status).toBe(201);
    expect((await readJson(legacy)).report.definition.timeZone).toBeUndefined();

    const bad = await create({
      name: "Bad period",
      modelId,
      writeFeatures: ["relativeDates"],
      definition: {
        blocks: [],
        filters: [{ id: "p", field: orderDate, op: "in_period", values: ["last:0:day"] }],
      },
    });
    expect(bad.status).toBe(400);
    const badZone = await create({
      name: "Bad zone",
      modelId,
      writeFeatures: ["relativeDates"],
      definition: { blocks: [], timeZone: "Mars/Olympus" },
    });
    expect(badZone.status).toBe(400);
  });

  test("conditional formatting: write protection and validation against column kinds", async () => {
    const brand = "brand";
    // A model with a Min over a text column, whose kind only the source catalog knows.
    const retail = await sourceByPath(app, "samples/retail.duckdb");
    const d = await readJson(
      await app.req("/api/models/draft", {
        json: { sources: [{ sourceId: retail.id }] },
        cookie: app.admin,
      }),
    );
    const def = reviewAll(d.definition) as ModelDefinition;
    const product = def.dimensions.find((x) => x.id === category);
    if (!product) throw new Error("no category");
    def.measures.push({
      id: "m:first_brand",
      label: "First brand",
      table: product.table,
      column: brand,
      aggregation: "min",
      additivity: { kind: "non_additive" },
    });
    const made = await app.req("/api/models", {
      json: { name: "Formatted", sources: d.sources, definition: def },
      cookie: app.admin,
    });
    expect(made.status).toBe(201);
    const formatted = (await readJson(made)).model.id as string;
    await shareModel(app, formatted);

    const rule = (r: object) => ({ id: "r1", tone: "negative", icon: "down", note: "Loss", ...r });
    const table = (field: string, conditional: object) => ({
      blocks: [{ id: "t", type: "table", columns: [category, { field, conditional }] }],
    });
    const save = (name: string, definition: object, features = ["conditionalFormatting"]) =>
      create({ name, modelId: formatted, writeFeatures: features, definition });
    const losses = table(qty, { rules: [rule({ op: "lt", values: [0] })] });

    const undeclared = await save("Undeclared", losses, ["relativeDates", "calculations"]);
    expect(undeclared.status).toBe(409);
    expect((await readJson(undeclared)).error).toMatchObject({
      code: "unsupported_write_features",
      details: { missing: ["conditionalFormatting"] },
    });
    const saved = await save("Losses", losses);
    expect(saved.status).toBe(201);
    const r = (await readJson(saved)).report;
    expect(r.definition.blocks[0].columns[1]).toMatchObject({
      field: qty,
      conditional: { rules: [{ id: "r1", op: "lt", values: [0], note: "Loss", bold: false }] },
    });
    // An outdated editor strips the formatting; its save is refused and nothing is lost.
    const old = await put(r.id, {
      name: r.name,
      revision: r.revision,
      definition: { blocks: [{ id: "t", type: "table", columns: [category, qty] }] },
    });
    expect(old.status).toBe(409);
    expect((await readJson(old)).error.code).toBe("unsupported_write_features");
    const still = await readJson(await app.req(`/api/reports/${r.id}`, { cookie: editor }));
    expect(still.report.definition).toEqual(r.definition);

    const minText = table("m:first_brand", {
      rules: [rule({ op: "contains", values: ["a"] })],
    });
    expect((await save("Min of text", minText)).status).toBe(201);
    const bad: [string, object][] = [
      ["order on text", table(category, { rules: [rule({ op: "gt", values: ["a"] })] })],
      [
        "order on Min of text",
        table("m:first_brand", { rules: [rule({ op: "gt", values: [1] })] }),
      ],
      ["scale on text", table("m:first_brand", { rules: [], scale: { scheme: "blue" } })],
    ];
    for (const [name, definition] of bad) {
      // The table shows category once: format it in place.
      const one = definition as { blocks: { columns: (string | { field: string })[] }[] };
      for (const b of one.blocks)
        b.columns = b.columns.filter(
          (c, i) => i > 0 || (b.columns[1] as { field: string }).field !== c,
        );
      const res = await save(name, one);
      expect(res.status).toBe(400);
      const { error } = await readJson(res);
      expect(error.code).toBe("invalid_report");
      expect(error.details.problems[0]).toMatchObject({
        blockId: "t",
        itemId: (one.blocks[0]?.columns.at(-1) as { field: string } | undefined)?.field,
      });
    }
    // Colour alone is refused.
    const noCue = table(qty, {
      rules: [{ id: "r1", op: "lt", values: [0], tone: "negative" }],
    });
    expect((await save("No cue", noCue)).status).toBe(400);
    const stray = await save("Stray key", {
      blocks: [
        {
          id: "x",
          type: "crosstab",
          rows: [category],
          measures: [qty],
          measureFormats: { [year]: { rules: [rule({ op: "lt", values: [0] })] } },
        },
      ],
    });
    expect((await readJson(stray)).error.details.problems[0].code).toBe("conditional_field");
  });

  test("layouts round-trip; stored legacy definitions read back laid out; bounds are checked", async () => {
    const r = (await readJson(await create({ name: "Layouts", modelId }))).report;
    const grid = {
      layout: { mode: "grid", snap: false },
      blocks: [{ id: "t", type: "table", columns: [category], layout: { x: 6, y: 2, w: 6, h: 5 } }],
    };
    const saved = await readJson(
      await put(r.id, { name: "Layouts", definition: grid, revision: 1 }),
    );
    // Columns saved as bare field ids read back as columns with no settings.
    expect(saved.report.definition).toMatchObject({
      ...grid,
      blocks: [{ ...grid.blocks[0], columns: [{ field: category }] }],
    });

    // A definition stored before layouts existed.
    await app.sql`UPDATE reports SET definition = ${JSON.stringify({
      filters: [],
      blocks: [
        { id: "a", type: "table", width: "third", columns: [category] },
        { id: "b", type: "table", width: "third" },
      ],
    })}::jsonb WHERE id = ${r.id}`;
    const read = (await readJson(await app.req(`/api/reports/${r.id}`, { cookie: viewer }))).report;
    expect(read.definition.layout).toEqual({ mode: "free", snap: true });
    expect(read.definition.blocks.map((b: { layout: object }) => b.layout)).toEqual([
      { x: 0, y: 0, w: 362, h: 360 },
      { x: 378, y: 0, w: 362, h: 120 },
    ]);
    // Its table's columns were bare field ids: they read as columns, and save back as columns.
    expect(read.definition.blocks[0].columns).toEqual([{ field: category }]);
    const resaved = await put(r.id, { name: "Layouts", definition: read.definition, revision: 2 });
    expect(resaved.status).toBe(200);
    const [row] = await app.sql`SELECT definition FROM reports WHERE id = ${r.id}`;
    const stored = typeof row.definition === "string" ? JSON.parse(row.definition) : row.definition;
    expect(stored.blocks[0].columns).toEqual([{ field: category }]);

    const off = await put(r.id, {
      name: "Layouts",
      definition: {
        blocks: [{ id: "t", type: "table", layout: { x: 1100, y: 0, w: 200, h: 100 } }],
      },
      revision: 3,
    });
    expect(off.status).toBe(400);
    const err = (await readJson(off)).error;
    expect(err.code).toBe("invalid_report");
    expect(err.details.problems).toMatchObject([{ code: "layout_bounds", blockId: "t" }]);
  });

  test("names are unique ignoring case; unknown models are 404", async () => {
    expect((await create({ name: "Unique one", modelId })).status).toBe(201);
    const dup = await create({ name: "UNIQUE ONE", modelId });
    expect([dup.status, (await readJson(dup)).error.code]).toEqual([409, "name_taken"]);
    const unknown = await create({ name: "Other", modelId: crypto.randomUUID() });
    expect(unknown.status).toBe(404);
  });

  test("a stale save is refused with the current revision", async () => {
    const id = (await readJson(await create({ name: "Stale", modelId }))).report.id;
    expect((await put(id, { name: "Stale", definition, revision: 1 })).status).toBe(200);
    const late = await put(id, { name: "Stale", definition, revision: 1 });
    const err = (await readJson(late)).error;
    expect([late.status, err.code, err.details.revision]).toEqual([409, "stale_revision", 2]);
  });

  test("malformed bodies are bad_request; rule breaks are invalid_report with problems", async () => {
    const id = (await readJson(await create({ name: "Invalid", modelId }))).report.id;
    const malformed = await put(id, {
      name: "Invalid",
      definition: { blocks: [{ id: "x", type: "map" }] },
      revision: 1,
    });
    expect([malformed.status, (await readJson(malformed)).error.code]).toEqual([
      400,
      "bad_request",
    ]);

    const bad = await put(id, {
      name: "Invalid",
      definition: {
        filters: [{ id: "f1", field: year, op: "eq", values: ["2024"] }],
        blocks: [
          {
            id: "x",
            type: "crosstab",
            rows: [qty, "d:retail.main.gone.col"],
            measures: [qty],
            sort: [{ field: year, dir: "asc" }],
          },
        ],
      },
      revision: 1,
    });
    const err = (await readJson(bad)).error;
    expect([bad.status, err.code]).toEqual([400, "invalid_report"]);
    expect(
      err.details.problems.map((p: { code: string; blockId?: string; filterId?: string }) => [
        p.code,
        p.blockId ?? p.filterId,
      ]),
    ).toEqual([
      ["filter_values", "f1"],
      ["wrong_role", "x"],
      ["unknown_field", "x"],
      ["duplicate_field", "x"],
      ["sort_field", "x"],
    ]);
    // Nothing was saved.
    const now = (await readJson(await app.req(`/api/reports/${id}`, { cookie: editor }))).report;
    expect(now.revision).toBe(1);
  });

  test("duplicate names copies in sequence", async () => {
    const src = (await readJson(await create({ name: "Dup", modelId, definition }))).report;
    const dup = (id: string) =>
      app.req(`/api/reports/${id}/duplicate`, { method: "POST", cookie: editor });
    const a = (await readJson(await dup(src.id))).report;
    const b = (await readJson(await dup(src.id))).report;
    expect([a.name, b.name]).toEqual(["Dup (copy)", "Dup (copy 2)"]);
    expect(a.definition).toEqual(src.definition);
    expect(a.revision).toBe(1);
  });

  test("a model used by reports can't be deleted", async () => {
    const other = await createModel("Retail two");
    await create({ name: "Uses two", modelId: other });
    await create({ name: "Also uses two", modelId: other });
    const r = await app.req(`/api/models/${other}`, { method: "DELETE", cookie: app.admin });
    const err = (await readJson(r)).error;
    expect([r.status, err.code, err.details.reports]).toEqual([409, "model_in_use", 2]);
    expect((await app.req(`/api/models/${other}`, { cookie: app.admin })).status).toBe(200);
    const left = (await readJson(await app.req("/api/reports", { cookie: viewer }))).reports;
    expect(left.filter((x: { model: { id: string } }) => x.model.id === other)).toHaveLength(2);

    // With the reports gone, it can be.
    for (const x of left.filter((x: { model: { id: string } }) => x.model.id === other))
      await app.req(`/api/reports/${x.id}`, { method: "DELETE", cookie: editor });
    expect(
      (await app.req(`/api/models/${other}`, { method: "DELETE", cookie: app.admin })).status,
    ).toBe(204);
  });

  test("a save validates against the model version committed before it", async () => {
    const id = (await readJson(await create({ name: "Race", modelId, definition }))).report.id;
    const m = await readJson(await app.req(`/api/models/${modelId}`, { cookie: app.admin }));
    const without = {
      ...m.version.definition,
      measures: m.version.definition.measures.filter((x: { id: string }) => x.id !== qty),
    };
    // Hold the model row in a transaction that removes the measure; the report save waits for it.
    let saved: Promise<Response> | undefined;
    await app.sql.begin(async (tx) => {
      await tx`SELECT id FROM models WHERE id = ${modelId} FOR UPDATE`;
      saved = put(id, { name: "Race", definition, revision: 1 });
      await Bun.sleep(100);
      await tx`INSERT INTO model_versions (model_id, version, definition)
               VALUES (${modelId}, 2, ${JSON.stringify(without)}::jsonb)`;
      await tx`UPDATE models SET current_version = 2 WHERE id = ${modelId}`;
    });
    const r = await (saved as Promise<Response>);
    const err = (await readJson(r)).error;
    expect([r.status, err.code]).toEqual([400, "invalid_report"]);
    expect(err.details.problems.some((p: { itemId?: string }) => p.itemId === qty)).toBe(true);
  });
});
