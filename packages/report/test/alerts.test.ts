import { describe, expect, test } from "bun:test";
import {
  type Alert,
  AlertSchema,
  type BlockLayoutInput,
  CHART_TEMPLATE_IDS,
  CHART_TEMPLATES,
  type ChartRole,
  type DataBlock,
  isLegacyChartType,
  type QueryResult,
  type ReportDefinition,
  type ResultValue,
} from "@quackui/shared";
import {
  type AlertInput,
  alertMatches,
  alertMeasures,
  alertProblem,
  alertText,
  evaluateAlert,
  fieldIndex,
  MAX_CHART_CATEGORIES,
  MAX_CROSSTAB_COLUMNS,
} from "../src/index.ts";
import { block, model, report } from "./helpers.ts";

const label = (id: string) => fieldIndex(model).get(id)?.label ?? id;
const alert = (a: Partial<Alert> = {}): Alert =>
  AlertSchema.parse({
    blockId: "b",
    measure: "m:qty",
    op: "gt",
    values: [100],
    mode: "on_change",
    ...a,
  });
const table = (extra: object = {}): BlockLayoutInput => ({
  id: "b",
  type: "table",
  columns: ["d:category", "m:qty"],
  ...extra,
});
const def = (b: BlockLayoutInput): ReportDefinition => report({ filters: [], blocks: [block(b)] });
const main = (
  cols: [id: string, role?: "dimension" | "measure", kind?: "text" | "number"][],
  rows: ResultValue[][],
  truncated = false,
): QueryResult => ({
  columns: cols.map(([id, role = "dimension", kind = "text"]) => ({
    id,
    label: label(id),
    role,
    kind,
    type: "X",
  })),
  rows,
  rowCount: rows.length,
  truncated,
  sql: "",
  params: [],
  durationMs: 1,
  cached: false,
  modelVersion: 1,
  ranAt: "",
});
const qty = ["m:qty", "measure", "number"] as [string, "measure", "number"];
const run = (b: BlockLayoutInput, result: QueryResult, a: Partial<Alert> = {}) => {
  const d = def(b);
  const al = alert(a);
  return evaluateAlert(al, d, label, alertProblem(al, d, model), { status: "ok", main: result });
};
const ok = (rows: ResultValue[][], a: Partial<Alert> = {}, truncated = false) =>
  run(table(), main([["d:category"], qty], rows, truncated), a);

describe("comparisons", () => {
  const cases: [Alert["op"], (number | string)[], ResultValue[], ResultValue[]][] = [
    ["gt", [10], [10.01, "11"], [10, 9]],
    ["gte", [10], [10, 11], [9.99]],
    ["lt", [10], [9.99, -1], [10, 11]],
    ["lte", [10], [10, 9], [10.01]],
    ["eq", [10], [10, "10.00"], [10.01]],
    ["ne", [10], [9, 11], [10, "10.0"]],
    ["between", [1, 5], [1, 3, 5], [0.99, 5.01]],
    ["not_between", [1, 5], [0.99, 5.01], [1, 3, 5]],
  ];
  for (const [op, values, yes, no] of cases)
    test(op, () => {
      for (const v of yes) expect(alertMatches({ op, values }, v)).toBe(true);
      for (const v of no) expect(alertMatches({ op, values }, v)).toBe(false);
      // Empty and non-numeric values never meet any condition.
      for (const v of [null, "", "NaN", "abc", true])
        expect(alertMatches({ op, values }, v)).toBe(false);
    });

  test("large numbers sent as strings compare exactly", () => {
    const op = "gt" as const;
    expect(alertMatches({ op, values: [9007199254740992] }, "9007199254740993")).toBe(true);
    expect(alertMatches({ op, values: ["9007199254740993"] }, "9007199254740993")).toBe(false);
    expect(
      alertMatches({ op: "eq", values: ["12345678901234567.89"] }, "12345678901234567.890"),
    ).toBe(true);
    expect(alertMatches({ op, values: [0] }, "Infinity")).toBe(true);
  });

  test("the number of values follows the comparison", () => {
    const bad = (a: object) => AlertSchema.safeParse({ ...alert(), ...a }).success;
    expect(bad({ op: "between", values: [1] })).toBe(false);
    expect(bad({ op: "gt", values: [1, 2] })).toBe(false);
    expect(bad({ op: "gt", values: ["x"] })).toBe(false);
    expect(bad({ op: "gt", values: [Number.POSITIVE_INFINITY] })).toBe(false);
  });
});

describe("what can be watched", () => {
  test("a block's numeric measures only: not dimensions, sort-only fields or other blocks", () => {
    const d = def(
      table({ columns: ["d:category", "m:qty"], sort: [{ field: "m:cust", dir: "asc" }] }),
    );
    expect(alertProblem(alert(), d, model)).toBeNull();
    expect(alertProblem(alert({ measure: "m:cust" }), d, model)).toContain("numeric measure");
    expect(alertProblem(alert({ measure: "d:year" }), d, model)).toContain("numeric measure");
    expect(alertProblem(alert({ measure: "m:gone" }), d, model)).toContain("numeric measure");
    expect(alertProblem(alert({ blockId: "gone" }), d, model)).toContain("no longer");
    expect(alertProblem(alert({ op: "between", values: [5, 1] }), d, model)).toContain("greater");
  });

  test("an aggregation that isn't a number is refused", () => {
    const d = def(table({ columns: ["d:category", "d:day~max"] }));
    expect(alertProblem(alert({ measure: "d:day~max" }), d, model)).toContain("numeric measure");
  });

  const fieldFor = (r: ChartRole, i: number): string => {
    if (r.accepts === "dimension") return "d:category";
    if (r.accepts === "dateDimension") return "d:day";
    if (r.accepts === "numericDimension") return "d:year";
    return i % 2 ? "m:cust" : "m:qty";
  };
  for (const id of CHART_TEMPLATE_IDS) {
    const t = CHART_TEMPLATES[id];
    const measures = t.roles.filter((r) => /Measure|numericField/.test(r.accepts));
    if (!measures.length) continue;
    test(`${id} charts`, () => {
      const b: BlockLayoutInput = isLegacyChartType(id)
        ? { id: "b", type: "chart", chart: id, category: "d:category", measures: ["m:qty"] }
        : {
            id: "b",
            type: "chart",
            chart: id,
            bindings: Object.fromEntries(
              t.roles.map((r) => [
                r.id,
                Array.from({ length: Math.max(1, r.min) }, (_, i) => ({
                  id: `${r.id}${i}`,
                  field: fieldFor(r, i),
                })),
              ]),
            ),
          };
      const d = def(b);
      const shown = alertMeasures(d.blocks[0] as DataBlock, fieldIndex(model));
      expect(shown).toContain("m:qty");
      expect(alertProblem(alert(), d, model)).toBeNull();
      expect(run(b, main([["d:category"], qty], [["a", 101]])).outcome).toBe("true");
    });
  }

  test("a chart this version can't draw can't be watched", () => {
    const d = def(table());
    const b = {
      ...d.blocks[0],
      type: "chart",
      unavailableChart: { reason: "template" },
    } as DataBlock;
    expect(alertMeasures(b, fieldIndex(model))).toEqual([]);
  });
});

describe("evaluation", () => {
  test("one row over the line is true, with the matched rows", () => {
    const r = ok([
      ["UK", 50],
      ["France", 150],
      ["Spain", null],
    ]);
    expect(r).toMatchObject({
      outcome: "true",
      reason: null,
      matchCount: 1,
      condition: "Table 1: Qty greater than 100",
      matches: [{ labels: [{ label: "Category", value: "France" }], value: "150" }],
    });
  });

  test("a block with only a measure", () => {
    const r = run(table({ columns: ["m:qty"] }), main([qty], [[90]]), { op: "lt" });
    expect(r.outcome).toBe("true");
    expect(r.matches).toEqual([{ labels: [], value: "90" }]);
  });

  test("no rows and no matches are false; empty values never match", () => {
    expect(ok([]).outcome).toBe("false");
    expect(ok([["UK", 1]]).outcome).toBe("false");
    expect(ok([["UK", null]], { op: "ne" }).outcome).toBe("false");
  });

  test("at most ten matches are kept, all are counted", () => {
    const r = ok(Array.from({ length: 25 }, (_, i) => [`c${i}`, 200]));
    expect(r.matchCount).toBe(25);
    expect(r.matches).toHaveLength(10);
  });

  test("a truncated result is true with a match and unknown without", () => {
    expect(ok([["UK", 150]], {}, true).outcome).toBe("true");
    expect(ok([["UK", 50]], {}, true)).toMatchObject({
      outcome: "not_evaluated",
      reason: "incomplete",
    });
  });

  test("table and chart Max rows: a cut sets truncated, so no match is unknown", () => {
    for (const b of [
      table({ limit: 1 }),
      {
        id: "b",
        type: "chart",
        chart: "column",
        category: "d:category",
        measures: ["m:qty"],
        limit: 1,
      } as BlockLayoutInput,
    ]) {
      const rows = (cut: boolean) => main([["d:category"], qty], [["UK", 50]], cut);
      expect(run(b, rows(true))).toMatchObject({ outcome: "not_evaluated", reason: "incomplete" });
      expect(run(b, rows(false)).outcome).toBe("false");
    }
  });

  const cross = (extra: object = {}): BlockLayoutInput => ({
    id: "b",
    type: "crosstab",
    rows: ["d:category"],
    columns: ["d:year"],
    measures: ["m:qty"],
    ...extra,
  });
  const crossCols = [["d:category"], ["d:year"], qty] as Parameters<typeof main>[0];

  test("crosstab Max rows: only the first row combinations are checked, as drawn", () => {
    const result = main(crossCols, [
      ["UK", "2023", 1],
      ["France", "2023", 500],
      ["UK", "2024", 2],
    ]);
    // France is beyond Max rows: not a match, and the result is incomplete.
    expect(run(cross({ limit: 1 }), result)).toMatchObject({
      outcome: "not_evaluated",
      reason: "incomplete",
    });
    expect(run(cross({ limit: 1 }), result, { values: [1] }).outcome).toBe("true");
    expect(run(cross({ limit: 2 }), result).outcome).toBe("true");
    expect(run(cross(), result, { values: [1000] }).outcome).toBe("false");
  });

  test("a match only beyond the displayed crosstab columns or chart categories", () => {
    const n = MAX_CROSSTAB_COLUMNS + 5;
    const wide = Array.from({ length: n }, (_, i) => ["UK", `y${i}`, i === n - 1 ? 500 : 1]);
    expect(run(cross(), main(crossCols, wide)).outcome).toBe("true");
    const many = Array.from({ length: MAX_CHART_CATEGORIES + 1 }, (_, i) => [
      `c${i}`,
      i === MAX_CHART_CATEGORIES ? 500 : 1,
    ]);
    const chart: BlockLayoutInput = {
      id: "b",
      type: "chart",
      chart: "column",
      category: "d:category",
      measures: ["m:qty"],
    };
    expect(run(chart, main([["d:category"], qty], many)).outcome).toBe("true");
  });

  test("a chart's Other rows aren't checked and make the result incomplete", () => {
    const chart: BlockLayoutInput = {
      id: "b",
      type: "chart",
      chart: "column",
      category: "d:category",
      measures: ["m:qty"],
    };
    const folded = (rows: ResultValue[][]) => ({
      ...main([["d:category"], qty], rows),
      folds: [{ field: "d:category", rows: [{ row: rows.length - 1, values: 40 }] }],
    });
    // Only "Other" is over the line: not true, and unknown rather than false.
    expect(
      run(
        chart,
        folded([
          ["UK", 1],
          [null, 500],
        ]),
      ),
    ).toMatchObject({
      outcome: "not_evaluated",
      reason: "incomplete",
    });
    expect(
      run(
        chart,
        folded([
          ["UK", 500],
          [null, 1],
        ]),
      ).outcome,
    ).toBe("true");
    // Folded with nothing combined: a complete result.
    expect(
      run(chart, {
        ...main([["d:category"], qty], [["UK", 1]]),
        folds: [{ field: "d:category", rows: [] }],
      }).outcome,
    ).toBe("false");
  });

  test("what isn't known is never false", () => {
    const d = def(table());
    const go = (input: AlertInput, problem: string | null = null) =>
      evaluateAlert(alert(), d, label, problem, input);
    const unknown = (reason: string) => ({ outcome: "not_evaluated", reason, matches: [] });
    expect(go({ status: "failed" })).toMatchObject(unknown("block_failed"));
    expect(go({ status: "not_run" })).toMatchObject(unknown("block_not_run"));
    for (const reason of ["run_failed", "run_cancelled", "run_skipped"] as const)
      expect(go({ status: "run", reason })).toMatchObject(unknown(reason));
    // A removed block, a removed measure, or one that is no longer a number.
    expect(
      evaluateAlert(alert({ blockId: "gone" }), d, label, "gone", { status: "not_run" }),
    ).toMatchObject(unknown("invalid"));
    expect(go({ status: "ok", main: main([["d:category"]], [["UK"]]) })).toMatchObject(
      unknown("invalid"),
    );
    expect(
      go({
        status: "ok",
        main: main([["d:category"], ["m:qty", "measure", "text"]], [["UK", "x"]]),
      }),
    ).toMatchObject(unknown("invalid"));
  });
});

test("the condition reads in words", () => {
  const d = def(table({ title: "Returns" }));
  expect(alertText(alert({ op: "between", values: [1, "2.50"] }), d, label)).toBe(
    "Returns: Qty between 1 and 2.50",
  );
});

test("a masked measure is never evaluated, and masked dimensions stay masked in matches", () => {
  const d = def(table());
  const cols: Parameters<typeof main>[0] = [["d:category"], ["m:qty", "measure", "number"]];
  const run = (id: string, value: ResultValue) => {
    const r = main(cols, [[null, value]]);
    return evaluateAlert(alert({ op: "ne", values: [1] }), d, label, null, {
      status: "ok",
      main: {
        ...r,
        columns: r.columns.map((c) => (c.id === id ? { ...c, masked: true as const } : c)),
      },
    });
  };
  expect(run("m:qty", null)).toMatchObject({ outcome: "not_evaluated", reason: "masked" });
  expect(run("d:category", 5).matches[0]?.labels[0]?.value).toBe("•••");
});

describe("KPI alerts (kpi-tiles)", () => {
  const kpi: BlockLayoutInput = {
    id: "b",
    type: "kpi",
    measure: "m:qty",
    layout: { x: 0, y: 0, w: 280, h: 160 },
  };
  test("watch the value; an empty value meets no condition; masked is not evaluated", () => {
    const lt = { op: "lt" as const, values: [1000] };
    expect(run(kpi, main([qty], [[900]]), lt).outcome).toBe("true");
    expect(run(kpi, main([qty], []), lt).outcome).toBe("false");
    const masked = main([qty], [[null]]);
    masked.columns[0] = { ...(masked.columns[0] as QueryResult["columns"][number]), masked: true };
    expect(run(kpi, masked, lt)).toMatchObject({ outcome: "not_evaluated", reason: "masked" });
  });
});
