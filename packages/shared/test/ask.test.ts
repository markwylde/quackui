import { expect, test } from "bun:test";
import { AskPlanSchema, AskRequestSchema, MAX_ASK_QUESTION } from "../src/index.ts";

const plan = {
  answerable: true,
  title: "Revenue by category",
  explanation: "Sums revenue per category.",
  visual: "chart",
  chart: "column",
  rows: ["category"],
  columns: [],
  measures: ["revenue"],
  filters: [{ field: "region", op: "eq", values: ["North"] }],
  sort: [{ field: "revenue", dir: "desc" }],
  calculations: [
    { key: "margin_pct", label: "Margin %", role: "measure", formula: "[profit] / [revenue]" },
  ],
};

test("questions are trimmed and limited to 1–1000 characters", () => {
  expect(AskRequestSchema.parse({ question: "  revenue by region  " }).question).toBe(
    "revenue by region",
  );
  expect(AskRequestSchema.safeParse({ question: "   " }).success).toBe(false);
  expect(AskRequestSchema.safeParse({ question: "x".repeat(MAX_ASK_QUESTION) }).success).toBe(true);
  expect(
    AskRequestSchema.safeParse({ question: ` ${"x".repeat(MAX_ASK_QUESTION + 1)} ` }).success,
  ).toBe(false);
});

test("a plan parses, and unknown visuals, charts or ops don't", () => {
  expect(AskPlanSchema.parse(plan)).toMatchObject({ visual: "chart", chart: "column" });
  expect(AskPlanSchema.safeParse({ ...plan, visual: "map" }).success).toBe(false);
  expect(AskPlanSchema.safeParse({ ...plan, chart: "funnel" }).success).toBe(false);
  expect(
    AskPlanSchema.safeParse({ ...plan, filters: [{ field: "x", op: "like", values: [] }] }).success,
  ).toBe(false);
  expect(
    AskPlanSchema.safeParse({
      ...plan,
      calculations: [{ key: "Bad Key", label: "x", role: "measure", formula: "1" }],
    }).success,
  ).toBe(false);
});

test("an unanswerable plan carries its reason", () => {
  const parsed = AskPlanSchema.parse({
    ...plan,
    answerable: false,
    reason: "Nothing about weather",
  });
  expect(parsed.reason).toBe("Nothing about weather");
});
