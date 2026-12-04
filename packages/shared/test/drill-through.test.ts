import { describe, expect, test } from "bun:test";
import { BlockSchema, QuerySpecSchema, writeFeaturesUsed } from "../src/index.ts";

const table = {
  id: "t",
  tabId: "main",
  type: "table",
  layout: { x: 0, y: 0, w: 6, h: 4 },
  columns: [{ field: "d:region" }, { field: "m:net" }],
};
const parse = (drillThrough: unknown) => BlockSchema.safeParse({ ...table, drillThrough });

describe("drill-through setting", () => {
  test("is absent by default", () => {
    const block = BlockSchema.parse(table);
    expect("drillThrough" in block).toBe(false);
  });

  test("accepts show rows and open report", () => {
    expect(parse({ columns: ["d:order"] }).success).toBe(true);
    expect(parse({ columns: ["d:order", "m:net"], limit: 10_000 }).success).toBe(true);
    const target = parse({ report: "6E8B0F1C-9A1D-4C4B-8F55-1B2C3D4E5F60" });
    expect(target.success).toBe(true);
    if (target.success && target.data.type === "table")
      expect(target.data.drillThrough).toEqual({ report: "6e8b0f1c-9a1d-4c4b-8f55-1b2c3d4e5f60" });
  });

  test("refuses empty, oversized and mixed settings", () => {
    expect(parse({ columns: [] }).success).toBe(false);
    expect(parse({ columns: Array.from({ length: 51 }, (_, i) => `d:${i}`) }).success).toBe(false);
    expect(parse({ columns: ["d:a"], limit: 0 }).success).toBe(false);
    expect(parse({ columns: ["d:a"], limit: 10_001 }).success).toBe(false);
    expect(parse({ report: "not-a-uuid" }).success).toBe(false);
    expect(
      parse({ columns: ["d:a"], report: "6e8b0f1c-9a1d-4c4b-8f55-1b2c3d4e5f60" }).success,
    ).toBe(false);
  });

  test("is not on text blocks", () => {
    const text = BlockSchema.parse({
      id: "x",
      tabId: "main",
      type: "text",
      layout: { x: 0, y: 0, w: 6, h: 4 },
      drillThrough: { columns: ["d:a"] },
    });
    expect("drillThrough" in text).toBe(false);
  });

  test("needs the drillThrough write feature", () => {
    expect(writeFeaturesUsed({ blocks: [table] })).not.toContain("drillThrough");
    expect(
      writeFeaturesUsed({ blocks: [{ ...table, drillThrough: { columns: ["d:a"] } }] }),
    ).toContain("drillThrough");
  });
});

describe("detail query spec", () => {
  test("keeps the anchor and refuses unknown keys", () => {
    const spec = QuerySpecSchema.parse({ dimensions: ["d:a"], detail: { measure: "m:net" } });
    expect(spec.detail).toEqual({ measure: "m:net" });
    expect(QuerySpecSchema.parse({ dimensions: ["d:a"] }).detail).toBeUndefined();
    expect(
      QuerySpecSchema.safeParse({ dimensions: ["d:a"], detail: { measure: "m:net", x: 1 } })
        .success,
    ).toBe(false);
  });
});
