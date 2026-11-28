import { expect, test } from "bun:test";
import {
  CreateReportRequestSchema,
  defaultDefinition,
  PromptAnswerSchema,
  ReportDefinitionSchema,
  rowsPerPage,
  UpdateReportRequestSchema,
} from "../src/index.ts";

test("block defaults fill in; limits and shapes are enforced", () => {
  const d = ReportDefinitionSchema.parse({ blocks: [{ id: "b1", type: "crosstab" }] });
  expect(d).toEqual({
    filters: [],
    layout: { mode: "free", snap: true },
    blocks: [
      {
        id: "b1",
        type: "crosstab",
        layout: { x: 0, y: 0, w: 1120, h: 120 },
        filters: [],
        sort: [],
        rows: [],
        columns: [],
        measures: [],
        totals: { rows: false, columns: false, grand: false },
      },
    ],
  });
  expect(ReportDefinitionSchema.safeParse({ blocks: [] }).success).toBe(true);
  const many = Array.from({ length: 21 }, (_, i) => ({ id: `b${i}`, type: "table" }));
  expect(ReportDefinitionSchema.safeParse({ blocks: many }).success).toBe(false);
  expect(
    ReportDefinitionSchema.safeParse({ blocks: [{ id: "b", type: "table", limit: 10_001 }] })
      .success,
  ).toBe(false);
  expect(ReportDefinitionSchema.safeParse({ blocks: [{ id: "a b", type: "table" }] }).success).toBe(
    false,
  );
  expect(ReportDefinitionSchema.safeParse({ blocks: [{ id: "b", type: "map" }] }).success).toBe(
    false,
  );
  expect(ReportDefinitionSchema.parse(defaultDefinition())).toEqual(defaultDefinition());
});

test("row options: max rows on tables and crosstabs; rows per page is a size or all", () => {
  const ok = (block: object) =>
    ReportDefinitionSchema.safeParse({ blocks: [{ id: "b", ...block }] }).success;
  for (const type of ["table", "crosstab"]) {
    expect(ok({ type, limit: 10, pageSize: 50 })).toBe(true);
    expect(ok({ type, pageSize: "all" })).toBe(true);
    expect(ok({ type, pageSize: 10 })).toBe(true);
    expect(ok({ type, pageSize: 1000 })).toBe(true);
    expect(ok({ type, pageSize: 5 })).toBe(false);
    expect(ok({ type, pageSize: 1001 })).toBe(false);
    expect(ok({ type, pageSize: "none" })).toBe(false);
    expect(ok({ type, limit: 0 })).toBe(false);
    expect(ok({ type, limit: 10_001 })).toBe(false);
  }
  expect(rowsPerPage({})).toBe(250);
  expect(rowsPerPage({ pageSize: 50 })).toBe(50);
  expect(rowsPerPage({ pageSize: "all" })).toBe(Number.POSITIVE_INFINITY);
});

test("requests and prompt answers", () => {
  expect(
    CreateReportRequestSchema.safeParse({
      name: " ",
      modelId: "11111111-1111-4111-8111-111111111111",
    }).success,
  ).toBe(false);
  expect(
    UpdateReportRequestSchema.safeParse({ name: "x", definition: defaultDefinition(), revision: 0 })
      .success,
  ).toBe(false);
  expect(PromptAnswerSchema.parse(null)).toBeNull();
  expect(PromptAnswerSchema.parse([2024, "a", true])).toEqual([2024, "a", true]);
  expect(PromptAnswerSchema.safeParse([{}]).success).toBe(false);
});

test("legacy widths are flowed into a free-form layout", () => {
  const d = ReportDefinitionSchema.parse({
    blocks: [
      { id: "a", type: "table", columns: ["d:x"] },
      { id: "b", type: "chart", width: "half", measures: ["m:x"] },
      { id: "c", type: "chart", width: "half" },
      { id: "d", type: "table", width: "third", columns: ["d:x"] },
      { id: "e", type: "table", width: "third", columns: ["d:x"] },
      { id: "f", type: "table", width: "third", columns: ["d:x"] },
    ],
  });
  expect(d.layout).toEqual({ mode: "free", snap: true });
  expect(d.blocks.map((b) => b.layout)).toEqual([
    { x: 0, y: 0, w: 1120, h: 360 },
    { x: 0, y: 376, w: 552, h: 360 },
    { x: 568, y: 376, w: 552, h: 120 },
    { x: 0, y: 752, w: 362, h: 360 },
    { x: 378, y: 752, w: 362, h: 360 },
    { x: 756, y: 752, w: 362, h: 360 },
  ]);
  expect("width" in (d.blocks[1] as object)).toBe(false);
  // Normalising is idempotent.
  expect(ReportDefinitionSchema.parse(d)).toEqual(d);
});

test("mixed definitions keep existing layouts and place the rest below", () => {
  const d = ReportDefinitionSchema.parse({
    layout: { mode: "grid", snap: true },
    blocks: [
      { id: "a", type: "table", layout: { x: 6, y: 0, w: 6, h: 4 } },
      { id: "b", type: "chart", width: "half" },
    ],
  });
  expect(d.blocks.map((b) => b.layout)).toEqual([
    { x: 6, y: 0, w: 6, h: 4 },
    { x: 0, y: 4, w: 6, h: 8 },
  ]);
});

test("table columns: bare ids read as columns with no settings; settings are bounded", () => {
  const legacy = ReportDefinitionSchema.parse({
    blocks: [{ id: "t", type: "table", columns: ["d:brand", "d:price"] }],
  });
  const t = legacy.blocks[0];
  expect(t?.type === "table" && t.columns).toEqual([{ field: "d:brand" }, { field: "d:price" }]);
  // Re-reading what the next save stores gives the same columns.
  expect(ReportDefinitionSchema.parse(legacy)).toEqual(legacy);

  const col = (c: object) =>
    ReportDefinitionSchema.safeParse({ blocks: [{ id: "t", type: "table", columns: [c] }] })
      .success;
  expect(
    col({
      field: "d:price",
      label: "Price",
      width: 140,
      format: { kind: "number", decimals: 2, thousands: true },
      align: "right",
    }),
  ).toBe(true);
  expect(col({ field: "d:pct", format: { kind: "percent", decimals: 1 } })).toBe(true);
  expect(col({ field: "d:day", format: { kind: "date", unit: "month" } })).toBe(true);
  expect(col({ field: "d:x", width: 39 })).toBe(false);
  expect(col({ field: "d:x", width: 1001 })).toBe(false);
  expect(col({ field: "d:x", label: "x".repeat(201) })).toBe(false);
  expect(col({ field: "d:x", format: { kind: "number", decimals: 7, thousands: false } })).toBe(
    false,
  );
  expect(col({ field: "d:x", align: "justify" })).toBe(false);
});
