import { afterEach, describe, expect, test } from "bun:test";
import type { ModelDefinition, ReportDetail, User } from "@quackui/shared";
import { ReportDefinitionSchema } from "@quackui/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { browserCommands } from "./browser/commands";
import { DecisionProvider } from "./browser/decisions";
import { VersionsList } from "./components/report/VersionsList";
import { admin, healthReady, mockApi, renderApp, viewer } from "./test/utils";

afterEach(() => cleanup());

const { invoke } = browserCommands.facade;
const run = async (name: string, input: object) => {
  let out: Awaited<ReturnType<typeof invoke>> | undefined;
  await act(async () => {
    out = await invoke(name, input);
  });
  return out as { ok: boolean; value?: unknown; error?: { code: string } };
};

const MODEL = "44444444-4444-4444-8444-444444444444";
const REPORT = "55555555-5555-4555-8555-555555555555";
const editor: User = {
  ...admin,
  id: "00000000-0000-4000-8000-000000000003",
  role: "editor",
  displayName: "Ed",
};
const ref = { alias: "s", schema: "main", table: "f" };
const model: ModelDefinition = {
  tables: [{ id: "t:f", ref, role: "fact", label: "Sales" }],
  dimensions: [{ id: "d:cat", label: "Category", table: ref, column: "cat", kind: "text" }],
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
const current = ReportDefinitionSchema.parse({
  filters: [],
  blocks: [{ id: "t", type: "table", title: "By category", columns: ["d:cat"] }],
});
const older = ReportDefinitionSchema.parse({
  filters: [],
  blocks: [
    { id: "t", type: "table", title: "By category", columns: ["d:cat"] },
    { id: "c", type: "table", title: "Quantities", columns: ["m:qty"] },
  ],
});
const at = "2026-11-01T10:00:00.000Z";
const report = (revision: number, definition = current): ReportDetail => ({
  id: REPORT,
  name: "Sales overview",
  description: null,
  model: { id: MODEL, name: "Retail" },
  folder: { id: "77777777-7777-4777-8777-777777777777", name: "Shared" },
  permission: "edit",
  blockCount: definition.blocks.length,
  revision,
  createdBy: null,
  createdAt: at,
  updatedBy: { id: editor.id, displayName: "Ed" },
  updatedAt: at,
  tags: [],
  favourite: false,
  definition,
  modelVersion: 1,
});
const revisions = {
  revisions: [
    {
      revision: 3,
      name: "Sales overview",
      createdBy: { id: editor.id, displayName: "Ed" },
      createdAt: at,
      current: true,
    },
    {
      revision: 2,
      name: "Sales",
      createdBy: { id: "x", displayName: "Ann" },
      createdAt: at,
      current: false,
    },
  ],
  limit: 50,
};
const revision2 = {
  revision: {
    ...revisions.revisions[1],
    description: null,
    definition: older,
  },
};

function api(user: User, extra: Record<string, unknown> = {}) {
  let now = report(3);
  const calls = mockApi({
    "GET /api/auth/me": { body: { user } },
    "GET /api/health": healthReady,
    "GET /api/reports": { body: { reports: [now] } },
    [`GET /api/reports/${REPORT}`]: () => ({ body: { report: now } }),
    [`GET /api/models/${MODEL}`]: { body: modelDetail },
    "GET /api/runs": { body: { runs: [], next: null } },
    [`GET /api/reports/${REPORT}/schedules`]: { body: { schedules: [] } },
    [`GET /api/reports/${REPORT}/revisions`]: { body: revisions },
    [`GET /api/reports/${REPORT}/revisions/2`]: { body: revision2 },
    [`PUT /api/reports/${REPORT}`]: ({ body }: { body: { name: string } }) => {
      now = { ...report(now.revision + 1), name: body.name };
      return { body: { report: now } };
    },
    [`POST /api/reports/${REPORT}/revisions/2/restore`]: () => {
      now = { ...report(now.revision + 1, older), name: "Sales" };
      return { body: { report: now } };
    },
    "GET /api/sources": { body: { sources: [], scanning: false } },
    ...extra,
  } as Parameters<typeof mockApi>[0]);
  return calls;
}

/** Whether any Undo control (toolbar or ribbon) can be used. */
const canUndo = () =>
  screen
    .getAllByRole("button", { name: /^Undo/ })
    .some(
      (b) =>
        !(b as HTMLButtonElement).disabled &&
        b.getAttribute("aria-disabled") !== "true" &&
        b.getAttribute("title") !== "Undo: Nothing to undo",
    );

const restoreCall = (calls: ReturnType<typeof api>) =>
  calls.find((c) => c.method === "POST" && c.path.endsWith("/restore"));

describe("Versions tab", () => {
  test("lists revisions, compares one with the current revision and restores it", async () => {
    const calls = api(editor);
    const { router } = renderApp(`/reports/${REPORT}?pane=versions`);
    const pane = await screen.findByRole("region", { name: "History, Schedules, Versions" });
    const list = await within(pane).findByRole("list", { name: "Revisions" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringMatching(/^#3Ed.*Current$/),
      expect.stringMatching(/^#2Ann · “Sales”/),
    ]);
    expect(within(pane).getByText(/The last 50 revisions are kept/)).toBeTruthy();

    const user = userEvent.setup();
    await user.click(within(pane).getByRole("button", { name: "Compare revision 2" }));
    const changes = await within(pane).findByRole("list", { name: "Changes since revision 2" });
    expect(
      within(changes)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["ChangedNameSales overview · was “Sales”", "RemovedBlockQuantities · on Page 1"]);
    await user.click(within(pane).getByRole("button", { name: "Restore" }));
    const confirm = await screen.findByRole("dialog", { name: "Restore revision 2?" });
    await user.click(within(confirm).getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(restoreCall(calls)?.body).toEqual({ baseRevision: 3 }));
    await screen.findByRole("heading", { name: "Sales", level: 1 });
    expect(router.state.location.search).toContain("pane=versions");
  });

  test("restoring while editing reloads the builder with a fresh undo history", async () => {
    const calls = api(editor);
    renderApp(`/reports/${REPORT}/edit?pane=versions`);
    const pane = await screen.findByRole("region", { name: "History, Schedules, Versions" });
    const user = userEvent.setup();
    await screen.findByRole("group", { name: "By category (table)" });
    // A saved edit can still be undone, until a restore reloads the builder.
    await user.type(screen.getByLabelText("Report name"), "!");
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));
    await waitFor(() => expect(canUndo()).toBe(true));
    await user.click(await within(pane).findByRole("button", { name: "Compare revision 2" }));
    await user.click(await within(pane).findByRole("button", { name: "Restore" }));
    const confirm = await screen.findByRole("dialog", { name: "Restore revision 2?" });
    await user.click(within(confirm).getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(restoreCall(calls)?.body).toEqual({ baseRevision: 4 }));
    expect(await screen.findByRole("group", { name: "Quantities (table)" })).toBeTruthy();
    expect((screen.getByLabelText("Report name") as HTMLInputElement).value).toBe("Sales");
    expect(canUndo()).toBe(false);
  });

  test("viewers have no Versions tab", async () => {
    api(viewer);
    renderApp(`/reports/${REPORT}?pane=versions`);
    expect(await screen.findByRole("region", { name: "History, Schedules" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: /Versions/ })).toBeNull();
  });

  test("Restore waits while the builder has unsaved changes", async () => {
    const calls = api(editor);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <DecisionProvider>
          <VersionsList report={report(3)} model={model} dirty />
        </DecisionProvider>
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Compare revision 2" }));
    await screen.findByRole("list", { name: "Changes since revision 2" });
    const restore = screen.getByRole("button", { name: "Restore" }) as HTMLButtonElement;
    expect(restore.disabled).toBe(true);
    expect(screen.getByText(/Save or discard your changes before restoring/)).toBeTruthy();
    expect(restoreCall(calls)).toBeUndefined();
  });

  test("a restore is sent from the revision the user confirmed, and waits for edits made meanwhile", async () => {
    const calls = api(editor);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (revision: number, dirty: boolean) => (
      <QueryClientProvider client={qc}>
        <DecisionProvider>
          <VersionsList report={report(revision)} model={model} dirty={dirty} />
        </DecisionProvider>
      </QueryClientProvider>
    );
    const { rerender } = render(view(3, false));
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Compare revision 2" }));
    await screen.findByRole("list", { name: "Changes since revision 2" });
    await user.click(screen.getByRole("button", { name: "Restore" }));
    let confirm = await screen.findByRole("dialog", { name: "Restore revision 2?" });
    // Edited while the confirmation is open: refused, nothing sent.
    rerender(view(3, true));
    await user.click(within(confirm).getByRole("button", { name: "Restore" }));
    expect(
      await screen.findByText(/^Save or discard your changes before restoring a revision$/),
    ).toBeTruthy();
    expect(restoreCall(calls)).toBeUndefined();
    // Saved elsewhere while the confirmation is open: sent from the revision it named.
    rerender(view(3, false));
    await user.click(screen.getByRole("button", { name: "Restore" }));
    confirm = await screen.findByRole("dialog", { name: "Restore revision 2?" });
    rerender(view(4, false));
    await user.click(within(confirm).getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(restoreCall(calls)?.body).toEqual({ baseRevision: 3 }));
  });

  test("a field only the past revision has is named by its own calculation", async () => {
    const withCalc = ReportDefinitionSchema.parse({
      ...older,
      calculations: [
        { id: "rc:margin", label: "Margin", role: "dimension", formula: "upper([d:cat])" },
      ],
      filters: [{ id: "f", field: "rc:margin", op: "eq", values: ["x"] }],
    });
    api(editor, {
      [`GET /api/reports/${REPORT}/revisions/2`]: {
        body: { revision: { ...revision2.revision, definition: withCalc } },
      },
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <DecisionProvider>
          <VersionsList report={report(3)} model={model} dirty={false} />
        </DecisionProvider>
      </QueryClientProvider>,
    );
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Compare revision 2" }));
    const changes = await screen.findByRole("list", { name: "Changes since revision 2" });
    expect(changes.textContent).toContain("Margin");
    expect(changes.textContent).not.toContain("rc:margin");
  });

  test("a revision with the current content has no differences", async () => {
    api(editor, {
      [`GET /api/reports/${REPORT}/revisions/2`]: {
        body: { revision: { ...revision2.revision, name: "Sales overview", definition: current } },
      },
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <DecisionProvider>
          <VersionsList report={report(3)} model={model} dirty={false} />
        </DecisionProvider>
      </QueryClientProvider>,
    );
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Compare revision 2" }));
    expect(await screen.findByText("No differences from the current revision.")).toBeTruthy();
  });
});

describe("version commands", () => {
  test("list, compare and restore after the user confirms", async () => {
    const calls = api(editor);
    renderApp(`/reports/${REPORT}`);
    await screen.findByRole("heading", { name: "Sales overview", level: 1 });
    expect(await run("reports.revisions", { reportId: REPORT })).toMatchObject({
      ok: true,
      value: { limit: 50, revisions: [{ revision: 3, current: true }, { revision: 2 }] },
    });
    expect(await run("reports.compareRevision", { reportId: REPORT, revision: 2 })).toMatchObject({
      ok: true,
      value: {
        revision: 2,
        currentRevision: 3,
        changes: [
          { kind: "changed", area: "name" },
          { kind: "removed", area: "block", label: "Quantities" },
        ],
      },
    });
    const pending = await run("reports.restoreRevision", { reportId: REPORT, revision: 2 });
    expect(pending).toMatchObject({ ok: true, value: { state: "pending" } });
    const d = await screen.findByRole("dialog", { name: "Restore revision 2?" });
    expect(restoreCall(calls)).toBeUndefined();
    await userEvent.click(within(d).getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(restoreCall(calls)?.body).toEqual({ baseRevision: 3 }));
    await screen.findByRole("heading", { name: "Sales", level: 1 });
  });

  test("restore is refused while the builder has unsaved changes", async () => {
    const calls = api(editor);
    renderApp(`/reports/${REPORT}/edit`);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Report name"), "!");
    expect(await run("reports.restoreRevision", { reportId: REPORT, revision: 2 })).toMatchObject({
      ok: false,
      error: { code: "unsaved_changes" },
    });
    expect(restoreCall(calls)).toBeUndefined();
  });

  test("an id in capitals still finds the open builder's unsaved changes", async () => {
    const calls = api(editor);
    renderApp(`/reports/${REPORT}/edit`);
    await userEvent.setup().type(await screen.findByLabelText("Report name"), "!");
    expect(
      await run("reports.restoreRevision", { reportId: REPORT.toUpperCase(), revision: 2 }),
    ).toMatchObject({ ok: false, error: { code: "unsaved_changes" } });
    expect(restoreCall(calls)).toBeUndefined();
  });

  test("viewers can't use them", async () => {
    const calls = api(viewer);
    renderApp(`/reports/${REPORT}`);
    await screen.findByRole("heading", { name: "Sales overview", level: 1 });
    for (const [id, input] of [
      ["reports.revisions", { reportId: REPORT }],
      ["reports.compareRevision", { reportId: REPORT, revision: 2 }],
      ["reports.restoreRevision", { reportId: REPORT, revision: 2 }],
    ] as const)
      expect(await run(id, input)).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(calls.some((c) => c.path.includes("/revisions"))).toBe(false);
  });
});
