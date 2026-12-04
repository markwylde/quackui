import { describe, expect, test } from "bun:test";
import type { DataBlock, Filter, ModelDefinition, ResultColumn } from "@quackui/shared";
import {
  blockQueries,
  decodeThrough,
  defaultThroughColumns,
  encodeThrough,
  reportFieldIndex,
  setDrillThrough,
  targetFilters,
  throughAnchor,
  throughColumns,
  throughFilters,
  throughPointOk,
  throughRows,
  turnInto,
  validateReport,
} from "../src/index.ts";
import { block, report } from "./helpers.ts";

/** Sales and returns facts sharing a product dimension. */
const ref = (table: string) => ({ alias: "s", schema: "main", table });
const model: ModelDefinition = {
  tables: [
    { id: "f", ref: ref("sales"), role: "fact", label: "Sales" },
    { id: "r", ref: ref("returns"), role: "fact", label: "Returns" },
    { id: "p", ref: ref("product"), role: "dimension", label: "Product" },
  ],
  dimensions: [
    {
      id: "d:category",
      label: "Category",
      table: ref("product"),
      column: "category",
      kind: "text",
    },
    { id: "d:order", label: "Order", table: ref("sales"), column: "order_id", kind: "number" },
    { id: "d:reason", label: "Reason", table: ref("returns"), column: "reason", kind: "text" },
    { id: "d:day", label: "Day", table: ref("sales"), column: "day", kind: "date" },
    { id: "d:year", label: "Year", table: ref("sales"), column: "year", kind: "number" },
  ],
  measures: [
    {
      id: "m:qty",
      label: "Qty",
      table: ref("sales"),
      column: "qty",
      aggregation: "sum",
      additivity: { kind: "additive" },
    },
    {
      id: "m:ret",
      label: "Returned",
      table: ref("returns"),
      column: "qty",
      aggregation: "sum",
      additivity: { kind: "additive" },
    },
    {
      id: "m:rows",
      label: "Rows",
      table: ref("sales"),
      column: null,
      aggregation: "count",
      additivity: { kind: "additive" },
    },
  ],
  joins: [
    {
      id: "j1",
      from: { table: ref("sales"), columns: ["product_id"] },
      to: { table: ref("product"), columns: ["product_id"] },
    },
    {
      id: "j2",
      from: { table: ref("returns"), columns: ["product_id"] },
      to: { table: ref("product"), columns: ["product_id"] },
    },
  ],
  hierarchies: [],
} as ModelDefinition;

const crosstab = (extra: object = {}) =>
  block({
    id: "x",
    type: "crosstab",
    rows: ["d:category"],
    columns: ["d:year"],
    measures: ["m:qty", "m:ret"],
    drillThrough: { columns: ["d:order", "d:category", "m:qty", "d:reason"] },
    ...extra,
  });
const def = (b: DataBlock, extra: object = {}) =>
  report({ filters: [], blocks: [b], calculations: [], ...extra });
const fieldsOf = (r: ReturnType<typeof def>) => reportFieldIndex(model, r);

describe("anchor", () => {
  test("is the clicked measure, a calculation's first measure, or the block's first", () => {
    const b = crosstab();
    const r = def(b, {
      calculations: [
        { id: "rc:share", label: "Share", formula: "[m:ret] / [m:qty]", role: "measure" },
      ],
    });
    const fields = fieldsOf(r);
    expect(throughAnchor(b, "m:ret", fields)).toBe("m:ret");
    expect(throughAnchor(b, null, fields)).toBe("m:qty");
    expect(throughAnchor(b, "m:qty~max", fields)).toBe("m:qty");
    expect(throughAnchor(b, "rc:share", fields)).toBe("m:ret");
    // An aggregated dimension has no rows of its own.
    expect(throughAnchor(b, "d:order~count_distinct", fields)).toBeNull();
  });
});

describe("context filters", () => {
  test("report, dimension block filters, drill, section and the point; not measures", () => {
    const b = crosstab({
      filters: [
        { field: "d:category", op: "in", values: ["A", "B"] },
        { field: "m:qty", op: "gt", values: [10] },
      ],
    });
    const r = def(b, {
      filters: [
        { id: "f", field: "d:year", op: "in_period", values: ["this:year"] },
        {
          id: "p",
          field: "d:reason",
          op: "eq",
          values: [],
          prompt: { label: "Reason", required: true },
        },
      ],
    });
    const fields = fieldsOf(r);
    expect(throughFilters(b, r, fields, {}, { measure: "m:qty", values: {} })).toBeNull();
    const filters = throughFilters(
      b,
      r,
      fields,
      {
        answers: { p: ["Broken"] },
        section: { field: "d:day", value: "2024-01-02" },
        resolvedPeriods: [
          {
            field: "d:year",
            period: "this:year",
            timeZone: "UTC",
            start: "2024-01-01",
            end: "2024-12-31",
          },
        ],
      },
      { measure: "m:qty", values: { "d:category": null, "d:year": 2024, "m:qty": 5 } },
    );
    expect(filters).toEqual([
      { field: "d:year", op: "between", values: ["2024-01-01", "2024-12-31"] },
      { field: "d:reason", op: "eq", values: ["Broken"] },
      { field: "d:category", op: "in", values: ["A", "B"] },
      { field: "d:category", op: "is_null" },
      { field: "d:year", op: "eq", values: [2024] },
      { field: "d:day", op: "eq", values: ["2024-01-02"] },
    ]);
  });

  test("points with masked or timestamp values aren't offered", () => {
    const col = (id: string, kind: ResultColumn["kind"], masked = false): ResultColumn => ({
      id,
      label: id,
      role: "dimension",
      kind,
      type: "X",
      ...(masked ? { masked: true as const } : {}),
    });
    const cols = [col("d:day", "date"), col("d:category", "text", true), col("d:year", "number")];
    expect(throughPointOk({ "d:day": "2024-01-02", "d:year": 2024 }, cols)).toBe(true);
    expect(throughPointOk({ "d:day": null }, cols)).toBe(true);
    expect(throughPointOk({ "d:day": "2024-01-02T10:00:00Z" }, cols)).toBe(false);
    expect(throughPointOk({ "d:category": null }, cols)).toBe(false);
  });
});

describe("rows spec", () => {
  test("lists the anchor's rows in the columns it reaches", () => {
    const b = crosstab();
    const r = def(b);
    const fields = fieldsOf(r);
    const out = throughRows(
      b,
      r,
      model,
      fields,
      {},
      {
        measure: "m:qty",
        values: { "d:category": "A", "d:year": 2024 },
      },
    );
    if (out.kind !== "ready") throw new Error(out.message);
    expect(out.table).toBe("Sales");
    expect(out.dropped).toEqual(["d:reason"]);
    expect(out.spec).toMatchObject({
      dimensions: ["d:order", "d:category"],
      measures: ["m:qty"],
      limit: 500,
      detail: { measure: "m:qty" },
      filters: [
        { field: "d:category", op: "eq", values: ["A"] },
        { field: "d:year", op: "eq", values: [2024] },
      ],
    });
    const ret = throughRows(b, r, model, fields, {}, { measure: "m:ret", values: {} });
    if (ret.kind !== "ready") throw new Error(ret.message);
    expect([ret.table, ret.spec.dimensions, ret.spec.measures, ret.dropped]).toEqual([
      "Returns",
      ["d:category", "d:reason"],
      [],
      ["d:order", "m:qty"],
    ]);
    expect(throughColumns(["d:category"], "m:ret", model, fields).shown).toEqual(["d:category"]);
  });

  test("is unavailable without a setting, an anchor or room for filters", () => {
    const fields = fieldsOf(def(crosstab()));
    const plain = crosstab({ drillThrough: undefined });
    expect(
      throughRows(plain, def(plain), model, fields, {}, { measure: null, values: {} }).kind,
    ).toBe("unavailable");
    const dims = block({
      id: "t",
      type: "table",
      columns: ["d:category"],
      drillThrough: { columns: ["d:order"] },
    });
    expect(
      throughRows(dims, def(dims), model, fields, {}, { measure: null, values: {} }).kind,
    ).toBe("unavailable");
  });
});

describe("validation", () => {
  const problems = (b: DataBlock, extra: object = {}) =>
    validateReport(def(b, extra), model)
      .filter((p) => p.code === "drill_through" || /drill-through/i.test(p.message))
      .map((p) => [p.code, p.itemId]);

  test("columns need a value per row and the block a measure", () => {
    expect(problems(crosstab())).toEqual([]);
    expect(
      problems(
        crosstab({
          drillThrough: { columns: ["m:rows", "m:qty~max", "d:nope", "d:order", "d:order"] },
        }),
      ),
    ).toEqual([
      ["drill_through", "m:rows"],
      ["drill_through", "m:qty~max"],
      ["unknown_field", "d:nope"],
      ["duplicate_field", "d:order"],
    ]);
    expect(
      problems(crosstab({ drillThrough: { columns: ["rc:share"] } }), {
        calculations: [
          { id: "rc:share", label: "Share", formula: "[m:ret] / [m:qty]", role: "measure" },
        ],
      }),
    ).toEqual([["drill_through", "rc:share"]]);
    const dims = block({
      id: "t",
      type: "table",
      columns: ["d:category"],
      drillThrough: { columns: ["d:order"] },
    });
    expect(problems(dims)).toEqual([["drill_through", undefined]]);
  });
});

describe("editing", () => {
  test("set, clear, defaults and Turn into keep it", () => {
    const b = crosstab({ drillThrough: undefined });
    const fields = fieldsOf(def(b));
    expect(defaultThroughColumns(b, fields)).toEqual(["d:category", "d:year", "m:qty", "m:ret"]);
    const on = setDrillThrough(b, { columns: ["d:order"] });
    expect(on.drillThrough).toEqual({ columns: ["d:order"] });
    expect("drillThrough" in setDrillThrough(on, undefined)).toBe(false);
    const turned = turnInto(on, { type: "table" }, fields, (id) => id);
    expect(turned.block.drillThrough).toEqual({ columns: ["d:order"] });
  });
});

describe("target report", () => {
  test("context round-trips through the URL and skips fields the target lacks", () => {
    const param: { from: string; filters: Filter[] } = {
      from: "r1",
      filters: [
        { field: "d:category", op: "eq", values: ["Bikes & co ✓"] },
        { field: "rc:mine", op: "eq", values: [1] },
      ],
    };
    const decoded = decodeThrough(encodeThrough(param));
    expect(decoded).toEqual(param);
    expect(decodeThrough("not base64!")).toBeNull();
    expect(decodeThrough(null)).toBeNull();
    const fields = fieldsOf(def(crosstab()));
    expect(targetFilters(param.filters, fields)).toEqual({
      applied: param.filters.slice(0, 1),
      skipped: ["rc:mine"],
    });
  });

  test("blocks take context filters while they fit, naming the rest", () => {
    const b = block({ id: "t", type: "table", columns: ["d:category", "m:qty"] });
    const r = def(b);
    const through = Array.from({ length: 52 }, (_, i) => ({
      field: "d:year",
      op: "eq" as const,
      values: [2000 + i],
    }));
    const q = blockQueries(b, r, model, { through });
    if (q.kind !== "ready") throw new Error(q.kind);
    expect(q.specs.main.filters).toHaveLength(50);
    expect(q.throughSkipped).toEqual(["d:year", "d:year"]);
    const few = blockQueries(b, r, model, { through: through.slice(0, 2) });
    expect(few.kind === "ready" && few.specs.main.filters).toHaveLength(2);
    expect(few.kind === "ready" && few.throughSkipped).toBeUndefined();
  });

  test("filters a block's measures can't reach are skipped, and a KPI keeps room for its period", () => {
    const r = block({ id: "r", type: "table", columns: ["d:category", "m:ret"] });
    const report_ = def(r);
    const q = blockQueries(r, report_, model, {
      through: [
        { field: "d:order", op: "eq", values: [1] },
        { field: "d:category", op: "eq", values: ["A"] },
      ],
    });
    if (q.kind !== "ready") throw new Error(q.kind);
    expect(q.specs.main.filters).toEqual([{ field: "d:category", op: "eq", values: ["A"] }]);
    expect(q.throughSkipped).toEqual(["d:order"]);

    const k = block({
      id: "k",
      type: "kpi",
      measure: "m:qty",
      comparison: { field: "d:day", period: "this:month", against: "period" },
    });
    const through = Array.from({ length: 50 }, (_, i) => ({
      field: "d:year",
      op: "eq" as const,
      values: [2000 + i],
    }));
    const kq = blockQueries(k, def(k), model, { through });
    if (kq.kind !== "ready") throw new Error(kq.kind);
    expect(kq.specs.main.filters).toHaveLength(50);
    expect(kq.throughSkipped).toEqual(["d:year"]);
  });
});

describe("KPI context", () => {
  test("a KPI's own period is part of what its value stands for", () => {
    const k = block({
      id: "k",
      type: "kpi",
      measure: "m:qty",
      comparison: { field: "d:day", period: "this:month", against: "period" },
      drillThrough: { columns: ["d:order"] },
    });
    const r = def(k);
    expect(
      throughFilters(
        k,
        r,
        fieldsOf(r),
        {
          resolvedPeriods: [
            {
              field: "d:day",
              period: "this:month",
              timeZone: "UTC",
              start: "2024-05-01",
              end: "2024-05-31",
            },
          ],
        },
        { measure: "m:qty", values: {} },
      ),
    ).toEqual([{ field: "d:day", op: "between", values: ["2024-05-01", "2024-05-31"] }]);
  });
});
