import { afterEach, describe, expect, test } from "bun:test";
import {
  type ModelDefinition,
  parsePeriod,
  type QueryBatchRequest,
  type QuerySpec,
  type ReportDefinitionInput,
  ReportDefinitionSchema,
  resolvePeriod,
} from "@quackui/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { browserCommands } from "./browser/commands";
import { describeFilter, FilterDialog } from "./components/report/filters";
import { browserTimeZone, PeriodInput, selfConsistent } from "./components/report/periods";
import { api as client } from "./lib/api";
import { healthReady, mockApi, renderApp, viewer } from "./test/utils";

afterEach(() => cleanup());

const MODEL = "44444444-4444-4444-8444-444444444444";
const REPORT = "55555555-5555-4555-8555-555555555555";
const ref = { alias: "s", schema: "main", table: "f" };
const definition: ModelDefinition = {
  tables: [{ id: "t:f", ref, role: "fact", label: "Sales" }],
  dimensions: [
    { id: "d:cat", label: "Category", table: ref, column: "cat", kind: "text" },
    { id: "d:year", label: "Year", table: ref, column: "year", kind: "number" },
    { id: "d:quarter", label: "Quarter", table: ref, column: "quarter", kind: "number" },
    { id: "d:day", label: "Order date", table: ref, column: "day", kind: "date" },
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

/** The server's clock, moved by tests to cross midnight. */
let serverNow = new Date("2026-11-28T23:55:00Z");

/** A stand-in for the engine: one row per spec, and the periods it resolved. */
function fakeResult(spec: QuerySpec) {
  const zone = spec.timeZone ?? "UTC";
  const resolvedPeriods = spec.filters
    .filter((f) => f.op === "in_period")
    .map((f) => {
      const period = String(f.values?.[0]);
      return { field: f.field, period, timeZone: zone, ...resolvePeriod(period, serverNow, zone) };
    });
  const ids = [...spec.dimensions, ...spec.measures];
  return {
    columns: ids.map((id) => ({
      id,
      label: id,
      role: id.startsWith("m:") ? "measure" : "dimension",
      kind: id === "d:cat" ? "text" : "number",
      type: "X",
    })),
    rows: [ids.map((id) => (id === "d:year" ? 2024 : id === "d:cat" ? "Toys" : 5))],
    rowCount: 1,
    truncated: false,
    sql: "SELECT 1",
    params: [],
    durationMs: 1,
    cached: false,
    modelVersion: 1,
    ranAt: serverNow.toISOString(),
    ...(resolvedPeriods.length ? { resolvedPeriods } : {}),
  };
}

const reportBody = (def: ReportDefinitionInput, permission: "view" | "edit" = "view") => ({
  report: {
    id: REPORT,
    name: "Sales overview",
    description: null,
    model: { id: MODEL, name: "Retail" },
    folder: { id: "77777777-7777-4777-8777-777777777777", name: "Shared" },
    permission,
    blockCount: def.blocks.length,
    revision: 1,
    createdBy: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedBy: null,
    updatedAt: "2026-01-01T00:00:00.000Z",
    definition: ReportDefinitionSchema.parse(def),
    modelVersion: 1,
  },
});

function api(def: ReportDefinitionInput, batch?: () => { status: number; body: unknown }) {
  return mockApi({
    "GET /api/auth/me": { body: { user: viewer } },
    "GET /api/health": healthReady,
    "GET /api/reports": { body: { reports: [reportBody(def).report] } },
    [`GET /api/reports/${REPORT}`]: { body: reportBody(def) },
    [`GET /api/models/${MODEL}`]: { body: modelDetail },
    "GET /api/models": { body: { models: [modelDetail.model] } },
    [`POST /api/models/${MODEL}/query`]: ({ body }) => ({
      body: fakeResult((body as { spec: QuerySpec }).spec),
    }),
    [`POST /api/models/${MODEL}/query/batch`]: ({ body }) =>
      batch?.() ?? {
        body: {
          completedAt: serverNow.toISOString(),
          outcomes: (body as QueryBatchRequest).specs.map((spec) => ({
            result: fakeResult(spec),
          })),
        },
      },
  });
}

const specs = (calls: { path: string; body: unknown }[]) =>
  calls.filter((c) => c.path.endsWith("/query")).map((c) => (c.body as { spec: QuerySpec }).spec);

const periodReport: ReportDefinitionInput = {
  timeZone: "Europe/London",
  filters: [
    {
      id: "when",
      field: "d:day",
      op: "in_period",
      values: ["last:7:day"],
      prompt: { label: "When", required: false },
    },
  ],
  blocks: [
    { id: "t", type: "table", columns: ["d:year", "m:qty"] },
    { id: "c", type: "table", title: "By category", columns: ["d:cat", "m:qty"] },
  ],
};

function Harness({ initial, onToken }: { initial?: string; onToken: (t?: string) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <PeriodInput
      label="Order date"
      value={value}
      timeZone="UTC"
      onChange={(t) => {
        setValue(t);
        onToken(t);
      }}
    />
  );
}

describe("PeriodInput", () => {
  test("every form can be chosen with the keyboard, with a preview of the dates", async () => {
    const tokens: (string | undefined)[] = [];
    const user = userEvent.setup();
    render(<Harness initial="last:30:day" onToken={(t) => tokens.push(t)} />);
    const kind = screen.getByRole("combobox", { name: "Order date period" });
    expect((kind as HTMLSelectElement).value).toBe("last");
    expect(
      (screen.getByRole("spinbutton", { name: "Order date count" }) as HTMLInputElement).value,
    ).toBe("30");
    const today = new Date().toISOString().slice(0, 10);
    expect(screen.getByText(new RegExp(`to ${today} \\(UTC\\)`))).toBeTruthy();

    await user.tab();
    expect(document.activeElement).toBe(kind);
    await user.selectOptions(kind, "previous");
    await user.selectOptions(screen.getByRole("combobox", { name: "Order date unit" }), "quarter");
    expect(tokens.at(-1)).toBe("previous:quarter");
    await user.selectOptions(kind, "todate");
    expect(tokens.at(-1)).toBe("todate:quarter");
    await user.selectOptions(kind, "yesterday");
    expect(tokens.at(-1)).toBe("yesterday");
    expect(screen.queryByRole("combobox", { name: "Order date unit" })).toBeNull();

    await user.selectOptions(kind, "last");
    const count = screen.getByRole("spinbutton", { name: "Order date count" });
    await user.clear(count);
    expect(parsePeriod(tokens.at(-1))).toBeNull();
    expect(screen.getByText(/Choose a valid period/)).toBeTruthy();
    await user.type(count, "1001");
    expect(parsePeriod(tokens.at(-1))).toBeNull();
    await user.clear(count);
    await user.type(count, "3");
    await user.selectOptions(screen.getByRole("combobox", { name: "Order date unit" }), "week");
    expect(tokens.at(-1)).toBe("last:3:week");

    await user.selectOptions(kind, "range");
    await user.type(screen.getByLabelText("Order date from"), "2026-01-01");
    await user.type(screen.getByLabelText("Order date to"), "2026-03-31");
    expect(tokens.at(-1)).toBe("range:2026-01-01:2026-03-31");
    expect(screen.getByText(/2026-01-01 to 2026-03-31 \(UTC\)/)).toBeTruthy();
  });
});

describe("Report periods in Reading", () => {
  test("queries carry the report zone, and Reading states the resolved dates", async () => {
    serverNow = new Date("2026-11-28T12:00:00Z");
    const calls = api(periodReport);
    renderApp(`/reports/${REPORT}`);
    const dates = await screen.findByRole("list", { name: "Period dates" });
    expect(dates.textContent).toBe(
      "Order date: Last 7 days, 2026-11-22 to 2026-11-28 (Europe/London)",
    );
    const sent = specs(calls);
    expect(sent.length).toBeGreaterThan(0);
    for (const spec of sent) {
      expect(spec.timeZone).toBe("Europe/London");
      expect(spec.filters).toEqual([{ field: "d:day", op: "in_period", values: ["last:7:day"] }]);
    }
  });

  test("relative answers stay relative in the URL; invalid ones are ignored with a notice", async () => {
    serverNow = new Date("2026-11-28T12:00:00Z");
    const calls = api(periodReport);
    const user = userEvent.setup();
    const { router } = renderApp(
      `/reports/${REPORT}?p.when=${encodeURIComponent('["previous:month"]')}`,
    );
    expect((await screen.findByRole("list", { name: "Period dates" })).textContent).toContain(
      "Previous month, 2026-10-01 to 2026-10-31",
    );
    expect(specs(calls)[0]?.filters[0]?.values).toEqual(["previous:month"]);

    const prompts = screen.getByRole("form", { name: "Prompts" });
    await user.selectOptions(
      within(prompts).getByRole("combobox", { name: "When period" }),
      "this",
    );
    await user.selectOptions(within(prompts).getByRole("combobox", { name: "When unit" }), "year");
    await user.click(within(prompts).getByRole("button", { name: "Apply" }));
    await waitFor(() =>
      expect(new URLSearchParams(router.state.location.search).get("p.when")).toBe('["this:year"]'),
    );
    await waitFor(() =>
      expect(screen.getByRole("list", { name: "Period dates" }).textContent).toBe(
        "Order date: This year, 2026-01-01 to 2026-12-31 (Europe/London)",
      ),
    );
    cleanup();

    api(periodReport);
    renderApp(`/reports/${REPORT}?p.when=${encodeURIComponent('["last:0:day"]')}`);
    expect(await screen.findByText(/^Ignored answers that don.t fit: When\.$/)).toBeTruthy();
    cleanup();

    api(periodReport);
    renderApp(`/reports/${REPORT}?p.when=${encodeURIComponent('["2026-01-01"]')}`);
    expect(await screen.findByText(/^Ignored answers that don.t fit: When\.$/)).toBeTruthy();
  });

  test("a drill after midnight moves every loaded block to the new dates together", async () => {
    serverNow = new Date("2026-11-28T23:55:00Z");
    const calls = api({ ...periodReport, timeZone: "UTC" });
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}`);
    const dates = await screen.findByRole("list", { name: "Period dates" });
    expect(dates.textContent).toContain("2026-11-22 to 2026-11-28");
    const batchCount = () => calls.filter((c) => c.path.endsWith("/batch")).length;
    expect(batchCount()).toBe(0);

    serverNow = new Date("2026-11-29T00:05:00Z");
    // Still open overnight: nothing changes by itself.
    expect(dates.textContent).toContain("2026-11-22 to 2026-11-28");
    await user.click(await screen.findByRole("button", { name: "2024" }));
    await waitFor(() => expect(batchCount()).toBe(1));
    await waitFor(() =>
      expect(screen.getByRole("list", { name: "Period dates" }).textContent).toContain(
        "2026-11-23 to 2026-11-29",
      ),
    );
    const batch = calls.find((c) => c.path.endsWith("/batch"))?.body as QueryBatchRequest;
    // Both blocks, including the drilled one, were recalculated in one batch.
    expect(batch.specs.length).toBe(2);
    expect(batch.specs.some((s) => s.filters.some((f) => f.field === "d:year"))).toBe(true);
  });

  test("a tab first opened after midnight moves the whole view to the new date", async () => {
    serverNow = new Date("2026-11-28T23:59:00Z");
    const when = { field: "d:day", op: "in_period" as const, values: ["today"] };
    const def: ReportDefinitionInput = {
      timeZone: "UTC",
      tabs: [
        { id: "tab1", name: "Sales" },
        { id: "tab2", name: "Returns" },
      ],
      filters: [{ id: "f", ...when }],
      blocks: [
        { id: "a", tabId: "tab1", type: "table", title: "Sold", columns: ["d:cat", "m:qty"] },
        { id: "b", tabId: "tab2", type: "table", title: "Returned", columns: ["d:year", "m:qty"] },
      ],
    };
    const calls = api(def);
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}`);
    const dates = () => screen.getByRole("list", { name: "Period dates" }).textContent;
    await screen.findByRole("list", { name: "Period dates" });
    expect(dates()).toContain("2026-11-28");
    expect(calls.filter((c) => c.path.endsWith("/query"))).toHaveLength(1);

    serverNow = new Date("2026-11-29T00:01:00Z");
    await user.click(screen.getByRole("tab", { name: "Returns" }));
    await waitFor(() => expect(dates()).toContain("2026-11-29"));
    await waitFor(() => expect(dates()).not.toContain("2026-11-28"));
    await user.click(screen.getByRole("tab", { name: "Sales" }));
    await screen.findByRole("heading", { name: "Sold" });
    await waitFor(() => expect(dates()).toContain("2026-11-29"));
    expect(dates()).not.toContain("2026-11-28");
    expect(calls.filter((c) => c.path.endsWith("/batch"))).toHaveLength(1);
  });

  test("Refresh Data after midnight takes the new dates with one batch", async () => {
    serverNow = new Date("2026-11-28T23:55:00Z");
    const calls = api({ ...periodReport, timeZone: "UTC" });
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}`);
    const dates = await screen.findByRole("list", { name: "Period dates" });
    expect(dates.textContent).toContain("2026-11-22 to 2026-11-28");
    serverNow = new Date("2026-11-29T00:05:00Z");
    await user.click(screen.getByRole("button", { name: /^Refresh Data$/ }));
    await waitFor(() =>
      expect(screen.getByRole("list", { name: "Period dates" }).textContent).toContain(
        "2026-11-23 to 2026-11-29",
      ),
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.filter((c) => c.path.endsWith("/batch")).length).toBe(1);
    expect(screen.queryByText(/couldn’t be recalculated/)).toBeNull();
  });

  test("a failed recalculation keeps the earlier dates, with an error and a retry", async () => {
    serverNow = new Date("2026-11-28T23:55:00Z");
    let fail = true;
    const calls = api({ ...periodReport, timeZone: "UTC" }, () =>
      fail
        ? { status: 500, body: { error: { code: "internal", message: "Boom" } } }
        : (undefined as unknown as { status: number; body: unknown }),
    );
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}`);
    const dates = await screen.findByRole("list", { name: "Period dates" });
    expect(dates.textContent).toContain("2026-11-22 to 2026-11-28");
    serverNow = new Date("2026-11-29T00:05:00Z");
    await user.click(await screen.findByRole("button", { name: "2024" }));
    expect(await screen.findByText(/Couldn’t refresh report data/)).toBeTruthy();
    expect(await screen.findByText(/couldn’t be recalculated for the new dates/)).toBeTruthy();
    expect(screen.getByRole("list", { name: "Period dates" }).textContent).toContain(
      "2026-11-22 to 2026-11-28",
    );
    // The other block keeps its earlier data rather than mixing days.
    expect(screen.getByRole("cell", { name: "Toys" })).toBeTruthy();

    fail = false;
    await user.click(screen.getByRole("button", { name: /^Refresh Data$/ }));
    await waitFor(() =>
      expect(screen.getByRole("list", { name: "Period dates" }).textContent).toContain(
        "2026-11-23 to 2026-11-29",
      ),
    );
    expect(screen.queryByText(/couldn’t be recalculated/)).toBeNull();
    expect(calls.filter((c) => c.path.endsWith("/batch")).length).toBe(2);
  });
});

test("a new report defaults to the browser's time zone and declares relative dates", async () => {
  const calls = mockApi({
    "POST /api/reports": { status: 201, body: reportBody({ blocks: [] }) },
  });
  await client.createReport({ name: "New", modelId: MODEL });
  const body = calls[0]?.body as {
    definition: { timeZone: string };
    writeFeatures: string[];
  };
  expect(body.definition.timeZone).toBe(browserTimeZone());
  expect(body.writeFeatures).toContain("relativeDates");
});

describe("Filter editor", () => {
  test("In period is offered for date dimensions only, and summaries name the period", async () => {
    const saved: unknown[] = [];
    const user = userEvent.setup();
    const dialog = (field: string) =>
      render(
        <QueryClientProvider client={new QueryClient()}>
          <FilterDialog
            open
            onClose={() => {}}
            initial={{ id: "f", field, op: "in", values: [] }}
            model={definition}
            modelId={MODEL}
            allowPrompt
            timeZone="Asia/Tokyo"
            onSave={(f) => saved.push(f)}
          />
        </QueryClientProvider>,
      );
    mockApi({});
    dialog("d:cat");
    const ops = () =>
      [...(screen.getByRole("combobox", { name: "Condition" }) as HTMLSelectElement).options].map(
        (o) => o.value,
      );
    expect(ops()).not.toContain("in_period");
    cleanup();

    dialog("d:day");
    expect(ops()).toContain("in_period");
    await user.selectOptions(screen.getByRole("combobox", { name: "Condition" }), "in_period");
    expect(screen.getByText(/report’s time zone \(Asia\/Tokyo\)/)).toBeTruthy();
    // What the picker shows is what saves.
    await user.click(screen.getByRole("button", { name: "Save filter" }));
    expect(saved.at(-1)).toMatchObject({ op: "in_period", values: ["last:30:day"] });
    await user.selectOptions(screen.getByRole("combobox", { name: "Order date period" }), "this");
    await user.click(screen.getByRole("button", { name: "Save filter" }));
    expect(saved.at(-1)).toEqual({
      id: "f",
      field: "d:day",
      op: "in_period",
      values: ["this:month"],
    });
    expect(
      describeFilter(
        { field: "d:day", op: "in_period", values: ["last:30:day"] },
        () => "Order date",
      ),
    ).toBe("Order date in last 30 days");
  });
});

describe("Browser commands", () => {
  const invoke = (id: string, input: unknown) => browserCommands.facade.invoke(id, input);
  const docId = `report:${REPORT}`;

  test("an agent checks, adds and uses a calculation, and may not delete it while used", async () => {
    let spec: QuerySpec | undefined;
    mockApi({
      "GET /api/auth/me": { body: { user: { ...viewer, role: "editor" } } },
      "GET /api/health": healthReady,
      "GET /api/reports": { body: { reports: [] } },
      [`GET /api/reports/${REPORT}`]: {
        body: reportBody(
          { blocks: [{ id: "t", type: "table", columns: ["d:cat", "m:qty"] }] },
          "edit",
        ),
      },
      [`GET /api/models/${MODEL}`]: { body: modelDetail },
      "GET /api/models": { body: { models: [modelDetail.model] } },
      [`POST /api/models/${MODEL}/query`]: ({ body }) => {
        spec = (body as { spec: QuerySpec }).spec;
        return { body: fakeResult(spec) };
      },
    });
    renderApp(`/reports/${REPORT}/edit`);
    await screen.findByRole("cell", { name: "Toys" });
    expect(
      await invoke("reports.checkFormula", { docId, role: "measure", formula: "[Quantity] / 0" }),
    ).toMatchObject({ ok: true, value: { ok: true, kind: "number" } });
    expect(
      await invoke("reports.checkFormula", { docId, role: "measure", formula: "[Nope]" }),
    ).toMatchObject({ ok: true, value: { ok: false } });
    await act(async () => {
      expect(
        await invoke("reports.setCalculation", {
          docId,
          calculation: { label: "Double", role: "measure", formula: "[Quantity] * 2" },
        }),
      ).toMatchObject({ ok: true, value: { id: "rc:double", formula: "[m:qty] * 2" } });
      expect(
        await invoke("blocks.setFields", {
          docId,
          blockId: "t",
          fields: { columns: ["d:cat", "rc:double"] },
        }),
      ).toMatchObject({ ok: true });
    });
    await waitFor(() => expect(spec?.calculations?.map((c) => c.id)).toEqual(["rc:double"]));
    expect(
      await invoke("reports.deleteCalculation", { docId, calculationId: "rc:double" }),
    ).toMatchObject({ ok: false, error: { code: "calculation_refused" } });
    const fields = await invoke("reports.fields", { docId });
    expect(JSON.stringify(fields)).toContain("rc:double");
  });

  test("an agent sets the zone and a period filter, then reads the resolved dates", async () => {
    serverNow = new Date("2026-11-28T12:00:00Z");
    mockApi({
      "GET /api/auth/me": { body: { user: { ...viewer, role: "editor" } } },
      "GET /api/health": healthReady,
      "GET /api/reports": { body: { reports: [reportBody(periodReport).report] } },
      [`GET /api/reports/${REPORT}`]: {
        // Editable: the agent edits the draft.
        body: reportBody(
          { blocks: [{ id: "t", type: "table", columns: ["d:cat", "m:qty"] }] },
          "edit",
        ),
      },
      [`GET /api/models/${MODEL}`]: { body: modelDetail },
      "GET /api/models": { body: { models: [modelDetail.model] } },
      [`POST /api/models/${MODEL}/query`]: ({ body }) => ({
        body: fakeResult((body as { spec: QuerySpec }).spec),
      }),
    });
    renderApp(`/reports/${REPORT}/edit`);
    await screen.findByRole("cell", { name: "Toys" });
    await act(async () => {
      expect(
        await invoke("reports.setTimeZone", { docId, timeZone: "Australia/Sydney" }),
      ).toMatchObject({ ok: true, value: { timeZone: "Australia/Sydney" } });
      expect(
        await invoke("reports.setFilters", {
          docId,
          filters: [{ id: "f", field: "d:day", op: "in_period", values: ["last:7:day"] }],
        }),
      ).toMatchObject({ ok: true });
    });
    expect(await invoke("reports.inspectDraft", { docId })).toMatchObject({
      value: { def: { timeZone: "Australia/Sydney" } },
    });
    expect(await invoke("reports.results", { docId, blockId: "t" })).toMatchObject({
      value: {
        state: "ready",
        results: {
          main: {
            resolvedPeriods: [
              {
                field: "d:day",
                period: "last:7:day",
                timeZone: "Australia/Sydney",
                start: "2026-11-22",
                end: "2026-11-28",
              },
            ],
          },
        },
      },
    });
    await act(async () => {
      expect(
        await invoke("reports.setTimeZone", { docId, timeZone: "Mars/Olympus" }),
      ).toMatchObject({ ok: false });
    });
    expect(browserCommands.facade.help("reports.setFilters")).toMatchObject({
      notes: expect.arrayContaining([expect.stringContaining('"in_period"')]),
    });
  });
});

test("a block whose parts resolved a period to different dates is not consistent", () => {
  const p = { field: "d:day", period: "today", timeZone: "UTC" };
  expect(
    selfConsistent([
      { ...p, start: "2026-11-28", end: "2026-11-28" },
      { ...p, start: "2026-11-28", end: "2026-11-28" },
    ]),
  ).toBe(true);
  expect(
    selfConsistent([
      { ...p, start: "2026-11-28", end: "2026-11-28" },
      { ...p, start: "2026-11-29", end: "2026-11-29" },
    ]),
  ).toBe(false);
});
