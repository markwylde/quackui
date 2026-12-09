import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ALL_COLUMNS,
  type ColumnAccess,
  type Filter,
  type ModelDefinition,
  type QuerySpecInput,
  QuerySpecSchema,
  UNRESTRICTED,
} from "@quackui/shared";
import { compile, normalise } from "../src/index.ts";
import { type Fixture, fixtureFrom, makeDb, query, sampleModel } from "./fixtures.ts";

const ref = { alias: "e", schema: "main", table: "s" };
let empty: Promise<Fixture> | null = null;
const cref = { alias: "c", schema: "main", table: "s" };
let channels: Promise<Fixture> | null = null;
/** Sales by month and channel: February sold only in channels that fold into Other. */
function channelModel(): Promise<Fixture> {
  channels ??= (async () => {
    const dir = mkdtempSync(join(tmpdir(), "quackui-folds-"));
    const file = join(dir, "c.duckdb");
    await makeDb(file, [
      "CREATE TABLE s (month INTEGER, channel VARCHAR, qty INTEGER)",
      `INSERT INTO s VALUES (1, 'a', 10), (1, 'b', 5), (2, 'c', 4), (2, 'd', 3),
        (3, 'a', 4), (3, 'c', 1)`,
    ]);
    const f = await fixtureFrom(dir, { c: file });
    const def: ModelDefinition = {
      tables: [{ id: "t:s", ref: cref, role: "fact", label: "S" }],
      dimensions: [
        { id: "d:month", label: "Month", table: cref, column: "month", kind: "number" },
        { id: "d:channel", label: "Channel", table: cref, column: "channel", kind: "text" },
      ],
      measures: [
        {
          id: "m:qty",
          label: "Qty",
          table: cref,
          column: "qty",
          aggregation: "sum",
          additivity: { kind: "additive" },
        },
      ],
      joins: [],
      hierarchies: [],
    };
    return { ...f, def };
  })();
  return channels;
}

/** Cities with an empty one, to tell "(empty)" from "Other". */
function emptyModel(): Promise<Fixture> {
  empty ??= (async () => {
    const dir = mkdtempSync(join(tmpdir(), "quackui-folds-"));
    const file = join(dir, "e.duckdb");
    await makeDb(file, [
      "CREATE TABLE s (city VARCHAR, qty INTEGER)",
      "INSERT INTO s VALUES ('a', 50), (NULL, 30), ('b', 20), ('c', 10), ('d', 5)",
    ]);
    const f = await fixtureFrom(dir, { e: file });
    const def: ModelDefinition = {
      tables: [{ id: "t:s", ref, role: "fact", label: "S" }],
      dimensions: [{ id: "d:city", label: "City", table: ref, column: "city", kind: "text" }],
      measures: [
        {
          id: "m:qty",
          label: "Qty",
          table: ref,
          column: "qty",
          aggregation: "sum",
          additivity: { kind: "additive" },
        },
      ],
      joins: [],
      hierarchies: [],
    };
    return { ...f, def };
  })();
  return empty;
}

const D = (t: string, c: string) => `d:retail.main.${t}.${c}`;
const M = (t: string, c: string, a: string) => `m:retail.main.${t}.${c}.${a}`;
const category = D("dim_product", "category");
const product = D("dim_product", "product_name");
const brand = D("dim_product", "brand");
const region = D("dim_store", "region");
const store = D("dim_store", "store_name");
const month = D("dim_date", "month");
const year = D("dim_date", "year");
const qty = M("sales", "quantity", "sum");
const returnCustomers = M("returns", "customer_id", "count_distinct");
const onHand = M("inventory_snapshots", "on_hand_qty", "sum");
const avgPrice = M("sales", "unit_price", "avg");

type Row = unknown[];
const num = (v: unknown) => Number(v ?? 0);

/** Runs a folded spec: rows without the fold columns, and per row each fold's count or null. */
async function folded(f: Fixture, spec: QuerySpecInput, maxRows?: number) {
  const r = await query(f, spec, maxRows);
  const n = r.compiled.folds?.length ?? 0;
  return {
    rows: r.rows.map((row) => row.slice(0, row.length - n)),
    other: r.rows.map((row) => row.slice(row.length - n) as (number | null)[]),
    truncated: r.truncated,
    compiled: r.compiled,
  };
}

const problems = (f: Fixture, input: QuerySpecInput) => {
  const out = compile(f.def, f.catalogs, QuerySpecSchema.parse(input), {
    maxRows: 1000,
    rowFilter: UNRESTRICTED,
    columns: ALL_COLUMNS,
  });
  return "problems" in out ? out.problems : [];
};

describe("folded dimensions", () => {
  test("keeps the first N in sort order and sums the rest into Other", async () => {
    const f = await sampleModel();
    const spec = {
      dimensions: [product],
      measures: [qty],
      sort: [{ field: qty, dir: "desc" as const }],
    };
    const all = (await query(f, spec)).rows;
    expect(all.length).toBeGreaterThan(5);
    const r = await folded(f, { ...spec, folds: [{ field: product, count: 3 }] });
    expect(r.rows.slice(0, 3)).toEqual(all.slice(0, 3));
    expect(r.rows).toHaveLength(4);
    const other = r.rows[3] as Row;
    expect(other[0]).toBeNull();
    expect(num(other[1])).toBe(all.slice(3).reduce((s, row) => s + num(row[1]), 0));
    expect(r.other.map((o) => o[0])).toEqual([null, null, null, all.length - 3]);
  });

  test("a non-additive measure is aggregated over the combined rows", async () => {
    const f = await sampleModel();
    const regions = (await query(f, { dimensions: [region], measures: [returnCustomers] })).rows;
    expect(regions.length).toBeGreaterThan(2);
    const r = await folded(f, {
      dimensions: [region],
      measures: [returnCustomers, avgPrice],
      sort: [{ field: region, dir: "asc" }],
      folds: [{ field: region, count: 2 }],
    });
    const kept = r.rows.slice(0, 2).map((row) => row[0]) as string[];
    const rest: Filter = { field: region, op: "not_in", values: kept };
    const alone = (await query(f, { measures: [returnCustomers, avgPrice], filters: [rest] }))
      .rows[0] as Row;
    expect(r.rows[2]?.slice(1)).toEqual(alone);
  });

  test("measures from two tables, one semi-additive", async () => {
    const f = await sampleModel();
    const spec = {
      dimensions: [product],
      measures: [qty, onHand],
      sort: [{ field: qty, dir: "desc" as const }],
    };
    const r = await folded(f, { ...spec, folds: [{ field: product, count: 5 }] });
    const all = (await query(f, spec)).rows;
    expect(r.rows.slice(0, 5)).toEqual(all.slice(0, 5));
    const kept = r.rows.slice(0, 5).map((row) => row[0]) as string[];
    const alone = (
      await query(f, {
        measures: [qty, onHand],
        filters: [{ field: product, op: "not_in", values: kept }],
      })
    ).rows[0];
    expect(r.rows[5]?.slice(1)).toEqual(alone);
  });

  test("fewer values than the fold: no Other row, an empty fold list", async () => {
    const f = await sampleModel();
    const all = (await query(f, { dimensions: [category], measures: [qty] })).rows;
    const r = await folded(f, {
      dimensions: [category],
      measures: [qty],
      folds: [{ field: category, count: 100 }],
    });
    expect(r.rows).toEqual(all);
    expect(r.other.every((o) => o[0] === null)).toBe(true);
    expect(r.compiled.folds).toEqual([{ field: category }]);
  });

  test("empty values: their own row inside the first N, counted in Other outside", async () => {
    const f = await emptyModel();
    const spec = {
      dimensions: ["d:city"],
      measures: ["m:qty"],
      sort: [{ field: "m:qty", dir: "desc" as const }],
    };
    // Totals: a 50, (empty) 30, b 20, c 10, d 5.
    const inside = await folded(f, { ...spec, folds: [{ field: "d:city", count: 2 }] });
    expect(inside.rows).toEqual([
      ["a", 50],
      [null, 30],
      [null, 35],
    ]);
    expect(inside.other).toEqual([[null], [null], [3]]);
    // Ascending, empty last: a, b, c kept; d and (empty) in Other.
    const outside = await folded(f, {
      ...spec,
      sort: [{ field: "d:city", dir: "asc" }],
      folds: [{ field: "d:city", count: 3 }],
    });
    expect(outside.rows).toEqual([
      ["a", 50],
      ["b", 20],
      ["c", 10],
      [null, 35],
    ]);
    expect(outside.other.map((o) => o[0])).toEqual([null, null, null, 2]);
  });

  test("two folds keep the first dimension's order", async () => {
    const f = await sampleModel();
    const spec = {
      dimensions: [month, category],
      measures: [qty],
      sort: [{ field: month, dir: "asc" as const }],
    };
    const r = await folded(f, {
      ...spec,
      folds: [
        { field: month, count: 12 },
        { field: category, count: 1 },
      ],
    });
    const months = r.rows.map((row) => row[0]);
    expect(months).toEqual([...months].sort((a, b) => num(a) - num(b)));
    const total = (await query(f, { measures: [qty] })).rows[0]?.[0];
    expect(r.rows.reduce((s, row) => s + num(row[2]), 0)).toBe(num(total));
    // Each month: one named category and one Other category at most.
    const byMonth = new Map<unknown, number>();
    for (const row of r.rows) byMonth.set(row[0], (byMonth.get(row[0]) ?? 0) + 1);
    expect([...byMonth.values()].every((n) => n <= 2)).toBe(true);
    expect(r.other.some((o) => o[1] !== null)).toBe(true);
  });

  test("a month with sales only in folded channels stays in its place", async () => {
    const f = await channelModel();
    const r = await folded(f, {
      dimensions: ["d:month", "d:channel"],
      measures: ["m:qty"],
      sort: [{ field: "d:month", dir: "asc" }],
      folds: [
        { field: "d:month", count: 12 },
        { field: "d:channel", count: 2 },
      ],
    });
    // Channels a and b are kept (first to appear); February sold only in c and d.
    expect(r.rows).toEqual([
      [1, "a", 10],
      [1, "b", 5],
      [2, null, 7],
      [3, "a", 4],
      [3, null, 1],
    ]);
    expect(r.other).toEqual([
      [null, null],
      [null, null],
      [null, 2],
      [null, null],
      [null, 2],
    ]);
    const one = await folded(f, {
      dimensions: ["d:month", "d:channel"],
      measures: ["m:qty"],
      sort: [{ field: "d:month", dir: "asc" }],
      folds: [
        { field: "d:month", count: 12 },
        { field: "d:channel", count: 1 },
      ],
    });
    expect(one.rows.map((row) => row[0])).toEqual([1, 1, 2, 3, 3]);
    expect(one.rows[2]).toEqual([2, null, 7]);
  });

  test("two folds: every combination aggregated from the underlying rows", async () => {
    const f = await sampleModel();
    const r = await folded(f, {
      dimensions: [product, region],
      measures: [qty],
      sort: [{ field: qty, dir: "desc" }],
      folds: [
        { field: product, count: 5 },
        { field: region, count: 2 },
      ],
    });
    const products = [
      ...new Set(r.rows.filter((_, i) => r.other[i]?.[0] === null).map((row) => row[0])),
    ];
    const regions = [
      ...new Set(r.rows.filter((_, i) => r.other[i]?.[1] === null).map((row) => row[1])),
    ];
    expect(products).toHaveLength(5);
    expect(regions.length).toBeLessThanOrEqual(2);
    const cell = (otherP: boolean, otherR: boolean) =>
      r.rows.find(
        (_, i) => (r.other[i]?.[0] !== null) === otherP && (r.other[i]?.[1] !== null) === otherR,
      );
    const both = cell(true, true) as Row;
    expect(both).toBeDefined();
    {
      const alone = await query(f, {
        measures: [qty],
        filters: [
          { field: product, op: "not_in", values: products as string[] },
          { field: region, op: "not_in", values: regions as string[] },
        ],
      });
      expect(both[2]).toEqual(alone.rows[0]?.[0]);
    }
  });

  test("fold per partition: each section has its own top N and Other", async () => {
    const f = await sampleModel();
    const spec = {
      dimensions: [product],
      measures: [qty],
      sort: [{ field: qty, dir: "desc" as const }],
      partition: region,
    };
    const r = await folded(f, { ...spec, folds: [{ field: product, count: 3 }] });
    const at = r.compiled.partition?.column as number;
    const sections = new Map<unknown, { rows: Row[]; other: (number | null)[] }>();
    r.rows.forEach((row, i) => {
      const s = sections.get(row[at]) ?? { rows: [], other: [] };
      sections.set(row[at], s);
      s.rows.push(row);
      s.other.push(r.other[i]?.[0] ?? null);
    });
    expect(sections.size).toBeGreaterThan(1);
    for (const [value, s] of sections) {
      const filter: Filter =
        value === null
          ? { field: region, op: "is_null" }
          : { field: region, op: "eq", values: [value as string] };
      const { partition: _, ...rest } = spec;
      const alone = await folded(f, {
        ...rest,
        filters: [filter],
        folds: [{ field: product, count: 3 }],
      });
      expect(s.rows.map((row) => row.filter((__, i) => i !== at))).toEqual(alone.rows);
      expect(s.other).toEqual(alone.other.map((o) => o[0] ?? null));
    }
  });

  test("measure filters apply before folding", async () => {
    const f = await sampleModel();
    const spec = {
      dimensions: [product],
      measures: [qty],
      filters: [{ field: qty, op: "gt" as const, values: [100] }],
      sort: [{ field: qty, dir: "desc" as const }],
    };
    const all = (await query(f, spec)).rows;
    expect(all.length).toBeGreaterThan(3);
    const r = await folded(f, { ...spec, folds: [{ field: product, count: 3 }] });
    expect(r.rows.slice(0, 3)).toEqual(all.slice(0, 3));
    expect(num(r.rows[3]?.[1])).toBe(all.slice(3).reduce((s, row) => s + num(row[1]), 0));
    expect(r.other[3]?.[0]).toBe(all.length - 3);
  });

  test("percent of total: named values and Other add up to 100%", async () => {
    const f = await sampleModel();
    const pct = {
      id: "rc:share",
      label: "Share",
      role: "measure" as const,
      formula: `percent_of_total([${qty}])`,
    };
    const r = await folded(f, {
      dimensions: [product],
      measures: [qty, pct.id],
      calculations: [pct],
      sort: [{ field: qty, dir: "desc" }],
      folds: [{ field: product, count: 4 }],
    });
    const sum = r.rows.reduce((s, row) => s + num(row[2]), 0);
    expect(sum).toBeCloseTo(1, 9);
    expect(r.rows).toHaveLength(5);
  });

  test("running total, previous and year ago: empty on Other, as unfolded on named rows", async () => {
    const f = await sampleModel();
    const rc = (id: string, formula: string) => ({
      id: `rc:${id}`,
      label: id,
      role: "measure" as const,
      formula,
    });
    const along = (dim: string, count: number) => {
      const calcs = [
        rc("run", `running_total([${qty}], [${dim}])`),
        rc("prev", `previous([${qty}], [${dim}])`),
        rc("ago", `year_ago([${qty}], [${dim}])`),
      ];
      const spec = {
        dimensions: [dim],
        measures: [qty, ...calcs.map((c) => c.id)],
        calculations: calcs,
        sort: [{ field: dim, dir: "asc" as const }],
      };
      return { spec, fold: { ...spec, folds: [{ field: dim, count }] } };
    };
    const months = along(month, 6);
    const allMonths = (await query(f, months.spec)).rows;
    expect(allMonths.length).toBe(12);
    const m = await folded(f, months.fold);
    expect(m.rows.slice(0, 6)).toEqual(allMonths.slice(0, 6));
    expect(m.rows[6]?.[0]).toBeNull();
    expect(num(m.rows[6]?.[1])).toBe(allMonths.slice(6).reduce((t, row) => t + num(row[1]), 0));
    expect(m.rows[6]?.slice(2)).toEqual([null, null, null]);
    expect(m.other[6]?.[0]).toBe(6);

    const years = along(year, 2);
    const allYears = (await query(f, years.spec)).rows;
    expect(allYears.length).toBeGreaterThan(2);
    const y = await folded(f, years.fold);
    expect(y.rows.slice(0, 2)).toEqual(allYears.slice(0, 2));
    expect(y.rows[1]?.[4]).toEqual(allYears[0]?.[1]);
    expect(y.rows[2]?.slice(2)).toEqual([null, null, null]);
  });

  test("rank and percent of total with Other", async () => {
    const f = await sampleModel();
    const rank = {
      id: "rc:rank",
      label: "Rank",
      role: "measure" as const,
      formula: `rank([${qty}])`,
    };
    const within = {
      id: "rc:within",
      label: "Within",
      role: "measure" as const,
      formula: `percent_of_total([${qty}], [${category}])`,
    };
    const r = await folded(f, {
      dimensions: [category, product],
      measures: [qty, rank.id, within.id],
      calculations: [rank, within],
      sort: [{ field: qty, dir: "desc" }],
      folds: [{ field: product, count: 3 }],
    });
    // Rank orders every row, Other included, by quantity.
    const byQty = [...r.rows].sort((a, b) => num(b[2]) - num(a[2]));
    expect(byQty.map((row) => row[3])).toEqual(byQty.map((_, i) => i + 1));
    // Within each category, the named products and Other add up to 100%.
    const totals = new Map<unknown, number>();
    for (const row of r.rows) totals.set(row[0], (totals.get(row[0]) ?? 0) + num(row[4]));
    for (const t of totals.values()) expect(t).toBeCloseTo(1, 9);
    expect(r.other.some((o) => o[0] !== null)).toBe(true);
  });

  test("a masked folded dimension has one value, so nothing is Other", async () => {
    const f = await sampleModel();
    const columns: ColumnAccess = {
      ...ALL_COLUMNS,
      masked: [{ alias: "retail", schema: "main", table: "dim_product", column: "product_name" }],
    };
    const r = await query(
      f,
      { dimensions: [product], measures: [qty], folds: [{ field: product, count: 3 }] },
      10_000,
      UNRESTRICTED,
      columns,
    );
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]?.at(-1)).toBeNull();
  });

  test("the row cap cuts the folded result", async () => {
    const f = await sampleModel();
    const r = await folded(
      f,
      {
        dimensions: [product],
        measures: [qty],
        partition: store,
        folds: [{ field: product, count: 5 }],
      },
      10,
    );
    expect(r.truncated).toBe(true);
    expect(r.rows).toHaveLength(10);
  });

  test("a query with only dimensions folds too", async () => {
    const f = await sampleModel();
    const r = await folded(f, {
      dimensions: [brand],
      sort: [{ field: brand, dir: "asc" }],
      folds: [{ field: brand, count: 2 }],
    });
    expect(r.rows).toHaveLength(3);
    expect(r.other[2]?.[0]).toBeGreaterThan(0);
  });
});

describe("fold validity", () => {
  test("refuses folds that aren't dimensions of the query", async () => {
    const f = await sampleModel();
    const codes = (input: QuerySpecInput) =>
      problems(f, input).map((p) => [p.code, p.itemId ?? null]);
    expect(
      codes({ dimensions: [product], measures: [qty], folds: [{ field: qty, count: 2 }] }),
    ).toEqual([["fold_field", qty]]);
    expect(
      codes({ dimensions: [product], measures: [qty], folds: [{ field: year, count: 2 }] }),
    ).toEqual([["fold_field", year]]);
    expect(
      codes({
        dimensions: [product, region],
        measures: [qty],
        partition: region,
        folds: [{ field: region, count: 2 }],
      }),
    ).toEqual([["fold_field", region]]);
    expect(
      codes({
        dimensions: [product],
        measures: [qty],
        partition: region,
        folds: [{ field: region, count: 2 }],
      }),
    ).toEqual([["fold_field", region]]);
    expect(
      codes({
        dimensions: [product],
        measures: [qty],
        folds: [
          { field: product, count: 2 },
          { field: product, count: 3 },
        ],
      }),
    ).toEqual([["duplicate_field", product]]);
    expect(
      codes({
        dimensions: [product],
        measures: [qty],
        limit: 5,
        folds: [{ field: product, count: 2 }],
      }),
    ).toEqual([["fold_limit", product]]);
    expect(
      codes({
        dimensions: [product],
        measures: [qty],
        detail: { measure: qty },
        folds: [{ field: product, count: 2 }],
      }).map(([c]) => c),
    ).toContain("not_in_detail");
  });

  test("folds are part of the normalised spec; unfolded specs are unchanged", () => {
    const base = QuerySpecSchema.parse({ dimensions: ["d"], measures: ["m"] });
    expect(normalise(base, 100)).not.toHaveProperty("folds");
    expect(normalise({ ...base, limit: 5 }, 100)).not.toHaveProperty("limitSet");
    const five = normalise({ ...base, folds: [{ field: "d", count: 5 }] }, 100);
    const ten = normalise({ ...base, folds: [{ field: "d", count: 10 }] }, 100);
    expect(JSON.stringify(five)).not.toBe(JSON.stringify(ten));
    expect(five.folds).toEqual([{ field: "d", count: 5 }]);
  });
});
