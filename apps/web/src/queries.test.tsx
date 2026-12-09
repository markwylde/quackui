import { afterEach, describe, expect, test } from "bun:test";
import type { QueryRanking, QueryRecord, QueryStatusResponse, User } from "@quackui/shared";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { browserCommands } from "./browser/commands";
import { queryListOf, queryWindowOf } from "./file/QueriesPage";
import { duration } from "./lib/queries";
import { admin, healthReady, mockApi, renderApp, viewer } from "./test/utils";

const { invoke } = browserCommands.facade;

afterEach(() => cleanup());

const MODEL = "44444444-4444-4444-8444-444444444444";
const REPORT = "55555555-5555-4555-8555-555555555555";
const Q1 = "66666666-6666-4666-8666-666666666661";
const Q2 = "66666666-6666-4666-8666-666666666662";
const editor: User = { ...admin, id: "00000000-0000-4000-8000-000000000003", role: "editor" };

const status: QueryStatusResponse = {
  slots: { limit: 4, running: 1, waitingLimit: 64, waiting: 2 },
  active: { waiting: 3, running: 5 },
  runs: { queued: 6, running: 1, concurrencyPerInstance: 2 },
  cache: {
    enabled: true,
    ttlSeconds: 300,
    entries: 12,
    bytes: 2048,
    capBytes: 1024 * 1024,
    hits: 40,
    expired: 0,
  },
};
const record = (over: Partial<QueryRecord> = {}): QueryRecord => ({
  id: Q1,
  modelId: MODEL,
  modelName: "Retail",
  reportId: REPORT,
  reportName: "Sales overview",
  origin: "app",
  status: "running",
  queuedAt: new Date(Date.now() - 4000).toISOString(),
  startedAt: new Date(Date.now() - 3000).toISOString(),
  endedAt: null,
  waitMs: 1000,
  durationMs: 3000,
  rowCount: null,
  errorCode: null,
  error: null,
  sql: "SELECT cat, sum(qty) FROM sales GROUP BY 1",
  cancelRequested: false,
  ...over,
});
const failed = record({
  id: Q2,
  reportId: null,
  reportName: null,
  origin: "api",
  status: "failed",
  endedAt: new Date().toISOString(),
  durationMs: 120,
  errorCode: "query_failed",
  error: "Binder Error: column qty not found",
  sql: "SELECT qty FROM nowhere",
});
const ranking = (over: Partial<QueryRanking> = {}): QueryRanking => ({
  id: REPORT,
  name: "Sales overview",
  modelId: MODEL,
  modelName: "Retail",
  queries: 10,
  totalMs: 65000,
  avgMs: 6500,
  maxMs: 20000,
  failures: 1,
  lastRanAt: new Date().toISOString(),
  ...over,
});
const report = {
  id: REPORT,
  name: "Sales overview",
  description: null,
  model: { id: MODEL, name: "Retail" },
  folder: null,
  permission: "edit",
  blockCount: 0,
  revision: 1,
  createdBy: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedBy: null,
  updatedAt: "2026-01-01T00:00:00.000Z",
  definition: { filters: [], tabs: [{ id: "tab1", name: "Page 1" }], blocks: [] },
  modelVersion: 1,
};

type Calls = ReturnType<typeof mockApi>;
function api(
  user: User,
  {
    active = [record()],
    extra = {},
  }: { active?: QueryRecord[]; extra?: Parameters<typeof mockApi>[0] } = {},
) {
  const search = (req: { search?: string }) => new URLSearchParams(req.search).get("window");
  return mockApi({
    "GET /api/auth/me": { body: { user } },
    "GET /api/health": healthReady,
    "GET /api/queries/status": { body: status },
    "GET /api/queries/active": { body: { queries: active } },
    "GET /api/queries/slowest": (req) => ({
      body: {
        window: search(req),
        queries: [record({ status: "ok", endedAt: new Date().toISOString(), rowCount: 3 })],
      },
    }),
    "GET /api/queries/failing": (req) => ({ body: { window: search(req), queries: [failed] } }),
    "GET /api/queries/reports": (req) => ({
      body: {
        window: search(req),
        rows: [
          ranking(),
          ranking({ id: null, name: null, modelId: null, modelName: null, totalMs: 500 }),
        ],
      },
    }),
    "GET /api/queries/models": (req) => ({
      body: {
        window: search(req),
        rows: [ranking({ id: MODEL, name: "Retail", modelId: null, modelName: null })],
      },
    }),
    [`POST /api/queries/${Q1}/cancel`]: { status: 204 },
    [`GET /api/reports/${REPORT}`]: { body: { report } },
    [`POST /api/reports/${REPORT}/views`]: { status: 204 },
    [`GET /api/reports/${REPORT}/schedules`]: { body: { schedules: [] } },
    "GET /api/runs": { body: { runs: [], next: null } },
    ...extra,
  });
}
const count = (calls: Calls, path: string) => calls.filter((c) => c.path === path).length;
const grid = () => screen.getByRole("table", { name: /queries|Query time/ });
const sql = () => document.querySelector("pre")?.textContent;
const rows = () => within(grid()).getAllByRole("row").slice(1);
const fileLinks = () =>
  Array.from(
    screen.getByRole("navigation", { name: "File" }).querySelectorAll("a"),
    (a) => a.textContent,
  );

describe("File › Queries", () => {
  test("shows status and active queries by default, with the SQL of the selected one", async () => {
    const calls = api(admin);
    renderApp("/admin/queries");
    await screen.findByRole("heading", { name: "Queries", level: 1 });
    const strip = await screen.findByLabelText("Query status");
    expect(strip.textContent).toContain("1 of 4 running");
    expect(strip.textContent).toContain("2 of 64 waiting");
    expect(strip.textContent).toContain("5 running");
    expect(strip.textContent).toContain("3 waiting");
    expect(strip.textContent).toContain("6 queued");
    expect(strip.textContent).toContain("12 entries");
    expect(strip.textContent).toContain("40 hits");
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(screen.getByRole("button", { name: "Active" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    // No window for the live list.
    expect(screen.queryByLabelText("Window")).toBeNull();
    expect(sql()).toBe(record().sql);
    expect(screen.getByText("Timings")).toBeTruthy();
    expect(count(calls, "/api/queries/slowest")).toBe(0);
  });

  test("status polls every 5 seconds; active only while it is the chosen list", async () => {
    api(admin);
    const { qc, router } = renderApp("/admin/queries");
    await waitFor(() => expect(rows()).toHaveLength(1));
    const interval = (key: string[]) => {
      const q = qc.getQueryCache().find({ queryKey: key, exact: true });
      const opt = q?.observers[0]?.options.refetchInterval;
      return typeof opt === "function" ? opt(q as never) : opt;
    };
    expect(interval(["queries", "status"])).toBe(5000);
    expect(interval(["queries", "active"])).toBe(5000);
    await act(() => router.navigate("/admin/queries?list=slowest"));
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(interval(["queries", "status"])).toBe(5000);
    expect(interval(["queries", "active"]) || undefined).toBeUndefined();
  });

  test("the cache shows off when disabled", async () => {
    api(admin, {
      extra: {
        "GET /api/queries/status": {
          body: { ...status, cache: { ...status.cache, enabled: false } },
        },
      },
    });
    renderApp("/admin/queries");
    const strip = await screen.findByLabelText("Query status");
    expect(within(strip).getByText("Off")).toBeTruthy();
  });

  test("the list and window live in the address; bad values fall back", async () => {
    const user = userEvent.setup();
    const calls = api(admin);
    const { router } = renderApp("/admin/queries");
    await waitFor(() => expect(rows()).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "Failing" }));
    await waitFor(() => expect(router.state.location.search).toBe("?list=failing"));
    await waitFor(() =>
      expect(calls.find((c) => c.path === "/api/queries/failing")?.search).toBe("?window=7d"),
    );
    await within(grid()).findByText("No report");
    expect(screen.getByText(/Binder Error: column qty not found/)).toBeTruthy();
    expect(sql()).toBe("SELECT qty FROM nowhere");
    // No Cancel outside the live list.
    expect(within(grid()).queryByRole("button", { name: /Cancel/ })).toBeNull();
    await user.selectOptions(screen.getByLabelText("Window"), "24h");
    await waitFor(() => expect(router.state.location.search).toBe("?list=failing&window=24h"));
    await waitFor(() =>
      expect(calls.filter((c) => c.path === "/api/queries/failing").at(-1)?.search).toBe(
        "?window=24h",
      ),
    );
    expect(queryListOf("nonsense")).toBe("active");
    expect(queryWindowOf("1y")).toBe("7d");
    cleanup();

    const calls2 = api(admin);
    renderApp("/admin/queries?list=bogus&window=1y");
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(screen.getByRole("button", { name: "Active" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(count(calls2, "/api/queries/active")).toBeGreaterThan(0);
  });

  test("slowest shows ended queries in the window", async () => {
    const calls = api(admin);
    renderApp("/admin/queries?list=slowest&window=30d");
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(calls.find((c) => c.path === "/api/queries/slowest")?.search).toBe("?window=30d");
    expect((screen.getByLabelText("Window") as HTMLSelectElement).value).toBe("30d");
    expect(within(grid()).getByText("Sales overview")).toBeTruthy();
  });

  test("a report row opens the report; the no-report row opens nothing; models open models", async () => {
    api(admin);
    const { router } = renderApp("/admin/queries?list=reports");
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(within(grid()).getByText("1 min 5 s")).toBeTruthy();
    fireEvent.doubleClick(rows()[1] as HTMLElement);
    await act(async () => {});
    expect(router.state.location.pathname).toBe("/admin/queries");
    fireEvent.doubleClick(rows()[0] as HTMLElement);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/reports/${REPORT}`));
    cleanup();

    api(admin);
    const app = renderApp("/admin/queries?list=models");
    await waitFor(() => expect(rows()).toHaveLength(1));
    fireEvent.keyDown(rows()[0] as HTMLElement, { key: "Enter" });
    await waitFor(() => expect(app.router.state.location.pathname).toBe(`/models/${MODEL}`));
  });

  test("Cancel asks first; keeping it running sends nothing, confirming cancels and refreshes", async () => {
    const user = userEvent.setup();
    const calls = api(admin);
    renderApp("/admin/queries");
    await waitFor(() => expect(rows()).toHaveLength(1));
    const cancel = () =>
      within(grid()).getByRole("button", { name: "Cancel query of Sales overview" });
    await user.click(cancel());
    let dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("Sales overview (Retail)");
    await user.click(within(dialog).getByRole("button", { name: "Keep running" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(count(calls, `/api/queries/${Q1}/cancel`)).toBe(0);

    const before = count(calls, "/api/queries/active");
    const statusBefore = count(calls, "/api/queries/status");
    await user.click(cancel());
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Cancel query" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.find((c) => c.path === `/api/queries/${Q1}/cancel`)?.method).toBe("POST");
    await waitFor(() => expect(count(calls, "/api/queries/active")).toBeGreaterThan(before));
    expect(count(calls, "/api/queries/status")).toBeGreaterThan(statusBefore);
  });

  test("cancelling a query that already finished says so and refreshes", async () => {
    const user = userEvent.setup();
    const calls = api(admin, {
      extra: {
        [`POST /api/queries/${Q1}/cancel`]: {
          status: 409,
          body: { error: { code: "query_finished", message: "The query already finished" } },
        },
      },
    });
    renderApp("/admin/queries");
    await waitFor(() => expect(rows()).toHaveLength(1));
    const before = count(calls, "/api/queries/active");
    await user.click(within(grid()).getByRole("button", { name: /^Cancel query of/ }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel query" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("The query already finished.")).toBeTruthy();
    await waitFor(() => expect(count(calls, "/api/queries/active")).toBeGreaterThan(before));
  });

  test("a query being cancelled can't be cancelled again", async () => {
    api(admin, { active: [record({ cancelRequested: true })] });
    renderApp("/admin/queries");
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(within(grid()).getByText("Cancelling")).toBeTruthy();
    expect(
      (within(grid()).getByRole("button", { name: /^Cancel query of/ }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  test("no active queries says so", async () => {
    api(admin, { active: [] });
    renderApp("/admin/queries");
    expect(await screen.findByText("No queries are running.")).toBeTruthy();
  });

  test("not for editors or viewers: no menu entry, not authorised by address, commands refused", async () => {
    for (const user of [editor, viewer]) {
      api(user);
      renderApp("/admin/queries");
      expect(await screen.findByText("You're not authorised to view this page")).toBeTruthy();
      expect(fileLinks()).not.toContain("Queries");
      cleanup();
    }
    api(editor);
    renderApp("/home");
    await screen.findByRole("navigation", { name: "File" });
    for (const [command, input] of [
      ["queries.status", {}],
      ["queries.list", { list: "active" }],
      ["queries.cancel", { id: Q1 }],
      ["workspace.openFile", { page: "queries" }],
    ] as const)
      expect(await invoke(command, input)).toMatchObject({
        ok: false,
        error: { code: "forbidden" },
      });
  });
});

describe("queries commands", () => {
  test("admins read status and lists; active ignores the window", async () => {
    const calls = api(admin);
    renderApp("/home");
    await screen.findByRole("navigation", { name: "File" });
    expect(await invoke("queries.status", {})).toEqual({ ok: true, value: status });
    const slow = await invoke("queries.list", { list: "slowest", window: "24h" });
    expect(slow).toMatchObject({ ok: true, value: { window: "24h", queries: [{ id: Q1 }] } });
    expect(calls.find((c) => c.path === "/api/queries/slowest")?.search).toBe("?window=24h");
    const models = await invoke("queries.list", { list: "models" });
    expect(models).toMatchObject({ ok: true, value: { window: "7d", rows: [{ id: MODEL }] } });
    const active = await invoke("queries.list", { list: "active", window: "30d" });
    expect(active).toMatchObject({ ok: true, value: { queries: [{ id: Q1 }] } });
    expect(calls.find((c) => c.path === "/api/queries/active")?.search).toBeUndefined();
    expect(await invoke("workspace.openFile", { page: "queries" })).toMatchObject({ ok: true });
  });

  const decide = async (button: string, names = "Sales overview") => {
    const r = await invoke("queries.cancel", { id: Q1 });
    expect(r).toMatchObject({ ok: true, value: { state: "pending" } });
    const operationId = (r as { value: { operationId: string } }).value.operationId;
    const d = await screen.findByRole("dialog");
    expect(d.textContent).toContain(names);
    await userEvent.click(within(d).getByRole("button", { name: button }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    let out: unknown;
    await waitFor(async () => {
      out = await invoke("operations.inspect", { operationId });
      expect(out).not.toMatchObject({ value: { state: "pending" } });
    });
    return out;
  };

  test("cancel asks first: declined keeps it, confirmed cancels", async () => {
    const calls = api(admin);
    renderApp("/home");
    await screen.findByRole("navigation", { name: "File" });
    expect(await decide("Keep running")).toMatchObject({
      ok: true,
      value: { state: "succeeded", value: { cancelled: false } },
    });
    expect(count(calls, `/api/queries/${Q1}/cancel`)).toBe(0);
    expect(await decide("Cancel query")).toMatchObject({
      ok: true,
      value: { state: "succeeded", value: { cancelled: true } },
    });
    expect(count(calls, `/api/queries/${Q1}/cancel`)).toBe(1);
  });

  test("a finished query reports query_finished", async () => {
    api(admin, {
      extra: {
        [`POST /api/queries/${Q1}/cancel`]: {
          status: 409,
          body: { error: { code: "query_finished", message: "The query already finished" } },
        },
      },
    });
    renderApp("/home");
    await screen.findByRole("navigation", { name: "File" });
    // Ended between listing and confirming.
    expect(await decide("Cancel query")).toMatchObject({
      ok: true,
      value: { state: "failed", error: { code: "query_finished" } },
    });
    cleanup();

    // Not in the (capped) active list: still asked, and the server says it ended.
    api(admin, {
      active: [],
      extra: {
        [`POST /api/queries/${Q1}/cancel`]: {
          status: 409,
          body: { error: { code: "query_finished", message: "The query already finished" } },
        },
      },
    });
    renderApp("/home");
    await screen.findByRole("navigation", { name: "File" });
    expect(await decide("Cancel query", Q1)).toMatchObject({
      ok: true,
      value: { state: "failed", error: { code: "query_finished" } },
    });
  });
});

test("durations read in ms, seconds and minutes", () => {
  expect(duration(null)).toBe("—");
  expect(duration(850)).toBe("850 ms");
  expect(duration(1500)).toBe("1.5 s");
  expect(duration(42000)).toBe("42 s");
  expect(duration(65000)).toBe("1 min 5 s");
  expect(duration(9960)).toBe("10 s");
  expect(duration(59_600)).toBe("1 min 0 s");
  expect(duration(119_600)).toBe("2 min 0 s");
});
