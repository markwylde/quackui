import { afterEach, describe, expect, test } from "bun:test";
import type {
  ModelDefinition,
  ModelUsage,
  ReportUsage,
  ReportUsageResponse,
  User,
} from "@quackui/shared";
import { ReportDefinitionSchema } from "@quackui/shared";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { browserCommands } from "./browser/commands";
import { sortRows } from "./file/UsagePage";
import { admin, healthReady, mockApi, renderApp, viewer } from "./test/utils";

const { invoke } = browserCommands.facade;

afterEach(() => cleanup());

const MODEL = "44444444-4444-4444-8444-444444444444";
const REPORT = "55555555-5555-4555-8555-555555555555";
const QUIET = "55555555-5555-4555-8555-555555555556";
const FOLDER = "77777777-7777-4777-8777-777777777777";
const editor: User = { ...admin, id: "00000000-0000-4000-8000-000000000003", role: "editor" };

const ref = { alias: "s", schema: "main", table: "f" };
const model: ModelDefinition = {
  tables: [{ id: "t:f", ref, role: "fact", label: "Sales" }],
  dimensions: [{ id: "d:cat", label: "Category", table: ref, column: "cat", kind: "text" }],
  measures: [],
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
const report = (permission: "view" | "edit" = "edit") => ({
  id: REPORT,
  name: "Sales overview",
  description: null,
  model: { id: MODEL, name: "Retail" },
  folder: { id: FOLDER, name: "Shared" },
  permission,
  blockCount: 1,
  revision: 3,
  createdBy: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedBy: null,
  updatedAt: "2026-01-01T00:00:00.000Z",
  definition: ReportDefinitionSchema.parse({
    blocks: [{ id: "t", type: "table", title: "By category", columns: ["d:cat"] }],
  }),
  modelVersion: 1,
});

const today = new Date().toISOString();
const reportRow = (over: Partial<ReportUsage>): ReportUsage => ({
  id: REPORT,
  name: "Sales overview",
  folderId: FOLDER,
  modelId: MODEL,
  modelName: "Retail",
  createdAt: "2025-01-01T00:00:00.000Z",
  views: 0,
  runs: 0,
  lastViewedAt: null,
  lastRunAt: null,
  unused: false,
  ...over,
});
const reportUsage = (days: number): ReportUsageResponse => ({
  days,
  from: "2026-11-10",
  recordingSince: "2026-12-01T00:00:00.000Z",
  reports: [
    reportRow({ views: 12, runs: 3, lastViewedAt: today, lastRunAt: today }),
    reportRow({ id: QUIET, name: "Quarterly costs", unused: true }),
    reportRow({
      id: "55555555-5555-4555-8555-555555555557",
      name: "Sales by region",
      views: 40,
      lastViewedAt: "2026-11-20T00:00:00.000Z",
    }),
  ],
});
const modelRow: ModelUsage = {
  id: MODEL,
  name: "Retail",
  createdAt: "2025-01-01T00:00:00.000Z",
  reports: 3,
  views: 52,
  runs: 3,
  queries: 90,
  lastUsedAt: today,
  unused: false,
};
const folder = {
  id: FOLDER,
  name: "Shared",
  parentId: null,
  kind: "shared",
  owner: null,
  permission: "edit",
  canManage: true,
  canCreate: true,
  reportCount: 3,
};

function api(user: User, extra: Parameters<typeof mockApi>[0] = {}) {
  return mockApi({
    "GET /api/auth/me": { body: { user } },
    "GET /api/health": healthReady,
    "GET /api/folders": { body: { folders: [folder] } },
    "GET /api/usage/reports": (req) => ({
      body: reportUsage(Number(new URLSearchParams(req.search).get("days"))),
    }),
    "GET /api/usage/models": (req) => ({
      body: {
        days: Number(new URLSearchParams(req.search).get("days")),
        from: "2026-11-10",
        recordingSince: "2026-01-01T00:00:00.000Z",
        models: [modelRow],
      },
    }),
    "GET /api/reports": { body: { reports: [report()] } },
    [`GET /api/reports/${REPORT}`]: { body: { report: report() } },
    [`GET /api/models/${MODEL}`]: { body: modelDetail },
    [`POST /api/reports/${REPORT}/views`]: { status: 204 },
    [`GET /api/reports/${REPORT}/schedules`]: { body: { schedules: [] } },
    "GET /api/runs": { body: { runs: [], next: null } },
    ...extra,
  });
}
const grid = () => screen.getByRole("table", { name: /usage/ });
const names = () =>
  within(grid())
    .getAllByRole("row")
    .slice(1)
    .map((r) => r.querySelector("td span")?.textContent);
const viewPosts = (calls: ReturnType<typeof mockApi>) =>
  calls.filter((c) => c.method === "POST" && c.path.endsWith("/views"));

describe("File › Usage", () => {
  test("lists reports least recently used first, marks unused ones and says what views cover", async () => {
    const calls = api(admin);
    renderApp("/admin/usage");
    await screen.findByRole("heading", { name: "Usage", level: 1 });
    await waitFor(() => expect(names()).toHaveLength(3));
    expect(names()).toEqual(["Quarterly costs", "Sales by region", "Sales overview"]);
    expect(within(grid()).getAllByText("Unused")).toHaveLength(1);
    expect(screen.getByRole("note").textContent).toContain("Views and queries are counted since");
    expect(calls.find((c) => c.path === "/api/usage/reports")?.search).toBe("?days=30");
    // The folder reads as elsewhere.
    expect(within(grid()).getAllByText("Shared").length).toBeGreaterThan(0);
  });

  test("sorts by a column, searches by name and shows only unused reports", async () => {
    const user = userEvent.setup();
    api(admin);
    const { router } = renderApp("/admin/usage");
    await waitFor(() => expect(names()).toHaveLength(3));
    await user.click(screen.getByRole("button", { name: "Views" }));
    expect(screen.getByRole("columnheader", { name: "Views" }).getAttribute("aria-sort")).toBe(
      "descending",
    );
    expect(names()).toEqual(["Sales by region", "Sales overview", "Quarterly costs"]);
    await user.type(screen.getByRole("searchbox", { name: "Search by name" }), "sales");
    expect(names()).toEqual(["Sales by region", "Sales overview"]);
    await user.clear(screen.getByRole("searchbox", { name: "Search by name" }));
    await user.click(screen.getByRole("checkbox", { name: /Unused only/ }));
    expect(names()).toEqual(["Quarterly costs"]);
    expect(router.state.location.search).toContain("unused=1");
  });

  test("the window and list are kept in the address; models show queries", async () => {
    const calls = api(admin);
    const { router } = renderApp("/admin/usage?days=90");
    await waitFor(() => expect(names()).toHaveLength(3));
    expect(calls.find((c) => c.path === "/api/usage/reports")?.search).toBe("?days=90");
    expect((screen.getByRole("combobox", { name: "Window" }) as HTMLSelectElement).value).toBe(
      "90",
    );
    fireEvent.click(screen.getByRole("button", { name: "Models" }));
    await waitFor(() => expect(names()).toEqual(["Retail"]));
    expect(router.state.location.search).toContain("list=models");
    expect(within(grid()).getByText("90")).toBeTruthy();
    // Recording began before the window: no notice.
    expect(screen.queryByRole("note")).toBeNull();
  });

  test("opening a report row opens the report, which counts a view", async () => {
    const calls = api(admin);
    const { router } = renderApp("/admin/usage");
    await waitFor(() => expect(names()).toHaveLength(3));
    const row = within(grid()).getByText("Sales overview").closest("tr") as HTMLElement;
    fireEvent.doubleClick(row);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/reports/${REPORT}`));
    await waitFor(() => expect(viewPosts(calls)).toHaveLength(1));
  });

  test("headers toggle direction; Enter on a model opens it", async () => {
    const user = userEvent.setup();
    const calls = api(admin);
    const { router } = renderApp("/admin/usage?list=models");
    await waitFor(() => expect(names()).toEqual(["Retail"]));
    await user.click(screen.getByRole("button", { name: "Queries" }));
    await user.click(screen.getByRole("button", { name: "Queries" }));
    expect(screen.getByRole("columnheader", { name: "Queries" }).getAttribute("aria-sort")).toBe(
      "ascending",
    );
    const row = within(grid()).getByText("Retail").closest("tr") as HTMLElement;
    fireEvent.keyDown(row, { key: "Enter" });
    await waitFor(() => expect(router.state.location.pathname).toBe(`/models/${MODEL}`));
    expect(viewPosts(calls)).toHaveLength(0);
  });

  test("viewers are not authorised by address", async () => {
    api(viewer);
    renderApp("/admin/usage");
    expect(await screen.findByText("You're not authorised to view this page")).toBeTruthy();
  });

  test("not for editors: no menu entry, not authorised by address, commands refused", async () => {
    api(editor);
    renderApp("/admin/usage");
    expect(await screen.findByText("You're not authorised to view this page")).toBeTruthy();
    const links = Array.from(
      screen.getByRole("navigation", { name: "File" }).querySelectorAll("a"),
      (a) => a.textContent,
    );
    expect(links).not.toContain("Usage");
    expect(await invoke("usage.reports", {})).toMatchObject({ ok: false });
    expect(await invoke("usage.models", {})).toMatchObject({ ok: false });
    const o = await invoke("workspace.openFile", { page: "usage" });
    expect(o).toMatchObject({ ok: false });
  });

  test("admins read usage through browser commands", async () => {
    const calls = api(admin);
    renderApp("/home");
    await screen.findByRole("navigation", { name: "File" });
    const r = await invoke("usage.reports", { days: 7 });
    expect(r).toMatchObject({ ok: true });
    expect(calls.find((c) => c.path === "/api/usage/reports")?.search).toBe("?days=7");
    expect(await invoke("usage.models", {})).toMatchObject({ ok: true });
    expect(calls.find((c) => c.path === "/api/usage/models")?.search).toBe("?days=30");
  });
});

describe("counting views", () => {
  test("opening a report counts once; switching tabs and coming back don't", async () => {
    const calls = api(viewer);
    const { router } = renderApp(`/reports/${REPORT}`);
    await waitFor(() => expect(viewPosts(calls)).toHaveLength(1));
    await act(() => router.navigate("/home"));
    await act(() => router.navigate(`/reports/${REPORT}`));
    // Switching to another tab and back, twice.
    for (let i = 0; i < 2; i++) {
      await act(() => router.navigate(`/models/${MODEL}`));
      await screen.findAllByText("Retail");
      await act(() => router.navigate(`/reports/${REPORT}`));
    }
    await screen.findAllByText("Sales overview");
    await new Promise((r) => setTimeout(r, 50));
    expect(viewPosts(calls)).toHaveLength(1);
    expect(viewPosts(calls)[0]?.path).toBe(`/api/reports/${REPORT}/views`);
  });

  test("a tab restored behind a File page isn't counted until it's shown", async () => {
    let calls = api(viewer);
    renderApp(`/reports/${REPORT}`);
    await waitFor(() => expect(viewPosts(calls)).toHaveLength(1));
    cleanup();
    calls = api(viewer);
    const { router } = renderApp("/home", { keepWorkspace: true });
    await waitFor(() =>
      expect(calls.some((c) => c.method === "GET" && c.path === `/api/reports/${REPORT}`)).toBe(
        true,
      ),
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(viewPosts(calls)).toHaveLength(0);
    await act(() => router.navigate(`/reports/${REPORT}`));
    await waitFor(() => expect(viewPosts(calls)).toHaveLength(1));
  });

  test("opening another document past a restored tab doesn't count the restored one", async () => {
    let calls = api(viewer);
    renderApp(`/reports/${REPORT}`);
    await waitFor(() => expect(viewPosts(calls)).toHaveLength(1));
    cleanup();
    calls = api(viewer);
    const { router } = renderApp("/home", { keepWorkspace: true });
    await waitFor(() =>
      expect(calls.some((c) => c.method === "GET" && c.path === `/api/reports/${REPORT}`)).toBe(
        true,
      ),
    );
    await act(() => router.navigate(`/models/${MODEL}`));
    await screen.findAllByText("Retail");
    await new Promise((r) => setTimeout(r, 50));
    expect(viewPosts(calls)).toHaveLength(0);
  });

  test("an Editing address the user can't use counts nothing", async () => {
    const calls = api(editor, {
      [`GET /api/reports/${REPORT}`]: { body: { report: report("view") } },
    });
    renderApp(`/reports/${REPORT}/edit`);
    expect(await screen.findByText(/You can view this report but not change it/)).toBeTruthy();
    await new Promise((r) => setTimeout(r, 50));
    expect(viewPosts(calls)).toHaveLength(0);
  });

  test("a failing count doesn't disturb the report", async () => {
    const calls = api(viewer, {
      [`POST /api/reports/${REPORT}/views`]: { status: 500, body: { error: { code: "x" } } },
    });
    renderApp(`/reports/${REPORT}`);
    await waitFor(() => expect(viewPosts(calls)).toHaveLength(1));
    expect(screen.queryByText(/Request failed/)).toBeNull();
    expect(screen.getAllByText("Sales overview").length).toBeGreaterThan(0);
  });
});

test("never-used dates sort as the oldest", () => {
  const rows = [
    reportRow({ id: "a", name: "A", lastViewedAt: today }),
    reportRow({ id: "b", name: "B" }),
    reportRow({ id: "c", name: "C", lastRunAt: "2026-01-01T00:00:00.000Z" }),
  ];
  expect(sortRows(rows, { key: "lastUsed", dir: "asc" }).map((r) => r.id)).toEqual(["b", "c", "a"]);
  expect(sortRows(rows, { key: "lastViewed", dir: "desc" }).map((r) => r.id)).toEqual([
    "a",
    "b",
    "c",
  ]);
});
