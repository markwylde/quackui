import { afterEach, expect, test } from "bun:test";
import { CLIENT_WRITE_FEATURES, type ModelDefinition, type ReportFilter } from "@quackui/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { withoutIds } from "./components/report/canvas/Properties";
import { describeFilter, FilterDialog } from "./components/report/filters";
import { mockApi } from "./test/utils";

afterEach(() => cleanup());

const ref = { alias: "s", schema: "main", table: "f" };
const model: ModelDefinition = {
  tables: [{ id: "t:f", ref, role: "fact", label: "Sales" }],
  dimensions: [{ id: "d:brand", label: "Brand", table: ref, column: "brand", kind: "text" }],
  measures: [],
  joins: [],
  hierarchies: [],
};

function open(initial: ReportFilter) {
  const saved: ReportFilter[] = [];
  mockApi({});
  render(
    <QueryClientProvider client={new QueryClient()}>
      <FilterDialog
        open
        onClose={() => {}}
        initial={initial}
        model={model}
        modelId="44444444-4444-4444-8444-444444444444"
        allowPrompt
        onSave={(f) => saved.push(f)}
      />
    </QueryClientProvider>,
  );
  const user = userEvent.setup();
  return {
    saved,
    user,
    condition: (op: string) =>
      user.selectOptions(screen.getByRole("combobox", { name: "Condition" }), op),
    matchCase: () => screen.queryByRole("checkbox", { name: "Match case" }) as HTMLInputElement,
    save: () => user.click(screen.getByRole("button", { name: "Save filter" })),
  };
}

test("a new text search ignores case until Match case is ticked", async () => {
  const d = open({ id: "f", field: "d:brand", op: "in", values: [] });
  expect(d.matchCase()).toBeNull();
  await d.condition("contains");
  expect(d.matchCase().checked).toBe(false);
  await d.user.type(screen.getByRole("textbox", { name: "Brand value" }), "abc");
  await d.save();
  expect(d.saved.at(-1)).toEqual({
    id: "f",
    field: "d:brand",
    op: "contains",
    values: ["abc"],
    ignoreCase: true,
  });
  // The choice stays between the two text conditions.
  await d.condition("starts_with");
  expect(d.matchCase().checked).toBe(false);
  await d.user.click(d.matchCase());
  expect(d.matchCase().checked).toBe(true);
  await d.condition("contains");
  expect(d.matchCase().checked).toBe(true);
  await d.save();
  expect(d.saved.at(-1)).toEqual({ id: "f", field: "d:brand", op: "contains", values: ["abc"] });
});

test("a filter saved without the setting shows Match case ticked and saves unchanged", async () => {
  const old: ReportFilter = { id: "f", field: "d:brand", op: "contains", values: ["abc"] };
  const d = open(old);
  expect(d.matchCase().checked).toBe(true);
  await d.save();
  expect(d.saved.at(-1)).toEqual(old);
  await d.user.click(d.matchCase());
  await d.save();
  expect(d.saved.at(-1)).toEqual({ ...old, ignoreCase: true });
});

test("other conditions carry no case setting, and coming back starts ignoring case", async () => {
  const d = open({ id: "f", field: "d:brand", op: "starts_with", values: ["abc"] });
  expect(d.matchCase().checked).toBe(true);
  await d.condition("is_null");
  expect(d.matchCase()).toBeNull();
  await d.save();
  expect(d.saved.at(-1)).toEqual({ id: "f", field: "d:brand", op: "is_null", values: [] });
  await d.condition("contains");
  expect(d.matchCase().checked).toBe(false);
  // From a flagged text search to another condition: the setting goes.
  await d.condition("not_null");
  await d.save();
  expect(d.saved.at(-1)).toEqual({ id: "f", field: "d:brand", op: "not_null", values: [] });
});

test("a prompt keeps the setting", async () => {
  const d = open({ id: "f", field: "d:brand", op: "contains", values: ["abc"], ignoreCase: true });
  await d.user.click(screen.getByRole("checkbox", { name: "Ask the viewer (prompt)" }));
  expect(d.matchCase().checked).toBe(false);
  await d.save();
  expect(d.saved.at(-1)).toMatchObject({
    op: "contains",
    ignoreCase: true,
    prompt: { label: "Brand", required: false },
  });
});

test("the chip says when a filter ignores case, and the editor declares it can save them", () => {
  const f = { field: "d:brand", op: "contains" as const, values: ["abc"] };
  const label = () => "Brand";
  expect(describeFilter(f, label)).toBe("Brand contains abc");
  expect(describeFilter({ ...f, ignoreCase: true }, label)).toBe("Brand contains abc (any case)");
  expect(CLIENT_WRITE_FEATURES).toContain("caseInsensitiveFilters");
});

test("block filters keep their case setting when the zone changes", () => {
  expect(
    withoutIds([
      { id: "a", field: "d:brand", op: "contains", values: ["abc"], ignoreCase: true },
      { id: "b", field: "d:brand", op: "starts_with", values: ["x"] },
      { id: "c", field: "d:brand", op: "contains", values: ["y"], ignoreCase: false },
    ]),
  ).toEqual([
    { field: "d:brand", op: "contains", values: ["abc"], ignoreCase: true },
    { field: "d:brand", op: "starts_with", values: ["x"] },
    { field: "d:brand", op: "contains", values: ["y"] },
  ]);
});
