import { afterEach, expect, test } from "bun:test";
import {
  type ModelDefinition,
  type QuerySpec,
  type ReportDefinitionInput,
  ReportDefinitionSchema,
  type User,
} from "@quackui/shared";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { browserCommands } from "./browser/commands";
import { admin, healthReady, mockApi, renderApp, viewer } from "./test/utils";

afterEach(() => cleanup());

const MODEL = "44444444-4444-4444-8444-444444444444";
const REPORT = "55555555-5555-4555-8555-555555555555";
const editor: User = { ...admin, id: "00000000-0000-4000-8000-000000000003", role: "editor" };
const ref = { alias: "s", schema: "main", table: "f" };
const definition: ModelDefinition = {
  tables: [{ id: "t:f", ref, role: "fact", label: "Sales" }],
  dimensions: [
    { id: "d:cat", label: "Category", table: ref, column: "cat", kind: "text" },
    { id: "d:year", label: "Year", table: ref, column: "year", kind: "number" },
  ],
  measures: [
    {
      id: "m:qty",
      label: "Quantity",
      table: ref,
      column: "qty",
      aggregation: "sum",
      additivity: { kind: "additive" },
    },
  ],
  joins: [],
  hierarchies: [],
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

const DATA: Record<string, string | number>[] = [
  { "d:cat": "Toys", "d:year": 2023, qty: 5 },
  { "d:cat": "Toys", "d:year": 2024, qty: 7 },
  { "d:cat": "Home", "d:year": 2024, qty: 10 },
];

/** Group, sum and filter on eq, like the engine for these specs. */
function fakeQuery(spec: QuerySpec) {
  const rows = DATA.filter((r) =>
    spec.filters.every((f) => f.op !== "eq" || r[f.field] === f.values?.[0]),
  );
  const groups = new Map<string, (string | number)[]>();
  for (const r of rows) {
    const key = JSON.stringify(spec.dimensions.map((d) => r[d]));
    const g = groups.get(key) ?? [
      ...spec.dimensions.map((d) => r[d] as string | number),
      ...spec.measures.map(() => 0),
    ];
    spec.measures.forEach((_, i) => {
      const at = spec.dimensions.length + i;
      g[at] = Number(g[at]) + Number(r.qty);
    });
    groups.set(key, g);
  }
  const out = [...groups.values()].sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return {
    columns: [...spec.dimensions, ...spec.measures].map((id) => ({
      id,
      label: id,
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

const rect = (y: number) => ({ x: 0, y, w: 480, h: 240 });
const report: ReportDefinitionInput = {
  blocks: [
    {
      id: "chart",
      type: "chart",
      title: "By category",
      chart: "column",
      category: "d:cat",
      measures: ["m:qty"],
      crossFilter: true,
      layout: rect(0),
    },
    {
      id: "years",
      type: "table",
      title: "By year",
      columns: ["d:year", "m:qty"],
      layout: rect(260),
    },
    {
      id: "deaf",
      type: "table",
      title: "Unfiltered",
      columns: ["d:cat", "m:qty"],
      ignoreCrossFilters: true,
      layout: rect(520),
    },
  ],
};

function api(user: User, def: ReportDefinitionInput = report) {
  const body = {
    report: {
      id: REPORT,
      name: "Sales overview",
      description: null,
      model: { id: MODEL, name: "Retail" },
      folder: { id: "77777777-7777-4777-8777-777777777777", name: "Shared" },
      permission: "edit" as const,
      blockCount: 3,
      revision: 1,
      createdBy: { id: editor.id, displayName: "Ed" },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedBy: { id: editor.id, displayName: "Ed" },
      updatedAt: new Date().toISOString(),
      definition: ReportDefinitionSchema.parse(def),
      modelVersion: 1,
    },
  };
  return mockApi({
    "GET /api/auth/me": { body: { user } },
    "GET /api/health": healthReady,
    "GET /api/reports": { body: { reports: [body.report] } },
    [`GET /api/reports/${REPORT}`]: { body },
    [`GET /api/models/${MODEL}`]: { body: modelDetail },
    "GET /api/models": { body: { models: [modelDetail.model] } },
    [`POST /api/models/${MODEL}/query`]: ({ body }: { body: unknown }) => ({
      body: fakeQuery((body as { spec: QuerySpec }).spec),
    }),
  } as Parameters<typeof mockApi>[0]);
}

const block = (name: string) => within(screen.getByRole("region", { name }));
const cells = (name: string) =>
  block(name)
    .getAllByRole("row")
    .slice(1)
    .map((r) => r.textContent);
const run = async (command: string, input: object = {}) => {
  let out: unknown;
  await act(async () => {
    out = await browserCommands.facade.invoke(command, { docId: `report:${REPORT}`, ...input });
  });
  return out as { ok: boolean; value?: unknown; error?: { code: string } };
};

test("clicking a chart value filters the tab's other blocks until it is cleared", async () => {
  api(viewer);
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  renderApp(`/reports/${REPORT}`);
  await waitFor(() => expect(cells("By year")).toEqual(["20235", "202417"]));
  // The chart selects instead of drilling.
  await user.click(await screen.findByRole("button", { name: "Filter other blocks by Toys" }));
  await waitFor(() => expect(cells("By year")).toEqual(["20235", "20247"]));
  // The opted-out block and the chart itself are not filtered.
  expect(cells("Unfiltered")).toEqual(["Home10", "Toys12"]);
  const bar = within(screen.getByRole("region", { name: "Filtered by" }));
  expect(bar.getByText("Category: Toys")).toBeTruthy();
  // Clicking the selected value again clears it.
  await user.click(screen.getByRole("button", { name: "Filter other blocks by Toys" }));
  await waitFor(() => expect(cells("By year")).toEqual(["20235", "202417"]));
  expect(screen.queryByRole("region", { name: "Filtered by" })).toBeNull();
});

test("a table that sends shows its selected value pressed; the bar removes it", async () => {
  api(viewer, {
    blocks: [
      { ...report.blocks?.[1], crossFilter: true } as never,
      { ...report.blocks?.[2], ignoreCrossFilters: undefined } as never,
    ],
  });
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  renderApp(`/reports/${REPORT}`);
  await waitFor(() => expect(cells("Unfiltered")).toEqual(["Home10", "Toys12"]));
  const y2024 = await block("By year").findByRole("button", { name: "2024" });
  expect(y2024.getAttribute("aria-pressed")).toBe("false");
  await user.click(y2024);
  await waitFor(() => expect(cells("Unfiltered")).toEqual(["Home10", "Toys7"]));
  expect(block("By year").getByRole("button", { name: "2024" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
  await user.click(screen.getByRole("button", { name: "Clear all" }));
  await waitFor(() => expect(cells("Unfiltered")).toEqual(["Home10", "Toys12"]));
});

test("reports.crossFilter sets and clears a selection, and refuses a block that doesn't send", async () => {
  api(viewer);
  renderApp(`/reports/${REPORT}`);
  await waitFor(() => expect(cells("By year")).toEqual(["20235", "202417"]));
  expect(
    await run("reports.crossFilter", {
      blockId: "chart",
      values: [{ field: "d:cat", value: "Home" }],
    }),
  ).toMatchObject({ ok: true });
  await waitFor(() => expect(cells("By year")).toEqual(["202410"]));
  expect(
    await run("reports.crossFilter", {
      blockId: "years",
      values: [{ field: "d:year", value: 2024 }],
    }),
  ).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  expect(
    await run("reports.crossFilter", { blockId: "chart", values: [{ field: "m:qty", value: 1 }] }),
  ).toMatchObject({ ok: false, error: { code: "invalid_field" } });
  await run("reports.crossFilter", { blockId: "chart", values: [] });
  await waitFor(() => expect(cells("By year")).toEqual(["20235", "202417"]));
});

test("the editor sets both switches in Properties", async () => {
  api(editor);
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  renderApp(`/reports/${REPORT}/edit`);
  const draft = async () =>
    ((await run("reports.inspectDraft")) as { value: { def: typeof report } }).value.def;
  await waitFor(async () => expect((await run("reports.inspectDraft")).ok).toBe(true));
  await run("reports.select", { blockId: "years" });
  const sends = await screen.findByRole("checkbox", { name: "Clicks filter other blocks" });
  const receives = screen.getByRole("checkbox", { name: "Filtered by other blocks" });
  expect((receives as HTMLInputElement).checked).toBe(true);
  await user.click(sends);
  await user.click(receives);
  const years = (await draft()).blocks?.find((b) => b.id === "years");
  expect(years).toMatchObject({ crossFilter: true, ignoreCrossFilters: true });
  expect(
    await run("blocks.setProperties", {
      blockId: "years",
      properties: { crossFilter: false, ignoreCrossFilters: false },
    }),
  ).toMatchObject({ ok: true });
  const back = (await draft()).blocks?.find((b) => b.id === "years") as Record<string, unknown>;
  expect(back.crossFilter).toBeUndefined();
  expect(back.ignoreCrossFilters).toBeUndefined();
});
