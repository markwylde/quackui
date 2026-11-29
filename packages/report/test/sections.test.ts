import { describe, expect, test } from "bun:test";
import type {
  CrosstabBlock,
  DataBlock,
  QueryResult,
  ResultValue,
  TabSection,
} from "@quackui/shared";
import {
  blockQueries,
  crosstabFormatters,
  cutByMaxRows,
  cutByServer,
  drillable,
  evaluateAlert,
  isCut,
  MAX_SECTIONS,
  pivot,
  returnedRows,
  sectionSplitter,
  sectionValues,
  tabSections,
  validateReport,
} from "../src/index.ts";
import { anyReport, block, model, report, result } from "./helpers.ts";

const tabs = (field = "d:category", dir: "asc" | "desc" = "asc") => [
  { id: "tab1", name: "Page 1", section: { field, dir } },
];
const partitioned = (r: QueryResult, limited: ResultValue[] = []): QueryResult => ({
  ...r,
  limitedPartitions: limited,
});
const cat = ["d:category", "dimension", "text"] as [string, "dimension", "text"];
const yr = ["d:year", "dimension"] as [string, "dimension"];
const qty = ["m:qty", "measure"] as [string, "measure"];

describe("queries", () => {
  test("every part of every block of the tab is partitioned; other tabs aren't", () => {
    const r = report({
      tabs: [...tabs(), { id: "tab2", name: "Two" }],
      blocks: [
        { id: "t", type: "table", tabId: "tab1", columns: ["d:year", "m:qty"], limit: 3 },
        {
          id: "x",
          type: "crosstab",
          tabId: "tab1",
          rows: ["d:year"],
          columns: ["d:month"],
          measures: ["m:qty"],
          totals: { rows: true, columns: true, grand: true },
          limit: 3,
        },
        { id: "o", type: "table", tabId: "tab2", columns: ["m:qty"] },
      ],
    });
    const specs = (i: number) => {
      const q = blockQueries(r.blocks[i]!, r, model);
      if (q.kind !== "ready") throw new Error(q.kind);
      return q.specs;
    };
    expect(specs(0).main).toMatchObject({ partition: "d:category", limit: 3 });
    for (const part of ["main", "rowTotals", "colTotals", "grand"] as const) {
      expect(specs(1)[part]?.partition).toBe("d:category");
      expect(specs(1)[part]?.limit).toBeUndefined();
    }
    expect(specs(2).main.partition).toBeUndefined();
  });

  test("a section on a report calculation carries it", () => {
    const r = report({
      calculations: [{ id: "rc:a", label: "Band", role: "dimension", formula: "[d:year] * 2" }],
      tabs: tabs("rc:a"),
      blocks: [{ id: "t", type: "table", columns: ["m:qty"] }],
    });
    const q = blockQueries(r.blocks[0]!, r, model);
    expect(q.kind === "ready" && q.specs.main.calculations?.map((c) => c.id)).toEqual(["rc:a"]);
    expect(validateReport(r, model)).toEqual([]);
  });

  test("validation: the section takes a dimension of the model", () => {
    expect(validateReport(anyReport({ tabs: tabs("m:qty"), blocks: [] }), model)).toMatchObject([
      { code: "section_field", tabId: "tab1" },
    ]);
    expect(validateReport(anyReport({ tabs: tabs("d:gone"), blocks: [] }), model)).toMatchObject([
      { code: "unknown_field", tabId: "tab1" },
    ]);
  });
});

describe("section values", () => {
  test("the union over the tab's blocks, in order, empty last either way", () => {
    const a = partitioned(
      result(
        [cat, qty],
        [
          ["North", 1],
          [null, 2],
          ["East", 3],
        ],
      ),
    );
    const b = partitioned(
      result(
        [cat, yr, qty],
        [
          ["South", 2024, 1],
          ["North", 2024, 1],
        ],
      ),
    );
    const asc = { field: "d:category", dir: "asc" as const };
    expect(sectionValues(asc, [a, undefined, b])).toEqual(["East", "North", "South", null]);
    expect(sectionValues({ ...asc, dir: "desc" }, [a, b])).toEqual([
      "South",
      "North",
      "East",
      null,
    ]);
  });

  test("a value's results and the scale are the same objects each time", () => {
    const t = block({ id: "t", type: "table", columns: ["d:year", "m:qty"] });
    const main = partitioned(result([cat, yr, qty], [["A", 2024, 1]]));
    const s = tabSections({ field: "d:category", dir: "asc" }, [{ block: t, results: { main } }]);
    expect(s.results(t.id, "A")).toBe(s.results(t.id, "A"));
    expect(s.scale(t.id)).toBe(s.scale(t.id));
    expect(s.results("nope", "A")).toBeUndefined();
  });

  test("a chart that needs complete data counts a section cut by Max rows as incomplete", () => {
    const main = partitioned(
      result(
        [cat, yr, qty],
        [
          ["A", 2024, 1],
          ["B", 2024, 1],
        ],
      ),
      ["A"],
    );
    const t = block({ id: "t", type: "table", columns: ["d:year", "m:qty"] });
    const split = sectionSplitter(t, "d:category", { main });
    expect(isCut(split("A").main as QueryResult)).toBe(true);
    expect(isCut(split("B").main as QueryResult)).toBe(false);
  });

  test("at most 100 are shown, saying how many there are", () => {
    const rows = Array.from({ length: 300 }, (_, i) => [i, 1]);
    const t = block({ id: "t", type: "table", columns: ["m:qty"] });
    const s = tabSections({ field: "d:year", dir: "asc" }, [
      { block: t, results: { main: partitioned(result([yr, qty], rows)) } },
    ]);
    expect(s.values).toHaveLength(MAX_SECTIONS);
    expect(s.values.at(-1)).toBe(99);
    expect(s.total).toBe(300);
    expect(s.mayBeMissing).toBe(false);
  });

  test("a server cut or rows not kept say sections may be missing; Max rows doesn't", () => {
    const t = block({ id: "t", type: "table", columns: ["m:qty"], limit: 1 });
    const sec = { field: "d:category", dir: "asc" as const };
    const main = result([cat, qty], [["A", 1]]);
    const missing = (b: Parameters<typeof tabSections>[1][number]) =>
      tabSections(sec, [b]).mayBeMissing;
    expect(missing({ block: t, results: { main: partitioned(main, ["A"]) } })).toBe(false);
    expect(
      missing({ block: t, results: { main: partitioned({ ...main, truncated: true }) } }),
    ).toBe(true);
    expect(missing({ block: t, omitted: true })).toBe(true);
  });
});

describe("splitting", () => {
  test("the partition column goes unless the block shows it; a missing value has no rows", () => {
    const main = partitioned(
      result(
        [cat, yr, qty],
        [
          ["A", 1, 10],
          ["A", 2, 20],
          ["B", 1, 5],
        ],
      ),
      ["A"],
    );
    const hidden = block({ id: "t", type: "table", columns: ["d:year", "m:qty"], limit: 2 });
    const split = sectionSplitter(hidden, "d:category", { main });
    expect(split("A").main?.columns.map((c) => c.id)).toEqual(["d:year", "m:qty"]);
    expect(split("A").main?.rows).toEqual([
      [1, 10],
      [2, 20],
    ]);
    expect(split("C").main?.rows).toEqual([]);
    const shown = block({ id: "t", type: "table", columns: ["d:category", "m:qty"] });
    expect(sectionSplitter(shown, "d:category", { main })("B").main?.rows).toEqual([["B", 1, 5]]);

    // Max rows cut only A; the server cut nothing.
    expect(cutByMaxRows(hidden, split("A").main!)).toBe(true);
    expect(cutByMaxRows(hidden, split("B").main!)).toBe(false);
    expect(cutByServer(hidden, split("A").main!)).toBe(false);
    // A server cut can't be pinned on one section, even when the row count equals Max rows.
    const cut = sectionSplitter(hidden, "d:category", { main: { ...main, truncated: true } });
    expect(cutByServer(hidden, cut("A").main!)).toBe(true);
    expect(cutByServer(hidden, cut("B").main!)).toBe(true);
  });

  test("a crosstab's Max rows limits row tuples per section, and totals are per section", () => {
    const x = block({
      id: "x",
      type: "crosstab",
      rows: ["d:year"],
      columns: ["d:month"],
      measures: ["m:qty"],
      totals: { rows: true, columns: true, grand: true },
      limit: 2,
    }) as CrosstabBlock;
    const mo = ["d:month", "dimension"] as [string, "dimension"];
    const rows: ResultValue[][] = [];
    for (const c of ["A", "B"])
      for (const y of [1, 2, 3])
        for (const m of [1, 2, 3, 4, 5]) if (c === "A" || y < 3) rows.push([c, y, m, y * m]);
    const results = {
      main: partitioned(result([cat, yr, mo, qty], rows)),
      rowTotals: partitioned(
        result(
          [cat, yr, qty],
          [
            ["A", 1, 100],
            ["A", 2, 200],
            ["B", 1, 300],
            ["B", 2, 400],
          ],
        ),
      ),
      colTotals: partitioned(
        result(
          [cat, mo, qty],
          [
            ["A", 1, 7],
            ["B", 1, 8],
          ],
        ),
      ),
      grand: partitioned(
        result(
          [cat, qty],
          [
            ["A", 70],
            ["B", 80],
          ],
        ),
      ),
    };
    const split = sectionSplitter(x, "d:category", results);
    const grid = (v: string) => {
      const part = split(v);
      return pivot(x, { ...part, main: part.main! });
    };
    const a = grid("A");
    expect(a.rowKeys).toEqual([[1], [2]]);
    expect(a.colKeys).toHaveLength(5);
    expect(a.rowsCut).toBe(true);
    expect([a.rowTotal?.(1, 0), a.colTotal?.(0, 0), a.grand?.(0)]).toEqual([200, 7, 70]);
    const b = grid("B");
    expect(b.rowsCut).toBe(false);
    expect([b.rowTotal?.(0, 0), b.grand?.(0)]).toEqual([300, 80]);

    // Max rows per section also bounds delivered rows and colour scales.
    const kept = returnedRows(x, results.main, "d:category");
    expect(kept.incomplete).toBe(true);
    expect(kept.rows).toHaveLength(20);
    const s = tabSections({ field: "d:category", dir: "asc" }, [{ block: x, results }]);
    expect(s.scale("x")?.rows).toHaveLength(20);
    const formatted = {
      ...x,
      measureFormats: { "m:qty": { rules: [], scale: { scheme: "blue" as const } } },
    };
    const part = s.results("x", "A")!;
    const f = crosstabFormatters(formatted, s.scale("x")!, null)[0];
    expect(f?.(10)).toMatchObject({ kind: "scale", step: 8 });
    expect(pivot(x, { ...part, main: part.main! }).rowKeys).toHaveLength(2);
  });

  test("a crosstab showing the section dimension keeps it", () => {
    const x = block({
      id: "x",
      type: "crosstab",
      rows: ["d:category", "d:year"],
      measures: ["m:qty"],
      totals: { rows: false, columns: true, grand: true },
    }) as CrosstabBlock;
    const main = partitioned(
      result(
        [cat, yr, qty],
        [
          ["A", 1, 10],
          ["B", 1, 5],
        ],
      ),
    );
    const grand = partitioned(
      result(
        [cat, qty],
        [
          ["A", 10],
          ["B", 5],
        ],
      ),
    );
    const part = sectionSplitter(x, "d:category", { main, grand })("B");
    const g = pivot(x, { ...part, main: part.main! });
    expect(g.rowKeys).toEqual([["B", 1]]);
    expect(g.grand?.(0)).toBe(5);
  });
});

test("drill isn't offered on the section dimension", () => {
  const t = block({ id: "t", type: "table", columns: ["d:year", "m:qty"] });
  expect(drillable(t, "d:year", model, null)).not.toBeNull();
  expect(drillable(t, "d:year", model, null, "d:year")).toBeNull();
  expect(drillable(t, "d:year", model, null, "d:category")).not.toBeNull();
});

describe("alerts", () => {
  const r = report({
    tabs: tabs("d:year"),
    blocks: [{ id: "t", type: "table", columns: ["m:qty"], limit: 1 }],
  });
  const alert = {
    blockId: "t",
    measure: "m:qty",
    op: "gt" as const,
    values: [100],
    mode: "on_change" as const,
  };
  const judge = (main: QueryResult) =>
    evaluateAlert(alert as never, r, (x) => x, null, { status: "ok", main });
  const rows = Array.from({ length: 200 }, (_, i) => [i, i === 149 ? 101 : 1]);

  test("a match past the shown sections counts", () => {
    const out = judge(partitioned(result([yr, qty], rows)));
    expect(out).toMatchObject({ outcome: "true", matchCount: 1 });
  });

  test("a cut section without a match is not evaluated", () => {
    const none = rows.filter((_, i) => i !== 149);
    expect(judge(partitioned(result([yr, qty], none))).outcome).toBe("false");
    expect(judge(partitioned(result([yr, qty], none), [3]))).toMatchObject({
      outcome: "not_evaluated",
      reason: "incomplete",
    });
  });
});

test("a masked section is one section of dots, its cut included", () => {
  const main = {
    columns: [
      { id: "d:s", label: "S", role: "dimension", kind: "text", type: "T", masked: true },
      { id: "m:q", label: "Q", role: "measure", kind: "number", type: "N" },
    ],
    rows: [[null, 3]],
    rowCount: 1,
    truncated: false,
    limitedPartitions: [null],
  } as unknown as QueryResult;
  const section = { field: "d:s" } as TabSection;
  expect(sectionValues(section, [main])).toEqual(["•••"]);
  const b = { id: "b", type: "table", columns: [{ field: "m:q" }] } as unknown as DataBlock;
  const part = sectionSplitter(b, "d:s", { main })("•••").main;
  expect(part?.rows).toEqual([[3]]);
  expect(part?.limitedPartitions).toEqual(["•••"]);
});
