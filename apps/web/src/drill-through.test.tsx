import { afterEach, describe, expect, test } from "bun:test";
import { encodeThrough, pivot, reportFieldIndex } from "@quackui/report";
import {
  CrosstabBlockSchema,
  type DataBlock,
  type ModelDefinition,
  type QueryResult,
  type QuerySpec,
  type ReportDefinitionInput,
  ReportDefinitionSchema,
  TableBlockSchema,
  type User,
} from "@quackui/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { browserCommands } from "./browser/commands";
import { CrosstabView } from "./components/report/CrosstabView";
import { DrillThroughProperties } from "./components/report/canvas/DrillThroughProperties";
import { admin, healthReady, mockApi, renderApp, viewer } from "./test/utils";

afterEach(() => cleanup());

const MODEL = "44444444-4444-4444-8444-444444444444";
const REPORT = "55555555-5555-4555-8555-555555555555";
const editor: User = {
  ...admin,
  id: "00000000-0000-4000-8000-000000000003",
  role: "editor",
  displayName: "Ed",
};
const ref = (table: string) => ({ alias: "s", schema: "main", table });

const definition: ModelDefinition = {
  tables: [{ id: "t:f", ref: ref("f"), role: "fact", label: "Sales" }],
  dimensions: [
    { id: "d:cat", label: "Category", table: ref("f"), column: "cat", kind: "text" },
    { id: "d:year", label: "Year", table: ref("f"), column: "year", kind: "number" },
    { id: "d:quarter", label: "Quarter", table: ref("f"), column: "quarter", kind: "number" },
  ],
  measures: [
    {
      id: "m:qty",
      label: "Quantity",
      table: ref("f"),
      column: "qty",
      aggregation: "sum",
      additivity: { kind: "additive" },
    },
    {
      id: "m:price",
      label: "Avg price",
      table: ref("f"),
      column: "price",
      aggregation: "avg",
      additivity: { kind: "non_additive" },
    },
  ],
  joins: [],
  hierarchies: [{ id: "h:cal", label: "Calendar", levels: ["d:year", "d:quarter"] }],
};

const modelDetail = {
  model: {
    id: MODEL,
    name: "Retail",
    description: null,
    currentVersion: 1,
    status: "ok",
    sources: [],
    updatedAt: "2026-01-01T00:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z",
  },
  version: {
    version: 1,
    definition,
    sources: [],
    createdBy: null,
    createdAt: "2026-01-01T00:00:00.000Z",
  },
  changes: [],
  problems: [],
};

const DATA = [
  { "d:cat": "Toys", "d:year": 2023, "d:quarter": 1, qty: 5 },
  { "d:cat": "Toys", "d:year": 2024, "d:quarter": 1, qty: 7 },
  { "d:cat": "Toys", "d:year": 2024, "d:quarter": 2, qty: 3 },
  { "d:cat": "Home", "d:year": 2024, "d:quarter": 2, qty: 10 },
] as Record<string, string | number>[];
const LABEL: Record<string, string> = {
  "d:cat": "Category",
  "d:year": "Year",
  "d:quarter": "Quarter",
  "m:qty": "Quantity",
  "m:price": "Avg price",
};

/** A tiny stand-in for the query engine: group, sum, filter (eq/in), sort, limit. */
function fakeQuery(asked: QuerySpec) {
  const { partition } = asked;
  // Like the engine: the partition's column comes first unless the query has it.
  const spec = {
    ...asked,
    dimensions:
      partition && !asked.dimensions.includes(partition)
        ? [partition, ...asked.dimensions]
        : asked.dimensions,
  };
  const rows = DATA.filter((r) =>
    spec.filters.every((f) => {
      if (f.field.startsWith("m:")) return true;
      const v = r[f.field];
      if (f.op === "eq") return v === f.values?.[0];
      if (f.op === "in") return (f.values ?? []).includes(v as string);
      return true;
    }),
  );
  const groups = new Map<string, (string | number | null)[]>();
  for (const r of rows) {
    const key = JSON.stringify(spec.dimensions.map((d) => r[d]));
    const g = groups.get(key) ?? [
      ...spec.dimensions.map((d) => r[d] ?? null),
      ...spec.measures.map(() => 0),
    ];
    spec.measures.forEach((m, i) => {
      const at = spec.dimensions.length + i;
      g[at] = m === "m:qty" ? Number(g[at]) + Number(r.qty) : 9.5;
    });
    groups.set(key, g);
  }
  let out = [...groups.values()];
  const s = spec.sort[0];
  if (s) {
    const i = [...spec.dimensions, ...spec.measures].indexOf(s.field);
    out.sort(
      (a, b) =>
        (Number(a[i]) > Number(b[i]) || String(a[i]) > String(b[i]) ? 1 : -1) *
        (s.dir === "asc" ? 1 : -1),
    );
  }
  if (spec.limit && !partition) out = out.slice(0, spec.limit);
  return {
    columns: [...spec.dimensions, ...spec.measures].map((id) => ({
      id,
      label: LABEL[id] ?? id,
      role: id.startsWith("m:") ? "measure" : "dimension",
      kind: id === "d:cat" ? "text" : "number",
      type: "X",
    })),
    rows: out,
    rowCount: out.length,
    truncated: false,
    sql: "SELECT 1",
    params: [],
    durationMs: 1,
    cached: false,
    modelVersion: 1,
    ranAt: new Date().toISOString(),
  };
}

const previewRoute = `POST /api/models/${MODEL}/query`;
const OTHER = "66666666-6666-4666-8666-666666666666";

const reportBody = (def: ReportDefinitionInput, id = REPORT, name = "Sales overview") => ({
  report: {
    id,
    name,
    description: null,
    model: { id: MODEL, name: "Retail" },
    folder: { id: "77777777-7777-4777-8777-777777777777", name: "Shared" },
    permission: "edit" as const,
    blockCount: 1,
    revision: 1,
    createdBy: { id: editor.id, displayName: "Ed" },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedBy: { id: editor.id, displayName: "Ed" },
    updatedAt: new Date().toISOString(),
    definition: ReportDefinitionSchema.parse(def),
    modelVersion: 1,
  },
});

type Call = { method: string; path: string; body: unknown };

function api(user: User, def: ReportDefinitionInput, extra: Record<string, unknown> = {}) {
  const other = reportBody({ blocks: [] }, OTHER, "Order detail");
  return mockApi({
    "GET /api/auth/me": { body: { user } },
    "GET /api/health": healthReady,
    "GET /api/reports": { body: { reports: [reportBody(def).report, other.report] } },
    [`GET /api/reports/${REPORT}`]: { body: reportBody(def) },
    [`GET /api/reports/${OTHER}`]: { body: other },
    [`GET /api/models/${MODEL}`]: { body: modelDetail },
    "GET /api/models": { body: { models: [modelDetail.model] } },
    [previewRoute]: ({ body }: { body: unknown }) => ({
      body: fakeQuery((body as { spec: QuerySpec }).spec),
    }),
    ...extra,
  } as Parameters<typeof mockApi>[0]);
}

const specs = (calls: Call[]) =>
  calls.filter((c) => c.path.endsWith("/query")).map((c) => (c.body as { spec: QuerySpec }).spec);

const tableBlock = (extra: object = {}) => ({
  id: "a",
  type: "table" as const,
  title: "Sales",
  columns: ["d:cat", "m:qty"],
  drillThrough: { columns: ["d:cat", "d:year", "m:qty"] },
  ...extra,
});

const docId = `report:${REPORT}`;
const run = async (command: string, input: object = {}) => {
  let out: unknown;
  await act(async () => {
    out = await browserCommands.facade.invoke(command, { docId, ...input });
  });
  return out as { ok: boolean; value?: Record<string, unknown>; error?: { code: string } };
};

describe("drill-through in Reading", () => {
  test("a measure cell lists the rows behind it, with its context", async () => {
    const calls = api(viewer, { filters: [], blocks: [tableBlock()] });
    renderApp(`/reports/${REPORT}`);
    await screen.findByRole("heading", { name: "Sales" });
    const cell = await screen.findByRole("button", { name: "15" });
    // Dimension values aren't drill-through links.
    expect(screen.queryByRole("button", { name: "Toys" })).toBeNull();
    await userEvent.setup({ pointerEventsCheck: 0 }).click(cell);
    const dialog = await screen.findByRole("dialog", { name: "Sales: rows" });
    expect(within(dialog).getByText("Sales", { selector: "span" })).toBeTruthy();
    expect(within(dialog).getByRole("list", { name: "Context" }).textContent).toBe(
      "Category: Toys",
    );
    await within(dialog).findByText("2 rows");
    const detail = specs(calls).find((s) => s.detail);
    expect(detail).toMatchObject({
      dimensions: ["d:cat", "d:year"],
      measures: ["m:qty"],
      limit: 500,
      detail: { measure: "m:qty" },
      filters: [{ field: "d:cat", op: "eq", values: ["Toys"] }],
    });
    // Every query names the report, so File › Queries attributes it (admin-slow-queries).
    const bodies = calls.filter((c) => c.path.endsWith("/query")).map((c) => c.body);
    expect(bodies.length).toBeGreaterThan(1);
    for (const b of bodies) expect(b).toMatchObject({ reportId: REPORT });
  });

  test("Open report navigates with the context in the address", async () => {
    api(viewer, { filters: [], blocks: [tableBlock({ drillThrough: { report: OTHER } })] });
    const { router } = renderApp(`/reports/${REPORT}`);
    const cell = await screen.findByRole("button", { name: "10" });
    await waitFor(() => expect(cell.getAttribute("title")).toBe("Open Order detail: 10"));
    await userEvent.setup({ pointerEventsCheck: 0 }).click(cell);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/reports/${OTHER}`));
    expect(router.state.location.search).toBe(
      `?through=${encodeThrough({
        from: REPORT,
        filters: [{ field: "d:cat", op: "eq", values: ["Home"] }],
      })}`,
    );
  });

  test("a target report filters every block, names skipped fields and clears", async () => {
    const calls = api(viewer, { filters: [], blocks: [tableBlock({ drillThrough: undefined })] });
    const through = encodeThrough({
      from: OTHER,
      filters: [
        { field: "d:cat", op: "eq", values: ["Toys"] },
        { field: "rc:gone", op: "eq", values: [1] },
      ],
    });
    const { router } = renderApp(`/reports/${REPORT}?through=${through}`);
    const banner = await screen.findByText("Filtered by drill-through:");
    const status = banner.closest("[data-through-banner]") as HTMLElement;
    expect(status.textContent).toContain("Category: Toys");
    expect(status.textContent).toContain("Not applied: rc:gone.");
    await screen.findByRole("button", { name: /Run now/ });
    expect(
      screen.getByRole("button", { name: /Run now/ }).hasAttribute("disabled") ||
        screen.getByRole("button", { name: /Run now/ }).getAttribute("aria-disabled") === "true",
    ).toBe(true);
    await waitFor(() =>
      expect(specs(calls).at(-1)?.filters).toEqual([
        { field: "d:cat", op: "eq", values: ["Toys"] },
      ]),
    );
    await userEvent
      .setup({ pointerEventsCheck: 0 })
      .click(within(status).getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(router.state.location.search).not.toContain("through"));
    expect(screen.queryByText("Filtered by drill-through:")).toBeNull();
    await waitFor(() => expect(specs(calls).at(-1)?.filters).toEqual([]));
  });

  test("a KPI value opens its rows; a failed list says why and tries again", async () => {
    let fail = true;
    const calls = api(
      viewer,
      {
        filters: [],
        blocks: [
          {
            id: "k",
            type: "kpi",
            title: "Units",
            measure: "m:qty",
            drillThrough: { columns: ["d:cat", "m:qty"] },
          },
        ],
      },
      {
        [previewRoute]: ({ body }: { body: { spec: QuerySpec } }) =>
          body.spec.detail && fail
            ? {
                status: 413,
                body: { error: { code: "query_too_large", message: "Too large" } },
              }
            : { body: fakeQuery(body.spec) },
      },
    );
    renderApp(`/reports/${REPORT}`);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(await screen.findByRole("button", { name: "25" }));
    const dialog = await screen.findByRole("dialog", { name: "Units: rows" });
    await within(dialog).findByText("The result is too large. Add filters or a top N.");
    fail = false;
    await user.click(within(dialog).getByRole("button", { name: "Try again" }));
    await within(dialog).findByText("2 rows");
    expect(specs(calls).filter((s) => s.detail)).toHaveLength(2);
    expect(within(dialog).queryByRole("list", { name: "Context" })).toBeNull();
  });

  test("the editor doesn't offer drill-through", async () => {
    api(editor, { filters: [], blocks: [tableBlock()] });
    renderApp(`/reports/${REPORT}/edit`);
    await screen.findAllByText("15");
    expect(screen.queryByRole("button", { name: "15" })).toBeNull();
  });
});

describe("drill-through commands", () => {
  test("get, set and clear, refusing bad settings and the report itself", async () => {
    api(editor, { filters: [], blocks: [tableBlock({ drillThrough: undefined })] });
    renderApp(`/reports/${REPORT}/edit`);
    await screen.findAllByText("15");
    expect((await run("blocks.drillThrough.get", { blockId: "a" })).value).toEqual({
      drillThrough: null,
    });
    expect(
      (
        await run("blocks.drillThrough.set", {
          blockId: "a",
          drillThrough: { columns: ["d:cat", "m:qty~max"] },
        })
      ).ok,
    ).toBe(false);
    expect(
      (await run("blocks.drillThrough.set", { blockId: "a", drillThrough: { report: REPORT } })).ok,
    ).toBe(false);
    expect(
      (
        await run("blocks.drillThrough.set", {
          blockId: "a",
          drillThrough: { columns: ["d:year", "m:qty"], limit: 20 },
        })
      ).ok,
    ).toBe(true);
    expect((await run("blocks.drillThrough.get", { blockId: "a" })).value).toEqual({
      drillThrough: { columns: ["d:year", "m:qty"], limit: 20 },
    });
    expect((await run("blocks.drillThrough.clear", { blockId: "a" })).ok).toBe(true);
    expect((await run("blocks.drillThrough.get", { blockId: "a" })).value).toEqual({
      drillThrough: null,
    });
  });
});

function Harness({ initial }: { initial: DataBlock }) {
  const [block, set] = useState(initial);
  return (
    <>
      <DrillThroughProperties
        block={block}
        reportId={REPORT}
        modelId={MODEL}
        model={definition}
        fields={reportFieldIndex(definition, { calculations: [] })}
        label={(id) => LABEL[id] ?? id}
        set={set}
      />
      <output data-testid="setting">{JSON.stringify(block.drillThrough ?? null)}</output>
    </>
  );
}

describe("drill-through properties", () => {
  test("Off, Show rows with default columns and limit, and Open report on other reports", async () => {
    api(editor, { filters: [], blocks: [tableBlock()] });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <Harness
          initial={TableBlockSchema.parse({
            ...tableBlock({ drillThrough: undefined }),
            tabId: "tab1",
            layout: { x: 0, y: 0, w: 1, h: 1 },
          })}
        />
      </QueryClientProvider>,
    );
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const setting = () => JSON.parse(screen.getByTestId("setting").textContent ?? "null");
    const mode = screen.getByLabelText("When a value is clicked");
    await user.selectOptions(mode, "rows");
    expect(setting()).toEqual({ columns: ["d:cat", "m:qty"] });
    expect(
      screen.getByText(/rows of the table behind its measure \(Sales for Quantity\)/),
    ).toBeTruthy();
    const limit = screen.getByLabelText("Max rows");
    await user.type(limit, "25{Enter}");
    expect(setting()).toEqual({ columns: ["d:cat", "m:qty"], limit: 25 });
    await user.click(screen.getByRole("button", { name: "Remove Category" }));
    expect(setting()).toEqual({ columns: ["m:qty"], limit: 25 });
    await waitFor(() =>
      expect(
        (screen.getByRole("option", { name: /Open report/ }) as HTMLOptionElement).disabled,
      ).toBe(false),
    );
    await user.selectOptions(mode, "report");
    expect(setting()).toEqual({ report: OTHER });
    const picker = screen.getByLabelText("Report");
    // The report being edited isn't offered.
    expect(within(picker).queryByRole("option", { name: /Sales overview/ })).toBeNull();
    await user.selectOptions(mode, "off");
    expect(setting()).toBeNull();
  });
});

describe("crosstab drill-through", () => {
  test("cells and totals carry only their own side's values", async () => {
    const block = CrosstabBlockSchema.parse({
      id: "x",
      tabId: "tab1",
      layout: { x: 0, y: 0, w: 1, h: 1 },
      type: "crosstab",
      rows: ["d:cat"],
      columns: ["d:year"],
      measures: ["m:qty"],
      totals: { rows: true, columns: true, grand: true },
    });
    const res = (dims: string[], rows: (string | number)[][]): QueryResult =>
      ({
        ...fakeQuery({
          dimensions: dims,
          measures: ["m:qty"],
          filters: [],
          sort: [],
        } as unknown as QuerySpec),
        rows,
      }) as QueryResult;
    const grid = pivot(block, {
      main: res(["d:cat", "d:year"], [["Toys", 2024, 10]]),
      rowTotals: res(["d:cat"], [["Toys", 10]]),
      colTotals: res(["d:year"], [[2024, 10]]),
      grand: res([], [[10]]),
    });
    const opened: unknown[] = [];
    render(
      <CrosstabView
        block={block}
        grid={grid}
        label={(id) => LABEL[id] ?? id}
        through={{ label: "View rows", can: () => true, open: (p) => opened.push(p) }}
      />,
    );
    const buttons = screen.getAllByRole("button", { name: "10" });
    expect(buttons).toHaveLength(4);
    for (const b of buttons) await userEvent.setup({ pointerEventsCheck: 0 }).click(b);
    expect(opened).toEqual([
      { measure: "m:qty", values: { "d:cat": "Toys", "d:year": 2024 } },
      { measure: "m:qty", values: { "d:cat": "Toys" } },
      { measure: "m:qty", values: { "d:year": 2024 } },
      { measure: "m:qty", values: {} },
    ]);
  });
});
