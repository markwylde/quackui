import { expect, test } from "bun:test";
import type { AskPlan, ModelDefinition } from "@quackui/shared";
import { askCatalog, askModel, describePlan, planToDefinition, repairText } from "../src/index.ts";
import { model } from "./helpers.ts";

const withCalc: ModelDefinition = {
  ...model,
  calculations: [
    { id: "mc:qty2", label: "Double qty", role: "measure", formula: "[m:qty] * 2" },
    { id: "mc:cust_share", label: "Customer share", role: "measure", formula: "[m:cust] / 2" },
  ],
};

const plan = (p: Partial<AskPlan>): AskPlan => ({
  answerable: true,
  title: "Qty by category",
  explanation: "Sums quantity per category.",
  visual: "table",
  rows: [],
  columns: [],
  measures: [],
  filters: [],
  sort: [],
  calculations: [],
  ...p,
});

const codes = (p: AskPlan, m: ModelDefinition = model) =>
  planToDefinition(p, m).problems.map((x) => x.code);

test("askModel drops withheld fields, their calculations and hierarchy levels", () => {
  // Calculations over a withheld field go with it, without being named.
  const stripped = askModel(withCalc, new Set(["m:cust", "d:quarter"]));
  expect(stripped.measures.map((m) => m.id)).toEqual(["m:qty"]);
  expect(stripped.calculations?.map((c) => c.id)).toEqual(["mc:qty2"]);
  expect(stripped.hierarchies[0]?.levels).toEqual(["d:year", "d:month"]);
  const text = askCatalog(stripped, { name: "Sales", description: "Orders" });
  expect(text).not.toContain("Customers");
  expect(text).not.toContain("m:cust");
  expect(text).not.toContain("Customer share");
  expect(text).toContain("m:qty | Qty | measure | number | F |  | sum");
  expect(text).toContain("mc:qty2 | Double qty | measure");
  expect(text).toContain("Description: Orders");
});

test("a table answer: rows then measures as columns, dimension filters as report filters", () => {
  const { definition, problems } = planToDefinition(
    plan({
      rows: ["d:category"],
      measures: ["m:qty"],
      filters: [
        { field: "d:category", op: "eq", values: ["Toys"] },
        { field: "m:qty", op: "gt", values: [10] },
        { field: "d:category", op: "contains", values: ["oy"], ignoreCase: true },
      ],
      sort: [{ field: "m:qty", dir: "desc" }],
    }),
    model,
  );
  expect(problems).toEqual([]);
  expect(definition.tabs).toEqual([{ id: "tab1", name: "Page 1" }]);
  expect(definition.filters).toEqual([
    { id: "f1", field: "d:category", op: "eq", values: ["Toys"] },
    { id: "f2", field: "d:category", op: "contains", values: ["oy"], ignoreCase: true },
  ]);
  const block = definition.blocks[0];
  expect(block).toMatchObject({
    type: "table",
    title: "Qty by category",
    columns: [{ field: "d:category" }, { field: "m:qty" }],
    limit: 250,
    filters: [{ field: "m:qty", op: "gt", values: [10] }],
    sort: [{ field: "m:qty", dir: "desc" }],
  });
});

test("chart, crosstab and KPI answers", () => {
  const chart = planToDefinition(
    plan({
      visual: "chart",
      chart: "line",
      rows: ["d:year"],
      columns: ["d:category"],
      measures: ["m:qty"],
    }),
    model,
  );
  expect(chart.problems).toEqual([]);
  expect(chart.definition.blocks[0]).toMatchObject({
    type: "chart",
    chart: "line",
    category: "d:year",
    series: "d:category",
    measures: ["m:qty"],
  });
  const cross = planToDefinition(
    plan({
      visual: "crosstab",
      rows: ["d:category"],
      columns: ["d:year"],
      measures: ["m:qty"],
      limit: 20,
    }),
    model,
  );
  expect(cross.problems).toEqual([]);
  expect(cross.definition.blocks[0]).toMatchObject({
    type: "crosstab",
    rows: ["d:category"],
    columns: ["d:year"],
    measures: ["m:qty"],
    limit: 20,
  });
  const kpi = planToDefinition(plan({ visual: "kpi", measures: ["m:qty"] }), model);
  expect(kpi.problems).toEqual([]);
  expect(kpi.definition.blocks[0]).toMatchObject({ type: "kpi", measure: "m:qty" });
});

test("fields that don't fit the visual are problems, never dropped", () => {
  expect(
    codes(
      plan({ visual: "chart", chart: "pie", rows: ["d:year", "d:category"], measures: ["m:qty"] }),
    ),
  ).toContain("visual_fields");
  const pie = planToDefinition(
    plan({ visual: "chart", chart: "pie", rows: ["d:year", "d:category"], measures: ["m:qty"] }),
    model,
  );
  expect(pie.problems[0]?.message).toBe("A pie chart takes one category; the plan has 2");
  expect(codes(plan({ visual: "kpi", measures: ["m:qty", "m:cust"] }))).toContain("visual_fields");
  expect(codes(plan({ visual: "kpi", measures: ["m:qty"], limit: 5 }))).toContain("visual_fields");
  expect(codes(plan({ visual: "kpi", measures: ["m:qty"], rows: ["d:year"] }))).toContain(
    "visual_fields",
  );
  expect(codes(plan({ rows: ["d:year"], columns: ["d:category"], measures: ["m:qty"] }))).toContain(
    "visual_fields",
  );
});

test("an incomplete block is a problem", () => {
  expect(codes(plan({ visual: "chart", rows: ["d:year"] }))).toEqual(["incomplete"]);
  expect(codes(plan({ visual: "kpi" }))).toEqual(["incomplete"]);
  expect(codes(plan({}))).toEqual(["incomplete"]);
});

test("unknown fields, withheld fields and bad filters fail validation", () => {
  expect(codes(plan({ rows: ["d:nope"], measures: ["m:qty"] }))).toContain("unknown_field");
  const stripped = askModel(model, new Set(["m:cust"]));
  const guessed = planToDefinition(plan({ rows: ["d:year"], measures: ["m:cust"] }), stripped);
  expect(guessed.problems.map((p) => p.code)).toContain("unknown_field");
  expect(repairText(guessed.problems)).not.toContain("Customers");
  expect(
    codes(
      plan({
        rows: ["d:year"],
        measures: ["m:qty"],
        filters: [{ field: "d:year", op: "eq", values: ["x"] }],
      }),
    ),
  ).not.toEqual([]);
});

test("calculations get rc: ids, references are rewritten, labels avoid reserved ones", () => {
  const { definition, problems } = planToDefinition(
    plan({
      rows: ["d:category"],
      measures: ["calc:dbl", "calc:quad"],
      calculations: [
        { key: "dbl", label: "Cost", role: "measure", formula: "[m:qty] * 2" },
        { key: "quad", label: "Quad", role: "measure", formula: "[calc:dbl] * 2" },
      ],
    }),
    model,
    { reservedLabels: ["cost"] },
  );
  expect(problems).toEqual([]);
  const [dbl, quad] = definition.calculations ?? [];
  expect(dbl?.id.startsWith("rc:")).toBe(true);
  expect(dbl?.label).toBe("Cost (2)");
  expect(quad?.formula).toBe(`[${dbl?.id}] * 2`);
  expect(definition.blocks[0]).toMatchObject({
    columns: [{ field: "d:category" }, { field: dbl?.id }, { field: quad?.id }],
  });
});

test("more than five calculations, or a bad formula, are problems", () => {
  const calcs = Array.from({ length: 6 }, (_, i) => ({
    key: `c${i}`,
    label: `C${i}`,
    role: "measure" as const,
    formula: "[m:qty]",
  }));
  expect(codes(plan({ rows: ["d:year"], measures: ["m:qty"], calculations: calcs }))).toContain(
    "too_many_calculations",
  );
  expect(
    codes(
      plan({
        rows: ["d:year"],
        measures: ["calc:x"],
        calculations: [{ key: "x", label: "X", role: "measure", formula: "[m:qty] +" }],
      }),
    ).length,
  ).toBeGreaterThan(0);
});

test("describePlan names fields, filters in words and formulas with labels", () => {
  const { definition } = planToDefinition(
    plan({
      visual: "chart",
      chart: "column",
      rows: ["d:category"],
      measures: ["calc:share"],
      filters: [
        { field: "d:category", op: "eq", values: ["North"] },
        { field: "d:day", op: "in_period", values: ["last:3:month"] },
      ],
      calculations: [
        { key: "share", label: "Share", role: "measure", formula: "[m:qty] / [m:cust]" },
      ],
    }),
    model,
  );
  const words = describePlan(definition, model);
  expect(words.visual).toBe("Column chart");
  expect(words.filters).toEqual(["Category is North", "Day in Last 3 months"]);
  expect(words.fields.map((f) => [f.label, f.role])).toEqual([
    ["Category", "dimension"],
    ["Share", "measure"],
  ]);
  expect(words.calculations[0]).toMatchObject({ label: "Share", formula: "[Qty] / [Customers]" });
});

test("measure kinds reach the catalog and the interpretation", () => {
  // Qty here is a max of a date column: the catalog says date and its calculation is listed.
  const kinds = { "m:qty": "date" as const };
  const dated: ModelDefinition = {
    ...model,
    measures: model.measures.map((m) => (m.id === "m:qty" ? { ...m, aggregation: "max" } : m)),
    calculations: [
      {
        id: "mc:age",
        label: "Days since",
        role: "measure",
        formula: "days_between([m:qty], [m:qty])",
      },
    ],
  };
  const text = askCatalog(dated, { name: "Sales", kinds });
  expect(text).toContain("m:qty | Qty | measure | date");
  expect(text).toContain("mc:age | Days since | measure");
  const { definition, problems } = planToDefinition(
    plan({
      rows: ["d:category"],
      measures: ["calc:gap"],
      calculations: [
        { key: "gap", label: "Gap", role: "measure", formula: "days_between([m:qty], [m:qty])" },
      ],
    }),
    dated,
    { kinds },
  );
  expect(problems).toEqual([]);
  const calc = describePlan(definition, dated, kinds).calculations[0];
  expect(calc).toMatchObject({ label: "Gap", role: "measure" });
});

test("ignored tables aren't described", () => {
  const withIgnored: ModelDefinition = {
    ...model,
    tables: [
      ...model.tables,
      {
        id: "staging",
        label: "Staging",
        role: "ignored",
        ref: { alias: "s", schema: "main", table: "staging" },
      },
    ],
  };
  expect(askCatalog(withIgnored, { name: "Sales" })).not.toContain("Staging");
});

test("repair text names calculations by the plan's own key and label", () => {
  const { problems, calculations } = planToDefinition(
    plan({
      rows: ["d:category"],
      measures: ["calc:pay"],
      calculations: [{ key: "pay", label: "Salary", role: "measure", formula: "[d:nope] * 2" }],
    }),
    model,
    { reservedLabels: ["Salary"] },
  );
  expect(problems.length).toBeGreaterThan(0);
  const text = repairText(problems, calculations);
  expect(text).not.toContain("Salary (2)");
  expect(text).not.toContain("rc:");
  expect(text).toContain("calc:pay");
});
