import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { ModelDefinition, QueryResult } from "@quackui/shared";
import { shareResult } from "../src/share/view.ts";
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
const net = M("sales", "net_amount", "sum");
const currency = { kind: "currency", currency: "GBP", decimals: 2 } as const;

test("share link results keep the model default format of each column", () => {
  const result = {
    columns: [
      { id: net, label: "Net", role: "measure", kind: "number", type: "DOUBLE", format: currency },
      { id: category, label: "Category", role: "dimension", kind: "text", type: "VARCHAR" },
    ],
    rows: [[1, "Toys"]],
    rowCount: 1,
    truncated: false,
  } as unknown as QueryResult;
  expect(shareResult(result).columns.map((c) => c.format)).toEqual([currency, undefined]);
});

describe.skipIf(!hasDb)("value formats API", () => {
  let app: SourcesApp;
  let editor: string;
  let team: string;
  let modelId: string;
  let base: { sources: unknown; definition: ModelDefinition };

  beforeAll(async () => {
    app = await startSourcesApp({}, true, { jobs: true });
    await app.sources.run();
    editor = await createUser(app, "editor");
    team = await sharedFolder(app);
    const retail = await sourceByPath(app, "samples/retail.duckdb");
    const d = await readJson(
      await app.req("/api/models/draft", {
        json: { sources: [{ sourceId: retail.id }] },
        cookie: app.admin,
      }),
    );
    base = { sources: d.sources, definition: reviewAll(d.definition) as ModelDefinition };
  });
  afterAll(() => app.close());

  const withDefaults = (def: ModelDefinition): ModelDefinition => ({
    ...def,
    measures: def.measures.map((m) => (m.id === net ? { ...m, format: currency } : m)),
  });

  test("model defaults: write protection, validation and query results", async () => {
    const undeclared = await app.req("/api/models", {
      json: { name: "Formats", sources: base.sources, definition: withDefaults(base.definition) },
      cookie: app.admin,
    });
    expect(undeclared.status).toBe(409);
    expect((await readJson(undeclared)).error).toMatchObject({
      code: "unsupported_write_features",
      details: { missing: ["valueFormats"] },
    });

    const mismatched = withDefaults(base.definition);
    mismatched.dimensions = mismatched.dimensions.map((d) =>
      d.id === category ? { ...d, format: currency } : d,
    );
    const invalid = await app.req("/api/models", {
      json: {
        name: "Formats",
        sources: base.sources,
        definition: mismatched,
        writeFeatures: ["valueFormats"],
      },
      cookie: app.admin,
    });
    expect(invalid.status).toBe(400);
    expect(JSON.stringify(await readJson(invalid))).toContain("format_mismatch");

    const created = await app.req("/api/models", {
      json: {
        name: "Formats",
        sources: base.sources,
        definition: withDefaults(base.definition),
        writeFeatures: ["valueFormats"],
      },
      cookie: app.admin,
    });
    expect(created.status).toBe(201);
    modelId = (await readJson(created)).model.id;
    await shareModel(app, modelId);

    // An outdated model editor that dropped the default can't save over it.
    const current = await readJson(await app.req(`/api/models/${modelId}`, { cookie: app.admin }));
    const old = await app.req(`/api/models/${modelId}`, {
      method: "PUT",
      json: {
        name: "Formats",
        sources: base.sources,
        definition: base.definition,
        expectedVersion: current.model.currentVersion,
      },
      cookie: app.admin,
    });
    expect(old.status).toBe(409);
    expect((await readJson(old)).error.code).toBe("unsupported_write_features");

    const query = await app.req(`/api/models/${modelId}/query`, {
      json: { spec: { dimensions: [category], measures: [net, `${net}~count`] } },
      cookie: editor,
    });
    expect(query.status).toBe(200);
    const result = (await readJson(query)) as QueryResult;
    expect(result.columns.map((c) => c.format)).toEqual([undefined, currency, undefined]);
  });

  test("reports with new format kinds or field formats need the valueFormats feature", async () => {
    const definition = {
      blocks: [
        { id: "t", type: "table", columns: [category, { field: net, format: currency }] },
        {
          id: "x",
          type: "crosstab",
          rows: [category],
          measures: [net],
          fieldFormats: { [net]: { kind: "compact", decimals: 1 } },
        },
      ],
    };
    const create = (writeFeatures?: string[]) =>
      app.req("/api/reports", {
        json: {
          name: "Money",
          modelId,
          folderId: team,
          definition,
          ...(writeFeatures ? { writeFeatures } : {}),
        },
        cookie: editor,
      });
    const refused = await create();
    expect(refused.status).toBe(409);
    expect((await readJson(refused)).error).toMatchObject({
      code: "unsupported_write_features",
      details: { missing: ["valueFormats"] },
    });
    const saved = await create(["valueFormats"]);
    expect(saved.status).toBe(201);
    const report = (await readJson(saved)).report;
    expect(report.definition.blocks[0].columns[1].format).toEqual(currency);
    expect(report.definition.blocks[1].fieldFormats).toEqual({
      [net]: { kind: "compact", decimals: 1 },
    });

    // An outdated editor that stripped them can't save over the report.
    const [before] =
      await app.sql`SELECT definition, revision FROM reports WHERE id = ${report.id}`;
    const old = await app.req(`/api/reports/${report.id}`, {
      method: "PUT",
      json: {
        name: report.name,
        revision: report.revision,
        definition: { blocks: [{ id: "t", type: "table", columns: [category, net] }] },
      },
      cookie: editor,
    });
    expect(old.status).toBe(409);
    const [after] = await app.sql`SELECT definition, revision FROM reports WHERE id = ${report.id}`;
    expect(after).toEqual(before);

    const badPattern = await app.req("/api/reports", {
      json: {
        name: "Bad",
        modelId,
        folderId: team,
        writeFeatures: ["valueFormats"],
        definition: {
          blocks: [
            {
              id: "t",
              type: "table",
              columns: [{ field: net, format: { kind: "custom", pattern: "0 units" } }],
            },
          ],
        },
      },
      cookie: editor,
    });
    expect(badPattern.status).toBe(400);
  });
});
