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
import { admin, healthReady, mockApi, renderApp } from "./test/utils";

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
      layout: rect(0),
    },
    {
      id: "split",
      type: "chart",
      title: "By year and category",
      chart: "column",
      category: "d:year",
      series: "d:cat",
      measures: ["m:qty"],
      layout: rect(260),
    },
    {
      id: "big",
      type: "chart",
      title: "Saved before Max categories",
      chart: "bar",
      category: "d:cat",
      measures: ["m:qty"],
      limit: 250,
      layout: rect(780),
    },
    {
      id: "stacked",
      type: "chart",
      title: "Stacked by category",
      chart: "stackedColumn",
      bindings: {
        category: [{ id: "c", field: "d:year" }],
        values: [{ id: "v", field: "m:qty" }],
        split: [{ id: "s", field: "d:cat" }],
      },
      layout: rect(1040),
    },
    {
      id: "scatter",
      type: "chart",
      title: "Points",
      chart: "scatter",
      bindings: {
        x: [{ id: "x", field: "d:year" }],
        y: [{ id: "y", field: "m:qty" }],
        pointId: [{ id: "point", field: "d:cat" }],
      },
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

const run = async (command: string, input: object = {}) => {
  let out: unknown;
  await act(async () => {
    out = await browserCommands.facade.invoke(command, { docId: `report:${REPORT}`, ...input });
  });
  return out as { ok: boolean; value?: unknown; error?: { code: string } };
};

const draft = async () =>
  ((await run("reports.inspectDraft")) as { value: { def: typeof report } }).value.def;
const limitOf = async (id: string) =>
  ((await draft()).blocks?.find((b) => b.id === id) as { limit?: number } | undefined)?.limit;

test("a category chart's Properties offer Max categories up to 100; a scatter has none", async () => {
  api(editor);
  renderApp(`/reports/${REPORT}/edit`);
  await waitFor(async () => expect((await run("reports.inspectDraft")).ok).toBe(true));
  await run("reports.select", { blockId: "chart" });
  const panel = await screen.findByRole("region", { name: "Properties" });
  const limit = (await within(panel).findByLabelText("Max categories")) as HTMLInputElement;
  expect(limit.min).toBe("1");
  expect(limit.max).toBe("100");
  expect(limit.disabled).toBe(false);
  expect(within(panel).queryByLabelText("Max rows (Top N)")).toBeNull();
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  await user.type(limit, "250{Enter}");
  await waitFor(async () => expect(await limitOf("chart")).toBe(100));

  // A limit saved before charts had Max categories shows as the 100 that applies.
  await run("reports.select", { blockId: "big" });
  await waitFor(() =>
    expect((within(panel).getByLabelText("Max categories") as HTMLInputElement).value).toBe("100"),
  );

  // A split stacked chart has categories but no Max categories.
  await run("reports.select", { blockId: "stacked" });
  await waitFor(() =>
    expect((within(panel).getByLabelText("Max categories") as HTMLInputElement).disabled).toBe(
      true,
    ),
  );
  expect((within(panel).getByLabelText("Max categories") as HTMLInputElement).placeholder).toBe(
    "Unavailable",
  );

  await run("reports.select", { blockId: "scatter" });
  await waitFor(() => expect(within(panel).queryByLabelText("Max categories")).toBeNull());
  expect(within(panel).queryByLabelText("Max rows (Top N)")).toBeNull();
});

test("blocks.setProperties takes Max categories only on a category chart with no split", async () => {
  api(editor);
  renderApp(`/reports/${REPORT}/edit`);
  await waitFor(async () => expect((await run("reports.inspectDraft")).ok).toBe(true));
  const set = (blockId: string, limit: number) =>
    run("blocks.setProperties", { blockId, properties: { limit } });
  expect(await set("chart", 100)).toMatchObject({ ok: true });
  expect(await limitOf("chart")).toBe(100);
  expect(await set("chart", 5)).toMatchObject({ ok: true });
  expect(await limitOf("chart")).toBe(5);
  expect(await set("chart", 101)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  expect(await limitOf("chart")).toBe(5);
  expect(await set("split", 10)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  expect(await limitOf("split")).toBeUndefined();
  expect(await set("scatter", 10)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  expect(await limitOf("scatter")).toBeUndefined();
});
