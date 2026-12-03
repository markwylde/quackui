import { describe, expect, test } from "bun:test";
import {
  ColorScaleSchema,
  type Conditional,
  ConditionalSchema,
  CrosstabBlockSchema,
  type HighlightRule,
  HighlightRuleSchema,
  type ResultValue,
  SCALE_SCHEMES,
  SCALE_STEPS,
  TONES,
  type ValueKind,
} from "@quackui/shared";
import {
  applyDrill,
  CONDITIONAL_PALETTE,
  CONDITIONS_FOR,
  cellFormatter,
  compareNumbers,
  conditionalOf,
  crosstabFormatters,
  describeCondition,
  dropOn,
  dropUnsuitedFormatting,
  fieldIndex,
  moveToIndex,
  numberThreshold,
  pivot,
  reduce,
  removeField,
  scaleStep,
  setAggregation,
  setColumn,
  setConditional,
  shiftDecimal,
  tableFormatter,
  turnInto,
  validateReport,
} from "../src/index.ts";
import { block, model, report, result } from "./helpers.ts";

const rule = (r: Partial<HighlightRule> & Pick<HighlightRule, "op">): HighlightRule => ({
  id: "r1",
  values: [],
  tone: "negative",
  apply: "fill",
  bold: true,
  ...r,
});
const match = (
  kind: ValueKind,
  r: Partial<HighlightRule> & Pick<HighlightRule, "op">,
  v: ResultValue,
) => cellFormatter({ rules: [rule(r)] }, kind, () => [])?.(v)?.kind === "rule";
const loss = rule({ op: "lt", values: [0], bold: false, icon: "down", note: "Loss" });

describe("rules", () => {
  test("the first matching rule wins", () => {
    const f = cellFormatter(
      {
        rules: [
          rule({ id: "a", op: "lt", values: [0] }),
          rule({ id: "b", op: "lt", values: [100], tone: "warning" }),
        ],
      },
      "number",
      () => [],
    );
    expect(f?.(-5)).toMatchObject({ ruleId: "a", tone: "negative" });
    expect(f?.(5)).toMatchObject({ ruleId: "b", tone: "warning" });
    expect(f?.(500)).toBeNull();
  });

  test("number operators", () => {
    const cases: [HighlightRule["op"], (number | string)[], ResultValue[], ResultValue[]][] = [
      ["eq", [2], [2, "2", "2.00"], [3, null]],
      ["ne", [2], [3, "2.1"], [2, "2.0", null, "NaN"]],
      ["lt", [2], [1, -3, "-Infinity"], [2, 3, null, "NaN", "Infinity"]],
      ["lte", [2], [2, 1], [2.0001, null]],
      ["gt", [2], [3, "Infinity"], [2, 1, null, "NaN"]],
      ["gte", [2], [2, "2.5"], [1.9, null]],
      ["between", [1, 3], [1, 2, 3], [0.9, 3.1, null, "Infinity", "-Infinity", "NaN"]],
      ["is_empty", [], [null], [0, "NaN", ""]],
      ["not_empty", [], [0, "NaN", "Infinity"], [null]],
    ];
    for (const [op, values, yes, no] of cases) {
      for (const v of yes)
        expect([op, v, match("number", { op, values }, v)]).toEqual([op, v, true]);
      for (const v of no)
        expect([op, v, match("number", { op, values }, v)]).toEqual([op, v, false]);
    }
  });

  test("compares unrounded and exactly beyond floating point", () => {
    expect(match("number", { op: "gte", values: [1] }, 0.996)).toBe(false);
    expect(match("number", { op: "eq", values: [9007199254740992] }, "9007199254740993")).toBe(
      false,
    );
    expect(match("number", { op: "eq", values: ["9007199254740993"] }, "9007199254740993")).toBe(
      true,
    );
    expect(match("number", { op: "gt", values: ["9007199254740992"] }, "9007199254740993")).toBe(
      true,
    );
    const long = "0.1234567890123456789012345";
    expect(match("number", { op: "gt", values: [long] }, `${long}1`)).toBe(true);
    expect(match("number", { op: "lt", values: [`-${long}`] }, `-${long}1`)).toBe(true);
    expect(compareNumbers(1e21, "1000000000000000000000")).toBe(0);
    expect(compareNumbers(1e-7, "0.0000001")).toBe(0);
    expect(compareNumbers("-0", 0)).toBe(0);
    expect(compareNumbers("00012.500", 12.5)).toBe(0);
    expect(compareNumbers(0.30000000000000004, 0.3)).toBeGreaterThan(0);
    expect(compareNumbers("abc", 1)).toBeNull();
    // The editor keeps what a JSON number can't.
    expect(numberThreshold("9007199254740993")).toBe("9007199254740993");
    expect(numberThreshold(" 1.50 ")).toBe(1.5);
    expect(numberThreshold("1e999")).toBe("1e999");
    expect(numberThreshold("x")).toBeNull();
  });

  test("text ignores case; dates compare UTC days; booleans take equals", () => {
    expect(match("text", { op: "eq", values: ["toys"] }, "TOYS")).toBe(true);
    expect(match("text", { op: "ne", values: ["toys"] }, "Home")).toBe(true);
    expect(match("text", { op: "ne", values: ["toys"] }, null)).toBe(false);
    expect(match("text", { op: "contains", values: ["OY"] }, "toys")).toBe(true);
    expect(match("text", { op: "starts_with", values: ["oy"] }, "toys")).toBe(false);
    expect(match("date", { op: "eq", values: ["2024-02-01"] }, "2024-02-01T23:59:59Z")).toBe(true);
    expect(match("date", { op: "lt", values: ["2024-02-01"] }, "2024-01-31")).toBe(true);
    expect(
      match("date", { op: "between", values: ["2024-01-01", "2024-01-31"] }, "2024-01-31T10:00:00"),
    ).toBe(true);
    expect(match("date", { op: "gt", values: ["2024-01-01"] }, "infinity")).toBe(true);
    expect(match("date", { op: "lt", values: ["2024-01-01"] }, "-infinity")).toBe(true);
    expect(match("date", { op: "gt", values: ["2024-01-01"] }, "10000-01-01")).toBe(true);
    expect(match("date", { op: "eq", values: ["0044-03-15"] }, "0044-03-15 (BC)")).toBe(false);
    expect(match("date", { op: "lt", values: ["0044-03-15"] }, "0044-03-15T(BC) 10:00:00")).toBe(
      true,
    );
    expect(match("boolean", { op: "eq", values: [true] }, true)).toBe(true);
    expect(match("boolean", { op: "eq", values: [false] }, true)).toBe(false);
    expect(match("boolean", { op: "eq", values: [false] }, null)).toBe(false);
  });

  test("conditions and scales that don't suit the returned kind are skipped", () => {
    const c: Conditional = {
      rules: [rule({ id: "a", op: "lt", values: [0] }), rule({ id: "b", op: "not_empty" })],
      scale: { scheme: "blue" },
    };
    expect(cellFormatter(c, "text", () => [])?.("-5")).toMatchObject({ ruleId: "b" });
    expect(cellFormatter({ rules: [], scale: { scheme: "blue" } }, "text", () => [])).toBeNull();
    expect(match("date", { op: "eq", values: ["2024-02-31"] }, "2024-02-31")).toBe(false);
  });

  test("a missing crosstab combination has no style", () => {
    expect(
      cellFormatter({ rules: [rule({ op: "is_empty" })] }, "number", () => [])?.(undefined),
    ).toBeNull();
  });

  test("the cue is the note, or else the condition in the column's unit", () => {
    expect(cellFormatter({ rules: [loss] }, "number", () => [])?.(-1)).toMatchObject({
      cue: "Loss",
    });
    const r = rule({ op: "between", values: [0.1, 0.255] });
    expect(describeCondition(r)).toBe("Between 0.1 and 0.255");
    expect(describeCondition(r, { kind: "percent", decimals: 1 })).toBe("Between 10% and 25.5%");
    expect(describeCondition(rule({ op: "is_empty" }))).toBe("Is empty");
    expect(describeCondition(rule({ op: "eq", values: [true] }))).toBe("Equals Yes");
    expect(shiftDecimal("12.5", -2)).toBe("0.125");
    expect(shiftDecimal("-0.07", 2)).toBe("-7");
    expect(shiftDecimal("1200", -2)).toBe("12");
  });
});

describe("scales", () => {
  test("sequential ends, steps and out-of-range values, in every scheme", () => {
    for (const scheme of SCALE_SCHEMES) {
      const scale = ColorScaleSchema.parse({ scheme, min: -10, max: 10 });
      expect(scaleStep(scale, -10, null)).toBe(0);
      expect(scaleStep(scale, -99, null)).toBe(0);
      expect(scaleStep(scale, 0, null)).toBe(4);
      expect(scaleStep(scale, 10, null)).toBe(SCALE_STEPS - 1);
      expect(scaleStep(scale, "Infinity", null)).toBe(SCALE_STEPS - 1);
      expect(scaleStep(scale, "-Infinity", null)).toBe(0);
      expect(scaleStep(scale, null, null)).toBeNull();
      expect(scaleStep(scale, "NaN", null)).toBeNull();
      const steps = Array.from({ length: 41 }, (_, i) => scaleStep(scale, -10 + i / 2, null));
      expect([...new Set(steps)]).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    }
  });

  test("automatic ends, equal ranges and midpoints", () => {
    const f = (c: Conditional, values: ResultValue[]) => {
      const g = cellFormatter(c, "number", () => values);
      return values.map((v) => {
        const s = g?.(v);
        return s?.kind === "scale" ? s.step : null;
      });
    };
    expect(f({ rules: [], scale: { scheme: "green" } }, [1, 5, 9, null, "Infinity"])).toEqual([
      0,
      4,
      8,
      null,
      8,
    ]);
    const flat = f({ rules: [], scale: { scheme: "green" } }, [7, 7, null, 7]);
    expect(flat).toEqual([4, 4, null, 4]);
    expect(new Set(f({ rules: [], scale: { scheme: "red-green" } }, [7, 7])).size).toBe(1);
    expect(f({ rules: [], scale: { scheme: "red-green" } }, [0, 0])).toEqual([4, 4]);
    expect(f({ rules: [], scale: { scheme: "blue" } }, [1.5e-323, 2e-323])).toEqual([0, 8]);
    // Below and above the midpoint are scaled separately; 0 is the default midpoint.
    expect(f({ rules: [], scale: { scheme: "red-green" } }, [-1, 0, 100])).toEqual([0, 4, 8]);
    expect(f({ rules: [], scale: { scheme: "red-green", mid: 50 } }, [0, 50, 60])).toEqual([
      0, 4, 8,
    ]);
    expect(f({ rules: [], scale: { scheme: "blue" } }, ["Infinity", "-Infinity"])).toEqual([8, 0]);
    expect(f({ rules: [], scale: { scheme: "blue" } }, [-1.7e308, 0, 1.7e308])).toEqual([0, 4, 8]);
    expect(
      f({ rules: [], scale: { scheme: "blue" } }, [
        "100000000000000000000",
        "300000000000000000000",
      ]),
    ).toEqual([0, 8]);
  });

  test("a matching rule overrides the scale", () => {
    const f = cellFormatter({ rules: [loss], scale: { scheme: "blue" } }, "number", () => [-5, 5]);
    expect(f?.(-5)).toMatchObject({ kind: "rule" });
    expect(f?.(5)).toMatchObject({ kind: "scale", step: 8 });
  });

  test("schema refuses bad ends and midpoints", () => {
    const ok = (s: object) => ColorScaleSchema.safeParse(s).success;
    expect(ok({ scheme: "blue", min: 1, max: 1 })).toBe(false);
    expect(ok({ scheme: "blue", mid: 1 })).toBe(false);
    expect(ok({ scheme: "red-green", min: 1 })).toBe(false);
    expect(ok({ scheme: "red-green", min: 1, mid: 5 })).toBe(true);
    expect(ok({ scheme: "red-green", max: 0 })).toBe(false);
    expect(ok({ scheme: "#ff0000" })).toBe(false);
  });
});

test("crosstab measures are scaled separately; totals only by included rules", () => {
  const b = CrosstabBlockSchema.parse({
    tabId: "tab1",
    id: "x",
    layout: { x: 0, y: 0, w: 480, h: 240 },
    type: "crosstab",
    rows: ["d:category"],
    columns: ["d:year"],
    measures: ["m:qty", "m:cust"],
    limit: 2,
    measureFormats: {
      "m:qty": { rules: [loss], scale: { scheme: "blue" } },
      "m:cust": {
        rules: [rule({ op: "gt", values: [50] })],
        scale: { scheme: "green" },
        includeTotals: true,
      },
    },
  });
  const main = result(
    [
      ["d:category", "dimension", "text"],
      ["d:year", "dimension"],
      ["m:qty", "measure"],
      ["m:cust", "measure"],
    ],
    [
      ["A", 2023, 1, 10],
      ["A", 2024, 9, 20],
      ["B", 2024, -4, 40],
      // Left out by max rows: doesn't set the ends.
      ["C", 2024, 1000, 1000],
    ],
  );
  const [qty, cust] = crosstabFormatters(b, main, pivot(b, { main }));
  expect(qty?.(9)).toMatchObject({ kind: "scale", step: 8 });
  expect(qty?.(-4)).toMatchObject({ kind: "rule" });
  expect(qty?.(-4, true)).toBeNull();
  expect(qty?.(9, true)).toBeNull();
  expect(cust?.(10)).toMatchObject({ scheme: "green", step: 0 });
  expect(cust?.(40)).toMatchObject({ step: 8 });
  expect(cust?.(60, true)).toMatchObject({ kind: "rule" });
  expect(cust?.(40, true)).toBeNull();
});

test("table formatters use the whole result and the current settings", () => {
  const r = result(
    [
      ["d:category", "dimension", "text"],
      ["m:qty", "measure"],
    ],
    [
      ["A", 1],
      ["B", 9],
    ],
  );
  const f = tableFormatter(r, {
    field: "m:qty",
    conditional: { rules: [], scale: { scheme: "blue" } },
  });
  expect(f?.(9)).toMatchObject({ step: 8 });
  expect(tableFormatter(r, { field: "nope", conditional: { rules: [loss] } })).toBeNull();
  expect(tableFormatter(r, { field: "m:qty" })).toBeNull();
});

describe("schema and validation", () => {
  test("legacy definitions parse unchanged; cues, limits and keys are checked", () => {
    const t = block({ id: "t", type: "table", columns: ["d:category", { field: "m:qty" }] });
    expect(t).toMatchObject({ columns: [{ field: "d:category" }, { field: "m:qty" }] });
    const valid = (r: object) =>
      HighlightRuleSchema.safeParse({ id: "r", op: "lt", values: [0], tone: "negative", ...r })
        .success;
    expect(valid({ icon: "down" })).toBe(true);
    expect(valid({ bold: true })).toBe(true);
    expect(valid({})).toBe(false);
    expect(valid({ bold: true, tone: "#f00" })).toBe(false);
    expect(valid({ bold: true, note: "x".repeat(81) })).toBe(false);
    expect(valid({ bold: true, values: [] })).toBe(false);
    const rules = (n: number) =>
      ConditionalSchema.safeParse({
        rules: Array.from({ length: n }, (_, i) => ({ ...loss, id: `r${i}` })),
      }).success;
    expect(rules(10)).toBe(true);
    expect(rules(11)).toBe(false);
    expect(ConditionalSchema.safeParse({ rules: [loss, loss] }).success).toBe(false);
  });

  const problems = (columns: object[], kinds?: Record<string, ValueKind>) =>
    validateReport(
      report({ blocks: [{ id: "t", type: "table", title: "T", columns: columns as never }] }),
      model,
      kinds,
    ).map((p) => [p.code, p.blockId, p.itemId]);

  test("conditions must suit the column; the block and column are named", () => {
    const bad = rule({ op: "gt", values: ["a"] });
    expect(problems([{ field: "d:category", conditional: { rules: [bad] } }])).toEqual([
      ["conditional_op", "t", "d:category"],
    ]);
    expect(
      problems([{ field: "m:qty", conditional: { rules: [rule({ op: "gt", values: ["a"] })] } }]),
    ).toEqual([["conditional_values", "t", "m:qty"]]);
    expect(
      problems([{ field: "d:day", conditional: { rules: [], scale: { scheme: "blue" } } }]),
    ).toEqual([["conditional_scale", "t", "d:day"]]);
    expect(
      problems([{ field: "d:year", conditional: { rules: [], scale: { scheme: "blue" } } }]),
    ).toEqual([]);
    expect(
      problems([{ field: "d:flag", conditional: { rules: [rule({ op: "eq", values: [true] })] } }]),
    ).toEqual([]);
  });

  test("a text rule on a Min of text is accepted once the kind is known, and before", () => {
    const col = {
      field: "m:qty~min",
      conditional: { rules: [rule({ op: "contains", values: ["a"] })] },
    };
    expect(problems([col], { "m:qty": "text" })).toEqual([]);
    expect(problems([col])).toEqual([]);
    expect(problems([col], { "m:qty": "number" })).toEqual([["conditional_op", "t", "m:qty~min"]]);
  });

  test("reversed ranges and over-long text are refused", () => {
    const between = (values: (string | number)[]) => rule({ op: "between", values });
    const col = (r: HighlightRule, field = "m:qty") => [{ field, conditional: { rules: [r] } }];
    expect(problems(col(between([100, 10])))).toEqual([["conditional_values", "t", "m:qty"]]);
    expect(problems(col(between([10, "100.0"])))).toEqual([]);
    expect(problems(col(between(["2024-02-01", "2024-01-01"]), "d:day"))).toEqual([
      ["conditional_values", "t", "d:day"],
    ]);
  });

  test("crosstab formats must be for its measures", () => {
    const def = report({
      blocks: [
        {
          id: "x",
          type: "crosstab",
          rows: ["d:category"],
          measures: ["m:qty"],
          measureFormats: { "m:cust": { rules: [loss] } },
        },
      ],
    });
    expect(validateReport(def, model)).toMatchObject([
      { code: "conditional_field", blockId: "x", itemId: "m:cust" },
    ]);
  });

  test("every kind has the empty tests", () => {
    for (const ops of Object.values(CONDITIONS_FOR))
      expect(ops).toEqual(expect.arrayContaining(["is_empty", "not_empty"]));
  });
});

describe("formatting follows its field", () => {
  const fields = fieldIndex(model);
  const label = (id: string) => fields.get(id)?.label ?? id;
  const c: Conditional = { rules: [loss] };
  const table = block({
    id: "t",
    type: "table",
    columns: [
      { field: "d:category", conditional: { rules: [rule({ op: "not_empty" })] } },
      { field: "m:qty", width: 100, conditional: c },
      "m:cust",
    ],
  });
  const crosstab = block({
    id: "x",
    type: "crosstab",
    rows: ["d:category"],
    measures: ["m:qty", "m:cust"],
    measureFormats: { "m:qty": { ...c, includeTotals: true } },
  });

  test("reorder, resize, relabel, aggregation and duplicate keep it", () => {
    expect(conditionalOf(moveToIndex(table, "columns", "m:qty", 0), "m:qty")).toEqual(c);
    expect(conditionalOf(setColumn(table, "m:qty", { width: 50, label: "Q" }), "m:qty")).toEqual(c);
    expect(conditionalOf(setAggregation(table, "m:qty", "m:qty~avg"), "m:qty~avg")).toEqual(c);
    const x = setAggregation(crosstab, "m:qty", "m:qty~avg");
    expect(x).toMatchObject({ measures: ["m:qty~avg", "m:cust"] });
    expect(conditionalOf(x, "m:qty~avg")).toEqual({ ...c, includeTotals: true });
    expect(conditionalOf(x, "m:qty")).toBeUndefined();
    const def = report({ blocks: [crosstab] });
    const dup = reduce(def, {
      type: "duplicate",
      id: "x",
      newId: "y",
      layout: { x: 0, y: 300, w: 480, h: 240 },
    });
    expect(dup.blocks[1]).toMatchObject({ measureFormats: { "m:qty": c } });
  });

  test("replacing, removing or drilling drops it", () => {
    const replaced = dropOn(
      table,
      { kind: "replace", zone: "columns", field: "m:qty", isMeasure: true },
      { id: "d:year", role: "dimension" },
      label,
    );
    expect(replaced.ok && conditionalOf(replaced.block, "d:year")).toBeUndefined();
    const gone = removeField(crosstab, "m:qty", true);
    expect(gone).not.toHaveProperty("measureFormats");
    const t = block({
      id: "t",
      type: "table",
      columns: [{ field: "d:year", conditional: { rules: [loss] } }],
    });
    const drilled = applyDrill(
      t,
      {
        hierarchyId: "h:cal",
        field: "d:year",
        startIndex: 0,
        steps: [{ value: 2024, filters: [] }],
      },
      model,
    );
    expect(drilled).toMatchObject({ columns: [{ field: "d:quarter" }] });
    expect(conditionalOf(drilled, "d:quarter")).toBeUndefined();
  });

  test("turn into keeps measures' formatting between table and crosstab and says what it drops", () => {
    const x = turnInto(table, { type: "crosstab" }, fields);
    expect(conditionalOf(x.block, "m:qty")).toEqual(c);
    expect(x.dropped).toEqual(["formatting of Category"]);
    const t = turnInto(crosstab, { type: "table" }, fields);
    expect(conditionalOf(t.block, "m:qty")).toEqual(c);
    expect(t.dropped).toEqual(["totals formatting of Qty"]);
    const chart = turnInto(crosstab, { type: "chart", chart: "column" }, fields);
    expect(chart.dropped).toContain("formatting of Qty");
    expect(chart.block).not.toHaveProperty("measureFormats");
  });

  test("formatting that doesn't suit a changed kind is dropped and named", () => {
    const typed = block({
      id: "t",
      type: "table",
      columns: [
        {
          field: "d:category~count_distinct",
          conditional: {
            rules: [rule({ op: "contains", values: ["a"] }), rule({ id: "r2", op: "not_empty" })],
          },
        },
        { field: "d:category", conditional: { rules: [], scale: { scheme: "blue" } } },
        { field: "m:qty", conditional: c },
      ],
    });
    const r = dropUnsuitedFormatting(typed, fields);
    expect(r.lost).toEqual(["d:category~count_distinct", "d:category"]);
    expect(conditionalOf(r.block, "d:category~count_distinct")?.rules.map((x) => x.id)).toEqual([
      "r2",
    ]);
    expect(conditionalOf(r.block, "d:category")).toBeUndefined();
    expect(conditionalOf(r.block, "m:qty")).toEqual(c);
    expect(dropUnsuitedFormatting(table, fields).block).toBe(table);
  });

  test("setting blank formatting removes it; nothing changed returns the block", () => {
    expect(setConditional(table, "m:qty", { rules: [] })).toMatchObject({
      columns: [{}, { field: "m:qty", width: 100 }, {}],
    });
    expect(conditionalOf(setConditional(table, "m:qty", undefined), "m:qty")).toBeUndefined();
    expect(setConditional(table, "m:qty", conditionalOf(table, "m:qty"))).toBe(table);
    expect(setConditional(table, "m:cust", undefined)).toBe(table);
    expect(setConditional(crosstab, "m:qty", undefined)).not.toHaveProperty("measureFormats");
  });
});

test("every tone and scale colour keeps text at 4.5:1 in both themes", () => {
  const channel = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) =>
      channel(Number.parseInt(hex.slice(i, i + 2), 16) / 255),
    ) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string) => {
    const [lo, hi] = [luminance(a), luminance(b)].sort((x, y) => x - y) as [number, number];
    return (hi + 0.05) / (lo + 0.05);
  };
  // The grounds tables sit on: the block and the crosstab's totals row.
  const grounds = { light: ["#ffffff", "#fafaf9"], dark: ["#1f1d1a", "#161513"] };
  for (const theme of ["light", "dark"] as const) {
    const p = CONDITIONAL_PALETTE[theme];
    for (const t of TONES) {
      expect(contrast(p.tones[t].fill, p.tones[t].onFill)).toBeGreaterThanOrEqual(4.5);
      for (const g of grounds[theme])
        expect(contrast(p.tones[t].text, g)).toBeGreaterThanOrEqual(4.5);
    }
    for (const s of SCALE_SCHEMES) {
      expect(p.scales[s]).toHaveLength(SCALE_STEPS);
      expect(new Set(p.scales[s]).size).toBe(SCALE_STEPS);
      for (const c of p.scales[s]) expect(contrast(c, p.onScale)).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test("thresholds are in percent when the effective format is Percent, model default included", () => {
  const r = result(
    [
      ["d:category", "dimension", "text"],
      ["m:pct", "measure"],
    ],
    [["A", 0.2]],
  );
  (r.columns[1] as { format?: unknown }).format = { kind: "percent", decimals: 0 };
  const gt = rule({ op: "gt", values: [0.1] });
  const f = tableFormatter(r, { field: "m:pct", conditional: { rules: [gt] } });
  expect(f?.(0.2)).toMatchObject({ kind: "rule", cue: "Greater than 10%" });
  // The column's own format wins over the default.
  const own = tableFormatter(r, {
    field: "m:pct",
    conditional: { rules: [gt] },
    format: { kind: "number", decimals: 2, thousands: true },
  });
  expect(own?.(0.2)).toMatchObject({ cue: "Greater than 0.1" });
  const x = CrosstabBlockSchema.parse({
    tabId: "tab1",
    id: "x",
    layout: { x: 0, y: 0, w: 480, h: 240 },
    type: "crosstab",
    rows: ["d:category"],
    measures: ["m:pct"],
    measureFormats: { "m:pct": { rules: [gt] } },
  });
  const [pct] = crosstabFormatters(x, r, null);
  expect(pct?.(0.2)).toMatchObject({ cue: "Greater than 10%" });
});

test("drilling a field drops its report value format", () => {
  const state = {
    hierarchyId: "h:cal",
    field: "d:year",
    startIndex: 0,
    steps: [{ value: 2024, filters: [] }],
  };
  const year = { kind: "date", unit: "year" } as const;
  const t = block({ id: "t", type: "table", columns: [{ field: "d:year", format: year }] });
  expect(applyDrill(t, state, model)).toMatchObject({ columns: [{ field: "d:quarter" }] });
  const drilled = applyDrill(t, state, model);
  expect(drilled.type === "table" && drilled.columns[0]?.format).toBeUndefined();
  const x = block({
    id: "x",
    type: "crosstab",
    rows: ["d:year"],
    measures: ["m:qty"],
    fieldFormats: { "d:year": year, "m:qty": { kind: "compact", decimals: 0 } },
  });
  const dx = applyDrill(x, state, model);
  expect(dx.type === "crosstab" && dx.fieldFormats).toEqual({
    "m:qty": { kind: "compact", decimals: 0 },
  });
});
