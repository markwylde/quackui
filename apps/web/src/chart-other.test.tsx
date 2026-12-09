import { afterEach, describe, expect, test } from "bun:test";
import { chartData } from "@quackui/report";
import { ChartBlockSchema, type QueryResult, type ResultValue } from "@quackui/shared";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BlockResultView } from "./components/report/BlockView";
import { Chart } from "./components/report/charts/Chart";
import { rowTooltipText, TemplateChart } from "./components/report/charts/TemplateChart";

afterEach(() => cleanup());

const L = { x: 0, y: 0, w: 480, h: 240 };
const label = (id: string) => (id === "d:cat" ? "Category" : id === "m:qty" ? "Quantity" : id);

function result(rows: ResultValue[][], extra: Partial<QueryResult> = {}): QueryResult {
  return {
    columns: [
      { id: "d:cat", label: "Category", role: "dimension", kind: "text", type: "X" },
      { id: "m:qty", label: "Quantity", role: "measure", kind: "number", type: "X" },
    ],
    rows,
    rowCount: rows.length,
    truncated: false,
    sql: "",
    params: [],
    durationMs: 1,
    cached: false,
    modelVersion: 1,
    ranAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  } as QueryResult;
}

const block = ChartBlockSchema.parse({
  tabId: "tab1",
  layout: L,
  id: "c",
  type: "chart",
  chart: "column",
  category: "d:cat",
  measures: ["m:qty"],
});

test("Other is drawn last with what it combines, and nothing drills from it", () => {
  const folded = result(
    [
      ["Toys", 15],
      [null, 40],
      ["Home", 10],
    ],
    { folds: [{ field: "d:cat", rows: [{ row: 1, values: 7 }] }] },
  );
  const data = chartData(block, folded);
  expect(data.categories.map((c) => c.label)).toEqual(["Toys", "Home", "Other"]);
  render(<Chart type="column" data={data} title="T" drill={{ can: true, onDrill: () => {} }} />);
  const fig = screen.getByRole("figure", { name: "T" });
  expect(within(fig).getByText("Other combines 7 more categories.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Drill into Home" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Drill into Other/ })).toBeNull();
});

test("a chart the server cut says there's too much data instead of drawing part of it", () => {
  const cut = result(
    [
      ["Toys", 15],
      [null, 40],
    ],
    { truncated: true, folds: [{ field: "d:cat", rows: [{ row: 1, values: 3 }] }] },
  );
  render(<BlockResultView block={block} title="T" results={{ main: cut }} label={label} />);
  expect(
    screen.getByText("Too much data to draw this chart. Add filters to narrow it."),
  ).toBeTruthy();
  expect(screen.queryByText(/Data incomplete/)).toBeNull();
  expect(screen.queryByRole("figure")).toBeNull();
});

test("a whole result with Other draws, with no incomplete-data warning", () => {
  const whole = result(
    [
      ["Toys", 15],
      [null, 40],
    ],
    { folds: [{ field: "d:cat", rows: [{ row: 1, values: 3 }] }] },
  );
  render(<BlockResultView block={block} title="T" results={{ main: whole }} label={label} />);
  expect(screen.queryByText(/Too much data/)).toBeNull();
  expect(screen.queryByText(/Data incomplete/)).toBeNull();
  expect(screen.getByRole("figure")).toBeTruthy();
});

describe("template charts", () => {
  const doughnut = ChartBlockSchema.parse({
    tabId: "tab1",
    layout: L,
    id: "d",
    type: "chart",
    chart: "doughnut",
    bindings: {
      category: [{ id: "slice", field: "d:cat" }],
      values: [{ id: "size", field: "m:qty" }],
    },
  });
  const folded = result(
    [
      ["Toys", 15],
      ["Home", 10],
      [null, 40],
    ],
    { folds: [{ field: "d:cat", rows: [{ row: 2, values: 7 }] }] },
  );

  test("the tooltip names Other and what it combines; other rows are unchanged", () => {
    expect(rowTooltipText(doughnut, folded, folded.rows[2] as ResultValue[])).toBe(
      "Category: Other (7 categories) · Quantity: 40",
    );
    expect(rowTooltipText(doughnut, folded, folded.rows[0] as ResultValue[])).toBe(
      "Category: Toys · Quantity: 15",
    );
  });

  test("the data view shows Other with its count, and nothing drills from it", async () => {
    const hits: ResultValue[] = [];
    render(
      <TemplateChart
        block={doughnut}
        result={folded}
        title="T"
        drill={{ can: () => true, drill: (_, value) => void hits.push(value) }}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Show chart data" }));
    const table = screen.getByRole("table");
    expect(within(table).getByText(/^Other \(7 categories\)/)).toBeTruthy();
    expect(within(table).queryByTitle(/^Drill into Other/)).toBeNull();
    await user.click(within(table).getByTitle("Drill into Toys"));
    expect(hits).toEqual(["Toys"]);
  });
});
