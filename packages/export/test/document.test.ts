import { describe, expect, test } from "bun:test";
import { MAX_CROSSTAB_COLUMNS } from "@quackui/report";
import {
  CHART_TEMPLATE_IDS,
  CHART_TEMPLATES,
  type ChartBlock,
  type DataBlock,
} from "@quackui/shared";
import {
  blockNotices,
  buildBlock,
  type ExportDocument,
  ExportError,
  MAX_CROSSTAB_CELLS,
} from "../src/index.ts";
import { block, result } from "./helpers.ts";

describe("table blocks", () => {
  const table = block({
    id: "t",
    type: "table",
    title: "Sales by country",
    columns: [
      {
        field: "m:sales",
        label: "Revenue",
        format: { kind: "number", decimals: 2, thousands: true },
      },
      { field: "d:country" },
    ],
    sort: [{ field: "d:sort_only", dir: "asc" }],
    pageSize: 250,
  });

  test("exports its columns in order with their header text, in result order", () => {
    const main = result(
      [
        ["d:country", "dimension", "text", "Country"],
        ["m:sales", "measure", "number", "Sales"],
      ],
      [
        ["NL", 3],
        ["DE", 2],
      ],
    );
    const out = buildBlock(table, 0, { status: "ok", results: { main } });
    expect(out.status).toBe("ok");
    expect(out.title).toBe("Sales by country");
    expect(out.table?.header).toEqual([["Revenue", "Country"]]);
    expect(out.table?.rows).toEqual([
      [3, "NL"],
      [2, "DE"],
    ]);
    expect(out.table?.columns[0]).toMatchObject({ kind: "number", format: { decimals: 2 } });
    expect(out.notices).toEqual([]);
  });

  test("every returned row, whatever the page size", () => {
    const rows = Array.from({ length: 1000 }, (_, i) => [i, `c${i}`]);
    const main = result(
      [
        ["m:sales", "measure"],
        ["d:country", "dimension"],
      ],
      rows,
    );
    const out = buildBlock(table, 0, { status: "ok", results: { main } });
    expect(out.table?.rows).toHaveLength(1000);
  });

  test("Max rows is not incompleteness; the query row cap is", () => {
    const limited = block({ id: "t", type: "table", columns: ["d:c"], limit: 10 });
    const ten = result(
      [["d:c", "dimension"]],
      Array.from({ length: 10 }, (_, i) => [`v${i}`]),
    );
    expect(buildBlock(limited, 0, { status: "ok", results: { main: ten } }).notices).toEqual([]);
    // The query stops at the block's own 10 and says it was cut: that is not incompleteness.
    const own = result(
      [["d:c", "dimension"]],
      Array.from({ length: 10 }, (_, i) => [`v${i}`]),
      true,
    );
    expect(buildBlock(limited, 0, { status: "ok", results: { main: own } }).notices).toEqual([]);
    const cut = result([["d:c", "dimension"]], [["a"], ["b"]], true);
    const out = buildBlock(limited, 0, { status: "ok", results: { main: cut } });
    expect(out.notices).toEqual([
      expect.objectContaining({ code: "query_row_limit", blockId: "t" }),
    ]);
    expect(out.notices[0]?.message).toContain("first 2 rows");
  });

  test("untitled blocks get a numbered title", () => {
    const b = block({ id: "x", type: "table", columns: ["d:c"] });
    expect(buildBlock(b, 2, { status: "error", message: "boom" }).title).toBe("Table 3");
  });
});

describe("errors and missing data", () => {
  const b = block({ id: "b", type: "table", title: "T", columns: ["d:c"] });
  test("a failed query is reported with its message", () => {
    const out = buildBlock(b, 0, { status: "error", message: "The query took too long" });
    expect(out).toMatchObject({ status: "error", message: "The query took too long" });
    const doc: ExportDocument = {
      title: "R",
      source: "live",
      producedAt: "2026-01-01T00:00:00Z",
      facts: [],
      periods: [],
      blocks: [out],
    };
    expect(blockNotices(doc)).toEqual([
      { code: "block_failed", blockId: "b", message: '"T": The query took too long' },
    ]);
  });

  test("omitted run rows are reported as not kept", () => {
    const out = buildBlock(b, 0, { status: "omitted", message: "Rows were not kept" });
    expect(out.status).toBe("omitted");
    expect(blockNotices({ ...emptyDoc, blocks: [out] })[0]?.code).toBe("rows_not_kept");
  });

  test("an unavailable chart has no data and says why", () => {
    const chart = {
      ...block({ id: "u", type: "chart", chart: "column" }),
      unavailableChart: { reason: "template" },
    } as DataBlock;
    const out = buildBlock(chart, 0, {
      status: "ok",
      results: { main: result([["d:c", "dimension"]], [["x"]]) },
    });
    expect(out.status).toBe("unavailable");
    expect(out.message).toContain("compatible version");
    expect(out.table).toBeUndefined();
  });
});

const emptyDoc: ExportDocument = {
  title: "R",
  source: "run",
  producedAt: "2026-01-01T00:00:00Z",
  facts: [],
  periods: [],
  blocks: [],
};

describe("crosstab blocks", () => {
  const xt = block({
    id: "x",
    type: "crosstab",
    rows: ["d:region"],
    columns: ["d:year"],
    measures: ["m:qty"],
    totals: { rows: true, columns: true, grand: true },
  });
  const main = result(
    [
      ["d:region", "dimension", "text", "Region"],
      ["d:year", "dimension", "number", "Year"],
      ["m:qty", "measure", "number", "Qty"],
    ],
    [
      ["N", 2023, 1],
      ["N", 2024, 2],
      ["S", 2024, 4],
    ],
  );
  const rowTotals = result(
    [
      ["d:region", "dimension"],
      ["m:qty", "measure"],
    ],
    [
      ["N", 3],
      ["S", 4],
    ],
  );
  const colTotals = result(
    [
      ["d:year", "dimension", "number"],
      ["m:qty", "measure"],
    ],
    [
      [2023, 1],
      [2024, 6],
    ],
  );
  const grand = result([["m:qty", "measure"]], [[7]]);

  test("the pivoted grid with headers and engine totals", () => {
    const out = buildBlock(xt, 0, {
      status: "ok",
      results: { main, rowTotals, colTotals, grand },
    });
    expect(out.table?.header).toEqual([
      ["", "2023", "2024", "Total"],
      ["Region", "Qty", "Qty", "Total"],
    ]);
    expect(out.table?.rows).toEqual([
      ["N", 1, 2, 3],
      ["S", null, 4, 4],
      ["Total", 1, 6, 7],
    ]);
    expect(out.table?.rowHeaderColumns).toBe(1);
  });

  test(`more than ${MAX_CROSSTAB_COLUMNS} column values are all exported`, () => {
    const wide = block({
      id: "w",
      type: "crosstab",
      rows: ["d:r"],
      columns: ["d:c"],
      measures: ["m:v"],
    });
    const rows = Array.from({ length: 250 }, (_, i) => ["r", `c${String(i).padStart(3, "0")}`, i]);
    const out = buildBlock(wide, 0, {
      status: "ok",
      results: {
        main: result(
          [
            ["d:r", "dimension"],
            ["d:c", "dimension"],
            ["m:v", "measure"],
          ],
          rows,
        ),
      },
    });
    expect(out.table?.columns).toHaveLength(251);
    expect(out.table?.rows[0]?.[250]).toBe(249);
  });

  test("a server cut is declared even when the crosstab has Max rows", () => {
    const top = { ...xt, limit: 1 } as DataBlock;
    const cut = { ...main, truncated: true };
    const out = buildBlock(top, 0, { status: "ok", results: { main: cut } });
    expect(out.notices.map((n) => n.code)).toEqual(["query_row_limit"]);
  });

  test("the Total row is marked as a footer", () => {
    const out = buildBlock(xt, 0, { status: "ok", results: { main, rowTotals, colTotals, grand } });
    expect(out.table?.footerRows).toBe(1);
  });

  test("a sparse grid too large to expand is refused before it is built", () => {
    const n = Math.ceil(Math.sqrt(MAX_CROSSTAB_CELLS)) + 1;
    const wide = block({
      id: "w",
      type: "crosstab",
      rows: ["d:r"],
      columns: ["d:c"],
      measures: ["m:v"],
    });
    const rows = Array.from({ length: n }, (_, i) => [`r${i}`, `c${i}`, i]);
    const main = result(
      [
        ["d:r", "dimension"],
        ["d:c", "dimension"],
        ["m:v", "measure"],
      ],
      rows,
    );
    expect(() => buildBlock(wide, 0, { status: "ok", results: { main } })).toThrow(ExportError);
  });

  test("Max rows applies to the grid", () => {
    const top = {
      ...xt,
      limit: 1,
      totals: { rows: false, columns: false, grand: false },
    } as DataBlock;
    const out = buildBlock(top, 0, { status: "ok", results: { main } });
    expect(out.table?.rows).toEqual([["N", 1, 2]]);
    expect(out.notices).toEqual([]);
  });
});

describe("chart blocks", () => {
  test("every template exports its fields as a flat table of returned rows", () => {
    for (const id of CHART_TEMPLATE_IDS) {
      const template = CHART_TEMPLATES[id];
      const chart = block(
        template.roles.length && !["column", "bar", "line", "pie"].includes(id)
          ? {
              id: "c",
              type: "chart",
              chart: id,
              bindings: Object.fromEntries(
                template.roles.map((r) => [r.id, [{ id: `s-${r.id}`, field: `f:${r.id}` }]]),
              ),
            }
          : {
              id: "c",
              type: "chart",
              chart: id,
              category: "f:category",
              series: "f:split",
              measures: ["f:values"],
            },
      );
      const fields =
        chart.type === "chart" && chart.bindings
          ? template.roles.map((r) => `f:${r.id}`)
          : ["f:category", "f:split", "f:values"];
      // 140 categories, more than a chart draws, plus a column the chart doesn't use.
      const rows = Array.from({ length: 140 }, (_, i) => [...fields.map((f) => `${f}${i}`), "x"]);
      const main = result(
        [...fields.map((f) => [f, "dimension"] as [string, "dimension"]), ["extra", "dimension"]],
        rows,
      );
      const out = buildBlock(chart, 0, { status: "ok", results: { main } });
      expect(out.status, id).toBe("ok");
      expect(out.table?.header[0], id).toEqual(fields);
      expect(out.table?.rows, id).toHaveLength(140);
      expect(out.table?.rows[139], id).toEqual(fields.map((f) => `${f}139`));
    }
  });

  test("data typed into chart settings is not exported", () => {
    const chart = {
      ...block({ id: "c", type: "chart", chart: "column", category: "d:c", measures: ["m:v"] }),
      chartConfig: { version: 1, overrides: { dataset: { source: [["secret", 1]] } } },
    } as unknown as ChartBlock;
    const main = result(
      [
        ["d:c", "dimension"],
        ["m:v", "measure"],
      ],
      [["a", 1]],
    );
    const out = buildBlock(chart, 0, { status: "ok", results: { main } });
    expect(JSON.stringify(out)).not.toContain("secret");
    expect(out.table?.rows).toEqual([["a", 1]]);
  });
});

test("a crosstab's styles follow its cells, and totals only when included", () => {
  const formats = (includeTotals: boolean) =>
    block({
      id: "x",
      type: "crosstab",
      rows: ["d:cat"],
      columns: ["d:year"],
      measures: ["m:other", "m:qty"],
      totals: { rows: true, columns: true, grand: true },
      measureFormats: {
        "m:qty": {
          rules: [{ id: "r1", op: "lt", values: [0], tone: "negative", bold: true }],
          scale: { scheme: "green" },
          includeTotals,
        },
      },
    });
  const results = {
    main: result(
      [
        ["d:cat", "dimension"],
        ["d:year", "dimension", "number"],
        ["m:other", "measure"],
        ["m:qty", "measure"],
      ],
      [
        ["A", 2023, -1, -5],
        ["B", 2024, -1, 9],
      ],
    ),
    rowTotals: result(
      [
        ["d:cat", "dimension"],
        ["m:other", "measure"],
        ["m:qty", "measure"],
      ],
      [
        ["A", -1, -5],
        ["B", -1, 9],
      ],
    ),
    colTotals: result(
      [
        ["d:year", "dimension", "number"],
        ["m:other", "measure"],
        ["m:qty", "measure"],
      ],
      [
        [2023, -1, -5],
        [2024, -1, 9],
      ],
    ),
    grand: result(
      [
        ["m:other", "measure"],
        ["m:qty", "measure"],
      ],
      [[-2, -4]],
    ),
  };
  const styles = (includeTotals: boolean) => {
    const t = buildBlock(formats(includeTotals), 0, { status: "ok", results }).table;
    return t?.rows.map((row, r) =>
      row.map((_, c) => {
        const s = t.styleAt?.(r, c);
        return s ? (s.kind === "rule" ? "R" : s.step) : "";
      }),
    );
  };
  // Columns: Category, then 2023, 2024 and Total, each with Other and Qty.
  expect(styles(false)).toEqual([
    ["", "", "R", "", "", "", ""],
    ["", "", "", "", 8, "", ""],
    ["", "", "", "", "", "", ""],
  ]);
  expect(styles(true)).toEqual([
    ["", "", "R", "", "", "", "R"],
    ["", "", "", "", 8, "", ""],
    ["", "", "R", "", "", "", "R"],
  ]);
});
