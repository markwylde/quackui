import { afterEach, describe, expect, mock, test } from "bun:test";
import type { Calculation, ModelDefinition } from "@quackui/shared";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CalculationEditor } from "./components/model/CalculationEditor";
import { FieldTree } from "./components/model/FieldTree";

afterEach(() => cleanup());

const table = { alias: "s", schema: "main", table: "sales" };
const model: ModelDefinition = {
  tables: [{ id: "t:s", ref: table, label: "Sales", role: "fact" }],
  joins: [],
  hierarchies: [],
  dimensions: [{ id: "d:region", label: "Region", table, column: "region", kind: "text" }],
  measures: [
    {
      id: "m:net",
      label: "Net amount",
      table,
      column: "net",
      aggregation: "sum",
      additivity: { kind: "additive" },
    },
    {
      id: "m:qty",
      label: "Quantity",
      table,
      column: "qty",
      aggregation: "sum",
      additivity: { kind: "additive" },
    },
  ],
  calculations: [
    { id: "mc:per_unit", label: "Net per unit", role: "measure", formula: "[m:net] / [m:qty]" },
  ],
};

function editor(props: Partial<Parameters<typeof CalculationEditor>[0]> = {}) {
  const onSave = mock((_c: Calculation): string | undefined => undefined);
  const onClose = mock(() => {});
  render(
    <CalculationEditor model={model} scope="report" onSave={onSave} onClose={onClose} {...props} />,
  );
  return { onSave, onClose };
}

describe("calculation editor", () => {
  test("checks as you type and saves ids from labels with the keyboard", async () => {
    const user = userEvent.setup();
    const { onSave } = editor();
    await user.type(screen.getByLabelText("Name"), "Margin %");
    const formula = screen.getByLabelText("Formula");
    await user.type(formula, "[[Net amount] / ");
    expect(screen.getByRole("status").textContent).toContain("Expected");
    expect(
      (screen.getByRole("button", { name: "Add calculation" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    await user.type(formula, "[[Quantity] * 100");
    expect(screen.getByRole("status").textContent).toBe("Measure · Number");
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0]?.[0]).toEqual({
      id: "rc:margin",
      label: "Margin %",
      role: "measure",
      formula: "[m:net] / [m:qty] * 100",
    });
  });

  test("names unknown fields and refuses a label already used", async () => {
    const user = userEvent.setup();
    editor();
    await user.type(screen.getByLabelText("Name"), "region");
    await user.type(screen.getByLabelText("Formula"), "[[Gone]");
    expect(screen.getByRole("status").textContent).toContain("Gone");
    expect(screen.getByRole("button", { name: "Add calculation" }).getAttribute("title")).toContain(
      'Another field is already called "region"',
    );
  });

  test("shows the editor's refusal, such as a calculation in use", async () => {
    const user = userEvent.setup();
    const initial: Calculation = {
      id: "rc:x",
      label: "X",
      role: "measure",
      formula: "[m:qty]",
    };
    const { onClose } = editor({
      initial,
      others: [initial],
      onDelete: () => "X is used by Main",
    });
    expect((screen.getByLabelText("Formula") as HTMLTextAreaElement).value).toBe("[Quantity]");
    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(screen.getByRole("alert").textContent).toContain("X is used by Main");
    expect(onClose).not.toHaveBeenCalled();
  });

  test("offers the date and text functions in the function list", async () => {
    const user = userEvent.setup();
    editor();
    const list = screen.getByLabelText("Insert a function") as HTMLSelectElement;
    const names = [...list.options].map((o) => o.value);
    for (const f of [
      "date_trunc",
      "date_add",
      "weekday",
      "iso_week",
      "iso_year",
      "replace",
      "left",
      "right",
    ])
      expect(names).toContain(f);
    await user.selectOptions(list, "date_trunc");
    expect((screen.getByLabelText("Formula") as HTMLTextAreaElement).value).toBe("date_trunc(");
  });

  test("read-only shows the formula with labels and no way to save", () => {
    editor({ scope: "model", initial: model.calculations?.[0], readOnly: true });
    expect((screen.getByLabelText("Formula") as HTMLTextAreaElement).value).toBe(
      "[Net amount] / [Quantity]",
    );
    expect((screen.getByLabelText("Formula") as HTMLTextAreaElement).readOnly).toBe(true);
    expect(screen.queryByRole("button", { name: /Save|Add/ })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Close" })).toHaveLength(2);
  });
});

describe("field tree", () => {
  test("lists model and report calculations with a calculated marker", async () => {
    const user = userEvent.setup();
    const opened = mock((_c: Calculation) => {});
    const added = mock(() => {});
    render(
      <FieldTree
        definition={model}
        calculations={[{ id: "rc:band", label: "Band", role: "dimension", formula: '"A"' }]}
        onCalculation={opened}
        addCalculation={added}
      />,
    );
    expect(screen.getAllByLabelText("Calculated")).toHaveLength(2);
    expect(screen.getByText("Model measure")).toBeTruthy();
    expect(screen.getByText("Report dimension")).toBeTruthy();
    // Keyboard: Tab to the calculation and open it with Enter.
    screen.getByRole("button", { name: /Net per unit/ }).focus();
    await user.keyboard("{Enter}");
    expect(opened.mock.calls[0]?.[0].id).toBe("mc:per_unit");
    await user.click(screen.getByRole("button", { name: /New calculation/ }));
    expect(added).toHaveBeenCalled();
  });
});

describe("model edits", () => {
  test("removing a table or source keeps calculations, to be flagged rather than lost", async () => {
    const { removeAlias, removeTable } = await import("./components/model/edit");
    expect(removeTable(model, "t:s").calculations).toEqual(model.calculations);
    expect(removeAlias(model, "s").calculations).toEqual(model.calculations);
  });
});
