import { afterEach, describe, expect, test } from "bun:test";
import { chartData, MAX_CROSSTAB_COLUMNS, pivot } from "@quackui/report";
import {
  ChartBlockSchema,
  type ChartType,
  CrosstabBlockSchema,
  type ModelDefinition,
  type QueryResult,
  type ResultValue,
  TableBlockSchema,
} from "@quackui/shared";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FieldTree } from "./components/model/FieldTree";
import { BlockResultView } from "./components/report/BlockView";
import { CrosstabView } from "./components/report/CrosstabView";
import { Chart } from "./components/report/charts/Chart";
import { chartMark, legacyOption } from "./components/report/charts/legacyOptions";
import { describeError, formatValue } from "./components/report/results";
import { TABLE_PAGE_SIZE, TableView } from "./components/report/TableView";
import { ApiError } from "./lib/api";

afterEach(() => cleanup());

const LABELS: Record<string, string> = {
  "d:cat": "Category",
  "d:year": "Year",
  "m:qty": "Quantity",
};
const label = (id: string) => LABELS[id] ?? id;

function result(ids: string[], rows: ResultValue[][]): QueryResult {
  return {
    columns: ids.map((id) => ({
      id,
      label: label(id),
      role: id.startsWith("m:") ? "measure" : "dimension",
      kind: id === "d:cat" ? "text" : "number",
      type: "X",
    })),
    rows,
    rowCount: rows.length,
    truncated: false,
    sql: "",
    params: [],
    durationMs: 1,
    cached: false,
    modelVersion: 1,
    ranAt: "2026-01-01T00:00:00.000Z",
  } as QueryResult;
}

const L = { x: 0, y: 0, w: 480, h: 240 };

describe("TableView", () => {
  test("measures are grouped, dimension numbers are not, nulls are blank", () => {
    const block = TableBlockSchema.parse({
      tabId: "tab1",
      layout: L,
      id: "t",
      type: "table",
      columns: ["d:year", "d:cat", "m:qty"],
    });
    render(
      <TableView
        block={block}
        result={result(
          ["d:year", "d:cat", "m:qty"],
          [
            [2024, "Toys", 12345],
            [2023, null, 7],
          ],
        )}
      />,
    );
    const rows = screen.getAllByRole("row").slice(1);
    expect(
      within(rows[0] as HTMLElement)
        .getAllByRole("cell")
        .map((c) => c.textContent),
    ).toEqual(["2024", "Toys", "12,345"]);
    expect(
      within(rows[1] as HTMLElement)
        .getAllByRole("cell")
        .map((c) => c.textContent),
    ).toEqual(["2023", "", "7"]);
    expect(screen.queryByRole("navigation", { name: "Table pages" })).toBeNull();
  });

  test("paginates large results so at most one page of rows is drawn at once", async () => {
    const block = TableBlockSchema.parse({
      tabId: "tab1",
      layout: L,
      id: "t",
      type: "table",
      columns: ["d:cat", "m:qty"],
    });
    const total = TABLE_PAGE_SIZE + 5;
    const rows: ResultValue[][] = Array.from({ length: total }, (_, i) => [`Row ${i + 1}`, i + 1]);
    const r1 = { ...result(["d:cat", "m:qty"], rows), truncated: true };
    const user = userEvent.setup();
    const view = render(<TableView block={block} result={r1} />);
    expect(screen.getAllByRole("row")).toHaveLength(TABLE_PAGE_SIZE + 1);
    const nav = screen.getByRole("navigation", { name: "Table pages" });
    expect(nav.textContent).toContain(`Rows 1–${TABLE_PAGE_SIZE} of ${total}+`);
    expect(screen.getByRole("cell", { name: "Row 1" })).toBeTruthy();
    expect(screen.queryByRole("cell", { name: `Row ${TABLE_PAGE_SIZE + 1}` })).toBeNull();

    await user.click(within(nav).getByRole("button", { name: "Next page" }));
    expect(screen.getAllByRole("row")).toHaveLength(5 + 1);
    expect(screen.getByRole("cell", { name: `Row ${TABLE_PAGE_SIZE + 1}` })).toBeTruthy();
    expect(nav.textContent).toContain(`Rows ${TABLE_PAGE_SIZE + 1}–${total} of ${total}+`);

    // A new query result resets back to page 1.
    const r2 = result(["d:cat", "m:qty"], rows.slice(0, TABLE_PAGE_SIZE + 2));
    view.rerender(<TableView block={block} result={r2} />);
    expect(screen.getByRole("cell", { name: "Row 1" })).toBeTruthy();
  });
});

describe("Column settings", () => {
  test("formats: decimals, thousands, percent and dates; values they don't fit show as usual", () => {
    const n = (decimals: number, thousands = true) => ({
      kind: "number" as const,
      decimals,
      thousands,
    });
    expect(formatValue(61.9, "number", "measure", n(2))).toBe("61.90");
    expect(formatValue(12345.678, "number", "measure", n(0))).toBe("12,346");
    expect(formatValue(12345.678, "number", "measure", n(1, false))).toBe("12345.7");
    expect(formatValue("7.5", "number", "measure", n(2))).toBe("7.50");
    expect(formatValue(0.125, "number", "measure", { kind: "percent", decimals: 1 })).toBe("12.5%");
    const date = (unit: "day" | "month" | "year") => ({ kind: "date" as const, unit });
    expect(formatValue("2026-11-27", "date", "dimension", date("day"))).toBe("2026-11-27");
    expect(formatValue("2026-11-27T10:00:00", "date", "dimension", date("year"))).toBe("2026");
    expect(formatValue("2026-11-27", "date", "dimension", date("month"))).toMatch(/Nov.*2026/);
    expect(formatValue("Toys", "text", "dimension", n(2))).toBe("Toys");
    expect(formatValue(null, "number", "measure", n(2))).toBe("");
  });

  test("a table uses each column's header text, width, format and alignment", () => {
    const block = TableBlockSchema.parse({
      tabId: "tab1",
      layout: L,
      id: "t",
      type: "table",
      columns: [
        { field: "d:cat", align: "right" },
        {
          field: "m:qty",
          label: "Units",
          width: 140,
          align: "center",
          format: { kind: "number", decimals: 2, thousands: true },
        },
      ],
    });
    render(<TableView block={block} result={result(["d:cat", "m:qty"], [["Toys", 61.9]])} />);
    const [cat, units] = screen.getAllByRole("columnheader") as HTMLElement[];
    expect(units?.textContent).toBe("Units");
    expect(units?.style.width).toBe("140px");
    expect(units?.className).toContain("text-center");
    expect(cat?.className).toContain("text-right");
    expect(screen.getByRole("cell", { name: "61.90" }).className).toContain("text-center");
    // Headers and cells carry their column, for the editor to select and drop on.
    expect(units?.dataset.part).toBe("column");
    expect(screen.getByRole("cell", { name: "Toys" }).dataset.field).toBe("d:cat");
  });

  test("newer column settings from the editor win over the block's", () => {
    const block = TableBlockSchema.parse({
      tabId: "tab1",
      layout: L,
      id: "t",
      type: "table",
      columns: ["m:qty"],
    });
    render(
      <TableView
        block={block}
        result={result(["m:qty"], [[5]])}
        columns={[{ field: "m:qty", label: "Now" }]}
      />,
    );
    expect(screen.getByRole("columnheader").textContent).toBe("Now");
  });
});

describe("Charts", () => {
  const series = result(
    ["d:year", "d:cat", "m:qty"],
    [
      [2023, "Toys", 5],
      [2024, "Toys", 7],
      [2024, "Home", 10],
    ],
  );
  const single = result(
    ["d:cat", "m:qty"],
    [
      ["Toys", 15],
      ["Home", 10],
      ["Garden", -2],
    ],
  );
  const draw = (chart: ChartType, withSeries: boolean) => {
    const block = ChartBlockSchema.parse({
      tabId: "tab1",
      layout: L,
      id: "c",
      type: "chart",
      chart,
      category: withSeries ? "d:year" : "d:cat",
      series: withSeries ? "d:cat" : null,
      measures: ["m:qty"],
    });
    const data = chartData(block, withSeries ? series : single);
    const view = render(<Chart type={chart} data={data} title="T" />);
    const option = legacyOption(chart, data, false);
    return { ...view, data, series: Array.isArray(option.series) ? option.series : [] };
  };

  test("column and bar charts draw one mark per value, with a legend for series", () => {
    const col = draw("column", true);
    const fig = screen.getByRole("figure", { name: "T" });
    expect(col.series.map((series) => series.data)).toEqual([
      [5, 7],
      [null, 10],
    ]);
    expect(within(fig).getByRole("list", { name: "Chart legend" })).toBeTruthy();
    col.unmount();
    const horizontal = draw("bar", false);
    expect(horizontal.series.map((series) => series.data)).toEqual([[15, 10, -2]]);
    const bar = screen.getByRole("figure", { name: "T" });
    expect(within(bar).queryByRole("list", { name: "Chart legend" })).toBeNull();
    // The hidden table is the text equivalent.
    expect(within(bar).getByRole("rowheader", { name: "Garden" })).toBeTruthy();
  });

  test("a line chart draws a path per series", () => {
    const line = draw("line", true);
    expect(line.series.map((series) => series.type)).toEqual(["line", "line"]);
    expect(line.series[1]?.data).toContain(null);
  });

  test("a pie drops negative slices with a note", () => {
    const pie = draw("pie", false);
    const fig = screen.getByRole("figure", { name: "T" });
    expect(pie.series[0]?.data).toHaveLength(2);
    expect(chartMark("pie", pie.data, 0, 1)).toEqual({ category: 1, series: 0 });
    expect(chartMark("pie", pie.data, 0, 2)).toBeUndefined();
    expect(within(fig).getByText("1 negative value left out of the pie.")).toBeTruthy();
  });

  test("shows supplemental inline rows separately from model values", async () => {
    const block = ChartBlockSchema.parse({
      tabId: "tab1",
      layout: L,
      id: "c",
      type: "chart",
      chart: "column",
      category: "d:cat",
      measures: ["m:qty"],
    });
    render(
      <Chart
        type="column"
        title="Forecast"
        data={chartData(block, single)}
        config={{
          version: 1,
          templateRevision: 1,
          preset: "legacy",
          overrides: {
            series: [{ id: "estimate", name: "Estimate", type: "bar", data: [7, 8, 9] }],
          },
        }}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Show chart data" }));
    const inline = await screen.findByText("Estimate · Supplemental inline data");
    await user.click(inline);
    expect(inline.parentElement?.textContent).toContain("789");
    const table = screen.getByRole("table");
    expect(within(table).getByRole("cell", { name: "15" })).toBeTruthy();
  });

  test("drillable categories are buttons", async () => {
    const block = ChartBlockSchema.parse({
      tabId: "tab1",
      layout: L,
      id: "c",
      type: "chart",
      category: "d:cat",
      measures: ["m:qty"],
    });
    const hits: ResultValue[] = [];
    render(
      <Chart
        type="column"
        data={chartData(block, single)}
        title="T"
        drill={{
          can: true,
          onDrill: (v) => {
            hits.push(v);
          },
        }}
      />,
    );
    await userEvent.setup().click(screen.getByRole("button", { name: "Drill into Home" }));
    expect(hits).toEqual(["Home"]);
  });
});

test("with a series, each mark drills and carries its series value", async () => {
  const block = ChartBlockSchema.parse({
    tabId: "tab1",
    layout: L,
    id: "c",
    type: "chart",
    category: "d:year",
    series: "d:cat",
    measures: ["m:qty"],
  });
  const data = chartData(
    block,
    result(
      ["d:year", "d:cat", "m:qty"],
      [
        [2024, "Toys", 7],
        [2024, "Home", 10],
      ],
    ),
  );
  const hits: [ResultValue, ResultValue | undefined][] = [];
  render(
    <Chart
      type="column"
      data={data}
      title="T"
      drill={{ can: true, bySeries: true, onDrill: (v, s) => void hits.push([v, s]) }}
    />,
  );
  expect(screen.queryByRole("button", { name: "Drill into 2024" })).toBeNull();
  await userEvent.setup().click(screen.getByRole("button", { name: "Drill into 2024 · Home" }));
  expect(hits).toEqual([[2024, "Home"]]);
});

describe("CrosstabView", () => {
  test("a grand total shows without row or column totals", () => {
    const block = CrosstabBlockSchema.parse({
      tabId: "tab1",
      layout: L,
      id: "x",
      type: "crosstab",
      rows: ["d:cat"],
      columns: ["d:year"],
      measures: ["m:qty"],
      totals: { rows: false, columns: false, grand: true },
    });
    const grid = pivot(block, {
      main: result(["d:cat", "d:year", "m:qty"], [["Toys", 2024, 7]]),
      grand: result(["m:qty"], [[98765]]),
    });
    render(<CrosstabView block={block} grid={grid} label={label} />);
    expect(screen.getByRole("cell", { name: "98,765" })).toBeTruthy();
    // Each row field, column field and value is a part the editor can select and drop on.
    const parts = (kind: string) =>
      [...document.querySelectorAll(`[data-part="${kind}"]`)].map(
        (e) => (e as HTMLElement).dataset.field,
      );
    expect(parts("row")).toEqual(["d:cat", "d:cat"]);
    expect(parts("crossColumn")).toEqual(["d:year"]);
    expect(parts("value")).toContain("m:qty");
    expect(screen.getByRole("columnheader", { name: "Category" }).dataset.part).toBe("row");
  });

  test("totals come from the totals queries; the column cap is reported", () => {
    const block = CrosstabBlockSchema.parse({
      tabId: "tab1",
      layout: L,
      id: "x",
      type: "crosstab",
      rows: ["d:cat"],
      columns: ["d:year"],
      measures: ["m:qty"],
      totals: { rows: true, columns: true, grand: true },
    });
    const grid = pivot(block, {
      main: result(
        ["d:cat", "d:year", "m:qty"],
        [
          ["Toys", 2023, 5],
          ["Toys", 2024, 10],
          ["Home", 2024, 10],
        ],
      ),
      rowTotals: result(
        ["d:cat", "m:qty"],
        [
          ["Toys", 15],
          ["Home", 10],
        ],
      ),
      colTotals: result(
        ["d:year", "m:qty"],
        [
          [2023, 5],
          [2024, 20],
        ],
      ),
      grand: result(["m:qty"], [[25]]),
    });
    render(<CrosstabView block={block} grid={grid} label={label} />);
    const rows = screen.getAllByRole("row");
    const cells = (r: HTMLElement) =>
      within(r)
        .queryAllByRole("cell")
        .map((c) => c.textContent);
    expect(cells(rows.at(-1) as HTMLElement)).toEqual(["5", "20", "25"]);
    expect(screen.getByRole("columnheader", { name: "Total" })).toBeTruthy();

    const wide = pivot(block, {
      main: result(
        ["d:cat", "d:year", "m:qty"],
        Array.from({ length: MAX_CROSSTAB_COLUMNS + 5 }, (_, i) => ["Toys", 1800 + i, 1]),
      ),
    });
    expect(wide.columnsTruncated).toBe(true);
    expect(wide.colKeys.length).toBe(MAX_CROSSTAB_COLUMNS);
    expect(wide.totalColumns).toBe(MAX_CROSSTAB_COLUMNS + 5);
  });

  test("paginates tall crosstabs while keeping the total row", async () => {
    const block = CrosstabBlockSchema.parse({
      tabId: "tab1",
      layout: L,
      id: "x",
      type: "crosstab",
      rows: ["d:cat"],
      columns: [],
      measures: ["m:qty"],
      totals: { rows: false, columns: false, grand: true },
    });
    const total = TABLE_PAGE_SIZE + 3;
    const grid = pivot(block, {
      main: result(
        ["d:cat", "m:qty"],
        Array.from({ length: total }, (_, i) => [`Cat ${i + 1}`, i + 1]),
      ),
      grand: result(["m:qty"], [[999]]),
    });
    const user = userEvent.setup();
    render(<CrosstabView block={block} grid={grid} label={label} />);
    // 1 header row + TABLE_PAGE_SIZE data rows + 1 grand total row
    expect(screen.getAllByRole("row")).toHaveLength(TABLE_PAGE_SIZE + 2);
    expect(screen.getByRole("cell", { name: "999" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getAllByRole("row")).toHaveLength(3 + 2);
    expect(screen.getByRole("rowheader", { name: `Cat ${total}` })).toBeTruthy();
    expect(screen.getByRole("cell", { name: "999" })).toBeTruthy();
  });
});

describe("Block errors", () => {
  test("each query error maps to a useful message", () => {
    const e = (code: string, details?: unknown) =>
      describeError(new ApiError(400, code, "raw", details), label);
    expect(
      e("invalid_query", {
        problems: [{ code: "incompatible", message: "m:qty can't be combined", itemId: "m:qty" }],
      }),
    ).toMatchObject({ details: ["Quantity can't be combined"] });
    expect(e("model_needs_review")).toMatchObject({ modelLink: true });
    expect(e("source_not_ready").modelLink).toBe(true);
    expect(e("query_timeout")).toMatchObject({
      retry: true,
      message: expect.stringContaining("too long"),
    });
    expect(e("busy")).toMatchObject({ retry: true });
    expect(e("query_too_large").message).toContain("top N");
    // The server's message names the limit; the same query would fail again, so no retry.
    expect(
      describeError(
        new ApiError(422, "query_out_of_memory", "It needs more than its limit of 512 MB"),
        label,
      ),
    ).toEqual({ message: "It needs more than its limit of 512 MB." });
    expect(describeError(new Error("net"), label).retry).toBe(true);
  });
});

test("a count of rows offers only Count; numbers offer every aggregation", async () => {
  const { aggregationChoices } = await import("./components/report/aggregation");
  const { fieldIndex } = await import("@quackui/report");
  const table = { alias: "s", schema: "main", table: "f" };
  const model = {
    tables: [],
    dimensions: [],
    joins: [],
    hierarchies: [],
    measures: [
      {
        id: "m:rows",
        label: "Sales count",
        table,
        column: null,
        aggregation: "count" as const,
        additivity: { kind: "additive" as const },
      },
      {
        id: "m:qty",
        label: "Quantity",
        table,
        column: "qty",
        aggregation: "sum" as const,
        additivity: { kind: "additive" as const },
      },
    ],
  };
  const b = TableBlockSchema.parse({
    tabId: "tab1",
    id: "t",
    type: "table",
    columns: ["m:rows", "m:qty"],
    layout: { x: 0, y: 0, w: 4, h: 4 },
  });
  const fields = fieldIndex(model, { "m:qty": "number" });
  expect(aggregationChoices(b, "m:rows", fields, model).map((c) => c.name)).toEqual(["Count"]);
  expect(aggregationChoices(b, "m:qty", fields, model).map((c) => c.name)).toEqual([
    "Sum",
    "Average",
    "Min",
    "Max",
    "Count",
    "Count distinct",
  ]);
});

test("a dimension offers None and its aggregations; choosing one and None round-trips", async () => {
  const { aggregationChoices, applyAggregation } = await import("./components/report/aggregation");
  const { fieldIndex } = await import("@quackui/report");
  const table = { alias: "s", schema: "main", table: "p" };
  const model = {
    tables: [],
    joins: [],
    hierarchies: [],
    measures: [],
    dimensions: [
      { id: "d:brand", label: "Brand", table, column: "brand", kind: "text" as const },
      { id: "d:price", label: "List price", table, column: "price", kind: "number" as const },
    ],
  };
  const fields = fieldIndex(model);
  const t = TableBlockSchema.parse({
    tabId: "tab1",
    id: "t",
    type: "table",
    columns: ["d:brand", "d:price"],
    layout: { x: 0, y: 0, w: 4, h: 4 },
  });
  const choices = aggregationChoices(t, "d:price", fields, model);
  expect(choices.map((c) => c.name)).toEqual([
    "None (each value)",
    "Sum",
    "Average",
    "Min",
    "Max",
    "Count",
    "Count distinct",
  ]);
  expect(choices.find((c) => c.checked)?.key).toBe("none");
  expect(aggregationChoices(t, "d:brand", fields, model).map((c) => c.key)).toEqual([
    "none",
    "min",
    "max",
    "count",
    "count_distinct",
  ]);
  const sum = choices.find((c) => c.key === "sum");
  const summed = sum && applyAggregation(t, "d:price", sum);
  if (!summed || summed.type !== "table") throw new Error("not applied");
  expect(summed.columns.map((c) => c.field)).toEqual(["d:brand", "d:price~sum"]);
  expect(fields.get("d:price~sum")?.label).toBe("List price (Sum)");
  const back = aggregationChoices(summed, "d:price~sum", fields, model);
  expect(back.find((c) => c.checked)?.key).toBe("sum");
  const none = back.find((c) => c.key === "none");
  const plain = none && applyAggregation(summed, "d:price~sum", none);
  expect(plain && plain.type === "table" && plain.columns.map((c) => c.field)).toEqual([
    "d:brand",
    "d:price",
  ]);
});

test("in the editor, a chart tags the split legend or individual measure legend items", () => {
  const data = result(
    ["d:year", "d:cat", "m:qty"],
    [
      [2023, "Toys", 5],
      [2024, "Home", 10],
    ],
  );
  const bySeries = ChartBlockSchema.parse({
    tabId: "tab1",
    layout: L,
    id: "c",
    type: "chart",
    category: "d:year",
    series: "d:cat",
    measures: ["m:qty"],
  });
  const view = render(
    <Chart
      type="column"
      data={chartData(bySeries, data)}
      title="T"
      parts={{ measures: ["m:qty"], bySeries: true }}
    />,
  );
  expect(screen.getByRole("list", { name: "Chart legend" }).dataset.part).toBe("legend");
  view.unmount();
  // Without a series dimension, each legend item is a value of its own.
  const two = ChartBlockSchema.parse({
    tabId: "tab1",
    layout: L,
    id: "c",
    type: "chart",
    category: "d:cat",
    measures: ["m:qty", "m:x"],
  });
  render(
    <Chart
      type="column"
      data={chartData(two, result(["d:cat", "m:qty", "m:x"], [["Toys", 1, 2]]))}
      title="U"
      parts={{ measures: ["m:qty", "m:x"], bySeries: false }}
    />,
  );
  const legend = screen.getByRole("list", { name: "Chart legend" });
  expect(legend.dataset.part).toBeUndefined();
  expect(
    within(legend)
      .getAllByRole("listitem")
      .map((li) => li.dataset.field),
  ).toEqual(["m:qty", "m:x"]);
});

describe("fixed headers", () => {
  const sticky = () => document.querySelector("thead")?.className.includes("sticky");

  test("a table's header stays in view unless the block turns it off", () => {
    const base = { tabId: "tab1", layout: L, id: "t", type: "table", columns: ["d:cat", "m:qty"] };
    const data = result(["d:cat", "m:qty"], [["Toys", 1]]);
    const view = render(<TableView block={TableBlockSchema.parse(base)} result={data} />);
    expect(sticky()).toBe(true);
    view.unmount();
    render(
      <TableView block={TableBlockSchema.parse({ ...base, fixedHeaders: false })} result={data} />,
    );
    expect(sticky()).toBe(false);
  });

  test("a crosstab's header stays in view unless the block turns it off", () => {
    const base = {
      tabId: "tab1",
      layout: L,
      id: "x",
      type: "crosstab",
      rows: ["d:cat"],
      columns: ["d:year"],
      measures: ["m:qty"],
    };
    const data = { main: result(["d:cat", "d:year", "m:qty"], [["Toys", 2024, 7]]) };
    const on = CrosstabBlockSchema.parse(base);
    const view = render(<CrosstabView block={on} grid={pivot(on, data)} label={label} />);
    expect(sticky()).toBe(true);
    view.unmount();
    const off = CrosstabBlockSchema.parse({ ...base, fixedHeaders: false });
    render(<CrosstabView block={off} grid={pivot(off, data)} label={label} />);
    expect(sticky()).toBe(false);
  });
});

describe("row options", () => {
  const cats = (n: number) => Array.from({ length: n }, (_, i) => [`Cat ${i + 1}`, i + 1]);
  const pager = () => screen.queryByRole("navigation", { name: "Table pages" });

  test("a table pages at its chosen size, or not at all", async () => {
    const base = { tabId: "tab1", layout: L, id: "t", type: "table", columns: ["d:cat", "m:qty"] };
    const data = result(["d:cat", "m:qty"], cats(120));
    const view = render(
      <TableView block={TableBlockSchema.parse({ ...base, pageSize: 50 })} result={data} />,
    );
    expect(screen.getAllByRole("row")).toHaveLength(50 + 1);
    expect(pager()?.textContent).toContain("Rows 1–50 of 120");
    expect(pager()?.textContent).toContain("1 / 3");
    await userEvent.setup().click(screen.getByRole("button", { name: "Next page" }));
    expect(pager()?.textContent).toContain("Rows 51–100 of 120");
    view.unmount();

    render(
      <TableView block={TableBlockSchema.parse({ ...base, pageSize: "all" })} result={data} />,
    );
    expect(screen.getAllByRole("row")).toHaveLength(120 + 1);
    expect(pager()).toBeNull();
  });

  test("a crosstab pages the same way", () => {
    const base = {
      tabId: "tab1",
      layout: L,
      id: "x",
      type: "crosstab",
      rows: ["d:cat"],
      measures: ["m:qty"],
    };
    const data = { main: result(["d:cat", "m:qty"], cats(600)) };
    const sized = CrosstabBlockSchema.parse({ ...base, pageSize: 100 });
    const view = render(<CrosstabView block={sized} grid={pivot(sized, data)} label={label} />);
    expect(screen.getAllByRole("row")).toHaveLength(100 + 1);
    expect(pager()?.textContent).toContain("Rows 1–100 of 600");
    view.unmount();

    const off = CrosstabBlockSchema.parse({ ...base, pageSize: "all" });
    const all = render(<CrosstabView block={off} grid={pivot(off, data)} label={label} />);
    expect(screen.getAllByRole("row")).toHaveLength(600 + 1);
    expect(pager()).toBeNull();
    all.unmount();

    // Saved before the option existed: 250 rows per page.
    const plain = CrosstabBlockSchema.parse(base);
    render(<CrosstabView block={plain} grid={pivot(plain, data)} label={label} />);
    expect(pager()?.textContent).toContain("Rows 1–250 of 600");
    expect(pager()?.textContent).toContain("1 / 3");
  });

  test("a cut crosstab says how many rows it shows and that totals cover all rows", () => {
    const base = {
      tabId: "tab1",
      layout: L,
      id: "x",
      type: "crosstab",
      rows: ["d:cat"],
      measures: ["m:qty"],
    };
    const main = result(["d:cat", "m:qty"], cats(40));
    const show = (block: object, grand?: QueryResult) => {
      const parsed = CrosstabBlockSchema.parse({ ...base, ...block });
      return render(
        <BlockResultView
          block={parsed}
          title="T"
          results={grand ? { main, grand } : { main }}
          label={label}
        />,
      );
    };
    const withTotals = show(
      { limit: 5, totals: { rows: false, columns: false, grand: true } },
      result(["m:qty"], [[820]]),
    );
    expect(screen.getAllByRole("rowheader", { name: /^Cat / })).toHaveLength(5);
    expect(screen.getByText(/Showing the first 5 of 40 rows; totals cover all rows/)).toBeTruthy();
    expect(screen.getByRole("cell", { name: "820" })).toBeTruthy();
    expect(pager()).toBeNull();
    withTotals.unmount();

    const noTotals = show({ limit: 5 });
    expect(screen.getByText(/Showing the first 5 of 40 rows ·/)).toBeTruthy();
    expect(screen.queryByText(/totals cover all rows/)).toBeNull();
    noTotals.unmount();

    show({ limit: 50 });
    expect(screen.queryByText(/Showing the first/)).toBeNull();
  });
});

describe("FieldTree", () => {
  const table = { alias: "retail", schema: "main", table: "sales" };
  const sure = { confidence: "sure" as const, reason: "declared", reviewed: false };
  const model = {
    tables: [{ id: "t:sales", ref: table, role: "fact", label: "Sales", inference: sure }],
    dimensions: [{ id: "d:cat", label: "Category", table, column: "category", kind: "text" }],
    measures: [],
    hierarchies: [],
    joins: [],
  } as unknown as ModelDefinition;

  test("collapsed folders are remembered under the tree's key", async () => {
    localStorage.clear();
    const user = userEvent.setup();
    const view = render(<FieldTree definition={model} stateKey="m1" />);
    expect(screen.getByText("Category")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Sales/ }));
    expect(screen.queryByText("Category")).toBeNull();
    view.unmount();

    // A reload or a return to the page: still collapsed.
    const again = render(<FieldTree definition={model} stateKey="m1" />);
    expect(screen.queryByText("Category")).toBeNull();
    expect(screen.getByRole("button", { name: /Sales/ }).getAttribute("aria-expanded")).toBe(
      "false",
    );
    again.unmount();

    // Another model's tree keeps its own state.
    render(<FieldTree definition={model} stateKey="m2" />);
    expect(screen.getByText("Category")).toBeTruthy();
  });
});
