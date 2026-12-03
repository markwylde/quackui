import { afterEach, expect, test } from "bun:test";
import { chartData, pivot } from "@quackui/report";
import {
  ChartBlockSchema,
  CrosstabBlockSchema,
  type QueryResult,
  type ResultValue,
  TableBlockSchema,
  type ValueFormat,
} from "@quackui/shared";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { PrintCrosstab } from "./components/print/PrintCrosstab";
import { BlockResultView } from "./components/report/BlockView";
import { CrosstabView } from "./components/report/CrosstabView";
import { axisFormatter } from "./components/report/charts/legacyOptions";
import { rowTooltipText } from "./components/report/charts/TemplateChart";
import { FormatControl } from "./components/report/FormatControl";
import { TableView } from "./components/report/TableView";

afterEach(() => cleanup());

const LABELS: Record<string, string> = { "d:day": "Day", "d:cat": "Category", "m:net": "Net" };
const label = (id: string) => LABELS[id] ?? id;
const L = { x: 0, y: 0, w: 480, h: 240 };
const gbp: ValueFormat = { kind: "currency", currency: "GBP", decimals: 2 };
const month: ValueFormat = { kind: "date", unit: "month" };

/** A result whose columns carry model default formats. */
function result(
  ids: string[],
  rows: ResultValue[][],
  defaults: Record<string, ValueFormat> = {},
): QueryResult {
  return {
    columns: ids.map((id) => ({
      id,
      label: label(id),
      role: id.startsWith("m:") ? "measure" : "dimension",
      kind: id === "d:day" ? "date" : id === "d:cat" ? "text" : "number",
      type: "X",
      ...(defaults[id] ? { format: defaults[id] } : {}),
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
  };
}

test("a table column without its own format shows the model default; its own format wins", () => {
  const main = result(["d:cat", "m:net"], [["Toys", 1234.5]], { "m:net": gbp });
  const t = (columns: unknown[]) =>
    TableBlockSchema.parse({ tabId: "tab1", id: "t", layout: L, type: "table", columns });
  const view = render(<TableView block={t(["d:cat", "m:net"])} result={main} />);
  expect(within(view.container).getByRole("cell", { name: "£1,234.50" })).toBeTruthy();
  cleanup();
  render(
    <TableView
      block={t(["d:cat", { field: "m:net", format: { kind: "compact", decimals: 1 } }])}
      result={main}
    />,
  );
  expect(screen.getByRole("cell", { name: "1.2K" })).toBeTruthy();
});

test("crosstab and print crosstab cells, totals and headers use effective formats", () => {
  const main = result(
    ["d:cat", "d:day", "m:net"],
    [
      ["Toys", "2024-03-04", 1500],
      ["Toys", "2024-04-05", 2500],
    ],
    { "m:net": gbp },
  );
  const rowTotals = result(["d:cat", "m:net"], [["Toys", 4000]]);
  const b = CrosstabBlockSchema.parse({
    tabId: "tab1",
    id: "x",
    layout: L,
    type: "crosstab",
    rows: ["d:cat"],
    columns: ["d:day"],
    measures: ["m:net"],
    totals: { rows: true, columns: false, grand: false },
    fieldFormats: { "d:day": month },
  });
  const grid = pivot(b, { main, rowTotals });
  const live = render(<CrosstabView block={b} grid={grid} label={label} columns={main.columns} />);
  const heads = [...live.container.querySelectorAll("thead th")].map((th) => th.textContent);
  expect(heads).toContain("Mar 2024");
  expect(heads).toContain("Apr 2024");
  const cells = [...live.container.querySelectorAll("td")].map((td) => td.textContent);
  expect(cells).toEqual(["£1,500.00", "£2,500.00", "£4,000.00"]);
  cleanup();
  const print = render(
    <PrintCrosstab
      block={b}
      grid={grid}
      label={label}
      maxRows={100}
      width={800}
      columns={main.columns}
    />,
  );
  expect(print.container.textContent).toContain("Mar 2024");
  expect([...print.container.querySelectorAll("td")].map((td) => td.textContent)).toEqual([
    "£1,500.00",
    "£2,500.00",
    "£4,000.00",
  ]);
});

test("a chart's value axis follows its measures' shared format", () => {
  const main = result(
    ["d:cat", "m:net"],
    [
      ["Toys", 1_250_000],
      ["Home", 40],
    ],
    { "m:net": gbp },
  );
  const c = (fieldFormats?: object) =>
    ChartBlockSchema.parse({
      tabId: "tab1",
      id: "c",
      layout: L,
      type: "chart",
      chart: "column",
      category: "d:cat",
      measures: ["m:net"],
      ...(fieldFormats ? { fieldFormats } : {}),
    });
  const data = chartData(c(), main);
  expect(data.series[0]?.points[0]?.text).toBe("£1,250,000.00");
  expect(axisFormatter(data)(1_250_000)).toBe("£1.3M");
  const plain = chartData(c({ "m:net": { kind: "number", decimals: 0, thousands: true } }), main);
  expect(axisFormatter(plain)(1_250_000)).toBe("1.3M");
});

/** The Format control with its own state; each change is recorded. */
function Harness({
  kind,
  changes,
}: {
  kind: "number" | "date" | "text";
  changes: (ValueFormat | undefined)[];
}) {
  const [value, setValue] = useState<ValueFormat | undefined>();
  return (
    <FormatControl
      id="f"
      value={value}
      valueKind={kind}
      inherited={kind === "number" ? gbp : undefined}
      onChange={(next) => {
        changes.push(next);
        setValue(next);
      }}
    />
  );
}

test("the Format control offers kinds by value kind, names the default, and checks patterns", async () => {
  const changes: (ValueFormat | undefined)[] = [];
  const user = userEvent.setup();
  render(<Harness kind="date" changes={changes} />);
  const options = () =>
    within(screen.getByLabelText("Format"))
      .getAllByRole("option")
      .map((o) => o.textContent);
  expect(options()).toEqual(["Automatic", "Date"]);
  cleanup();
  render(<Harness kind="number" changes={changes} />);
  expect(options()).toEqual([
    "Automatic (Currency, GBP)",
    "Number",
    "Percent",
    "Currency",
    "Compact",
    "Custom",
  ]);
  await user.selectOptions(screen.getByLabelText("Format"), "custom");
  const pattern = screen.getByLabelText("Pattern");
  await user.clear(pattern);
  await user.type(pattern, "#,##0.0,,");
  await user.type(pattern, '"M"{Enter}');
  expect(changes.at(-1)).toEqual({ kind: "custom", pattern: '#,##0.0,,"M"' });
  await user.clear(pattern);
  await user.type(pattern, "0.##{Enter}");
  expect(screen.getByRole("alert").textContent).toBe(
    "A pattern needs a 0 before and after the decimal point",
  );
  expect(changes.at(-1)).toEqual({ kind: "custom", pattern: '#,##0.0,,"M"' });
  await user.selectOptions(screen.getByLabelText("Format"), "currency");
  await user.selectOptions(screen.getByLabelText("Currency"), "EUR");
  await user.clear(screen.getByLabelText("Decimals"));
  await user.type(screen.getByLabelText("Decimals"), "0{Enter}");
  expect(changes.at(-1)).toEqual({ kind: "currency", currency: "EUR", decimals: 0 });
  await user.selectOptions(screen.getByLabelText("Format"), "auto");
  expect(changes.at(-1)).toBeUndefined();
});

test("mixed formats on one axis keep compact numbers; each point keeps its own format", () => {
  const main = result(["d:cat", "m:net", "m:rate"], [["Toys", 1_250_000, 0.25]], {
    "m:net": gbp,
    "m:rate": { kind: "percent", decimals: 0 },
  });
  const c = ChartBlockSchema.parse({
    tabId: "tab1",
    id: "c",
    layout: L,
    type: "chart",
    chart: "column",
    category: "d:cat",
    measures: ["m:net", "m:rate"],
  });
  const data = chartData(c, main);
  expect(axisFormatter(data)(1_250_000)).toBe("1.3M");
  expect(data.series.map((s) => s.points[0]?.text)).toEqual(["£1,250,000.00", "25%"]);
});

test("a run shows the model defaults recorded with its results", () => {
  const t = TableBlockSchema.parse({
    tabId: "tab1",
    id: "t",
    layout: L,
    type: "table",
    columns: ["d:cat", "m:net"],
  });
  const recorded = result(["d:cat", "m:net"], [["Toys", 12345]], { "m:net": gbp });
  const { container } = render(
    <BlockResultView block={t} title="T" label={label} results={{ main: recorded }} />,
  );
  expect(within(container).getByRole("cell", { name: "£12,345.00" })).toBeTruthy();
});

test("a template chart's tooltip shows each field in its effective format", () => {
  const main = result(["d:cat", "m:net"], [["Toys", 12345]], { "m:net": gbp });
  const scatter = ChartBlockSchema.parse({
    tabId: "tab1",
    id: "c",
    layout: L,
    type: "chart",
    chart: "scatter",
    category: "d:cat",
    measures: ["m:net"],
  });
  expect(rowTooltipText(scatter, main, ["Toys", 12345])).toBe("Category: Toys · Net: £12,345.00");
});
