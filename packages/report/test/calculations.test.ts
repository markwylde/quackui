import { describe, expect, test } from "bun:test";
import type { Calculation, ModelDefinition } from "@quackui/shared";
import {
  acceptsChartField,
  blockQueries,
  calculationEdit,
  calculationProblems,
  fieldUses,
  reduce,
  reportFieldIndex,
  resolveField,
  validateAnswer,
  validateReport,
  withCalculations,
} from "../src/index.ts";
import { block, model, report, specOf } from "./helpers.ts";

const calc = (id: string, role: Calculation["role"], formula: string, label: string) => ({
  id,
  role,
  formula,
  label,
});
const margin = calc("rc:margin", "measure", "[m:qty] / [m:cust]", "Qty per customer");
const band = calc("rc:band", "dimension", 'if([d:year] >= 2025, "New", "Old")', "Era");
const double = calc("rc:double", "measure", "[rc:margin] * 2", "Double");
const yearNum = calc("rc:y2", "dimension", "[d:year] * 2", "Year x2");
const withModelCalc: ModelDefinition = {
  ...model,
  calculations: [calc("mc:avg", "measure", "[m:qty~avg]", "Average qty")],
};

describe("field index", () => {
  test("calculations behave as fields", () => {
    const fields = reportFieldIndex(withModelCalc, { calculations: [margin, band, yearNum] });
    expect(fields.get("rc:margin")).toMatchObject({ role: "measure", kind: "number" });
    expect(fields.get("rc:band")).toMatchObject({ role: "dimension", kind: "text" });
    expect(fields.get("mc:avg")).toMatchObject({ role: "measure", label: "Average qty" });
    // A numeric dimension calculation offers numeric dimension aggregations.
    expect(fields.get("rc:y2~sum")).toMatchObject({ role: "measure", aggregation: "sum" });
    expect(fields.get("rc:band~sum")).toBeUndefined();
    expect(fields.get("rc:band~count")).toMatchObject({ role: "measure" });
    // A measure calculation offers no aggregation choice and isn't additive.
    const m = fields.get("rc:margin");
    expect(m?.role === "measure" && m.aggregations).toEqual([]);
    expect(fields.get("rc:margin~sum")).toBeUndefined();
  });

  test("a treemap refuses a calculated measure as leaf weight", () => {
    const fields = reportFieldIndex(model, { calculations: [margin] });
    const weight = { id: "weight", label: "Leaf weight", accepts: "additiveMeasure" } as const;
    expect(acceptsChartField(weight as never, fields.get("rc:margin") as never)).toBe(false);
    expect(acceptsChartField(weight as never, fields.get("m:qty") as never)).toBe(true);
    const r = report({
      calculations: [margin],
      blocks: [
        {
          id: "tm",
          type: "chart",
          chart: "treemap",
          bindings: {
            path: [{ id: "p", field: "d:category" }],
            weight: [{ id: "w", field: "rc:margin" }],
          },
        },
      ],
    });
    expect(validateReport(r, model).some((p) => p.blockId === "tm")).toBe(true);
  });
});

describe("queries", () => {
  test("blocks carry the calculations they use, with dependencies", () => {
    const r = report({
      calculations: [margin, band, double, yearNum],
      filters: [{ id: "f", field: "rc:band", op: "in", values: ["New"] }],
      blocks: [{ id: "t", type: "table", columns: ["d:category", "rc:double"] }],
    });
    const spec = specOf(blockQueries(r.blocks[0] as never, r, model));
    expect(spec.dimensions).toEqual(["d:category"]);
    expect(spec.measures).toEqual(["rc:double"]);
    expect(spec.calculations?.map((c) => c.id)).toEqual(["rc:margin", "rc:band", "rc:double"]);
  });

  test("model calculations are referenced by id and not carried", () => {
    const r = report({ blocks: [{ id: "t", type: "table", columns: ["d:category", "mc:avg"] }] });
    const spec = specOf(blockQueries(r.blocks[0] as never, r, withModelCalc));
    expect(spec.measures).toEqual(["mc:avg"]);
    expect(spec.calculations).toBeUndefined();
  });

  test("value lists for a prompt on a calculation carry it", () => {
    const spec = withCalculations(
      {
        dimensions: ["rc:band"],
        measures: [],
        filters: [],
        sort: [{ field: "rc:band", dir: "asc" }],
      },
      { calculations: [margin, band] },
    );
    expect(spec.calculations?.map((c) => c.id)).toEqual(["rc:band"]);
  });
});

describe("validation", () => {
  test("labels are unique and differ from model fields", () => {
    const problems = calculationProblems(
      {
        calculations: [
          calc("rc:a", "measure", "[m:qty]", "Qty"),
          calc("rc:b", "measure", "[m:qty]", "Thing"),
          calc("rc:c", "measure", "[m:qty]", "thing "),
        ],
      },
      model,
    );
    expect(problems.map((p) => [p.itemId, p.code])).toEqual([
      ["rc:a", "duplicate_label"],
      ["rc:c", "duplicate_label"],
    ]);
  });

  test("broken calculations are named", () => {
    const r = report({
      calculations: [calc("rc:x", "measure", "[m:gone] / 2", "Broken")],
      blocks: [],
    });
    const p = validateReport(r, model);
    expect(p[0]).toMatchObject({ code: "invalid_calculation", itemId: "rc:x" });
    expect(p[0]?.message).toContain('"Broken"');
    // Legacy reports without calculations stay valid.
    expect(validateReport(report({ blocks: [] }), model)).toEqual([]);
  });

  test("prompt answers on a calculation are checked against its type", () => {
    const r = report({
      calculations: [band, yearNum],
      filters: [
        { id: "p", field: "rc:y2", op: "eq", values: [], prompt: { label: "Y", required: true } },
      ],
      blocks: [],
    });
    const prompt = r.filters[0] as (typeof r.filters)[number];
    expect(validateAnswer(prompt, [4050], model, r)).toBeNull();
    expect(validateAnswer(prompt, ["x"], model, r)).toContain("isn't a valid number");
    expect(validateAnswer(prompt, [4050], model)).toBe(
      "This prompt's field is no longer in the model",
    );
  });

  test("uses of a calculation are listed", () => {
    const r = report({
      calculations: [margin, double, band],
      filters: [{ id: "f", field: "rc:band", op: "in", values: ["New"] }],
      blocks: [
        { id: "t", type: "table", title: "Main", columns: ["rc:margin"] },
        block({ id: "c", type: "crosstab", rows: ["rc:band"], measures: ["m:qty"] }) as never,
      ],
    });
    expect(fieldUses(r, "rc:margin", (id) => id)).toEqual(["Main", 'calculation "rc:double"']);
    expect(fieldUses(r, "rc:band", (id) => id)).toEqual(["crosstab c", "a report filter"]);
  });
});

describe("editing", () => {
  test("create, change and delete are refused in use and applied as one action", () => {
    const r = report({
      calculations: [margin],
      blocks: [{ id: "t", type: "table", title: "Main", columns: ["rc:margin"] }],
    });
    const del = calculationEdit(r, model, "rc:margin", null);
    expect(del).toMatchObject({ ok: false, uses: ["Main"] });
    const asDim = calculationEdit(r, model, "rc:margin", {
      ...margin,
      role: "dimension",
      formula: "[d:year] * 2",
    });
    expect(asDim.ok).toBe(false);
    const relabel = calculationEdit(r, model, "rc:margin", { ...margin, label: "Per customer" });
    expect(relabel.ok).toBe(true);
    const two = report({ calculations: [margin, double], blocks: [] });
    expect(calculationEdit(two, model, "rc:margin", { ...margin, label: "double" }).ok).toBe(false);
    const bad = calculationEdit(r, model, "rc:new", calc("rc:new", "measure", "[m:gone]", "New"));
    expect(bad.ok).toBe(false);
    const added = calculationEdit(r, model, "rc:band", band);
    if (!added.ok) throw new Error(added.message);
    const next = reduce(r, { type: "calculations", calculations: added.calculations });
    expect(next.calculations?.map((c) => c.id)).toEqual(["rc:margin", "rc:band"]);
    const unused = calculationEdit(next, model, "rc:band", null);
    if (!unused.ok) throw new Error(unused.message);
    expect(
      reduce(next, { type: "calculations", calculations: unused.calculations }).calculations,
    ).toEqual([margin]);
    expect("calculations" in reduce(r, { type: "calculations", calculations: [] })).toBe(false);
  });

  test("a calculation resolves for drops", () => {
    expect(resolveField({ kind: "measure", id: "rc:margin" }, model, [margin])).toEqual({
      id: "rc:margin",
      role: "measure",
    });
    expect(resolveField({ kind: "dimension", id: "rc:y2" }, model, [yearNum])?.asMeasure).toBe(
      "rc:y2~sum",
    );
  });
});
