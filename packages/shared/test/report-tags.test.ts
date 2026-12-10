import { describe, expect, test } from "bun:test";
import { ReportSummarySchema, ReportTagsSchema } from "../src/reports.ts";

describe("report tags", () => {
  test("trims and drops case-insensitive repeats, keeping the first", () => {
    expect(ReportTagsSchema.parse([" Finance ", "finance", "Ops", "FINANCE"])).toEqual([
      "Finance",
      "Ops",
    ]);
  });

  test("allows no tags", () => {
    expect(ReportTagsSchema.parse([])).toEqual([]);
  });

  test("allows 10 tags, also after dropping repeats", () => {
    const ten = Array.from({ length: 10 }, (_, i) => `t${i}`);
    expect(ReportTagsSchema.parse(ten)).toHaveLength(10);
    expect(ReportTagsSchema.parse([...ten, "T0"])).toHaveLength(10);
  });

  test("rejects 11 distinct tags", () => {
    const eleven = Array.from({ length: 11 }, (_, i) => `t${i}`);
    expect(ReportTagsSchema.safeParse(eleven).success).toBe(false);
  });

  test("rejects too many raw entries even when they repeat", () => {
    expect(ReportTagsSchema.safeParse(Array(51).fill("a")).success).toBe(false);
  });

  test("rejects empty, long and control-character tags", () => {
    expect(ReportTagsSchema.safeParse(["  "]).success).toBe(false);
    expect(ReportTagsSchema.safeParse(["x".repeat(33)]).success).toBe(false);
    expect(ReportTagsSchema.safeParse(["x".repeat(32)]).success).toBe(true);
    expect(ReportTagsSchema.safeParse(["a\nb"]).success).toBe(false);
    expect(ReportTagsSchema.safeParse(["a\u0000b"]).success).toBe(false);
  });

  test("summaries from older servers read with no tags and not a favourite", () => {
    const s = ReportSummarySchema.parse({
      id: "00000000-0000-4000-8000-000000000001",
      name: "R",
      description: null,
      model: { id: "00000000-0000-4000-8000-000000000002", name: "M" },
      folder: { id: "00000000-0000-4000-8000-000000000003", name: "F" },
      permission: "view",
      blockCount: 0,
      revision: 1,
      createdBy: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedBy: null,
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    expect(s.tags).toEqual([]);
    expect(s.favourite).toBe(false);
    expect(s.match).toBeUndefined();
  });
});
