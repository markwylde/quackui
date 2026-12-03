import { describe, expect, test } from "bun:test";
import { type KpiBlock, MASK } from "@quackui/shared";
import {
  addToZone,
  alertMeasures,
  blockFields,
  blockParts,
  blockQueries,
  conditionalOf,
  dropOn,
  fieldIndex,
  fieldUses,
  kpiValues,
  newBlock,
  readiness,
  reportFieldIndex,
  setAggregation,
  setConditional,
  setFieldFormat,
  signed,
  tabSections,
  validateReport,
} from "../src/index.ts";
import { block, model, report, result } from "./helpers.ts";

const kpi = (extra: object = {}) =>
  block({ id: "k", type: "kpi", measure: "m:qty", ...extra }) as KpiBlock;
const fields = fieldIndex(model);
const label = (id: string) => fields.get(id)?.label ?? id;

describe("KPI queries (kpi-tiles D2)", () => {
  test("incomplete without a measure; value and target measure in one aggregate query", () => {
    expect(readiness(kpi({ measure: null }))).toEqual(["a measure"]);
    const k = kpi({ target: { kind: "measure", field: "m:cust" } });
    const q = blockQueries(k, report({ blocks: [k] }), model);
    if (q.kind !== "ready") throw new Error(q.kind);
    expect(q.specs.main).toMatchObject({ dimensions: [], measures: ["m:qty", "m:cust"], sort: [] });
    expect(q.specs.comparison).toBeUndefined();
  });

  test("its own period, and the comparison shifting every period filter on its field", () => {
    const k = kpi({ comparison: { field: "d:day", period: "this:month", against: "period" } });
    const r = report({
      filters: [
        { id: "p", field: "d:day", op: "in_period", values: ["todate:year"] },
        { id: "c", field: "d:category", op: "in", values: ["A"] },
      ],
      blocks: [k],
    });
    const q = blockQueries(k, r, model);
    if (q.kind !== "ready") throw new Error(q.kind);
    expect(q.specs.main.filters).toEqual([
      { field: "d:day", op: "in_period", values: ["todate:year"] },
      { field: "d:category", op: "in", values: ["A"] },
      { field: "d:day", op: "in_period", values: ["this:month"] },
    ]);
    expect(q.specs.comparison?.measures).toEqual(["m:qty"]);
    expect(q.specs.comparison?.filters).toEqual([
      { field: "d:day", op: "in_period", values: ["prior:todate:year"] },
      { field: "d:category", op: "in", values: ["A"] },
      { field: "d:day", op: "in_period", values: ["prior:this:month"] },
    ]);
  });

  test("follows a report period prompt; says so when there is no period to shift", () => {
    const k = kpi({ comparison: { field: "d:day", against: "year" } });
    const prompted = report({
      filters: [
        {
          id: "p",
          field: "d:day",
          op: "in_period",
          values: ["this:quarter"],
          prompt: { label: "When", required: false },
        },
      ],
      blocks: [k],
    });
    const q = blockQueries(k, prompted, model, { answers: { p: ["previous:quarter"] } });
    if (q.kind !== "ready") throw new Error(q.kind);
    expect(q.specs.comparison?.filters).toEqual([
      { field: "d:day", op: "in_period", values: ["yearago:previous:quarter"] },
    ]);
    const none = blockQueries(k, report({ blocks: [k] }), model);
    expect(none).toMatchObject({ kind: "ready", comparisonProblem: "needs a period" });
    if (none.kind === "ready") expect(none.specs.comparison).toBeUndefined();
  });

  test("the comparison asks for the target too, so a block filter on it still holds", () => {
    const k = kpi({
      target: { kind: "measure", field: "m:cust" },
      filters: [{ field: "m:cust", op: "gt", values: [0] }],
      comparison: { field: "d:day", period: "this:month", against: "period" },
    });
    const q = blockQueries(k, report({ blocks: [k] }), model);
    if (q.kind !== "ready") throw new Error(q.kind);
    expect(q.specs.comparison?.measures).toEqual(["m:qty", "m:cust"]);
  });

  test("a fixed date filter on the comparison field can't be shifted", () => {
    const k = kpi({ comparison: { field: "d:day", period: "this:month", against: "period" } });
    const r = report({
      filters: [{ id: "b", field: "d:day", op: "between", values: ["2026-03-01", "2026-03-31"] }],
      blocks: [k],
    });
    const q = blockQueries(k, r, model);
    expect(q).toMatchObject({
      kind: "ready",
      comparisonProblem: "can't shift a fixed date filter",
    });
    if (q.kind === "ready") expect(q.specs.comparison).toBeUndefined();
  });

  test("a sectioned tab partitions both parts", () => {
    const k = kpi({ comparison: { field: "d:day", period: "this:month", against: "period" } });
    const r = report({
      tabs: [{ id: "tab1", name: "Main", section: { field: "d:category" } }],
      blocks: [k],
    });
    const q = blockQueries(k, r, model);
    if (q.kind !== "ready") throw new Error(q.kind);
    expect(q.specs.main.partition).toBe("d:category");
    expect(q.specs.comparison?.partition).toBe("d:category");
  });
});

describe("KPI values (kpi-tiles D4)", () => {
  const main = (value: unknown, target?: unknown) =>
    result(
      [
        ["m:qty", "measure"],
        ...(target === undefined ? [] : [["m:cust", "measure"] as [string, "measure"]]),
      ],
      [[value as number, ...(target === undefined ? [] : [target as number])]],
    );
  const prev = (value: unknown) => result([["m:qty", "measure"]], [[value as number]]);

  test("target and percentage of target", () => {
    expect(
      kpiValues(kpi({ target: { kind: "value", value: 100 } }), { main: main(80) }),
    ).toMatchObject({
      value: 80,
      target: 100,
      ofTarget: 0.8,
    });
    expect(
      kpiValues(kpi({ target: { kind: "measure", field: "m:cust" } }), { main: main(120, 100) }),
    ).toMatchObject({ target: 100, ofTarget: 1.2 });
    expect(
      kpiValues(kpi({ target: { kind: "value", value: 0 } }), { main: main(5) }).ofTarget,
    ).toBeNull();
    expect(
      kpiValues(kpi({ target: { kind: "value", value: 10 } }), { main: main(null) }).ofTarget,
    ).toBeNull();
  });

  test("change, direction and tone", () => {
    const cmp = { field: "d:day", period: "this:month", against: "period" };
    expect(
      kpiValues(kpi({ comparison: cmp }), { main: main(110), comparison: prev(100) }),
    ).toMatchObject({
      previous: 100,
      change: 10,
      changePct: 0.1,
      direction: "up",
      tone: "positive",
    });
    const lower = kpi({ comparison: cmp, better: "lower" });
    expect(kpiValues(lower, { main: main(12), comparison: prev(10) })).toMatchObject({
      direction: "up",
      tone: "negative",
    });
    expect(kpiValues(lower, { main: main(-5), comparison: prev(-10) })).toMatchObject({
      change: 5,
      changePct: 0.5,
    });
    expect(
      kpiValues(kpi({ comparison: cmp }), { main: main(5), comparison: prev(0) }),
    ).toMatchObject({
      change: 5,
      changePct: null,
    });
    // No earlier rows (a section missing from the comparison) and no comparison part at all.
    const empty = result([["m:qty", "measure"]], []);
    expect(kpiValues(kpi({ comparison: cmp }), { main: main(5), comparison: empty })).toMatchObject(
      {
        previous: null,
        change: null,
        changePct: null,
      },
    );
    // An unknown change has no direction: not "no change".
    expect(
      kpiValues(kpi({ comparison: cmp }), { main: main(5), comparison: empty }).direction,
    ).toBeUndefined();
    expect(
      kpiValues(kpi({ comparison: cmp }), { main: main(5), comparison: prev(5) }),
    ).toMatchObject({
      direction: "flat",
      tone: "neutral",
    });
    expect(
      kpiValues(kpi({ comparison: cmp }), { main: main("7.5"), comparison: prev("2.5") }).change,
    ).toBe(5);
  });

  test("a masked measure has no ratios", () => {
    const masked = main(null);
    masked.columns[0] = { ...(masked.columns[0] as (typeof masked.columns)[number]), masked: true };
    const k = kpiValues(kpi({ target: { kind: "value", value: 1 } }), { main: masked });
    expect(k.value).toBe(MASK);
    expect(k.ofTarget).toBeNull();
    expect(signed(3, "3")).toBe("+3");
    expect(signed(-3, "3")).toBe("-3");
  });
});

describe("KPI editing and validation", () => {
  test("one value zone that takes a measure and replaces it", () => {
    const k = newBlock("kpi", "k", { x: 0, y: 0, w: 280, h: 160 }, "tab1");
    expect(k).toMatchObject({ type: "kpi", measure: null });
    const dropped = dropOn(k, { kind: "data" }, { id: "m:qty", role: "measure" }, label);
    expect(dropped).toMatchObject({ ok: true, zone: "value" });
    if (!dropped.ok) return;
    const again = dropOn(dropped.block, { kind: "data" }, { id: "m:cust", role: "measure" }, label);
    expect(again).toMatchObject({ ok: true, replaced: "m:qty", block: { measure: "m:cust" } });
    const dim = dropOn(k, { kind: "data" }, { id: "d:category", role: "dimension" }, label);
    expect(dim.ok).toBe(false);
    expect(blockParts(dropped.block)).toEqual([{ kind: "kpiValue" }]);
  });

  test("a new measure drops the old one's format and rules; aggregation keeps them", () => {
    const rules = {
      rules: [
        {
          id: "r",
          op: "lt" as const,
          values: [0],
          tone: "negative" as const,
          apply: "fill" as const,
          bold: true,
        },
      ],
    };
    const k = kpi({ format: { kind: "number", decimals: 0, thousands: true }, conditional: rules });
    const moved = addToZone(k, "value", "m:cust") as KpiBlock;
    expect(moved.format).toBeUndefined();
    expect(moved.conditional).toBeUndefined();
    const agg = setAggregation(k, "m:qty", "m:qty~avg") as KpiBlock;
    expect(agg).toMatchObject({ measure: "m:qty~avg", conditional: rules });
    expect(setFieldFormat(k, "m:qty", undefined)).not.toHaveProperty("format");
    expect(conditionalOf(k, "m:qty")).toEqual(rules);
    const scaled = setConditional(k, "m:qty", { ...rules, scale: { scheme: "blue" } }) as KpiBlock;
    expect(scaled.conditional).toEqual(rules);
    expect(setConditional(k, "m:qty", { rules: [] })).not.toHaveProperty("conditional");
  });

  test("fields in use, alerts and problems", () => {
    const k = kpi({
      target: { kind: "measure", field: "m:cust" },
      comparison: { field: "d:day", against: "period" },
    });
    expect(blockFields(k)).toEqual(["m:qty", "m:cust", "d:day"]);
    expect(alertMeasures(k, fields)).toEqual(["m:qty", "m:cust"]);
    const r = report({ blocks: [k] });
    expect(fieldUses(r, "d:day", label)).toEqual(["kpi k"]);
    expect(validateReport(r, model)).toEqual([]);
    const bad = report({
      blocks: [
        kpi({
          target: { kind: "measure", field: "d:category" },
          comparison: { field: "d:category", against: "period" },
        }),
      ],
    });
    const codes = validateReport(bad, model).map((p) => [p.code, p.blockId]);
    expect(codes).toContainEqual(["wrong_role", "k"]);
    expect(codes).toContainEqual(["kpi_comparison", "k"]);
    const missing = report({ blocks: [kpi({ target: { kind: "measure", field: "m:gone" } })] });
    expect(validateReport(missing, model).map((p) => p.code)).toContain("unknown_field");
    expect(reportFieldIndex(model, r).get("m:qty")?.role).toBe("measure");
  });
});

describe("KPI sections", () => {
  test("a value only in the comparison still forms a section", () => {
    const k = kpi({ comparison: { field: "d:day", period: "this:month", against: "period" } });
    const main = result(
      [
        ["d:category", "dimension", "text"],
        ["m:qty", "measure"],
      ],
      [["A", 5]],
    );
    const comparison = result(
      [
        ["d:category", "dimension", "text"],
        ["m:qty", "measure"],
      ],
      [
        ["A", 4],
        ["B", 3],
      ],
    );
    const s = tabSections({ field: "d:category", dir: "asc" }, [
      { block: k, results: { main, comparison } },
    ]);
    expect(s.values).toEqual(["A", "B"]);
    const b = s.results("k", "B");
    expect(b?.main?.rows).toEqual([]);
    expect(b?.comparison?.rows).toEqual([[3]]);
    expect(kpiValues(k, b ?? {})).toMatchObject({ value: null, previous: 3, change: null });
  });

  test("sectioned by the comparison field, earlier dates don't become sections", () => {
    const k = kpi({ comparison: { field: "d:day", period: "this:month", against: "period" } });
    const cols: Parameters<typeof result>[0] = [
      ["d:day", "dimension", "date"],
      ["m:qty", "measure"],
    ];
    const s = tabSections({ field: "d:day", dir: "asc" }, [
      {
        block: k,
        results: {
          main: result(cols, [["2026-03-01", 5]]),
          comparison: result(cols, [["2026-02-01", 4]]),
        },
      },
    ]);
    expect(s.values).toEqual(["2026-03-01"]);
  });
});
