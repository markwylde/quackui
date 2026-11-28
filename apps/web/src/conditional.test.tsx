import { afterEach, describe, expect, mock, test } from "bun:test";
import { conditionalCss, crosstabFormatters, pivot } from "@quackui/report";
import {
  type Conditional,
  CrosstabBlockSchema,
  type HighlightRule,
  type QueryResult,
  type ResultValue,
  TableBlockSchema,
} from "@quackui/shared";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { inspectTableRendering } from "./browser/report-rendering";
import { BlockResultView } from "./components/report/BlockView";
import { CrosstabView } from "./components/report/CrosstabView";
import { ConditionalEditor } from "./components/report/canvas/ConditionalEditor";
import { TableView } from "./components/report/TableView";

afterEach(() => cleanup());

const LABELS: Record<string, string> = { "d:cat": "Category", "d:year": "Year", "m:qty": "Qty" };
const label = (id: string) => LABELS[id] ?? id;
const L = { x: 0, y: 0, w: 480, h: 240 };
const loss: HighlightRule = {
  id: "r1",
  op: "lt",
  values: [0],
  tone: "negative",
  apply: "fill",
  bold: false,
  icon: "down",
  note: "Loss",
};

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
  };
}

const table = (conditional: object, extra: object = {}) =>
  TableBlockSchema.parse({
    tabId: "tab1",
    id: "t",
    layout: L,
    type: "table",
    columns: ["d:cat", { field: "m:qty", conditional }],
    ...extra,
  });

test("the stylesheet holds the palette's tokens for both themes", async () => {
  const css = await Bun.file(new URL("./conditional.css", import.meta.url)).text();
  expect(css.slice(css.indexOf(":root"))).toBe(conditionalCss());
});

describe("rendering", () => {
  test("a rule shows its fill, icon, bold and note; others stay plain", () => {
    render(
      <TableView
        block={table({ rules: [{ ...loss, bold: true }] })}
        result={result(
          ["d:cat", "m:qty"],
          [
            ["Toys", -5],
            ["Home", 7],
            ["Pets", null],
          ],
        )}
      />,
    );
    const hit = screen.getByRole("cell", { name: /-5/ });
    expect(hit.dataset).toMatchObject({ rule: "r1", tone: "negative", bold: "bold" });
    expect(hit.getAttribute("style")).toContain("--cf-negative-fill");
    expect(hit.querySelector('[data-icon="down"]')?.getAttribute("aria-hidden")).toBe("true");
    expect(hit.textContent).toBe("-5 (Loss)");
    expect(within(hit).getByTitle("Loss")).toBeTruthy();
    const plain = screen.getByRole("cell", { name: "7" });
    expect(plain.dataset.cf).toBeUndefined();
    expect(plain.textContent).toBe("7");
  });

  test("without a note the condition is told; text colour has no fill; a bold empty cell shows", () => {
    render(
      <TableView
        block={table({
          rules: [
            { id: "a", op: "lt", values: [0], tone: "warning", apply: "text", bold: true },
            { id: "b", op: "is_empty", tone: "neutral", bold: true },
          ],
        })}
        result={result(
          ["d:cat", "m:qty"],
          [
            ["Toys", -5],
            ["Pets", null],
          ],
        )}
      />,
    );
    const hit = screen.getByRole("cell", { name: /-5/ });
    expect(hit.textContent).toBe("-5 (Less than 0)");
    expect(hit.getAttribute("style")).toContain("--cf-warning-text");
    expect(hit.getAttribute("style")).not.toContain("background");
    expect(screen.getByRole("cell", { name: /Is empty/ }).textContent).toBe("– (Is empty)");
  });

  test("equal values keep their scale colour on every page", async () => {
    const user = userEvent.setup();
    const rows: ResultValue[][] = Array.from({ length: 20 }, (_, i) => [`R${i}`, i % 10]);
    rows[19] = ["Last", 90];
    const { container } = render(
      <TableView
        block={table({ rules: [], scale: { scheme: "blue" } }, { pageSize: 10 })}
        result={result(["d:cat", "m:qty"], rows)}
      />,
    );
    const step = (row: string) =>
      within(screen.getByRole("cell", { name: row }).closest("tr") as HTMLElement).getAllByRole(
        "cell",
      )[1]?.dataset.step;
    const first = step("R5");
    expect(container.querySelectorAll("[data-scale=blue]")).toHaveLength(10);
    await user.click(screen.getByRole("button", { name: "Next page" }));
    expect(step("R15")).toBe(first as string);
    expect(step("Last")).toBe("8");
  });

  test("crosstab totals take rules only when included, and never the scale", () => {
    const main = result(
      ["d:cat", "d:year", "m:qty"],
      [
        ["Toys", 2024, -5],
        ["Home", 2024, 9],
      ],
    );
    const rowTotals = result(
      ["d:cat", "m:qty"],
      [
        ["Toys", -5],
        ["Home", 9],
      ],
    );
    const grand = result(["m:qty"], [[4]]);
    const view = (includeTotals: boolean) => {
      const b = CrosstabBlockSchema.parse({
        tabId: "tab1",
        id: "x",
        layout: L,
        type: "crosstab",
        rows: ["d:cat"],
        columns: ["d:year"],
        measures: ["m:qty"],
        measureFormats: {
          "m:qty": { rules: [{ ...loss, bold: true }], scale: { scheme: "green" }, includeTotals },
        },
      });
      const grid = pivot(b, { main, rowTotals, grand });
      return render(
        <CrosstabView
          block={b}
          grid={grid}
          label={label}
          formatters={crosstabFormatters(b, main, grid)}
        />,
      ).container;
    };
    let c = view(false);
    expect(c.querySelectorAll("[data-rule]")).toHaveLength(1);
    expect(c.querySelectorAll("[data-scale]")).toHaveLength(1);
    cleanup();
    c = view(true);
    expect([...c.querySelectorAll<HTMLElement>("[data-rule]")].map((e) => e.dataset.bold)).toEqual([
      "bold",
      "black",
    ]);
    expect(c.querySelectorAll("[data-scale]")).toHaveLength(1);
  });

  test("a recorded block (run history) shows its own formatting", () => {
    const { container } = render(
      <BlockResultView
        block={table({ rules: [loss] })}
        title="T"
        label={label}
        results={{ main: result(["d:cat", "m:qty"], [["Toys", -5]]) }}
      />,
    );
    expect(container.querySelector("[data-rule=r1]")).toBeTruthy();
  });

  test("rendered inspection reports matched rules and tones", () => {
    const { container } = render(
      <TableView
        block={table({ rules: [loss], scale: { scheme: "blue" } })}
        result={result(
          ["d:cat", "m:qty"],
          [
            ["Toys", -5],
            ["Home", 7],
          ],
        )}
      />,
    );
    const scroll = container.querySelector("[data-report-table-viewport]") as HTMLElement;
    Object.defineProperty(scroll, "clientHeight", { value: 200 });
    expect(inspectTableRendering(container)).toMatchObject({
      state: "ready",
      formatting: [
        { row: 0, column: 1, field: "m:qty", text: "-5", ruleId: "r1", tone: "negative" },
        { row: 1, column: 1, field: "m:qty", text: "7", scale: { scheme: "blue", step: 8 } },
      ],
    });
  });
});

type EditorProps = Parameters<typeof ConditionalEditor>[0];
function Host({
  onEdit,
  conditional,
  ...props
}: Partial<EditorProps> & { onEdit: EditorProps["onChange"] }) {
  const [value, setValue] = useState<Conditional | undefined>(conditional);
  return (
    <ConditionalEditor
      kind="number"
      totals={false}
      {...props}
      conditional={value}
      onChange={(c) => {
        onEdit(c);
        setValue(c);
      }}
    />
  );
}

describe("editor", () => {
  function edit(props: Partial<EditorProps> = {}) {
    const onChange = mock((_c: Conditional) => {});
    render(<Host {...props} onEdit={onChange} />);
    return { onChange, last: () => onChange.mock.calls.at(-1)?.[0] };
  }

  test("by keyboard: add, change the condition, reorder keeping focus, and remove", async () => {
    const user = userEvent.setup();
    const { last, onChange } = edit();
    screen.getByRole("button", { name: "Add rule" }).focus();
    await user.keyboard("{Enter}{Enter}");
    expect(last()?.rules.map((r) => r.id)).toEqual(["r1", "r2"]);
    const value = screen.getByLabelText("Rule 2 value");
    await user.clear(value);
    await user.type(value, "100{Enter}");
    expect(last()?.rules[1]).toMatchObject({ op: "lt", values: [100] });
    const up = screen.getByRole("button", { name: "Move Rule 2 up" });
    up.focus();
    await user.keyboard("{Enter}");
    expect(last()?.rules.map((r) => r.id)).toEqual(["r2", "r1"]);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Move Rule 1 down");
    expect(screen.getAllByTestId("rule-preview")[0]?.textContent).toContain("Less than 100");
    const calls = onChange.mock.calls.length;
    screen.getByRole("button", { name: "Remove Rule 2" }).focus();
    await user.keyboard("{Enter}");
    expect(last()?.rules.map((r) => r.id)).toEqual(["r2"]);
    expect(onChange.mock.calls.length).toBe(calls + 1);
  });

  test("removing both icon and bold is refused, saying why", async () => {
    const user = userEvent.setup();
    const { onChange } = edit({ conditional: { rules: [loss] } });
    await user.selectOptions(screen.getByLabelText("Rule 1 icon"), "none");
    expect(onChange).not.toHaveBeenCalled();
    expect((screen.getByLabelText("Rule 1 icon") as HTMLSelectElement).value).toBe("down");
    expect(screen.getByRole("alert").textContent).toContain("icon or bold");
    await user.click(screen.getByLabelText("Rule 1 bold"));
    await user.selectOptions(screen.getByLabelText("Rule 1 icon"), "none");
    expect(onChange.mock.calls.at(-1)?.[0].rules[0]).toMatchObject({ bold: true });
    expect(onChange.mock.calls.at(-1)?.[0].rules[0]).not.toHaveProperty("icon");
    await user.click(screen.getByLabelText("Rule 1 bold"));
    expect(screen.getByRole("alert").textContent).toContain("icon or bold");
    expect((screen.getByLabelText("Rule 1 bold") as HTMLInputElement).checked).toBe(true);
  });

  test("a condition without its value waits, then applies once", async () => {
    const user = userEvent.setup();
    const { onChange, last } = edit({ conditional: { rules: [loss] } });
    await user.selectOptions(screen.getByLabelText("Rule 1 condition"), "between");
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("Enter a number");
    await user.type(screen.getByLabelText("Rule 1 to"), "nope{Enter}");
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Rule 1 to").getAttribute("maxlength")).toBe("200");
    await user.clear(screen.getByLabelText("Rule 1 to"));
    await user.type(screen.getByLabelText("Rule 1 to"), "-5{Enter}");
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("lower end first");
    await user.clear(screen.getByLabelText("Rule 1 to"));
    await user.type(screen.getByLabelText("Rule 1 to"), "9007199254740993{Enter}");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(last()?.rules[0]).toMatchObject({ op: "between", values: [0, "9007199254740993"] });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("percent columns edit the displayed unit and store the underlying value", async () => {
    const user = userEvent.setup();
    const { last } = edit({
      conditional: { rules: [{ ...loss, op: "lt", values: [0.1] }] },
      format: { kind: "percent", decimals: 1 },
    });
    const value = screen.getByLabelText("Rule 1 value (%)") as HTMLInputElement;
    expect(value.value).toBe("10");
    await user.clear(value);
    await user.type(value, "12.5{Enter}");
    expect(last()?.rules[0]?.values).toEqual([0.125]);
    expect(screen.getByTestId("rule-preview").textContent).toContain("Less than 12.5%");
  });

  test("scales: scheme, ends, midpoint and bad ends", async () => {
    const user = userEvent.setup();
    const { last, onChange } = edit();
    await user.selectOptions(screen.getByLabelText("Colour scale"), "red-green");
    expect(last()).toEqual({ rules: [], scale: { scheme: "red-green" } });
    expect(screen.getByTestId("scale-preview").children).toHaveLength(9);
    await user.type(screen.getByLabelText("Midpoint"), "10{Enter}");
    expect(last()?.scale).toEqual({ scheme: "red-green", mid: 10 });
    const n = onChange.mock.calls.length;
    await user.type(screen.getByLabelText("High end"), "5{Enter}");
    expect(onChange.mock.calls.length).toBe(n);
    expect(screen.getByRole("alert").textContent).toContain("above the midpoint");
    await user.selectOptions(screen.getByLabelText("Colour scale"), "blue");
    expect(last()?.scale).toEqual({ scheme: "blue" });
    await user.selectOptions(screen.getByLabelText("Colour scale"), "none");
    expect(last()).toEqual({ rules: [] });
  });

  test("text columns offer text conditions and no scale; crosstabs may include totals", async () => {
    const user = userEvent.setup();
    edit({ kind: "text", conditional: { rules: [{ ...loss, op: "contains", values: ["a"] }] } });
    expect(
      within(screen.getByLabelText("Rule 1 condition"))
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Equals", "Not equals", "Contains", "Starts with", "Is empty", "Is not empty"]);
    expect(screen.queryByLabelText("Colour scale")).toBeNull();
    cleanup();
    const { last } = edit({ totals: true, conditional: { rules: [loss] } });
    await user.click(screen.getByLabelText("Apply rules to totals"));
    expect(last()?.includeTotals).toBe(true);
  });
});
