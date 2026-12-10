import { describe, expect, test } from "bun:test";
import {
  ApplyImportRequestSchema,
  DEFINITIONS_FORMAT,
  DefinitionsBundleSchema,
  ExportDefinitionsRequestSchema,
  folderPathLabel,
  MAX_BUNDLE_REPORTS,
  PlanItemSchema,
  PreviewImportRequestSchema,
  parseFolderPathLabel,
} from "../src/index.ts";

const model = {
  name: "Sales",
  description: null,
  sources: [{ alias: "sales", source: "data:sales.duckdb" }],
  definition: { tables: [], dimensions: [], measures: [], joins: [], hierarchies: [] },
};
const report = {
  name: "Monthly",
  description: null,
  model: "Sales",
  folder: ["Shared"],
  tags: ["finance"],
  definition: { tabs: [{ id: "t", name: "Page" }], blocks: [] },
};
const bundle = (over: object = {}) => ({
  format: DEFINITIONS_FORMAT,
  sources: [{ key: "data:sales.duckdb", kind: "data", path: "sales.duckdb" }],
  models: [model],
  reports: [report],
  ...over,
});

describe("DefinitionsBundleSchema", () => {
  test("accepts a bundle", () => {
    expect(DefinitionsBundleSchema.safeParse(bundle()).success).toBe(true);
  });

  test("refuses another format", () => {
    expect(DefinitionsBundleSchema.safeParse(bundle({ format: "other/v1" })).success).toBe(false);
  });

  test("refuses a source key listed twice", () => {
    const s = { key: "data:sales.duckdb", kind: "data", path: "sales.duckdb" };
    expect(DefinitionsBundleSchema.safeParse(bundle({ sources: [s, s] })).success).toBe(false);
  });

  test("refuses a binding to a key not in sources", () => {
    expect(DefinitionsBundleSchema.safeParse(bundle({ sources: [] })).success).toBe(false);
  });

  test("refuses an image block with an image id", () => {
    const r = {
      ...report,
      definition: { ...report.definition, blocks: [{ id: "i", type: "image", imageId: "x" }] },
    };
    expect(DefinitionsBundleSchema.safeParse(bundle({ reports: [r] })).success).toBe(false);
  });

  test("refuses a drill-through by id", () => {
    const r = {
      ...report,
      definition: {
        ...report.definition,
        blocks: [
          {
            id: "a",
            type: "table",
            drillThrough: { report: "00000000-0000-4000-8000-000000000000" },
          },
        ],
      },
    };
    expect(DefinitionsBundleSchema.safeParse(bundle({ reports: [r] })).success).toBe(false);
  });

  test("refuses unknown keys", () => {
    expect(DefinitionsBundleSchema.safeParse(bundle({ extra: 1 })).success).toBe(false);
  });

  test("limits reports", () => {
    const reports = Array.from({ length: MAX_BUNDLE_REPORTS + 1 }, (_, i) => ({
      ...report,
      name: `R${i}`,
    }));
    const parsed = DefinitionsBundleSchema.safeParse(bundle({ reports }));
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toContain(String(MAX_BUNDLE_REPORTS));
  });
});

describe("requests", () => {
  test("a plan item may carry a folder too deep to create, so its problem can show", () => {
    const item = {
      kind: "report",
      name: "Deep",
      model: "Retail",
      folder: Array.from({ length: 12 }, (_, i) => `F${i}`),
      action: "create",
      targetId: null,
      problems: [{ code: "folder_too_deep", message: "Too deep" }],
      warnings: [],
    };
    expect(PlanItemSchema.safeParse(item).success).toBe(true);
  });

  test("export needs all or at least one id", () => {
    expect(ExportDefinitionsRequestSchema.safeParse({ all: true }).success).toBe(true);
    expect(ExportDefinitionsRequestSchema.safeParse({}).success).toBe(false);
    expect(ExportDefinitionsRequestSchema.safeParse({ models: [], reports: [] }).success).toBe(
      false,
    );
  });

  test("folder map entries start from different folders, ignoring case", () => {
    const folderMap = [
      { from: ["Shared"], to: ["A"] },
      { from: ["shared"], to: ["B"] },
    ];
    expect(PreviewImportRequestSchema.safeParse({ bundle: "{}", folderMap }).success).toBe(false);
    expect(
      PreviewImportRequestSchema.safeParse({ bundle: "{}", folderMap: [{ from: [], to: ["A"] }] })
        .success,
    ).toBe(false);
  });

  test("import needs a plan id", () => {
    expect(ApplyImportRequestSchema.safeParse({ bundle: "{}" }).success).toBe(false);
    expect(
      ApplyImportRequestSchema.safeParse({ bundle: "{}", planId: "a".repeat(64) }).success,
    ).toBe(true);
  });
});

test("folder path labels", () => {
  expect(folderPathLabel(["Shared", "Finance"])).toBe("/Shared/Finance");
  expect(parseFolderPathLabel(" /Shared/ Finance/ ")).toEqual(["Shared", "Finance"]);
});
