import { describe, expect, test } from "bun:test";
import { edgeModel } from "./edge.ts";
import { query } from "./fixtures.ts";

describe("edge cases", () => {
  test("orphan and null keys still count, under a null group", async () => {
    const f = await edgeModel();
    const r = await query(f, { dimensions: ["d:pname"], measures: ["m:qty"] });
    expect(r.rows).toEqual([
      ["A", 5],
      ["B", 7],
      [null, 24],
    ]);
  });

  test("three facts, first one sparse, null keys merge into one row", async () => {
    const f = await edgeModel();
    const r = await query(f, { dimensions: ["d:pname"], measures: ["m:qty", "m:amt", "m:n"] });
    expect(r.rows).toEqual([
      ["A", 5, null, null],
      ["B", 7, 100, null],
      ["C", null, 300, 1000],
      ["D", null, null, 4000],
      [null, 24, null, 5],
    ]);
  });

  test("snowflake and composite-key joins", async () => {
    const f = await edgeModel();
    expect((await query(f, { dimensions: ["d:gname"], measures: ["m:qty"] })).rows).toEqual([
      ["G1", 12],
      [null, 24],
    ]);
    expect((await query(f, { dimensions: ["d:cname"], measures: ["m:qty"] })).rows).toEqual([
      ["C11", 16],
      ["C12", 7],
      [null, 13],
    ]);
  });

  test("a measure on a dimension table and an empty fact", async () => {
    const f = await edgeModel();
    expect((await query(f, { dimensions: ["d:gname"], measures: ["m:price"] })).rows).toEqual([
      ["G1", 15],
      ["G2", 35],
    ]);
    expect((await query(f, { dimensions: [], measures: ["m:x"] })).rows).toEqual([[null]]);
    expect((await query(f, { dimensions: ["d:pname"], measures: ["m:x"] })).rows).toEqual([]);
    expect((await query(f, { dimensions: [], measures: ["m:x", "m:qty"] })).rows).toEqual([
      [null, 36],
    ]);
  });

  test("two semi-additive measures share one latest pass; unknown dates are ignored", async () => {
    const f = await edgeModel();
    const r = await query(f, { dimensions: ["d:gname"], measures: ["m:lvl", "m:lvl2"] });
    expect(r.rows).toEqual([
      ["G1", 32, 3],
      ["G2", null, null],
    ]);
    expect(r.sql.match(/AS lo/g)?.length).toBe(1);
    const byP = await query(f, { dimensions: ["d:pname"], measures: ["m:lvl"] });
    expect(byP.rows).toEqual([
      ["A", 12],
      ["B", 20],
      ["C", null],
    ]);
    // All dates unknown overall: no dimension, still one row.
    const total = await query(f, { dimensions: [], measures: ["m:lvl"] });
    expect(total.rows).toEqual([[32]]);
  });

  test("timestamp dates compare whole UTC days", async () => {
    const f = await edgeModel();
    const eq = await query(f, {
      dimensions: [],
      measures: ["m:evcount"],
      filters: [{ field: "d:evts", op: "eq", values: ["2024-03-01"] }],
    });
    expect(eq.rows).toEqual([[2]]);
    const between = await query(f, {
      dimensions: [],
      measures: ["m:evcount"],
      filters: [{ field: "d:evts", op: "between", values: ["2024-02-29", "2024-03-01"] }],
    });
    expect(between.rows).toEqual([[3]]);
  });

  test("text dimension over an integer column, with contains", async () => {
    const f = await edgeModel();
    const r = await query(f, {
      dimensions: ["d:code"],
      measures: ["m:qty"],
      filters: [{ field: "d:code", op: "contains", values: ["10"] }],
    });
    expect(r.rows).toEqual([
      ["101", 5],
      ["102", 7],
    ]);
  });

  test("ne and not_in keep unknowns; eq excludes them", async () => {
    const f = await edgeModel();
    const ne = await query(f, {
      dimensions: ["d:pname"],
      measures: ["m:qty"],
      filters: [{ field: "d:pname", op: "ne", values: ["A"] }],
    });
    expect(ne.rows).toEqual([
      ["B", 7],
      [null, 24],
    ]);
    const notIn = await query(f, {
      dimensions: ["d:pname"],
      measures: ["m:qty"],
      filters: [{ field: "d:pname", op: "not_in", values: ["A", "B"] }],
    });
    expect(notIn.rows).toEqual([[null, 24]]);
  });

  test("max of a date measure with a date measure filter", async () => {
    const f = await edgeModel();
    const r = await query(f, {
      dimensions: ["d:pname"],
      measures: ["m:maxd"],
      filters: [{ field: "m:maxd", op: "gte", values: ["2024-01-10"] }],
    });
    expect(r.rows.map((row) => row.map(String))).toEqual([
      ["A", "2024-01-14"],
      ["B", "2024-01-14"],
    ]);
  });

  test("hostile identifiers are quoted", async () => {
    const f = await edgeModel();
    const r = await query(f, { dimensions: ['d:we"ird'], measures: [] });
    expect(r.rows.map((x) => x[0]).sort()).toEqual(["w", "x", "y", "z"]);
    expect(r.sql).toContain('"we""ird col"');
  });
});
