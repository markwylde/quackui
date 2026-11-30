import { afterEach, expect, test } from "bun:test";
import type { FilterOp, FilterValue } from "@quackui/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { parseOne, ValuesInput } from "./components/report/filters";

afterEach(() => cleanup());

type Field = Parameters<typeof ValuesInput>[0]["field"];
const BIG = "9007199254740993";

test("a typed number keeps the digits a number can't hold", () => {
  for (const [typed, value] of [
    ["5", 5],
    [BIG, BIG],
    [`-${BIG}`, `-${BIG}`],
    [` +00${BIG} `, BIG],
    ["9007199254740991", Number.MAX_SAFE_INTEGER],
    ["9007199254740991.1", "9007199254740991.1"],
    ["12345678901234.5678", "12345678901234.5678"],
    ["9007199254740993.", BIG],
    [".12345678901234567", "0.12345678901234567"],
    [`+-${BIG}`, `+-${BIG}`],
    [".5", 0.5],
    ["0.5", 0.5],
    ["1e20", 1e20],
    ["abc", "abc"],
  ] as const)
    expect([typed, parseOne("number", typed)]).toEqual([typed, value]);
  expect(parseOne("text", BIG)).toBe(BIG);
  expect(parseOne("number", " ")).toBeUndefined();
});

test("a value set from elsewhere replaces digits typed for another", () => {
  const props = {
    modelId: "m",
    field: { id: "d:id", label: "Id", role: "dimension", kind: "number" } as Field,
    op: "eq" as const,
    onChange: () => {},
  };
  const at = (values: FilterValue[]) => (
    <QueryClientProvider client={client}>
      <ValuesInput {...props} values={values} />
    </QueryClientProvider>
  );
  const client = new QueryClient();
  const { rerender } = render(at([]));
  type("Id value", BIG);
  rerender(at([BIG]));
  // The number nearest to the typed text.
  rerender(at([9007199254740992]));
  expect((screen.getByLabelText("Id value") as HTMLInputElement).value).toBe("9007199254740992");
});

function Inputs(p: { op: FilterOp; initial?: FilterValue[]; seen: (v: FilterValue[]) => void }) {
  const [values, setValues] = useState(p.initial ?? []);
  return (
    <ValuesInput
      modelId="m"
      field={{ id: "d:id", label: "Id", role: "dimension", kind: "number" } as Field}
      op={p.op}
      values={values}
      onChange={(v) => {
        setValues(v);
        p.seen(v);
      }}
    />
  );
}

const show = (op: FilterOp, initial?: FilterValue[]) => {
  let last: FilterValue[] = [];
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Inputs op={op} initial={initial} seen={(v) => (last = v)} />
    </QueryClientProvider>,
  );
  return () => last;
};
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

test("the filter inputs keep a large number, typed and reopened", () => {
  const single = show("gt");
  type("Id value", BIG);
  expect(single()).toEqual([BIG]);
  expect((screen.getByLabelText("Id value") as HTMLInputElement).value).toBe(BIG);
  for (const typed of ["12345678901234.0", "0.0000001"]) {
    type("Id value", typed);
    expect((screen.getByLabelText("Id value") as HTMLInputElement).value).toBe(typed);
  }
  cleanup();
  show("eq", ["Infinity"]);
  expect((screen.getByLabelText("Id value") as HTMLInputElement).value).toBe("Infinity");
  cleanup();
  const range = show("between", [1, BIG]);
  expect((screen.getByLabelText("Id to") as HTMLInputElement).value).toBe(BIG);
  type("Id from", "9007199254740992");
  expect(range()).toEqual(["9007199254740992", BIG]);
  cleanup();
  const list = show("in", [BIG]);
  expect((screen.getByLabelText("Id values") as HTMLInputElement).value).toBe(BIG);
  type("Id values", `5, ${BIG}`);
  expect(list()).toEqual([5, BIG]);
});
