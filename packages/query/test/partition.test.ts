import { describe, expect, test } from "bun:test";
import {
  ALL_COLUMNS,
  type Filter,
  type FilterValue,
  type QuerySpecInput,
  QuerySpecSchema,
  type RowCondition,
  type RowFilter,
  UNRESTRICTED,
} from "@quackui/shared";
import { compile } from "../src/index.ts";
import { edgeDef, edgeModel } from "./edge.ts";
import { type Fixture, query, runSql, sampleModel } from "./fixtures.ts";

const D = (t: string, c: string) => `d:retail.main.${t}.${c}`;
const M = (t: string, c: string, a: string) => `m:retail.main.${t}.${c}.${a}`;
const category = D("dim_product", "category");
const product = D("dim_product", "product_name");
const region = D("dim_store", "region");
const store = D("dim_store", "store_name");
const fullDate = D("dim_date", "full_date");
const salesQty = M("sales", "quantity", "sum");
const returnQty = M("returns", "return_quantity", "sum");
const onHand = M("inventory_snapshots", "on_hand_qty", "sum");

/** The partitions of a result: value, rows without the added partition column, and whether cut. */
async function partitions(
  f: Fixture,
  spec: QuerySpecInput & { partition: string },
  opts: { maxRows?: number; rowFilter?: RowFilter } = {},
) {
  const r = await query(f, spec, opts.maxRows, opts.rowFilter);
  const { partition } = r.compiled;
  if (!partition) throw new Error("not partitioned");
  const added = !(spec.dimensions ?? []).includes(spec.partition);
  const out = new Map<string, { value: FilterValue | null; rows: unknown[][]; cut: boolean }>();
  for (const raw of r.rows) {
    const value = raw[partition.column] as FilterValue | null;
    const key = JSON.stringify(value);
    const p = out.get(key) ?? { value, rows: [], cut: false };
    out.set(key, p);
    const row = partition.cutColumn ? raw.slice(0, -1) : raw;
    if (partition.cutColumn && raw.at(-1) === true) p.cut = true;
    p.rows.push(added ? row.filter((_, i) => i !== partition.column) : row);
  }
  return { list: [...out.values()], truncated: r.truncated };
}

/** Checks every partition against the same query filtered to its value. */
async function matchesFiltered(
  f: Fixture,
  spec: QuerySpecInput & { partition: string },
  rowFilter: RowFilter = UNRESTRICTED,
) {
  const { partition, ...rest } = spec;
  const { list } = await partitions(f, spec, { rowFilter });
  for (const p of list) {
    const filter: Filter =
      p.value === null
        ? { field: partition, op: "is_null" }
        : { field: partition, op: "eq", values: [p.value] };
    const alone = await query(
      f,
      { ...rest, filters: [...(rest.filters ?? []), filter] },
      undefined,
      rowFilter,
    );
    expect({ value: p.value, rows: p.rows }).toEqual({ value: p.value, rows: alone.rows });
    expect(p.cut).toBe(alone.truncated);
  }
  return list;
}

const problems = async (f: Fixture, input: QuerySpecInput) => {
  const out = compile(f.def, f.catalogs, QuerySpecSchema.parse(input), {
    maxRows: 100,
    rowFilter: UNRESTRICTED,
    columns: ALL_COLUMNS,
  });
  return "problems" in out ? out.problems : [];
};

describe("each partition equals the filtered query", () => {
  test("a table, sorted and with a top N per value", async () => {
    const f = await sampleModel();
    await matchesFiltered(f, { dimensions: [product], measures: [salesQty], partition: region });
    const top = await matchesFiltered(f, {
      dimensions: [product],
      measures: [salesQty],
      sort: [{ field: salesQty, dir: "desc" }],
      limit: 3,
      partition: region,
    });
    expect(top.length).toBeGreaterThan(1);
    expect(top.every((p) => p.rows.length === 3 && p.cut)).toBe(true);
  });

  test("totals, several facts, filters and measure filters", async () => {
    const f = await sampleModel();
    await matchesFiltered(f, { measures: [salesQty, returnQty], partition: category });
    await matchesFiltered(f, {
      dimensions: [store],
      measures: [salesQty, returnQty],
      filters: [
        { field: D("dim_date", "year"), op: "eq", values: [2024] },
        { field: salesQty, op: "gt", values: [10] },
      ],
      limit: 2,
      partition: category,
    });
  });

  test("a partition the query already shows isn't added twice", async () => {
    const f = await sampleModel();
    const list = await matchesFiltered(f, {
      dimensions: [store, region],
      measures: [salesQty],
      sort: [{ field: region, dir: "desc" }],
      partition: region,
    });
    expect(list.map((p) => p.value)).toEqual([...list.map((p) => p.value)].sort());
    expect(list[0]?.rows[0]).toHaveLength(3);
  });

  test("semi-additive values: latest date per partition, and partitioned by the date itself", async () => {
    const f = await sampleModel();
    await matchesFiltered(f, { measures: [onHand], partition: store });
    await matchesFiltered(f, { dimensions: [category], measures: [onHand], partition: store });
    const spec = { measures: [onHand], partition: fullDate };
    expect((await query(f, spec)).sql).not.toContain("max(o) OVER");
    const { list } = await partitions(f, spec);
    const ref = await runSql(
      f,
      `SELECT d.full_date, sum(on_hand_qty) FROM retail.main.inventory_snapshots i
       LEFT JOIN retail.main.dim_date d USING (date_key) GROUP BY 1 ORDER BY 1`,
    );
    expect(list.map((p) => [p.value, p.rows[0]?.[0]] as unknown[])).toEqual(ref);
  });

  test("a calculated partition, and dimension-only and distinct-count queries", async () => {
    const f = await sampleModel();
    const calculations = [
      {
        id: "rc:big",
        label: "Big region",
        role: "dimension" as const,
        formula: `if([${region}] = "North", "North", "Other")`,
      },
    ];
    const list = await matchesFiltered(f, {
      dimensions: [store],
      measures: [salesQty],
      calculations,
      partition: "rc:big",
    });
    expect(list.length).toBeGreaterThan(0);
    await matchesFiltered(f, { dimensions: [store], partition: region });
    await matchesFiltered(f, { measures: [`${product}~count_distinct`], partition: region });
  });

  test("empty values are their own partition, last; counts of a fact without rows are 0", async () => {
    const f = await edgeModel();
    const list = await matchesFiltered(f, {
      measures: ["m:qty", "m:amt", "d:pname~count_distinct"],
      partition: "d:pname",
    });
    expect(list.at(-1)?.value).toBeNull();
    await matchesFiltered(f, {
      dimensions: ["d:cname"],
      measures: ["m:qty"],
      limit: 1,
      partition: "d:pname",
    });
    await matchesFiltered(f, { measures: ["m:lvl", "m:lvl2"], partition: "d:pname" });
  });
});

describe("limits", () => {
  test("only the partitions the limit cut are marked", async () => {
    const f = await edgeModel();
    // G1 has products A and B; G2 has C and D.
    const { list, truncated } = await partitions(f, {
      dimensions: ["d:pname", "d:code"],
      limit: 1,
      partition: "d:gname",
      filters: [{ field: "d:pname", op: "ne", values: ["D"] }],
    });
    expect(list).toEqual([
      { value: "G1", rows: [["A", "101"]], cut: true },
      { value: "G2", rows: [["C", "203"]], cut: false },
    ]);
    expect(truncated).toBe(false);
  });

  test("rows left out by a partition's limit don't count towards the row cap", async () => {
    const f = await edgeModel();
    const spec = { dimensions: ["d:pname"], limit: 1, partition: "d:gname" };
    expect((await partitions(f, spec, { maxRows: 2 })).truncated).toBe(false);
    expect((await partitions(f, spec, { maxRows: 1 })).truncated).toBe(true);
    const { compiled } = await query(f, { dimensions: ["d:pname"], partition: "d:gname" }, 3);
    expect(compiled.limit).toBe(3);
  });

  test("the row cap inside one partition is a server cut, not the block's limit", async () => {
    const retail = await sampleModel();
    const spec = {
      dimensions: [product],
      measures: [salesQty],
      partition: category,
      limit: 10_000,
    };
    const { list } = await partitions(retail, spec);
    expect(Math.max(...list.map((p) => p.rows.length))).toBeGreaterThan(2);
    const capped = await partitions(
      retail,
      { ...spec, filters: [{ field: category, op: "eq", values: [String(list[0]?.value)] }] },
      { maxRows: 2 },
    );
    expect(capped.truncated).toBe(true);
    expect(capped.list.every((p) => !p.cut)).toBe(true);
  });

  test("the partition and its limit are part of the canonical spec", async () => {
    const f = await edgeModel();
    const canonical = async (input: QuerySpecInput) => {
      const out = compile(f.def, f.catalogs, QuerySpecSchema.parse(input), {
        maxRows: 100,
        rowFilter: UNRESTRICTED,
        columns: ALL_COLUMNS,
      });
      return "spec" in out ? JSON.stringify(out.spec) : "";
    };
    const base = { dimensions: ["d:gname", "d:pname"] };
    const specs = await Promise.all([
      canonical(base),
      canonical({ ...base, partition: "d:gname" }),
      canonical({ ...base, partition: "d:gname", limit: 3 }),
      canonical({ dimensions: ["d:pname"], partition: "d:gname" }),
    ]);
    expect(new Set(specs).size).toBe(4);
  });
});

describe("refusals", () => {
  test("an unreachable, unknown or measure partition names the field", async () => {
    const f = await edgeModel();
    const [unreachable] = await problems(f, { measures: ["m:qty"], partition: "d:evkind" });
    expect(unreachable).toMatchObject({ code: "incompatible", itemId: "d:evkind" });
    expect(unreachable?.message).toContain("d:evkind");
    expect(await problems(f, { measures: ["m:qty"], partition: "d:nope" })).toMatchObject([
      { code: "unknown_field", itemId: "d:nope" },
    ]);
    expect(await problems(f, { measures: ["m:qty"], partition: "m:qty" })).toMatchObject([
      { code: "unknown_field" },
      { code: "duplicate_field" },
    ]);
    expect(await problems(f, { partition: "d:pname" })).toMatchObject([{ code: "empty_query" }]);
  });
});

describe("row-level security", () => {
  const key = (table: string) => `e.main.${table}`;
  const cond = (dimension: string, values: FilterValue[]): RowCondition => {
    const d = edgeDef.dimensions.find((x) => x.id === dimension);
    if (!d) throw new Error(dimension);
    return { dimension, table: d.table, column: d.column, kind: d.kind, values };
  };
  const anyOf = (rules: RowCondition[][], openTables: string[] = []): RowFilter => ({
    kind: "anyOf",
    rules,
    openTables,
  });
  const refusal = async (input: QuerySpecInput, rowFilter: RowFilter) => {
    const f = await edgeModel();
    const out = compile(f.def, f.catalogs, QuerySpecSchema.parse(input), {
      maxRows: 100,
      rowFilter,
      columns: ALL_COLUMNS,
    });
    return "refusal" in out ? out.refusal.code : "problems" in out ? "problems" : "ok";
  };

  test("a limited caller sees only permitted partitions and rows", async () => {
    const f = await edgeModel();
    const rule = anyOf([[cond("d:gname", ["G1"])]]);
    const list = await matchesFiltered(
      f,
      { measures: ["m:qty", "m:amt"], partition: "d:pname" },
      rule,
    );
    expect(list.map((p) => p.value)).toEqual(["A", "B"]);
  });

  test("a caller with no rows gets no partitions", async () => {
    const f = await edgeModel();
    for (const spec of [
      { measures: ["m:qty"], partition: "d:pname" },
      { measures: ["m:qty", "m:evcount"], partition: "d:pname" },
      { dimensions: ["d:cname"], measures: ["m:qty"], limit: 1, partition: "d:pname" },
      { dimensions: ["d:gname"], partition: "d:pname" },
    ]) {
      const none = compile(f.def, f.catalogs, QuerySpecSchema.parse(spec), {
        maxRows: 100,
        rowFilter: { kind: "none" },
        columns: ALL_COLUMNS,
      });
      if ("problems" in none) continue;
      expect((await partitions(f, spec, { rowFilter: { kind: "none" } })).list).toEqual([]);
    }
  });

  test("a fact that can't reach the rule is refused whatever the partition", async () => {
    const rule = anyOf([[cond("d:cname", ["C11"])]]);
    expect(await refusal({ measures: ["m:amt"], partition: "d:pname" }, rule)).toBe(
      "row_security_unreachable",
    );
  });

  test("an open table partitioned on one that isn't open is never answered unfiltered", async () => {
    const rule = [[cond("d:evkind", ["a"])]];
    const open = anyOf(rule, [key("p")]);
    expect(await refusal({ dimensions: ["d:pname"] }, open)).toBe("ok");
    expect(await refusal({ dimensions: ["d:pname"], partition: "d:gname" }, open)).toBe(
      "row_security_unreachable",
    );
    // With both open, the pair is reference data.
    expect(
      await refusal(
        { dimensions: ["d:pname"], partition: "d:gname" },
        anyOf(rule, [key("p"), key("g")]),
      ),
    ).toBe("ok");
  });
});
