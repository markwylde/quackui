import { describe, expect, test } from "bun:test";
import {
  ALL_COLUMNS,
  type Calculation,
  type QuerySpecInput,
  QuerySpecSchema,
  type RowCondition,
  type RowFilter,
  UNRESTRICTED,
} from "@quackui/shared";
import { compile, normalise } from "../src/index.ts";
import { edgeDef, edgeModel } from "./edge.ts";
import { type Fixture, query, runSql, sampleModel } from "./fixtures.ts";

const D = (t: string, c: string) => `d:retail.main.${t}.${c}`;
const M = (t: string, c: string, a: string) => `m:retail.main.${t}.${c}.${a}`;
const category = D("dim_product", "category");
const listPrice = D("dim_product", "list_price");
const salesQty = M("sales", "quantity", "sum");
const net = M("sales", "net_amount", "sum");
const returnQty = M("returns", "return_quantity", "sum");

const rc = (id: string, role: Calculation["role"], formula: string, label = id): Calculation => ({
  id: `rc:${id}`,
  label,
  role,
  formula,
});
const sortRows = (rows: unknown[][]) =>
  [...rows].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
const close = (a: unknown[][], b: unknown[][]) => {
  expect(a.length).toBe(b.length);
  a.forEach((row, i) => {
    row.forEach((v, j) => {
      const w = (b[i] as unknown[])[j];
      if (typeof v === "number" && typeof w === "number") expect(v).toBeCloseTo(w, 6);
      else expect(v).toEqual(w);
    });
  });
};
const problems = (f: Fixture, input: QuerySpecInput, rowFilter: RowFilter = UNRESTRICTED) => {
  const out = compile(f.def, f.catalogs, QuerySpecSchema.parse(input), {
    maxRows: 100,
    rowFilter,
    columns: ALL_COLUMNS,
  });
  return "problems" in out ? out.problems : "refusal" in out ? out.refusal.code : [];
};

describe("dimension calculations", () => {
  test("price band groups, filters and sorts like a column", async () => {
    const f = await sampleModel();
    expect(f.def.dimensions.some((d) => d.id === listPrice)).toBe(true);
    const band = rc("band", "dimension", `if([${listPrice}] >= 100, "Premium", "Standard")`);
    const r = await query(f, {
      dimensions: [band.id],
      measures: [salesQty],
      calculations: [band],
      sort: [{ field: band.id, dir: "desc" }],
    });
    const ref = await runSql(
      f,
      `SELECT CASE WHEN p.list_price >= 100 THEN 'Premium' ELSE 'Standard' END b, sum(quantity)
       FROM retail.main.sales s LEFT JOIN retail.main.dim_product p USING (product_id)
       GROUP BY 1 ORDER BY 1 DESC`,
    );
    expect(r.rows).toEqual(ref);
    expect(r.compiled.columns[0]).toMatchObject({ id: "rc:band", label: "band", kind: "text" });

    const premium = await query(f, {
      dimensions: [category],
      measures: [salesQty],
      calculations: [band],
      filters: [{ field: band.id, op: "in", values: ["Premium"] }],
    });
    const refPremium = await runSql(
      f,
      `SELECT p.category, sum(quantity) FROM retail.main.sales s
       LEFT JOIN retail.main.dim_product p USING (product_id)
       WHERE p.list_price >= 100 GROUP BY 1 ORDER BY 1`,
    );
    expect(premium.rows).toEqual(refPremium);
  });

  test("line value and its sum read each row", async () => {
    const f = await sampleModel();
    const line = rc("line", "dimension", `row([${salesQty}]) * [${listPrice}]`, "Line value");
    const total = rc("total", "measure", "sum([rc:line])", "Line total");
    const r = await query(f, {
      dimensions: [category],
      measures: [total.id, "rc:line~max"],
      calculations: [line, total],
    });
    const ref = await runSql(
      f,
      `SELECT p.category, sum(quantity * p.list_price), max(quantity * p.list_price)
       FROM retail.main.sales s LEFT JOIN retail.main.dim_product p USING (product_id)
       GROUP BY 1 ORDER BY 1`,
    );
    close(r.rows, ref);
  });

  test("literals are parameters and come back as text", async () => {
    const f = await sampleModel();
    const evil = "'; DROP TABLE sales; --";
    const c = rc("evil", "dimension", `concat([${category}], "${evil}")`);
    const r = await query(f, { dimensions: [c.id], calculations: [c] });
    expect(r.sql).not.toContain("DROP TABLE");
    expect(r.compiled.params).toContain(evil);
    expect(String(r.rows[0]?.[0]).endsWith(evil)).toBe(true);
    const eq = rc("eq", "dimension", `[${category}] = "${evil}"`);
    const r2 = await query(f, { dimensions: [eq.id], calculations: [eq] });
    expect(r2.rows).toEqual([[false]]);
  });

  test("function semantics on DuckDB", async () => {
    const f = await edgeModel();
    const calcs = [
      rc("sub", "dimension", 'concat([d:pname], substring("Duck", 2, 2), substring("Duck", 9))'),
      rc("round", "dimension", 'if([d:pname] = "A", round(-2.5), round(2.567, 2))'),
      rc(
        "days",
        "dimension",
        'if(is_null([d:pname]), 0, days_between(date("2026-03-01"), date("2026-02-27")))',
      ),
      rc("empty", "dimension", "concat(nullif([d:pname], [d:pname]), null)"),
      rc("cond", "dimension", 'if(nullif([d:pname], "A") = "A", "then", "else")'),
      rc("text", "dimension", 'length(upper([d:pname])) + quarter(date("2026-05-02"))'),
      rc("contains", "dimension", 'contains(lower([d:pname]), "a") and not false'),
      rc("div", "dimension", '[d:pname] = "A" or 1 / 0 > 0'),
    ];
    const r = await query(edgeFixture(f), {
      dimensions: calcs.map((c) => c.id),
      calculations: calcs,
      filters: [{ field: "d:pname", op: "eq", values: ["A"] }],
    });
    expect(r.rows).toEqual([["Auc", -3, -2, "", "else", 3, true, true]]);
    const b = await query(edgeFixture(f), {
      dimensions: ["rc:round", "rc:div"],
      calculations: calcs,
      filters: [{ field: "d:pname", op: "eq", values: ["B"] }],
    });
    // 1 / 0 is empty, so the comparison is empty and `or` with false is empty too.
    expect(b.rows).toEqual([[2.57, null]]);
  });
});

describe("date and text functions", () => {
  /** Evaluates each formula as a dimension on product A, whose price is 10. */
  const evalA = async (formulas: string[]) => {
    const f = await edgeModel();
    const calcs = formulas.map((formula, i) =>
      rc(`f${i}`, "dimension", `if([d:pname] = "A", ${formula})`),
    );
    const r = await query(f, {
      dimensions: calcs.map((c) => c.id),
      calculations: calcs,
      filters: [{ field: "d:pname", op: "eq", values: ["A"] }],
    });
    return r;
  };
  const iso = (v: unknown) =>
    v instanceof Date ? v.toISOString().slice(0, 10) : v === null ? null : String(v);

  test("date_trunc gives period starts", async () => {
    const r = await evalA([
      'date_trunc("week", date("2026-03-01"))',
      'date_trunc("month", date("2026-03-18"))',
      'date_trunc("quarter", date("2026-05-02"))',
      'date_trunc("year", date("2026-05-02"))',
      'date_trunc("week", date("2027-01-01"))',
      'date_trunc("month", nullif(date("2026-01-01"), date("2026-01-01")))',
    ]);
    expect(r.rows[0]?.map(iso)).toEqual([
      "2026-02-23",
      "2026-03-01",
      "2026-04-01",
      "2026-01-01",
      "2026-12-28",
      null,
    ]);
    expect(r.compiled.columns.map((c) => c.kind)).toEqual(Array(6).fill("date"));
    // Units pick the SQL shape; they are never parameters.
    expect(r.compiled.params).not.toContain("week");
  });

  test("date_add clamps month ends and guards counts", async () => {
    const r = await evalA([
      'date_add(date("2026-01-31"), 1, "month")',
      'date_add(date("2024-02-29"), -1, "year")',
      'date_add(date("2026-03-01"), -2, "week")',
      'date_add(date("2026-11-30"), 1, "quarter")',
      'date_add(date("2026-12-30"), 3, "day")',
      // Price 10: 10 / 4 isn't whole, and 10 * 100000 years is out of range.
      'date_add(date("2026-01-01"), row([m:price]) / 4, "day")',
      'date_add(date("2026-01-01"), row([m:price]) * 100000, "year")',
      'date_add(date("2026-01-01"), row([m:price]) * 100, "year")',
      'date_add(nullif(date("2026-01-01"), date("2026-01-01")), 1, "day")',
    ]);
    expect(r.rows[0]?.map(iso)).toEqual([
      "2026-02-28",
      "2023-02-28",
      "2026-02-15",
      "2027-02-28",
      "2027-01-02",
      null,
      null,
      "3026-01-01",
      null,
    ]);
    expect(r.compiled.params).not.toContain("month");
  });

  test("a bare null where a date goes is empty, not a query error", async () => {
    const r = await evalA([
      'date_trunc("month", null)',
      'date_add(null, 1, "month")',
      'date_add(null, 1, "day")',
      "weekday(null)",
      "iso_week(null)",
      "iso_year(null)",
      "year(null)",
      "days_between(null, null)",
    ]);
    expect(r.rows).toEqual([Array(8).fill(null)]);
    expect(r.compiled.columns.map((c) => c.kind)).toEqual([
      "date",
      "date",
      "date",
      ...Array(5).fill("number"),
    ]);
  });

  test("weekday and ISO week", async () => {
    const r = await evalA([
      'weekday(date("2026-03-01"))',
      'weekday(date("2026-03-02"))',
      'iso_week(date("2027-01-01"))',
      'iso_year(date("2027-01-01"))',
      'iso_week(date("2026-01-01"))',
    ]);
    expect(r.rows).toEqual([[7, 1, 53, 2026, 1]]);
  });

  test("replace, left and right", async () => {
    const r = await evalA([
      'replace("Duck duck", "uck", "ove")',
      'replace("Duck", "", "x")',
      'replace("Duck", nullif("u", "u"), "x")',
      'replace("Duck", "", nullif("x", "x"))',
      'left("Duck", 2)',
      'right("Duck", 3)',
      'right("Duck", 9)',
      'left("Duck", 0)',
      'left("Duck", row([m:price]) - 15)',
      'left("Duck", row([m:price]) / 4)',
      'right("Duck", row([m:price]) * 1e300)',
      'substring("Duck", 2, row([m:price]) * 1e300)',
      'substring("Duck", row([m:price]) * 1e300)',
      'left("Dück", 2)',
    ]);
    expect(r.rows).toEqual([
      [
        "Dove dove",
        "Duck",
        null,
        null,
        "Du",
        "uck",
        "Duck",
        "",
        null,
        null,
        "Duck",
        "uck",
        "",
        "Dü",
      ],
    ]);
  });
});

/** The edge fixture, whose catalog types make `row()` and kinds checkable. */
const edgeFixture = (f: Fixture) => f;

describe("measure calculations", () => {
  test("ratio of aggregates, not an average of row ratios", async () => {
    const f = await sampleModel();
    const ratio = rc("ratio", "measure", `[${net}] / [${salesQty}]`, "Net per unit");
    const r = await query(f, {
      dimensions: [category],
      measures: [ratio.id],
      calculations: [ratio],
    });
    const ref = await runSql(
      f,
      `SELECT p.category, sum(net_amount) / sum(quantity) FROM retail.main.sales s
       LEFT JOIN retail.main.dim_product p USING (product_id) GROUP BY 1 ORDER BY 1`,
    );
    close(r.rows, ref);
    expect(r.compiled.columns[1]).toMatchObject({ role: "measure", kind: "number" });
    // The total is the ratio of totals.
    const total = await query(f, { measures: [ratio.id], calculations: [ratio] });
    const refTotal = await runSql(
      f,
      "SELECT sum(net_amount) / sum(quantity) FROM retail.main.sales",
    );
    close(total.rows, refTotal);
  });

  test("ratio across two facts has no double counting", async () => {
    const f = await sampleModel();
    const rate = rc("rate", "measure", `[${returnQty}] / [${salesQty}]`);
    const r = await query(f, { dimensions: [category], measures: [rate.id], calculations: [rate] });
    const separate = await query(f, { dimensions: [category], measures: [returnQty, salesQty] });
    close(
      r.rows,
      separate.rows.map((row) => [
        row[0],
        row[1] === null || row[2] === null ? null : Number(row[1]) / Number(row[2]),
      ]),
    );
    expect(r.sql.match(/\bp\d AS \(/g)?.length).toBe(2);
  });

  test("measure filter and sort use the calculated result; visible measures are shared", async () => {
    const f = await sampleModel();
    const ratio = rc("ratio", "measure", `[${net}] / [${salesQty}]`);
    const all = await query(f, {
      dimensions: [category],
      measures: [net, ratio.id],
      calculations: [ratio],
    });
    const values = all.rows.map((row) => row[2] as number).sort((a, b) => a - b);
    const mid = values[Math.floor(values.length / 2)] as number;
    const r = await query(f, {
      dimensions: [category],
      measures: [net, ratio.id],
      calculations: [ratio],
      filters: [{ field: ratio.id, op: "gte", values: [mid] }],
      sort: [{ field: ratio.id, dir: "desc" }],
    });
    expect(r.rows.every((row) => (row[2] as number) >= mid)).toBe(true);
    const got = r.rows.map((row) => row[2] as number);
    expect(got).toEqual([...got].sort((a, b) => b - a));
    // net is computed once and shared with the calculation.
    expect(r.sql.match(/sum\(t0\."net_amount"\)/g)?.length).toBe(1);
  });

  test("division by zero is empty and the query succeeds", async () => {
    const f = await edgeModel();
    const z = rc("z", "measure", "[m:qty] / ([m:qty] - [m:qty])");
    const r = await query(f, { dimensions: ["d:pname"], measures: [z.id], calculations: [z] });
    expect(r.rows.every((row) => row[1] === null)).toBe(true);
  });

  test("semi-additive leaves keep their latest-date rule", async () => {
    const f = await edgeModel();
    const twice = rc("twice", "measure", "[m:lvl] * 2");
    const r = await query(f, {
      dimensions: ["d:pname"],
      measures: [twice.id],
      calculations: [twice],
    });
    const plain = await query(f, { dimensions: ["d:pname"], measures: ["m:lvl"] });
    expect(r.rows).toEqual(
      plain.rows.map((row) => [row[0], row[1] === null ? null : Number(row[1]) * 2]),
    );
  });

  test("an incompatible dependency names the calculation and the field", async () => {
    const f = await edgeModel();
    const ratio = rc("ratio", "measure", "[m:amt] / [m:qty]", "Amount per unit");
    const p = problems(f, { dimensions: ["d:cname"], measures: [ratio.id], calculations: [ratio] });
    expect(Array.isArray(p) && p[0]?.code).toBe("incompatible");
    expect(Array.isArray(p) && p[0]?.message).toContain('"Amount per unit"');
    expect(Array.isArray(p) && p[0]?.message).toContain('"d:cname"');
  });
});

describe("checks", () => {
  test("invalid calculations, shadowing and hidden columns are invalid_query", async () => {
    const f = await edgeModel();
    const shadow: Calculation = {
      id: "d:pname",
      label: "X",
      role: "dimension",
      formula: "[d:code]",
    };
    expect(
      QuerySpecSchema.safeParse({ dimensions: ["d:pname"], calculations: [shadow] }).success,
    ).toBe(false);
    const same = rc("dup", "dimension", "[d:code]");
    const p = problems(f, { dimensions: ["rc:dup"], calculations: [same, same] });
    expect(Array.isArray(p) && p.map((x) => x.code)).toContain("duplicate_id");
    const hidden = rc("hidden", "dimension", '[e.main.p."secret"]');
    const ph = problems(f, { dimensions: [hidden.id], calculations: [hidden] });
    expect(Array.isArray(ph) && ph[0]?.code).toBe("invalid_calculation");
    expect(Array.isArray(ph) && ph[0]?.itemId).toBe("rc:hidden");
    const shadowModel = rc("x", "dimension", "[d:code]");
    const def = {
      ...f.def,
      calculations: [{ ...shadowModel, id: "mc:x" }],
    };
    const out = compile(
      def,
      f.catalogs,
      QuerySpecSchema.parse({
        dimensions: ["mc:x"],
        calculations: [{ ...shadowModel, id: "rc:x" }],
      }),
      { maxRows: 10, rowFilter: UNRESTRICTED, columns: ALL_COLUMNS },
    );
    expect("compiled" in out).toBe(true);
  });

  test("a 20-deep doubling chain is refused quickly", async () => {
    const f = await edgeModel();
    const calcs = [rc("c0", "measure", "[m:qty]")];
    for (let i = 1; i < 20; i++)
      calcs.push(rc(`c${i}`, "measure", `[rc:c${i - 1}] + [rc:c${i - 1}]`));
    const started = performance.now();
    const p = problems(f, { measures: ["rc:c19"], calculations: calcs });
    expect(performance.now() - started).toBeLessThan(500);
    expect(Array.isArray(p) && p[0]?.message).toContain("too large");
  });

  test("arguments rendered more than once can't grow the SQL without bound", async () => {
    const f = await edgeModel();
    const calcs = [rc("s0", "dimension", "length([d:pname])")];
    for (let i = 1; i < 10; i++)
      calcs.push(rc(`s${i}`, "dimension", `length(substring("abc", [rc:s${i - 1}]))`));
    const started = performance.now();
    const p = problems(f, { dimensions: ["rc:s9"], calculations: calcs });
    expect(performance.now() - started).toBeLessThan(500);
    expect(Array.isArray(p) && p[0]?.code).toBe("calculation_too_large");
  });

  test("calculations used only in filters count toward the query's size", async () => {
    const f = await edgeModel();
    // Each is within its own limits; together they pass the query-wide budget.
    const big = Array.from({ length: 150 }, () => "[d:pname]").join(",");
    const calcs = Array.from({ length: 12 }, (_, i) =>
      rc(`f${i}`, "dimension", `length(concat(${big}))`),
    );
    const p = problems(f, {
      measures: ["m:qty"],
      calculations: calcs,
      filters: calcs.map((c) => ({ field: c.id, op: "gt", values: [0] })),
    });
    expect(Array.isArray(p) && p.map((x) => x.code)).toContain("too_large");
  });

  test("a dropped column behind a calculation is a problem, not a DuckDB error", async () => {
    const f = await edgeModel();
    const d = f.def.dimensions.find((x) => x.id === "d:pname");
    if (!d) throw new Error("d:pname");
    const catalogs = structuredClone(f.catalogs);
    for (const t of catalogs[d.table.alias]?.catalog.tables ?? [])
      if (t.name === d.table.table) t.columns = t.columns.filter((c) => c.name !== d.column);
    const c = rc("u", "dimension", "upper([d:pname])");
    const out = compile(
      f.def,
      catalogs,
      QuerySpecSchema.parse({ dimensions: [c.id], calculations: [c] }),
      { maxRows: 10, rowFilter: UNRESTRICTED, columns: ALL_COLUMNS },
    );
    expect("problems" in out && out.problems.map((p) => p.code)).toContain("missing_column");
  });

  test("the cache key input follows the formula", () => {
    const a = normalise(
      QuerySpecSchema.parse({ measures: ["rc:a"], calculations: [rc("a", "measure", "[m:qty]")] }),
      10,
    );
    const b = normalise(
      QuerySpecSchema.parse({ measures: ["rc:a"], calculations: [rc("a", "measure", "[m:amt]")] }),
      10,
    );
    expect(JSON.stringify(a)).not.toBe(JSON.stringify(b));
  });
});

describe("row-level security over calculations", () => {
  const cond = (dimension: string, values: string[]): RowCondition => {
    const d = edgeDef.dimensions.find((x) => x.id === dimension);
    if (!d) throw new Error(dimension);
    return { dimension, table: d.table, column: d.column, kind: d.kind, values };
  };
  const G1: RowFilter = { kind: "anyOf", rules: [[cond("d:gname", ["G1"])]], openTables: [] };

  test("limited users see only their rows through every dependency", async () => {
    const f = await edgeModel();
    const ratio = rc("r", "measure", "coalesce([m:qty], 0) + coalesce([m:amt], 0)");
    const limited = await query(f, { measures: [ratio.id], calculations: [ratio] }, 100, G1);
    // G1 holds products A and B: qty 5 + 7, amt 100 (B).
    expect(limited.rows).toEqual([[112]]);
    const rows = rc("rows", "dimension", "row([m:qty])");
    const byRow = await query(f, { dimensions: [rows.id], calculations: [rows] }, 100, G1);
    expect(sortRows(byRow.rows)).toEqual([[5], [7]]);
  });

  test("no rows allowed gives no rows, even aggregate-only", async () => {
    const f = await edgeModel();
    const c = rc("c", "measure", "coalesce([m:qty], 0)");
    const r = await query(f, { measures: [c.id], calculations: [c] }, 100, { kind: "none" });
    expect(r.rows).toEqual([]);
  });

  test("a dependency that can't reach a rule table is refused", async () => {
    const f = await edgeModel();
    const rule: RowFilter = { kind: "anyOf", rules: [[cond("d:cname", ["C11"])]], openTables: [] };
    const c = rc("c", "measure", "[m:qty] + [m:amt]");
    expect(problems(f, { measures: [c.id], calculations: [c] }, rule)).toBe(
      "row_security_unreachable",
    );
    // A dimension calculation lists values on rows the caller may see, like its field does.
    const d = rc("d", "dimension", "lower([d:gname])");
    const viaCalc = await query(f, { dimensions: [d.id], calculations: [d] }, 100, rule);
    const viaField = await query(f, { dimensions: ["d:gname"] }, 100, rule);
    expect(viaCalc.rows).toEqual(
      viaField.rows.map((row) => [row[0] === null ? null : String(row[0]).toLowerCase()]),
    );
    const amt = rc("amt", "dimension", "row([m:amt])");
    expect(problems(f, { dimensions: [amt.id], calculations: [amt] }, rule)).toBe(
      "row_security_unreachable",
    );
  });

  test("rule dimensions never resolve to a calculation", async () => {
    const f = await edgeModel();
    const fake = rc("x", "dimension", "[d:pname]");
    const rule: RowFilter = {
      kind: "anyOf",
      rules: [[{ ...cond("d:pname", ["A"]), dimension: "rc:x" }]],
      openTables: [],
    };
    expect(problems(f, { measures: ["m:qty"], calculations: [fake] }, rule)).toBe(
      "row_security_invalid",
    );
  });
});
