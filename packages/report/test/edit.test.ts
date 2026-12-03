import { expect, test } from "bun:test";
import { DEFAULT_TABLE_LIMIT, GRID_MAX_Y } from "@quackui/shared";
import {
  blockParts,
  dropOn,
  fieldIndex,
  moveToIndex,
  newBlock,
  reduce,
  resolveField,
  setAggregation,
  setColumn,
  turnInto,
  validateReport,
} from "../src/index.ts";
import { block, model, report } from "./helpers.ts";

const fields = fieldIndex(model);
const label = (id: string) => fields.get(id)?.label ?? id;
const dim = (id: string) => ({ id, role: "dimension" as const });
const mea = (id: string) => ({ id, role: "measure" as const });
const cols = (b: ReturnType<typeof block>) =>
  b.type === "table" ? b.columns.map((c) => c.field) : [];

test("a hierarchy resolves to its top level", () => {
  expect(resolveField({ kind: "hierarchy", id: "h:cal" }, model)).toEqual(dim("d:year"));
  expect(resolveField({ kind: "measure", id: "nope" }, model)).toBeNull();
});

test("table drops insert at the marked position; data drops append", () => {
  const t = block({ id: "t", type: "table", columns: ["d:category", "m:qty"] });
  const r = dropOn(t, { kind: "zone", zone: "columns", index: 1 }, dim("d:year"), label);
  expect(r.ok && cols(r.block)).toEqual(["d:category", "d:year", "m:qty"]);
  const d = dropOn(t, { kind: "data" }, mea("m:cust"), label);
  expect(d.ok && cols(d.block)).toEqual(["d:category", "m:qty", "m:cust"]);
  const dup = dropOn(t, { kind: "data" }, mea("m:qty"), label);
  expect(dup).toEqual({ ok: false, message: "Qty is already there" });
  expect(cols(moveToIndex(t, "columns", "d:category", 2))).toEqual(["m:qty", "d:category"]);
});

test("chart data drops fill the axis, then the legend; axis drops replace", () => {
  let c = block({ id: "c", type: "chart", measures: ["m:qty"] });
  const a = dropOn(c, { kind: "data" }, dim("d:year"), label);
  expect(a.ok && a.zone).toBe("category");
  if (a.ok) c = a.block;
  const s = dropOn(c, { kind: "data" }, dim("d:category"), label);
  expect(s.ok && s.zone).toBe("series");
  if (s.ok) c = s.block;
  expect(dropOn(c, { kind: "data" }, dim("d:month"), label)).toMatchObject({ ok: false });
  const r = dropOn(c, { kind: "zone", zone: "category" }, dim("d:month"), label);
  expect(r).toMatchObject({ ok: true, replaced: "d:year" });
  expect(dropOn(c, { kind: "data" }, mea("m:cust"), label)).toEqual({
    ok: false,
    message: "A chart with a series shows one measure",
  });
});

test("crosstab drops: measures to values, dimensions to rows; roles are enforced", () => {
  const x = block({ id: "x", type: "crosstab" });
  expect(dropOn(x, { kind: "data" }, dim("d:year"), label)).toMatchObject({ zone: "rows" });
  expect(dropOn(x, { kind: "data" }, mea("m:qty"), label)).toMatchObject({ zone: "measures" });
  expect(dropOn(x, { kind: "zone", zone: "rows" }, mea("m:qty"), label)).toEqual({
    ok: false,
    message: "Rows take dimensions; Qty is a measure",
  });
});

test("turn into follows the conversion matrix", () => {
  const t = block({
    id: "t",
    type: "table",
    title: "T",
    columns: ["d:category", "d:year", "m:qty", "m:cust"],
    filters: [
      { field: "m:cust", op: "gt", values: [1] },
      { field: "d:year", op: "eq", values: [2024] },
    ],
    sort: [{ field: "m:cust", dir: "desc" }],
    limit: 5,
  });
  const chart = turnInto(t, { type: "chart", chart: "column" }, fields);
  expect(chart.block).toMatchObject({
    type: "chart",
    title: "T",
    category: "d:category",
    series: "d:year",
    measures: ["m:qty"],
    filters: [{ field: "d:year" }],
    sort: [],
    layout: t.layout,
  });
  expect(chart.dropped).toEqual(["Customers", "filter on Customers", "top 5"]);

  const x = turnInto(t, { type: "crosstab" }, fields);
  expect(x.block).toMatchObject({
    rows: ["d:category", "d:year"],
    columns: [],
    measures: ["m:qty", "m:cust"],
    filters: [{ field: "d:year" }],
  });
  // A crosstab holds max rows too, so the top N is kept.
  expect(x.dropped).toEqual(["filter on Customers"]);
  expect(x.block).toMatchObject({ limit: 5 });

  // Rows per page carries between tables and crosstabs, not to charts.
  const paged = { ...t, pageSize: 50 as const };
  expect(turnInto(paged, { type: "crosstab" }, fields).block).toMatchObject({ pageSize: 50 });
  const xp = turnInto(paged, { type: "crosstab" }, fields).block;
  expect(turnInto(xp, { type: "table" }, fields).block).toMatchObject({ pageSize: 50, limit: 5 });
  expect("pageSize" in turnInto(paged, { type: "chart", chart: "column" }, fields).block).toBe(
    false,
  );

  const back = turnInto(chart.block, { type: "crosstab" }, fields);
  expect(back.block).toMatchObject({
    rows: ["d:category"],
    columns: ["d:year"],
    measures: ["m:qty"],
  });

  const c2 = block({ id: "c", type: "chart", category: "d:year", measures: ["m:qty", "m:cust"] });
  const pie = turnInto(c2, { type: "chart", chart: "pie" }, fields);
  expect(pie.block).toMatchObject({ chart: "pie", measures: ["m:qty"], series: null });
  expect(pie.dropped).toEqual(["Customers"]);
  const table = turnInto(x.block, { type: "table" }, fields);
  expect(cols(table.block)).toEqual(["d:category", "d:year", "m:qty", "m:cust"]);
  // The crosstab carried the table's top 5; a crosstab without max rows gets the table default.
  expect(table.block).toMatchObject({ limit: 5 });
  const unlimited = { ...x.block, limit: undefined };
  expect(turnInto(unlimited, { type: "table" }, fields).block).toMatchObject({
    limit: DEFAULT_TABLE_LIMIT,
  });
  expect(turnInto(t, { type: "table" }, fields).block).toBe(t);
});

test("new table blocks start with the default row limit; charts and crosstabs do not", () => {
  const layout = { x: 0, y: 0, w: 480, h: 240 };
  const t = newBlock("table", "b1", layout, "tab1");
  expect(t.type === "table" && t.limit).toBe(DEFAULT_TABLE_LIMIT);
  const c = newBlock("chart", "b2", layout, "tab1");
  expect(c.type === "chart" && c.limit).toBeUndefined();
});

test("reducer: limits, no-ops return the same definition, grid compaction", () => {
  const many = report({
    blocks: Array.from({ length: 20 }, (_, i) => ({ id: `b${i}`, type: "table" as const })),
  });
  const extra = block({ id: "z", type: "table" });
  expect(reduce(many, { type: "place", block: extra })).toBe(many);
  expect(reduce(many, { type: "duplicate", id: "b0", newId: "z", layout: extra.layout })).toBe(
    many,
  );

  const one = report({ blocks: [{ id: "a", type: "table" }] });
  expect(reduce(one, { type: "remove", id: "a" }).blocks).toEqual([]);
  expect(
    reduce(one, {
      type: "layout",
      id: "a",
      rect: one.blocks[0]?.layout ?? { x: 0, y: 0, w: 1, h: 1 },
    }),
  ).toBe(one);
  expect(reduce(one, { type: "front", id: "a" })).toBe(one);

  const grid = report({
    layout: { mode: "grid", snap: true },
    blocks: [
      { id: "a", type: "table", layout: { x: 0, y: 0, w: 6, h: 4 } },
      { id: "b", type: "table", layout: { x: 6, y: 0, w: 6, h: 4 } },
    ],
  });
  const wider = reduce(grid, { type: "layout", id: "a", rect: { x: 0, y: 0, w: 8, h: 4 } });
  expect(wider.blocks.map((b) => b.layout)).toEqual([
    { x: 0, y: 0, w: 8, h: 4 },
    { x: 6, y: 4, w: 6, h: 4 },
  ]);
  const free = reduce(grid, { type: "reportLayout", mode: "free" });
  expect(free.layout.mode).toBe("free");
  expect(free.blocks[1]?.layout.x).toBe(568);
});

test("Codex review: pie keeps top N and reports a dropped measure's filter", () => {
  const c = block({
    id: "c",
    type: "chart",
    category: "d:year",
    measures: ["m:qty", "m:cust"],
    filters: [{ field: "m:cust", op: "gt", values: [1] }],
    limit: 5,
  });
  const pie = turnInto(c, { type: "chart", chart: "pie" }, fields);
  expect(pie.block).toMatchObject({ chart: "pie", measures: ["m:qty"], limit: 5, filters: [] });
  expect(pie.dropped).toEqual(["Customers", "filter on Customers"]);
});

test("Codex review: a grid edit that would push a block off the bottom is refused", () => {
  const grid = report({
    layout: { mode: "grid", snap: true },
    blocks: [
      { id: "a", type: "table", layout: { x: 0, y: GRID_MAX_Y - 3, w: 6, h: 4 } },
      { id: "b", type: "table", layout: { x: 6, y: GRID_MAX_Y - 3, w: 6, h: 4 } },
    ],
  });
  expect(validateReport(grid, model)).toEqual([]);
  expect(
    reduce(grid, { type: "layout", id: "a", rect: { x: 0, y: GRID_MAX_Y - 3, w: 8, h: 4 } }),
  ).toBe(grid);
});

test("Codex review: overlapping grid blocks are a validation problem", () => {
  const grid = report({
    layout: { mode: "grid", snap: true },
    blocks: [
      { id: "a", type: "table", layout: { x: 0, y: 0, w: 6, h: 4 } },
      { id: "b", type: "table", layout: { x: 0, y: 0, w: 6, h: 4 } },
    ],
  });
  expect(validateReport(grid, model)).toMatchObject([{ code: "layout_overlap", blockId: "b" }]);
});

test("an aggregation change keeps the field's place, sort and filters; collisions are refused", () => {
  const t = block({
    id: "t",
    type: "table",
    columns: ["d:category", "m:qty"],
    sort: [{ field: "m:qty", dir: "desc" }],
    filters: [{ field: "m:qty", op: "gt", values: [1] }],
  });
  const avg = setAggregation(t, "m:qty", "m:qty~avg");
  expect(cols(avg)).toEqual(["d:category", "m:qty~avg"]);
  expect(avg.sort).toEqual([{ field: "m:qty~avg", dir: "desc" }]);
  expect(avg.filters.map((f) => f.field)).toEqual(["m:qty~avg"]);
  expect(label("m:qty~avg")).toBe("Qty (Avg)");
  expect(validateReport(report({ blocks: [avg] }), model)).toEqual([]);

  const both = block({ id: "t", type: "table", columns: ["m:qty", "m:qty~max"] });
  expect(setAggregation(both, "m:qty~max", "m:qty")).toBe(both);
  expect(resolveField({ kind: "measure", id: "m:qty~max" }, model)).toEqual(mea("m:qty~max"));
});

test("Turn into keeps aggregation refs; bad refs are named", () => {
  const t = block({ id: "t", type: "table", columns: ["d:category", "m:qty~avg"] });
  const c = turnInto(t, { type: "chart", chart: "column" }, fields);
  expect(c.block.type === "chart" && c.block.measures).toEqual(["m:qty~avg"]);
  const bad = block({ id: "t", type: "table", columns: ["d:category", "m:qty~median"] });
  expect(validateReport(report({ blocks: [bad] }), model).map((p) => p.itemId)).toContain(
    "m:qty~median",
  );
});

test("a Min of a column whose kind isn't known accepts text filter values", () => {
  const t = block({
    id: "t",
    type: "table",
    columns: ["d:category", "m:qty~min"],
    filters: [{ field: "m:qty~min", op: "eq", values: ["Alice"] }],
  });
  expect(validateReport(report({ blocks: [t] }), model)).toEqual([]);
  const known = fieldIndex(model, { "m:qty": "number" }).get("m:qty~min");
  expect(known?.role === "measure" && known.kindKnown).toBe(true);
});

test("a dimension dropped on Values is aggregated: Sum for numbers, else Count distinct", () => {
  const c = block({ id: "c", type: "chart", chart: "column", category: "d:category" });
  const year = resolveField({ kind: "dimension", id: "d:year" }, model);
  const quarter = resolveField({ kind: "dimension", id: "d:quarter" }, model);
  const flag = resolveField({ kind: "dimension", id: "d:flag" }, model);
  if (!year || !quarter || !flag) throw new Error("unresolved");
  const r = dropOn(c, { kind: "zone", zone: "measures" }, year, label);
  expect(r.ok && r.block.type === "chart" && r.block.measures).toEqual(["d:year~sum"]);
  expect(label("d:year~sum")).toBe("Year (Sum)");
  const t = dropOn(c, { kind: "zone", zone: "measures" }, flag, label);
  expect(t.ok && t.block.type === "chart" && t.block.measures).toEqual(["d:flag~count_distinct"]);
  // The axis still takes the plain dimension.
  const a = dropOn(c, { kind: "zone", zone: "category" }, quarter, label);
  expect(a.ok && a.block.type === "chart" && a.block.category).toBe("d:quarter");
});

test("aggregated dimensions resolve as measures; unsuitable ones don't", () => {
  expect(fields.get("d:year~avg")).toMatchObject({ role: "measure", label: "Year (Avg)" });
  expect(fields.get("d:category~sum")).toBeUndefined();
  expect(fields.get("d:category~count_distinct")?.role).toBe("measure");
});

test("a dimension's filters stay put when it gains an aggregation", () => {
  const t = block({
    id: "t",
    type: "table",
    columns: ["d:category", "d:year"],
    filters: [{ field: "d:year", op: "eq", values: [2025] }],
  });
  const out = setAggregation(t, "d:year", "d:year~sum", false);
  expect(cols(out)).toEqual(["d:category", "d:year~sum"]);
  expect(out.filters[0]?.field).toBe("d:year");
});

test("column settings follow the field: moves, aggregation changes and drill keep them", () => {
  const t = block({
    id: "t",
    type: "table",
    columns: [
      { field: "d:category", width: 120 },
      {
        field: "m:qty",
        label: "Units",
        width: 90,
        align: "center",
        format: { kind: "percent", decimals: 1 },
      },
    ],
  });
  const moved = moveToIndex(t, "columns", "m:qty", 0);
  if (moved.type !== "table" || t.type !== "table") throw new Error("not a table");
  expect(moved.columns[0]).toEqual(t.columns[1]);
  const avg = setAggregation(t, "m:qty", "m:qty~avg");
  expect(avg.type === "table" && avg.columns[1]).toMatchObject({
    field: "m:qty~avg",
    label: "Units",
    width: 90,
    align: "center",
  });
  const round = turnInto(
    turnInto(t, { type: "chart", chart: "column" }, fields).block,
    { type: "table" },
    fields,
  );
  expect(cols(round.block)).toEqual(["d:category", "m:qty"]);
});

test("setColumn changes one column's settings; empty header text clears it", () => {
  const t = block({ id: "t", type: "table", columns: ["d:category", "m:qty"] });
  const a = setColumn(t, "m:qty", { label: " Units ", width: 140 });
  expect(a.type === "table" && a.columns[1]).toEqual({
    field: "m:qty",
    label: "Units",
    width: 140,
  });
  const b = setColumn(a, "m:qty", { label: "", width: undefined });
  expect(b.type === "table" && b.columns[1]).toEqual({ field: "m:qty" });
  // No change returns the block itself (no undo step).
  expect(setColumn(b, "m:qty", { label: "" })).toBe(b);
  expect(setColumn(b, "m:nope", { width: 100 })).toBe(b);
});

test("dropping on a column's middle replaces it, keeping width and alignment", () => {
  const t = block({
    id: "t",
    type: "table",
    columns: [
      "d:category",
      {
        field: "d:year",
        label: "Yr",
        width: 80,
        align: "right",
        format: { kind: "number", decimals: 0, thousands: false },
      },
      "m:qty",
    ],
    sort: [{ field: "d:year", dir: "asc" }],
  });
  const r = dropOn(
    t,
    { kind: "replace", zone: "columns", field: "d:year", isMeasure: false },
    dim("d:month"),
    label,
  );
  expect(r.ok && cols(r.block)).toEqual(["d:category", "d:month", "m:qty"]);
  expect(r.ok && r.block.type === "table" && r.block.columns[1]).toEqual({
    field: "d:month",
    width: 80,
    align: "right",
  });
  expect(r.ok && r.block.sort).toEqual([]);
  expect(r.ok && r.replaced).toBe("d:year");
  // A field already elsewhere in the block is refused.
  const dup = dropOn(
    t,
    { kind: "replace", zone: "columns", field: "d:year", isMeasure: false },
    mea("m:qty"),
    label,
  );
  expect(dup).toMatchObject({ ok: false });
});

test("replacing a chart's axis; a measure on crosstab rows is refused", () => {
  const c = block({
    id: "c",
    type: "chart",
    chart: "column",
    category: "d:year",
    measures: ["m:qty"],
  });
  const r = dropOn(c, { kind: "zone", zone: "category" }, dim("d:month"), label);
  expect(r.ok && r.block.type === "chart" && r.block.category).toBe("d:month");
  const x = block({ id: "x", type: "crosstab", rows: ["d:year"], measures: ["m:qty"] });
  const bad = dropOn(x, { kind: "zone", zone: "rows", index: 0 }, mea("m:cust"), label);
  expect(bad).toEqual({ ok: false, message: "Rows take dimensions; Customers is a measure" });
});

test("blockParts lists each block's filled parts in display order", () => {
  expect(blockParts(block({ id: "t", type: "table", columns: ["d:category", "m:qty"] }))).toEqual([
    { kind: "column", field: "d:category" },
    { kind: "column", field: "m:qty" },
  ]);
  expect(
    blockParts(
      block({
        id: "c",
        type: "chart",
        category: "d:year",
        series: "d:category",
        measures: ["m:qty"],
      }),
    ),
  ).toEqual([{ kind: "axis" }, { kind: "legend" }, { kind: "value", field: "m:qty" }]);
  expect(
    blockParts(
      block({
        id: "x",
        type: "crosstab",
        rows: ["d:year"],
        columns: ["d:category"],
        measures: ["m:qty"],
      }),
    ),
  ).toEqual([
    { kind: "row", field: "d:year" },
    { kind: "crossColumn", field: "d:category" },
    { kind: "value", field: "m:qty" },
  ]);
  expect(blockParts(block({ id: "e", type: "chart" }))).toEqual([]);
});

test("value formats follow their field through turn into, aggregation, replace and remove", () => {
  const compact = { kind: "compact", decimals: 1 } as const;
  const gbp = { kind: "currency", currency: "GBP", decimals: 2 } as const;
  const t = block({
    id: "t",
    type: "table",
    columns: ["d:category", { field: "m:qty", format: compact }, "m:cust"],
  });
  const x = turnInto(t, { type: "crosstab" }, fields).block;
  expect(x).toMatchObject({ type: "crosstab", fieldFormats: { "m:qty": compact } });
  const back = turnInto(x, { type: "table" }, fields).block;
  expect(back.type === "table" && back.columns[1]).toEqual({ field: "m:qty", format: compact });
  // A field the new block can't keep takes its format with it.
  const pie = turnInto(
    block({
      id: "c",
      type: "crosstab",
      rows: ["d:category"],
      measures: ["m:qty", "m:cust"],
      fieldFormats: { "m:cust": gbp },
    }),
    { type: "chart", chart: "pie" },
    fields,
  ).block;
  expect(pie.type !== "table" && pie.fieldFormats).toBeFalsy();

  // Aggregation change: the format follows the new ref.
  const xb = block({
    id: "x",
    type: "crosstab",
    rows: ["d:category"],
    measures: ["m:qty"],
    fieldFormats: { "m:qty": gbp, "d:category": { kind: "number", decimals: 0, thousands: true } },
  });
  const avg = setAggregation(xb, "m:qty", "m:qty~avg");
  expect(avg.type === "crosstab" && avg.fieldFormats).toEqual({
    "m:qty~avg": gbp,
    "d:category": { kind: "number", decimals: 0, thousands: true },
  });

  // Replacing or removing a field drops its format.
  const replaced = dropOn(
    xb,
    { kind: "replace", zone: "measures", field: "m:qty", isMeasure: true },
    mea("m:cust"),
    label,
  );
  expect(replaced.ok && replaced.block.type === "crosstab" && replaced.block.fieldFormats).toEqual({
    "d:category": { kind: "number", decimals: 0, thousands: true },
  });
  const def = report({ blocks: [xb] });
  const removedRow = { ...xb, rows: [] } as typeof xb;
  const next = reduce(def, { type: "block", id: "x", block: removedRow });
  const saved = next.blocks[0];
  expect(saved?.type === "crosstab" && saved.fieldFormats).toEqual({ "m:qty": gbp });
});
