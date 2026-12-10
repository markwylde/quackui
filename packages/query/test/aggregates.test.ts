import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { openSources } from "@quackui/catalog";
import {
  type AggregateDefinition,
  ALL_COLUMNS,
  type ColumnAccess,
  type ModelDefinition,
  type QuerySpecInput,
  QuerySpecSchema,
  type RowFilter,
  UNRESTRICTED,
} from "@quackui/shared";
import {
  type AggregateCandidate,
  aggregateAliases,
  aggregateSignatureInput,
  buildAggregateSql,
  compile,
  validateAggregate,
} from "../src/index.ts";
import { type Fixture, sampleModel } from "./fixtures.ts";

const D = (t: string, c: string) => `d:retail.main.${t}.${c}`;
const M = (t: string, c: string, a: string) => `m:retail.main.${t}.${c}.${a}`;
const T = (table: string) => ({ alias: "retail", schema: "main", table });

const year = D("dim_date", "year");
const month = D("dim_date", "month");
const fullDate = D("dim_date", "full_date");
const country = D("dim_store", "country");
const store = D("dim_store", "store_name");
const category = D("dim_product", "category");
const brand = D("dim_product", "brand");
const qty = M("sales", "quantity", "sum");
const net = M("sales", "net_amount", "sum");
const price = M("sales", "unit_price", "avg");
const rows = M("sales", "*", "count");
const customers = M("sales", "customer_id", "count_distinct");
const returned = M("returns", "return_quantity", "sum");
const onHand = M("inventory_snapshots", "on_hand_qty", "sum");
const snapshots = M("inventory_snapshots", "*", "count");

const priceMin = M("sales", "unit_price", "min");
const priceMax = M("sales", "unit_price", "max");
const onHandMax = M("inventory_snapshots", "on_hand_qty", "max");

/** The sample model plus min and max measures (a semi-additive one included). */
function withMinMax(def: ModelDefinition): ModelDefinition {
  const copy = (from: string, id: string, aggregation: "min" | "max") => {
    const m = def.measures.find((x) => x.id === from) as ModelDefinition["measures"][number];
    return { ...m, id, label: `${m.label} ${aggregation}`, aggregation };
  };
  return {
    ...def,
    measures: [
      ...def.measures,
      copy(price, priceMin, "min"),
      copy(price, priceMax, "max"),
      copy(onHand, onHandMax, "max"),
    ],
  };
}

const salesAgg: AggregateDefinition = {
  table: T("sales"),
  grain: [year, month, country, category],
  measures: [qty, net, price, rows, customers],
};
const salesByYear: AggregateDefinition = {
  table: T("sales"),
  grain: [year],
  measures: [qty, net, price, rows],
};
const stockAgg: AggregateDefinition = {
  table: T("inventory_snapshots"),
  grain: [fullDate, store, country],
  measures: [onHand, snapshots, onHandMax],
};
const extremes: AggregateDefinition = {
  table: T("sales"),
  grain: [year, month, country, category],
  measures: [priceMin, priceMax],
};

const plain = (v: unknown): unknown => {
  if (typeof v === "bigint") return Number(v);
  if (v && typeof v === "object" && "toDouble" in v)
    return (v as { toDouble(): number }).toDouble();
  if (v && typeof v === "object") return String(v);
  return v;
};

let built: Promise<{
  f: Fixture;
  dir: string;
  candidates: Map<string, AggregateCandidate>;
  files: Map<string, string>;
}> | null = null;

/** Build the test aggregates into DuckDB files, as the API's build worker does. */
function aggregates() {
  built ??= (async () => {
    const sample = await sampleModel();
    const f = { ...sample, def: withMinMax(sample.def) };
    const dir = mkdtempSync(join(tmpdir(), "quackui-aggs-"));
    const candidates = new Map<string, AggregateCandidate>();
    const files = new Map<string, string>();
    for (const [id, agg] of Object.entries({
      sales: salesAgg,
      year: salesByYear,
      stock: stockAgg,
      extremes,
    })) {
      const file = join(dir, `${id}.duckdb`);
      const { sql, layout } = buildAggregateSql(f.def, agg, 1_000_000);
      const db = await DuckDBInstance.create(file);
      const con = await db.connect();
      await con.run("SET TimeZone = 'UTC'");
      for (const [alias, path] of Object.entries(f.files))
        await con.run(`ATTACH '${path}' AS ${alias} (READ_ONLY)`);
      await con.run(`CREATE TABLE agg AS ${sql}`);
      const described = await con.runAndReadAll("DESCRIBE agg");
      for (const r of described.getRows()) layout.types[String(r[0])] = String(r[1]);
      const count = await con.runAndReadAll("SELECT count(*) FROM agg");
      con.closeSync();
      db.closeSync();
      files.set(id, file);
      candidates.set(id, {
        id,
        rows: Number(count.getRows()[0]?.[0]),
        table: agg.table,
        grain: agg.grain,
        layout,
      });
    }
    return { f, dir, candidates, files };
  })();
  return built;
}

/** Compile and run a spec with the given candidates, returning rows, types and aggregates used. */
async function run(
  input: QuerySpecInput,
  use: string[],
  rowFilter: RowFilter = UNRESTRICTED,
  columns: ColumnAccess = ALL_COLUMNS,
) {
  const { f, candidates, files } = await aggregates();
  const out = compile(f.def, f.catalogs, QuerySpecSchema.parse(input), {
    maxRows: 100_000,
    rowFilter,
    columns,
    aggregates: use.map((id) => candidates.get(id) as AggregateCandidate),
  });
  if ("problems" in out) throw new Error(JSON.stringify(out.problems));
  if ("refusal" in out) throw new Error(out.refusal.code);
  const db = await DuckDBInstance.create(":memory:", { threads: "1" });
  const con = await db.connect();
  try {
    await con.run("SET TimeZone = 'UTC'");
    for (const [k, id] of out.compiled.aggregates.entries())
      await con.run(`ATTACH '${files.get(id)}' AS _agg${k} (READ_ONLY)`);
    await openSources(
      con,
      Object.entries(f.files).map(([alias, path]) => ({ alias, path, roots: [f.root] })),
    );
    const stmt = await con.prepare(out.compiled.sql);
    out.compiled.params.forEach((p, i) => {
      if (typeof p === "number")
        Number.isSafeInteger(p) ? stmt.bindBigInt(i + 1, BigInt(p)) : stmt.bindDouble(i + 1, p);
      else if (typeof p === "boolean") stmt.bindBoolean(i + 1, p);
      else stmt.bindVarchar(i + 1, String(p));
    });
    const reader = await stmt.runAndReadAll();
    return {
      rows: reader.getRows().map((r) => r.map(plain)),
      types: reader.columnTypes().map(String),
      used: out.compiled.aggregates,
      sql: out.compiled.sql,
    };
  } finally {
    con.closeSync();
    db.closeSync();
  }
}

/** Rows equal, floats to 1e-9 relative. */
function expectSameRows(a: unknown[][], b: unknown[][]) {
  expect(a.length).toBe(b.length);
  a.forEach((row, i) => {
    row.forEach((v, j) => {
      const w = b[i]?.[j];
      if (typeof v === "number" && typeof w === "number" && !Number.isInteger(v))
        expect(Math.abs(v - w)).toBeLessThanOrEqual(Math.abs(w) * 1e-9 + 1e-9);
      else expect(v).toEqual(w);
    });
  });
}

/** The same query with and without aggregates: identical rows and types; returns the used ids. */
async function equivalent(
  input: QuerySpecInput,
  use: string[],
  rowFilter: RowFilter = UNRESTRICTED,
  columns: ColumnAccess = ALL_COLUMNS,
) {
  const base = await run(input, [], rowFilter, columns);
  const fast = await run(input, use, rowFilter, columns);
  expect(base.used).toEqual([]);
  expectSameRows(fast.rows, base.rows);
  expect(fast.types).toEqual(base.types);
  return fast;
}

describe("aggregate validity", () => {
  test("a valid aggregate has no problems", async () => {
    const f = await sampleModel();
    expect(validateAggregate(f.def, new Map(), salesAgg)).toEqual([]);
  });

  test("refuses a table that isn't a fact", async () => {
    const f = await sampleModel();
    const p = validateAggregate(f.def, new Map(), { ...salesAgg, table: T("dim_store") });
    expect(p.map((x) => x.message).join()).toContain("isn't a fact table");
  });

  test("refuses calculations, unknown and unreachable grain items", async () => {
    const f = await sampleModel();
    const def: ModelDefinition = {
      ...f.def,
      calculations: [
        { id: "mc:upper", label: "Upper", role: "dimension", formula: "upper([Category])" },
      ],
    };
    const web = f.def.dimensions.find((d) => d.table.alias === "web")?.id as string;
    const p = validateAggregate(def, new Map(), {
      ...salesAgg,
      grain: ["mc:upper", "d:nope", web],
    });
    expect(p.map((x) => x.item)).toEqual(["mc:upper", "d:nope", web]);
    expect(p[0]?.message).toContain("calculation");
    expect(p[2]?.message).toContain("can't be reached");
  });

  test("refuses measures of another table and semi-additive measures without their date", async () => {
    const f = await sampleModel();
    expect(
      validateAggregate(f.def, new Map(), { ...salesAgg, measures: [returned] })[0]?.item,
    ).toBe(returned);
    const p = validateAggregate(f.def, new Map(), { ...stockAgg, grain: [store] });
    expect(p[0]?.item).toBe(onHand);
    expect(p[0]?.message).toContain("must be in the grain");
  });

  test("refuses any table read from a Postgres source, joined-through tables included", async () => {
    const f = await sampleModel();
    // Put the store dimension table on another alias, as if it were a Postgres source.
    const pg = { alias: "pg", schema: "main", table: "dim_store" };
    const moved = (r: { alias: string; schema: string; table: string }) =>
      r.table === "dim_store" ? pg : r;
    const def: ModelDefinition = {
      ...f.def,
      tables: f.def.tables.map((t) => ({ ...t, ref: moved(t.ref) })),
      dimensions: f.def.dimensions.map((d) => ({ ...d, table: moved(d.table) })),
      joins: f.def.joins.map((j) => ({ ...j, to: { ...j.to, table: moved(j.to.table) } })),
    };
    const kinds = new Map([
      ["pg", "postgres"],
      ["retail", "duckdb"],
    ]);
    const p = validateAggregate(def, kinds, salesAgg);
    expect(p.map((x) => x.item)).toEqual(["pg.main.dim_store"]);
    expect(aggregateAliases(def, salesAgg)).toEqual(["pg", "retail"]);
    expect(validateAggregate(def, kinds, salesByYear)).toEqual([]);
  });
});

describe("aggregate signature", () => {
  test("label edits and unrelated items keep it; reads it depends on change it", async () => {
    const f = await sampleModel();
    const sig = aggregateSignatureInput(f.def, salesAgg);
    const relabel: ModelDefinition = {
      ...f.def,
      dimensions: f.def.dimensions.map((d) => (d.id === year ? { ...d, label: "Yr" } : d)),
      measures: [
        ...f.def.measures.map((m) => (m.id === qty ? { ...m, label: "Units" } : m)),
        { ...(f.def.measures[0] as ModelDefinition["measures"][number]), id: "m:extra" },
      ],
    };
    expect(aggregateSignatureInput(relabel, salesAgg)).toBe(sig);
    const reagg: ModelDefinition = {
      ...f.def,
      measures: f.def.measures.map((m) => (m.id === qty ? { ...m, aggregation: "max" } : m)),
    };
    expect(aggregateSignatureInput(reagg, salesAgg)).not.toBe(sig);
    const recol: ModelDefinition = {
      ...f.def,
      dimensions: f.def.dimensions.map((d) => (d.id === year ? { ...d, column: "quarter" } : d)),
    };
    expect(aggregateSignatureInput(recol, salesAgg)).not.toBe(sig);
    const rejoin: ModelDefinition = {
      ...f.def,
      joins: f.def.joins.filter(
        (j) => !(j.from.table.table === "sales" && j.to.table.table === "dim_store"),
      ),
    };
    expect(aggregateSignatureInput(rejoin, salesAgg)).not.toBe(sig);
    const additivity: ModelDefinition = {
      ...f.def,
      measures: f.def.measures.map((m) =>
        m.id === net ? { ...m, additivity: { kind: "non_additive" } } : m,
      ),
    };
    expect(aggregateSignatureInput(additivity, salesAgg)).not.toBe(sig);
  });
});

describe("build SQL", () => {
  test("keeps grain columns once and the parts each aggregation needs", async () => {
    const f = await sampleModel();
    const dup: ModelDefinition = {
      ...f.def,
      dimensions: [
        ...f.def.dimensions,
        {
          ...(f.def.dimensions.find((d) => d.id === year) as ModelDefinition["dimensions"][number]),
          id: "d:year-text",
          kind: "text",
        },
      ],
    };
    const { sql, layout } = buildAggregateSql(
      dup,
      { ...salesAgg, grain: [year, "d:year-text"] },
      10,
    );
    expect(layout.grain.map((g) => g.name)).toEqual(["g0"]);
    expect(layout.measures[price]?.parts).toEqual({ s: "s2", n: "n2" });
    expect(layout.measures[rows]?.parts).toEqual({ n: "n3" });
    expect(layout.measures[customers]?.parts).toEqual({ d: "d4" });
    expect(sql).toContain("count(*) AS n3");
    expect(sql).toContain('count(DISTINCT t0."customer_id") AS d4');
    expect(sql).toContain("LIMIT 11");
  });
});

describe("eligibility", () => {
  const used = async (
    input: QuerySpecInput,
    use: string[],
    rowFilter: RowFilter = UNRESTRICTED,
    columns: ColumnAccess = ALL_COLUMNS,
  ) => {
    const { f, candidates } = await aggregates();
    const out = compile(f.def, f.catalogs, QuerySpecSchema.parse(input), {
      maxRows: 1000,
      rowFilter,
      columns,
      aggregates: use.map((id) => candidates.get(id) as AggregateCandidate),
    });
    if (!("compiled" in out)) throw new Error(JSON.stringify(out));
    return out.compiled.aggregates;
  };

  test("dimensions and filters outside the grain read base rows", async () => {
    expect(await used({ dimensions: [year], measures: [qty] }, ["sales"])).toEqual(["sales"]);
    expect(await used({ dimensions: [brand], measures: [qty] }, ["sales"])).toEqual([]);
    expect(
      await used(
        {
          dimensions: [year],
          measures: [qty],
          filters: [{ field: brand, op: "eq", values: ["x"] }],
        },
        ["sales"],
      ),
    ).toEqual([]);
  });

  test("the smallest fitting aggregate wins", async () => {
    expect(await used({ dimensions: [year], measures: [qty] }, ["sales", "year"])).toEqual([
      "year",
    ]);
    expect(await used({ dimensions: [month], measures: [qty] }, ["sales", "year"])).toEqual([
      "sales",
    ]);
  });

  test("overrides derivable from kept parts", async () => {
    expect(
      await used({ dimensions: [year], measures: [`${price}~sum`, `${price}~count`] }, ["sales"]),
    ).toEqual(["sales"]);
    expect(await used({ dimensions: [year], measures: [`${price}~max`] }, ["sales"])).toEqual([]);
    expect(await used({ dimensions: [year], measures: [`${qty}~avg`] }, ["sales"])).toEqual([]);
  });

  test("distinct counts need the exact, unmasked grain", async () => {
    const all = [year, month, country, category];
    expect(await used({ dimensions: all, measures: [customers] }, ["sales"])).toEqual(["sales"]);
    expect(await used({ dimensions: [year], measures: [customers] }, ["sales"])).toEqual([]);
    const masked: ColumnAccess = { hidden: [], masked: [{ ...T("dim_store"), column: "country" }] };
    expect(
      await used({ dimensions: all, measures: [customers] }, ["sales"], UNRESTRICTED, masked),
    ).toEqual([]);
  });

  test("dimension calculations reading only grain dimensions fit; row values don't", async () => {
    const calcs = [
      { id: "rc:cat", label: "Cat", role: "dimension" as const, formula: `upper([${category}])` },
      {
        id: "rc:bulk",
        label: "Bulk",
        role: "dimension" as const,
        formula: `if(row([${qty}]) > 3, "Bulk", "Single")`,
      },
    ];
    expect(
      await used({ dimensions: ["rc:cat"], measures: [qty], calculations: calcs }, ["sales"]),
    ).toEqual(["sales"]);
    expect(
      await used({ dimensions: ["rc:bulk"], measures: [qty], calculations: calcs }, ["sales"]),
    ).toEqual([]);
  });

  test("rule dimensions must be in the grain; no rows means no aggregate", async () => {
    const rule = (dim: string, table: string, column: string): RowFilter => ({
      kind: "anyOf",
      rules: [[{ dimension: dim, table: T(table), column, kind: "text", values: ["x"] }]],
      openTables: [],
    });
    expect(
      await used(
        { dimensions: [year], measures: [qty] },
        ["sales"],
        rule(country, "dim_store", "country"),
      ),
    ).toEqual(["sales"]);
    expect(
      await used(
        { dimensions: [year], measures: [qty] },
        ["sales"],
        rule(brand, "dim_product", "brand"),
      ),
    ).toEqual([]);
    expect(
      await used({ dimensions: [year], measures: [qty] }, ["sales"], { kind: "none" }),
    ).toEqual([]);
  });

  test("semi-additive measures need their date in the grain; detail and dimension-only queries never use aggregates", async () => {
    expect(await used({ dimensions: [store], measures: [onHand] }, ["stock"])).toEqual(["stock"]);
    expect(
      await used({ dimensions: [year], measures: [qty], detail: { measure: qty } }, ["sales"]),
    ).toEqual([]);
    expect(await used({ dimensions: [year] }, ["sales"])).toEqual([]);
  });
});

describe("equivalence with base rows", () => {
  test("coarser groupings, averages, counts and filters", async () => {
    const r = await equivalent(
      {
        dimensions: [year, category],
        measures: [qty, net, price, rows],
        filters: [{ field: month, op: "between", values: [3, 9] }],
        sort: [{ field: year, dir: "asc" }],
      },
      ["sales"],
    );
    expect(r.used).toEqual(["sales"]);
    expect(r.rows.length).toBeGreaterThan(3);
  });

  test("negative filters keep unknowns, as over base rows", async () => {
    const r = await equivalent(
      {
        dimensions: [country],
        measures: [qty, rows],
        filters: [{ field: category, op: "not_in", values: ["Electronics"] }],
      },
      ["sales"],
    );
    expect(r.used).toEqual(["sales"]);
  });

  test("an ungrouped count over no rows is 0", async () => {
    const r = await equivalent(
      { measures: [rows, qty], filters: [{ field: year, op: "eq", values: [1900] }] },
      ["sales"],
    );
    expect(r.used).toEqual(["sales"]);
    expect(r.rows).toEqual([[0, null]]);
  });

  test("overrides on an average measure", async () => {
    const r = await equivalent(
      { dimensions: [year], measures: [`${price}~sum`, `${price}~count`, price] },
      ["sales"],
    );
    expect(r.used).toEqual(["sales"]);
  });

  test("distinct counts at the exact grain", async () => {
    const r = await equivalent(
      { dimensions: [year, month, country, category], measures: [customers, qty] },
      ["sales"],
    );
    expect(r.used).toEqual(["sales"]);
    // Coarser: the distinct count reads base rows, still equal.
    const c = await equivalent({ dimensions: [year], measures: [customers, qty] }, ["sales"]);
    expect(c.used).toEqual([]);
  });

  test("semi-additive measures with and without their date, filtered and per store", async () => {
    const without = await equivalent({ dimensions: [store], measures: [onHand, snapshots] }, [
      "stock",
    ]);
    expect(without.used).toEqual(["stock"]);
    await equivalent({ dimensions: [fullDate], measures: [onHand] }, ["stock"]);
    await equivalent(
      {
        dimensions: [country],
        measures: [onHand],
        filters: [{ field: fullDate, op: "lte", values: ["2024-06-30"] }],
      },
      ["stock"],
    );
    await equivalent({ measures: [onHand] }, ["stock"]);
  });

  test("row rules, masked columns and users with no rows", async () => {
    const base = await run({ dimensions: [country], measures: [qty] }, []);
    const first = base.rows[0]?.[0] as string;
    const rule: RowFilter = {
      kind: "anyOf",
      rules: [
        [
          {
            dimension: country,
            table: T("dim_store"),
            column: "country",
            kind: "text",
            values: [first],
          },
        ],
      ],
      openTables: [],
    };
    const r = await equivalent({ dimensions: [year], measures: [qty, net] }, ["sales"], rule);
    expect(r.used).toEqual(["sales"]);
    const masked: ColumnAccess = { hidden: [], masked: [{ ...T("sales"), column: "net_amount" }] };
    const m = await equivalent(
      { dimensions: [year], measures: [qty, net] },
      ["sales"],
      UNRESTRICTED,
      masked,
    );
    expect(m.used).toEqual(["sales"]);
    const none = await equivalent({ dimensions: [year], measures: [qty] }, ["sales"], {
      kind: "none",
    });
    expect(none.rows).toEqual([]);
    const stock = await equivalent({ measures: [onHand] }, ["stock"], rule);
    expect(stock.used).toEqual(["stock"]);
  });

  test("folds with Other, partitions with a limit, and two facts", async () => {
    const fold = await equivalent(
      {
        dimensions: [category],
        measures: [qty, price],
        sort: [{ field: qty, dir: "desc" }],
        folds: [{ field: category, count: 2 }],
      },
      ["sales"],
    );
    expect(fold.used).toEqual(["sales"]);
    await equivalent(
      {
        dimensions: [year, category],
        measures: [customers],
        sort: [{ field: customers, dir: "desc" }],
        folds: [{ field: category, count: 2 }],
      },
      ["sales"],
    );
    const part = await equivalent(
      {
        dimensions: [category],
        measures: [qty],
        partition: year,
        limit: 2,
        sort: [{ field: qty, dir: "desc" }],
      },
      ["sales"],
    );
    expect(part.used).toEqual(["sales"]);
    const two = await equivalent({ dimensions: [year], measures: [qty, returned] }, ["sales"]);
    expect(two.used).toEqual(["sales"]);
  });

  test("measure and analytic calculations over aggregates", async () => {
    const calcs = [
      { id: "rc:ratio", label: "Ratio", role: "measure" as const, formula: `[${net}] / [${qty}]` },
      {
        id: "rc:share",
        label: "Share",
        role: "measure" as const,
        formula: `percent_of_total([${net}])`,
      },
    ];
    const r = await equivalent(
      { dimensions: [year], measures: ["rc:ratio", "rc:share"], calculations: calcs },
      ["sales"],
    );
    expect(r.used).toEqual(["sales"]);
  });

  test("min and max, including a semi-additive max", async () => {
    const r = await equivalent(
      { dimensions: [year], measures: [priceMin, priceMax], sort: [{ field: year, dir: "asc" }] },
      ["extremes"],
    );
    expect(r.used).toEqual(["extremes"]);
    const s = await equivalent({ dimensions: [store], measures: [onHandMax] }, ["stock"]);
    expect(s.used).toEqual(["stock"]);
  });

  test("a fold's Other reads base rows for distinct counts, even at the exact grain", async () => {
    const r = await equivalent(
      {
        dimensions: [year, month, country, category],
        measures: [customers, qty],
        sort: [{ field: qty, dir: "desc" }],
        folds: [{ field: category, count: 2 }],
      },
      ["sales"],
    );
    expect(r.used).toEqual(["sales"]);
    expect(r.sql).toContain("count(DISTINCT");
  });
});
