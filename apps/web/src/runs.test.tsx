import { afterEach, describe, expect, test } from "bun:test";
import { chartData } from "@quackui/report";
import type { ModelDefinition, QueryResult, RunDetail, User } from "@quackui/shared";
import { ReportDefinitionSchema } from "@quackui/shared";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { legacyOption } from "./components/report/charts/legacyOptions";
import { describeCron, fromCron, toCron } from "./components/runs/cron";
import { formatDuration } from "./components/runs/RunBits";
import { runKey } from "./documents/RunDocument";
import { admin, healthReady, mockApi, renderApp, viewer } from "./test/utils";

afterEach(() => cleanup());

const MODEL = "44444444-4444-4444-8444-444444444444";
const REPORT = "55555555-5555-4555-8555-555555555555";
const RUN = "66666666-6666-4666-8666-666666666666";
const editor: User = {
  ...admin,
  id: "00000000-0000-4000-8000-000000000003",
  role: "editor",
  displayName: "Ed",
};
const ref = { alias: "s", schema: "main", table: "f" };
const model: ModelDefinition = {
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
    definition: model,
    sources: [],
    createdBy: null,
    createdAt: "2026-01-01T00:00:00.000Z",
  },
  changes: [],
  problems: [],
};
const definition = ReportDefinitionSchema.parse({
  filters: [
    { id: "p1", field: "d:year", op: "eq", values: [], prompt: { label: "Year", required: true } },
  ],
  blocks: [{ id: "t", type: "table", title: "By category", columns: ["d:cat", "m:qty"] }],
});
const report = {
  id: REPORT,
  name: "Sales overview",
  description: null,
  model: { id: MODEL, name: "Retail" },
  folder: { id: "77777777-7777-4777-8777-777777777777", name: "Shared" },
  permission: "edit" as const,
  blockCount: 1,
  revision: 3,
  createdBy: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedBy: null,
  updatedAt: "2026-01-01T00:00:00.000Z",
  definition,
  modelVersion: 1,
};
const summary = (over: Partial<RunDetail> = {}) => ({
  id: RUN,
  report: { id: REPORT, name: "Sales overview" },
  trigger: "manual" as const,
  requestedBy: { id: viewer.id, displayName: "Vera Viewer" },
  schedule: null,
  scheduledFor: null,
  status: "succeeded" as const,
  errorCode: null,
  error: null,
  cancelRequested: false,
  queuedAt: new Date(Date.now() - 60_000).toISOString(),
  startedAt: new Date(Date.now() - 59_000).toISOString(),
  finishedAt: new Date().toISOString(),
  durationMs: 1234,
  ...over,
});
const detail = (over: Partial<RunDetail> = {}): RunDetail => ({
  ...summary(over),
  canCancel: over.canCancel ?? true,
  answers: { p1: [2024] },
  definition,
  labels: {
    fields: { "d:cat": "Category", "m:qty": "Quantity", "d:year": "Year" },
    prompts: { p1: "Year" },
  },
  reportRevision: 3,
  modelId: MODEL,
  modelVersion: 1,
  periodZone: over.periodZone ?? null,
  asOf: over.asOf ?? null,
  resolvedPeriods: over.resolvedPeriods ?? null,
  queries: [
    {
      seq: 1,
      blockId: "t",
      part: "main",
      status: "ok",
      sql: 'SELECT "cat", sum("qty") FROM f WHERE year = $1',
      params: [2024],
      startedAt: new Date().toISOString(),
      durationMs: 42,
      rowCount: 2,
      truncated: false,
      limitedPartitions: null,
      resultOmitted: false,
      errorCode: null,
      error: null,
    },
  ],
  logs: [
    { seq: 1, at: new Date().toISOString(), level: "info", message: "Queued", blockId: null },
    {
      seq: 2,
      at: new Date().toISOString(),
      level: "info",
      message: "Finished: succeeded in 1.2s",
      blockId: null,
    },
  ],
  ...over,
});
const result: QueryResult = {
  columns: [
    { id: "d:cat", label: "Category", role: "dimension", kind: "text", type: "VARCHAR" },
    { id: "m:qty", label: "Quantity", role: "measure", kind: "number", type: "BIGINT" },
  ],
  rows: [
    ["Toys", 7],
    ["Home", 10],
  ],
  rowCount: 2,
  truncated: false,
  sql: "x",
  params: [],
  durationMs: 1,
  cached: false,
  modelVersion: 1,
  ranAt: new Date().toISOString(),
};

// Frozen versionless chart and result from the SVG chart contract.
const preEChartsChart = {
  id: "old-chart",
  tabId: "tab1",
  type: "chart",
  chart: "column",
  title: "Quantity by category",
  category: "d:cat",
  series: null,
  measures: ["m:qty"],
  filters: [],
  sort: [],
  layout: { x: 16, y: 24, w: 560, h: 320 },
} satisfies RunDetail["definition"]["blocks"][number];
const preEChartsDefinition: RunDetail["definition"] = {
  filters: [
    { id: "p1", field: "d:year", op: "eq", values: [], prompt: { label: "Year", required: true } },
  ],
  layout: { mode: "free", snap: true },
  tabs: [{ id: "tab1", name: "Page 1" }],
  blocks: [preEChartsChart],
};
const preEChartsRun = () =>
  detail({
    definition: preEChartsDefinition,
    queries: detail().queries.map((query) => ({ ...query, blockId: preEChartsChart.id })),
  });
const preEChartsResults = {
  results: [{ seq: 1, blockId: preEChartsChart.id, part: "main", result }],
};

function api(user: User, extra: Record<string, unknown> = {}) {
  return mockApi({
    "GET /api/auth/me": { body: { user } },
    "GET /api/health": healthReady,
    "GET /api/reports": { body: { reports: [report] } },
    [`GET /api/reports/${REPORT}`]: { body: { report } },
    [`GET /api/models/${MODEL}`]: { body: modelDetail },
    "GET /api/runs": { body: { runs: [summary()], next: null } },
    [`GET /api/runs/${RUN}`]: { body: { run: detail() } },
    [`GET /api/runs/${RUN}/results`]: {
      body: { results: [{ seq: 1, blockId: "t", part: "main", result }] },
    },
    [`GET /api/reports/${REPORT}/schedules`]: { body: { schedules: [] } },
    ...extra,
  } as Parameters<typeof mockApi>[0]);
}

test("cron presets write and read five-field crons", () => {
  expect(toCron({ kind: "daily", time: "07:30" })).toBe("30 7 * * *");
  expect(toCron({ kind: "weekdays", time: "08:00" })).toBe("0 8 * * 1-5");
  expect(toCron({ kind: "weekly", day: 1, time: "09:15" })).toBe("15 9 * * 1");
  expect(toCron({ kind: "hourly", minute: 5 })).toBe("5 * * * *");
  expect(fromCron("15 9 * * 1")).toEqual({ kind: "weekly", day: 1, time: "09:15" });
  expect(fromCron("*/15 * * * *")).toEqual({ kind: "custom", cron: "*/15 * * * *" });
  expect(describeCron("0 7 * * *")).toBe("Every day at 07:00");
  expect(describeCron("0 * * * *")).toBe("Every hour, on the hour");
  expect(describeCron("30 8 * * 1-5")).toBe("Weekdays at 08:30");
  expect(formatDuration(1234)).toBe("1.2 s");
  expect(formatDuration(185_000)).toBe("3 m 05 s");
});

describe("Runs", () => {
  test("the list shows runs; filters go to the API; it refreshes while runs are active", async () => {
    let n = 0;
    const calls = api(viewer, {
      "GET /api/runs": () => {
        n++;
        return {
          body: {
            runs: [
              summary({
                status: n === 1 ? "running" : "succeeded",
                durationMs: n === 1 ? null : 1234,
              }),
            ],
            next: null,
          },
        };
      },
    });
    renderApp("/runs");
    await screen.findByRole("heading", { name: "Runs", level: 1 });
    const row = await screen.findByRole("row", { name: /^Run of Sales overview/ });
    expect(within(row).getByText("Running")).toBeTruthy();
    expect(within(row).getByText("Vera Viewer")).toBeTruthy();
    await waitFor(() => expect(within(row).getByText("Succeeded")).toBeTruthy(), { timeout: 4000 });
    expect(within(row).getByText("1.2 s")).toBeTruthy();

    fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
      target: { value: "failed" },
    });
    await waitFor(() =>
      expect(calls.some((c) => c.path === "/api/runs" && c.method === "GET")).toBe(true),
    );
  });

  test("filters come from the address and reach the API", async () => {
    const urls: string[] = [];
    api(viewer);
    const realFetch = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      urls.push(String(input));
      return realFetch(input, init);
    }) as typeof fetch;
    renderApp(`/runs?report=${REPORT}&status=failed`);
    await screen.findByRole("heading", { name: "Runs", level: 1 });
    await waitFor(() =>
      expect(
        urls.some((u) => u.includes(`reportId=${REPORT}`) && u.includes("status=failed")),
      ).toBe(true),
    );
    expect((screen.getByRole("combobox", { name: "Status" }) as HTMLSelectElement).value).toBe(
      "failed",
    );
  });

  test("when an open run's report is hidden, the run says so and drops what it showed", async () => {
    let lost = false;
    api(viewer, {
      [`GET /api/runs/${RUN}`]: () => (lost ? undefined : { body: { run: detail() } }),
    });
    const { qc } = renderApp(`/runs/${RUN}`);
    await screen.findByRole("region", { name: "By category" });
    lost = true;
    await act(() => qc.invalidateQueries({ queryKey: runKey(RUN), exact: true }));
    expect(await screen.findByText("This run isn’t available")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "By category" })).toBeNull();
    expect(qc.getQueryData(runKey(RUN))).toBeUndefined();
  });

  test("a run's page shows the snapshot, the answers, its SQL and its log", async () => {
    api(viewer);
    renderApp(`/runs/${RUN}`);
    const block = await screen.findByRole("region", { name: "By category" });
    expect(await within(block).findByRole("cell", { name: "Toys" })).toBeTruthy();
    expect(within(block).getByText(/^Computed /)).toBeTruthy();
    expect(screen.getAllByText("Succeeded").length).toBeGreaterThan(0);
    const answers = screen.getByLabelText("Prompt answers");
    expect(within(answers).getByText("2024")).toBeTruthy();
    expect(screen.getByText(/report revision 3 · model v1/)).toBeTruthy();
    // SQL in the right pane, the log in the bottom pane.
    expect(screen.getByText(/FROM f WHERE year = \$1/)).toBeTruthy();
    expect(screen.getByText(/\$1 = 2024/)).toBeTruthy();
    const log = screen.getByRole("list", { name: "Run log" });
    expect(within(log).getByText("Queued")).toBeTruthy();
    // A finished run can't be cancelled; the ribbon says why rather than hiding the command.
    expect(screen.getByRole("button", { name: /Cancel run/ }).getAttribute("aria-disabled")).toBe(
      "true",
    );
    // The run is a document tab.
    const tabs = screen.getByRole("tablist", { name: "Documents" });
    expect(within(tabs).getAllByRole("tab")).toHaveLength(1);
  });

  test("a run shows the zone and dates its periods resolved to; an older run shows none", async () => {
    api(viewer, {
      [`GET /api/runs/${RUN}`]: {
        body: {
          run: detail({
            answers: { p1: ["previous:month"] },
            definition: {
              ...definition,
              filters: [
                {
                  id: "p1",
                  field: "d:year",
                  op: "in_period",
                  values: [],
                  prompt: { label: "Year", required: false },
                },
              ],
            },
            periodZone: "America/New_York",
            asOf: "2026-11-02T02:00:00.000Z",
            resolvedPeriods: [
              {
                field: "d:year",
                period: "previous:month",
                timeZone: "America/New_York",
                start: "2026-10-01",
                end: "2026-10-31",
              },
            ],
          }),
        },
      },
    });
    renderApp(`/runs/${RUN}`);
    const dates = await screen.findByRole("list", { name: "Period dates" });
    expect(dates.textContent).toBe(
      "Year: Previous month, 2026-10-01 to 2026-10-31 (America/New_York)",
    );
    expect(
      within(screen.getByLabelText("Prompt answers")).getByText("Previous month"),
    ).toBeTruthy();
    cleanup();

    api(viewer);
    renderApp(`/runs/${RUN}`);
    await screen.findByRole("region", { name: "By category" });
    expect(screen.queryByRole("list", { name: "Period dates" })).toBeNull();
  });

  test("history opens a frozen chart and its recorded rows without querying the model", async () => {
    const nextId = "77777777-7777-4777-8777-777777777777";
    const latestDefinition: RunDetail["definition"] = {
      ...preEChartsDefinition,
      blocks: [
        {
          ...preEChartsChart,
          title: "Net amount by category",
          measures: ["m:net"],
          layout: { ...preEChartsChart.layout, w: 640 },
        },
      ],
    };
    const nextRun = detail({
      id: nextId,
      definition: latestDefinition,
      reportRevision: 4,
      status: "queued",
      queries: [],
    });
    const calls = api(viewer, {
      [`GET /api/reports/${REPORT}`]: {
        body: { report: { ...report, revision: 4, definition: latestDefinition } },
      },
      [`GET /api/runs/${RUN}`]: { body: { run: preEChartsRun() } },
      [`GET /api/runs/${RUN}/results`]: { body: preEChartsResults },
      [`POST /api/reports/${REPORT}/runs`]: { status: 202, body: { run: nextRun } },
      [`GET /api/runs/${nextId}`]: { body: { run: nextRun } },
    });
    const { router } = renderApp(`/runs/${RUN}`);
    const block = await screen.findByRole("region", { name: "Quantity by category" });
    const table = await within(block).findByRole("table", { name: "Quantity by category" });
    expect(within(table).getByRole("columnheader", { name: "Quantity" })).toBeTruthy();
    expect(within(table).getByRole("row", { name: "Toys 7" })).toBeTruthy();
    const option = legacyOption("column", chartData(preEChartsChart, result), false);
    expect(option.color).toEqual(expect.arrayContaining(["#e69f00"]));
    const slot = block.closest<HTMLElement>("[data-block-id]");
    expect(slot?.dataset.blockId).toBe("old-chart");
    expect(slot?.style.width).toBe("560px");
    expect(calls.some((call) => call.path === `/api/runs/${RUN}/results`)).toBe(true);
    expect(calls.filter((call) => call.path.startsWith("/api/models/"))).toEqual([]);
    expect(calls.filter((call) => call.path === `/api/reports/${REPORT}`)).toEqual([]);

    await userEvent.click(screen.getByRole("button", { name: "Run again" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/runs/${nextId}`));
    expect(calls.filter((call) => call.method === "POST")).toEqual([
      { method: "POST", path: `/api/reports/${REPORT}/runs`, body: { answers: { p1: [2024] } } },
    ]);
    expect(await screen.findByRole("region", { name: "Net amount by category" })).toBeTruthy();
  });

  test("an unavailable chart keeps its original slot and recorded rows accessible", async () => {
    const calls = api(viewer, {
      [`GET /api/runs/${RUN}`]: {
        body: {
          run: {
            ...preEChartsRun(),
            definition: {
              ...preEChartsDefinition,
              blocks: [
                {
                  ...preEChartsChart,
                  chartConfig: { version: 9, templateRevision: 9, preset: "future" },
                },
              ],
            },
          },
        },
      },
      [`GET /api/runs/${RUN}/results`]: { body: preEChartsResults },
    });
    renderApp(`/runs/${RUN}`);
    const block = await screen.findByRole("region", { name: "Quantity by category" });
    expect(await within(block).findByText(/This chart requires a compatible version/)).toBeTruthy();
    const table = await within(block).findByRole("table");
    expect(within(table).getByRole("row", { name: "Toys 7" })).toBeTruthy();
    expect(block.closest<HTMLElement>("[data-block-id]")?.dataset.blockId).toBe("old-chart");
    expect(calls.filter((call) => call.path.startsWith("/api/models/"))).toEqual([]);
  });

  test("a rejected rerun keeps the original chart and displays the new prompt requirement", async () => {
    const calls = api(viewer, {
      [`GET /api/runs/${RUN}`]: { body: { run: preEChartsRun() } },
      [`GET /api/runs/${RUN}/results`]: { body: preEChartsResults },
      [`POST /api/reports/${REPORT}/runs`]: {
        status: 400,
        body: { error: { code: "prompt_required", message: '"Country" needs an answer' } },
      },
    });
    const { router } = renderApp(`/runs/${RUN}`);
    await userEvent.click(await screen.findByRole("button", { name: "Run again" }));
    expect((await screen.findByRole("alert")).textContent).toContain('"Country" needs an answer');
    expect(router.state.location.pathname).toBe(`/runs/${RUN}`);
    expect(await screen.findByRole("table", { name: "Quantity by category" })).toBeTruthy();
    expect(calls.filter((call) => call.method === "POST")).toEqual([
      { method: "POST", path: `/api/reports/${REPORT}/runs`, body: { answers: { p1: [2024] } } },
    ]);
  });

  test.each([
    ["missing", []],
    ["for another block", [{ seq: 1, blockId: "neighbour", part: "main", result }]],
    ["for another part", [{ seq: 1, blockId: preEChartsChart.id, part: "grand", result }]],
  ])("a finished chart shows its data is unavailable when the result is %s", async (_, results) => {
    const calls = api(viewer, {
      [`GET /api/runs/${RUN}`]: { body: { run: preEChartsRun() } },
      [`GET /api/runs/${RUN}/results`]: { body: { results } },
    });
    renderApp(`/runs/${RUN}`);
    const block = await screen.findByRole("region", { name: "Quantity by category" });
    expect(
      await within(block).findByText("Recorded results are unavailable for this block."),
    ).toBeTruthy();
    expect(within(block).queryByText("Loading results…")).toBeNull();
    expect(within(block).queryByRole("table")).toBeNull();
    expect(calls.filter((call) => call.path.startsWith("/api/models/"))).toEqual([]);
  });

  test("a failed recorded result request reports the error in the chart", async () => {
    api(viewer, {
      [`GET /api/runs/${RUN}`]: { body: { run: preEChartsRun() } },
      [`GET /api/runs/${RUN}/results`]: {
        status: 500,
        body: { error: { code: "internal", message: "Internal Server Error" } },
      },
    });
    renderApp(`/runs/${RUN}`);
    const block = await screen.findByRole("region", { name: "Quantity by category" });
    expect(
      await within(block).findByText("Couldn’t load the recorded results for this block."),
    ).toBeTruthy();
  });

  test("a failed block shows its error; an active run can be cancelled by its requester", async () => {
    const failing = detail({
      status: "running",
      finishedAt: null,
      durationMs: null,
      queries: [
        {
          ...detail().queries[0],
          status: "error",
          errorCode: "query_timeout",
          error: "The query took too long and was stopped",
        } as RunDetail["queries"][number],
      ],
    });
    let cancelled = false;
    const calls = api(viewer, {
      [`GET /api/runs/${RUN}`]: () => ({
        body: { run: cancelled ? { ...failing, status: "cancelled" } : failing },
      }),
      [`POST /api/runs/${RUN}/cancel`]: () => {
        cancelled = true;
        return { body: { run: { ...failing, status: "cancelled" } } };
      },
    });
    renderApp(`/runs/${RUN}`);
    const block = await screen.findByRole("region", { name: "By category" });
    expect(within(block).getByText("The query took too long and was stopped")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: /Cancel run/ }));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith("/cancel"))).toBe(true));
    await waitFor(() => expect(screen.getAllByText("Cancelled").length).toBeGreaterThan(0));
  });

  test("Run now runs with the answers on screen and opens the run", async () => {
    const calls = api(viewer, {
      [`POST /api/models/${MODEL}/query`]: { body: result },
      [`POST /api/reports/${REPORT}/runs`]: {
        status: 202,
        body: { run: detail({ status: "queued" }) },
      },
    });
    const { router } = renderApp(`/reports/${REPORT}?p.p1=${encodeURIComponent("[2024]")}`);
    await userEvent.click(await screen.findByRole("button", { name: "Run now" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/runs/${RUN}`));
    const post = calls.find((c) => c.method === "POST" && c.path === `/api/reports/${REPORT}/runs`);
    expect(post?.body).toEqual({ answers: { p1: [2024] } });
    await screen.findByRole("list", { name: "Run log" });
    // The report stays open beside the run.
    const tabs = screen.getByRole("tablist", { name: "Documents" });
    expect(within(tabs).getAllByRole("tab")).toHaveLength(2);
  });
});

describe("Polling", () => {
  test("a running run polls only while its tab is showing", async () => {
    const calls = api(editor, {
      [`GET /api/runs/${RUN}`]: { body: { run: detail({ status: "running" }) } },
      "GET /api/sources": { body: { sources: [], scanning: false } },
    });
    const polls = () =>
      calls.filter((c) => c.method === "GET" && c.path === `/api/runs/${RUN}`).length;
    const app = renderApp(`/runs/${RUN}`);
    await screen.findByRole("heading", { name: "Sales overview", level: 1 });
    await waitFor(() => expect(polls()).toBeGreaterThanOrEqual(2), { timeout: 4000 });
    // File covers the workspace: the run tab stays open but stops asking.
    await act(() => app.router.navigate("/runs"));
    await screen.findByRole("heading", { name: "Runs", level: 1 });
    const before = polls();
    await new Promise((r) => setTimeout(r, 2000));
    expect(polls()).toBe(before);
    // Back on the tab, it catches up and polls again.
    await act(() => app.router.navigate(`/runs/${RUN}`));
    await waitFor(() => expect(polls()).toBeGreaterThan(before), { timeout: 4000 });
  }, 15000);
});

describe("History pane", () => {
  test("a report's runs show below it; a run opens in its own tab beside the report", async () => {
    api(viewer, { [`POST /api/models/${MODEL}/query`]: { body: result } });
    const { router } = renderApp(`/reports/${REPORT}?p.p1=${encodeURIComponent("[2024]")}`);
    const pane = await screen.findByRole("region", { name: "History, Schedules" });
    const open = await within(pane).findByRole("button", { name: /^Open run queued/ });
    expect(within(open).getByText("Succeeded")).toBeTruthy();
    await userEvent.click(open);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/runs/${RUN}`));
    const tabs = screen.getByRole("tablist", { name: "Documents" });
    expect(within(tabs).getAllByRole("tab")).toHaveLength(2);
  });
});

describe("Schedules", () => {
  test("an editor adds a daily schedule with a live preview of the next runs", async () => {
    const previews: unknown[] = [];
    const calls = api(editor, {
      "POST /api/schedules/preview": ({ body }: { body: { cron: string } }) => {
        previews.push(body);
        if (body.cron.startsWith("*"))
          return {
            status: 400,
            body: {
              error: { code: "invalid_schedule", message: "Schedules run at most every 5 minutes" },
            },
          };
        return { body: { next: ["2026-11-27T07:00:00.000Z", "2026-11-28T07:00:00.000Z"] } };
      },
      [`POST /api/reports/${REPORT}/schedules`]: { status: 201, body: { schedule: {} } },
    });
    // The old schedules address opens the report with the Schedules pane.
    const { router } = renderApp(`/reports/${REPORT}/schedules`);
    expect(await screen.findByText(/doesn’t run by itself yet/)).toBeTruthy();
    expect(router.state.location.pathname).toBe(`/reports/${REPORT}`);
    expect(router.state.location.search).toContain("pane=schedules");
    await userEvent.click(screen.getByRole("button", { name: /Add schedule/ }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.type(within(dialog).getByLabelText("Name"), "Morning");
    expect(within(dialog).getByText(/This zone also decides period dates/)).toBeTruthy();
    expect(within(dialog).getByText("(0 7 * * *)")).toBeTruthy();
    const next = within(dialog).getByRole("region", { name: "Next runs" });
    await waitFor(() => expect(within(next).getAllByRole("listitem")).toHaveLength(2), {
      timeout: 3000,
    });

    fireEvent.change(within(dialog).getByLabelText("Runs"), { target: { value: "custom" } });
    const cron = within(dialog).getByLabelText("Cron expression");
    fireEvent.change(cron, { target: { value: "* * * * *" } });
    expect(
      await within(next).findByText("Schedules run at most every 5 minutes", {}, { timeout: 3000 }),
    ).toBeTruthy();
    fireEvent.change(cron, { target: { value: "0 7 * * *" } });

    // The required prompt needs an answer: the API decides, the dialog shows why.
    await userEvent.click(within(dialog).getByRole("button", { name: "Add schedule" }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "POST" && c.path.endsWith("/schedules"))).toBe(true),
    );
    const body = calls.find((c) => c.method === "POST" && c.path.endsWith("/schedules"))?.body as {
      name: string;
      cron: string;
      enabled: boolean;
    };
    expect(body).toMatchObject({ name: "Morning", cron: "0 7 * * *", enabled: true });
  });

  test("viewers see schedules but can't change them", async () => {
    api(viewer, {
      [`GET /api/reports/${REPORT}/schedules`]: {
        body: {
          schedules: [
            {
              id: "s1",
              reportId: REPORT,
              name: "Morning",
              cron: "0 7 * * 1-5",
              timezone: "Europe/London",
              answers: { p1: [2024] },
              enabled: true,
              next: ["2026-11-27T07:00:00.000Z"],
              lastRun: { id: RUN, status: "succeeded", queuedAt: "2026-11-26T07:00:00.000Z" },
              createdBy: null,
              owner: { id: "00000000-0000-4000-8000-000000000003", displayName: "Ed" },
              ownerCanRun: true,
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
          ],
        },
      },
    });
    renderApp(`/reports/${REPORT}/schedules`);
    expect(await screen.findByText("Weekdays at 07:00")).toBeTruthy();
    expect(screen.getByTitle("Europe/London")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Last run of Morning" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Add schedule/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Edit Morning/ })).toBeNull();
  });
});

describe("sectioned runs", () => {
  const sectioned = ReportDefinitionSchema.parse({
    tabs: [{ id: "tab1", name: "By category", section: { field: "d:cat", dir: "asc" } }],
    blocks: [
      { id: "t", tabId: "tab1", type: "table", title: "Top", columns: ["m:qty"], limit: 1 },
      {
        id: "n",
        tabId: "tab1",
        type: "text",
        markdown: "Text as run",
        layout: { x: 0, y: 400, w: 300, h: 100 },
      },
    ],
  });
  const query = { ...(detail().queries[0] as RunDetail["queries"][number]) };
  const open = (over: object, results: unknown[]) => {
    api(viewer, {
      [`GET /api/runs/${RUN}`]: {
        body: { run: detail({ definition: sectioned, queries: [{ ...query, ...over }] }) },
      },
      [`GET /api/runs/${RUN}/results`]: { body: { results } },
    });
    renderApp(`/runs/${RUN}`);
  };

  test("only the section Max rows cut says so, with the text as run", async () => {
    open({ limitedPartitions: ["Toys"] }, [
      { seq: 1, blockId: "t", part: "main", result: { ...result, limitedPartitions: ["Toys"] } },
    ]);
    const toys = await screen.findByRole("region", { name: "Category: Toys" });
    const home = screen.getByRole("region", { name: "Category: Home" });
    expect(toys.textContent).toContain("Text as run");
    expect(toys.textContent).toMatch(/first 1 row/i);
    expect(home.textContent).not.toMatch(/first 1 row/i);
    expect(screen.queryByText(/sections may be missing/)).toBeNull();
  });

  test("rows a run didn't keep warn that sections may be missing", async () => {
    open({ resultOmitted: true }, []);
    expect(await screen.findByText(/sections may be missing/)).toBeTruthy();
    expect(screen.getByText(/not kept/)).toBeTruthy();
  });
});
