import { afterEach, describe, expect, test } from "bun:test";
import type { Aggregate, ModelDefinition } from "@quackui/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { AggregatesDialog } from "./components/model/AggregatesDialog";
import { aggregateChoices, reduction } from "./components/model/aggregates";
import { mockApi } from "./test/utils";

afterEach(() => cleanup());

const MODEL = "44444444-4444-4444-8444-444444444444";
const AGG = "77777777-7777-4777-8777-777777777777";
const ref = (table: string) => ({ alias: "r", schema: "main", table });
const measure = (id: string, label: string, table: string) => ({
  id,
  label,
  table: ref(table),
  column: "x",
  aggregation: "sum",
  additivity: { kind: "additive" },
});
const def = {
  tables: [
    { id: "t1", ref: ref("sales"), label: "Sales", role: "fact" },
    { id: "t2", ref: ref("returns"), label: "Returns", role: "fact" },
    { id: "t3", ref: ref("store"), label: "Store", role: "dimension" },
    { id: "t4", ref: ref("region"), label: "Region", role: "dimension" },
    { id: "t5", ref: ref("web"), label: "Web", role: "dimension" },
  ],
  dimensions: [
    { id: "d:channel", label: "Channel", table: ref("sales"), column: "c", kind: "text" },
    { id: "d:store", label: "Store name", table: ref("store"), column: "n", kind: "text" },
    { id: "d:region", label: "Region name", table: ref("region"), column: "n", kind: "text" },
    { id: "d:page", label: "Page", table: ref("web"), column: "p", kind: "text" },
  ],
  measures: [
    measure("m:net", "Net amount", "sales"),
    measure("m:qty", "Quantity", "sales"),
    measure("m:ret", "Returned", "returns"),
  ],
  joins: [
    {
      id: "j1",
      from: { table: ref("sales"), columns: ["s"] },
      to: { table: ref("store"), columns: ["s"] },
    },
    {
      id: "j2",
      from: { table: ref("store"), columns: ["r"] },
      to: { table: ref("region"), columns: ["r"] },
    },
    {
      id: "j3",
      from: { table: ref("returns"), columns: ["s"] },
      to: { table: ref("store"), columns: ["s"] },
    },
  ],
  hierarchies: [],
  calculations: [],
} as unknown as ModelDefinition;

const aggregate = (over: Partial<Aggregate> = {}): Aggregate => ({
  id: AGG,
  modelId: MODEL,
  label: "Sales by store",
  table: ref("sales"),
  grain: ["d:store"],
  measures: ["m:net"],
  enabled: true,
  autoRefresh: true,
  status: "ready",
  building: false,
  problems: [],
  lastBuild: { builtAt: new Date().toISOString(), rows: 40_000, bytes: 2048, factRows: 12_000_000 },
  lastError: null,
  hits: 3,
  lastUsedAt: new Date().toISOString(),
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  ...over,
});

function wrap(node: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
}
const dialog = () =>
  wrap(
    <AggregatesDialog model={{ id: MODEL, name: "Retail" }} definition={def} onClose={() => {}} />,
  );

describe("Aggregates", () => {
  test("the form offers dimensions the fact's joins reach and the fact's own measures", () => {
    const sales = aggregateChoices(def, ref("sales"));
    expect(sales.grain.map((g) => g.table)).toEqual(["Sales", "Store", "Region"]);
    expect(sales.grain.flatMap((g) => g.dimensions.map((d) => d.id))).toEqual([
      "d:channel",
      "d:store",
      "d:region",
    ]);
    expect(sales.measures.map((m) => m.id)).toEqual(["m:net", "m:qty"]);
    const returns = aggregateChoices(def, ref("returns"));
    expect(returns.grain.flatMap((g) => g.dimensions.map((d) => d.id))).toEqual([
      "d:store",
      "d:region",
    ]);
    expect(returns.measures.map((m) => m.id)).toEqual(["m:ret"]);
  });

  test("reduction reads as rows against fact rows", () => {
    expect(reduction(40_000, 12_000_000)).toBe("40,000 of 12,000,000 rows (0.3%)");
    expect(reduction(5, null)).toBe("5 rows");
  });

  test("lists aggregates with status, reduction and use", async () => {
    mockApi({
      [`GET /api/models/${MODEL}/aggregates`]: {
        body: {
          aggregates: [
            aggregate(),
            aggregate({
              id: "88888888-8888-4888-8888-888888888888",
              label: "Broken",
              status: "invalid",
              problems: [{ item: "m:gone", message: "The measure isn't in the model" }],
              lastBuild: null,
              hits: 0,
              lastUsedAt: null,
            }),
          ],
        },
      },
    });
    dialog();
    const card = await screen.findByRole("listitem", { name: "Sales by store" });
    expect(within(card).getByText("Ready")).toBeTruthy();
    expect(within(card).getByText(/40,000 of 12,000,000 rows/)).toBeTruthy();
    expect(within(card).getByText(/3 queries/)).toBeTruthy();
    const broken = screen.getByRole("listitem", { name: "Broken" });
    expect(within(broken).getByText("Invalid")).toBeTruthy();
    expect(within(broken).getByText(/The measure isn't in the model/)).toBeTruthy();
  });

  test("adds an aggregate and shows the server's problems inline", async () => {
    const calls = mockApi({
      [`GET /api/models/${MODEL}/aggregates`]: { body: { aggregates: [] } },
      [`POST /api/models/${MODEL}/aggregates`]: {
        status: 400,
        body: {
          error: {
            code: "invalid_aggregate",
            message: "x",
            details: { problems: [{ item: "d:region", message: "can't be reached" }] },
          },
        },
      },
    });
    dialog();
    await userEvent.click(await screen.findByRole("button", { name: /New aggregate/ }));
    await userEvent.type(screen.getByLabelText("Label"), "By region");
    await userEvent.click(screen.getByLabelText("Region name"));
    await userEvent.click(screen.getByLabelText("Net amount"));
    expect(screen.queryByLabelText("Page")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Add aggregate" }));
    await screen.findByText(/can't be reached/);
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({
      label: "By region",
      table: ref("sales"),
      grain: ["d:region"],
      measures: ["m:net"],
      autoRefresh: true,
    });
  });
});
