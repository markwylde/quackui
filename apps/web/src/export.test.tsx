import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  encodeExportNotices,
  type ModelDefinition,
  type QueryResult,
  ReportDefinitionSchema,
  type RunDetail,
  type User,
} from "@quackui/shared";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { browserCommands } from "./browser/commands";
import { exportErrorMessage } from "./components/export/exports";
import { ApiError, dispositionFileName } from "./lib/api";
import { admin, healthReady, mockApi, renderApp, viewer } from "./test/utils";

afterEach(() => cleanup());

const MODEL = "44444444-4444-4444-8444-444444444444";
const REPORT = "55555555-5555-4555-8555-555555555555";
const RUN = "66666666-6666-4666-8666-666666666666";
const editor: User = { ...admin, id: "00000000-0000-4000-8000-000000000003", role: "editor" };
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
  blocks: [
    {
      id: "t",
      type: "table",
      title: "By category",
      columns: ["d:cat", "m:qty"],
      pageSize: 10,
      layout: { x: 0, y: 0, w: 560, h: 300 },
    },
  ],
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
const result: QueryResult = {
  columns: [
    { id: "d:cat", label: "Category", role: "dimension", kind: "text", type: "VARCHAR" },
    { id: "m:qty", label: "Quantity", role: "measure", kind: "number", type: "BIGINT" },
  ],
  rows: [["Toys", 7], ["Home", 10], ...Array.from({ length: 10 }, (_, i) => [`Item ${i + 3}`, i])],
  rowCount: 12,
  truncated: false,
  sql: "x",
  params: [],
  durationMs: 1,
  cached: false,
  modelVersion: 1,
  ranAt: new Date().toISOString(),
};
const run = (over: Partial<RunDetail> = {}): RunDetail => ({
  id: RUN,
  report: { id: REPORT, name: "Sales overview" },
  trigger: "manual",
  requestedBy: { id: viewer.id, displayName: "Vera Viewer" },
  schedule: null,
  scheduledFor: null,
  status: "succeeded",
  errorCode: null,
  error: null,
  cancelRequested: false,
  queuedAt: new Date(Date.now() - 60_000).toISOString(),
  startedAt: new Date(Date.now() - 59_000).toISOString(),
  finishedAt: new Date().toISOString(),
  durationMs: 1234,
  canCancel: true,
  answers: { p1: [2024] },
  definition,
  labels: {
    fields: { "d:cat": "Category", "m:qty": "Quantity", "d:year": "Year" },
    prompts: { p1: "Year" },
  },
  reportRevision: 3,
  modelId: MODEL,
  modelVersion: 1,
  periodZone: null,
  asOf: null,
  resolvedPeriods: null,
  queries: [
    {
      seq: 1,
      blockId: "t",
      part: "main",
      status: "ok",
      sql: "SELECT 1",
      params: [],
      startedAt: new Date().toISOString(),
      durationMs: 42,
      rowCount: 12,
      truncated: false,
      limitedPartitions: null,
      resultOmitted: false,
      errorCode: null,
      error: null,
    },
  ],
  logs: [],
  ...over,
});

const file = (name: string, notices: Parameters<typeof encodeExportNotices>[0] = []) =>
  new Response(new Blob(["Category,Quantity\r\n"], { type: "text/csv" }), {
    status: 200,
    headers: {
      "content-type": "text/csv",
      "content-disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      ...(notices.length ? { "x-quackui-export-notices": encodeExportNotices(notices) } : {}),
    },
  });
const failure = (
  status: number,
  code: string,
  message: string,
  headers: Record<string, string> = {},
) =>
  new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

function api(user: User, extra: Record<string, unknown> = {}) {
  return mockApi({
    "GET /api/auth/me": { body: { user } },
    "GET /api/health": healthReady,
    "GET /api/reports": { body: { reports: [report] } },
    [`GET /api/reports/${REPORT}`]: { body: { report } },
    [`GET /api/models/${MODEL}`]: { body: modelDetail },
    [`POST /api/models/${MODEL}/query`]: { body: result },
    "GET /api/runs": { body: { runs: [], next: null } },
    [`GET /api/runs/${RUN}`]: { body: { run: run() } },
    [`GET /api/runs/${RUN}/results`]: {
      body: { results: [{ seq: 1, blockId: "t", part: "main", result }] },
    },
    [`GET /api/reports/${REPORT}/schedules`]: { body: { schedules: [] } },
    ...extra,
  } as Parameters<typeof mockApi>[0]);
}

// Downloads are captured instead of followed.
let downloads: { name: string; href: string }[] = [];
const realCreate = URL.createObjectURL;
const realRevoke = URL.revokeObjectURL;
const realClick = HTMLAnchorElement.prototype.click;
beforeEach(() => {
  downloads = [];
  URL.createObjectURL = () => "blob:quackui-test";
  URL.revokeObjectURL = () => {};
  HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
    downloads.push({ name: this.download, href: this.href });
  };
});
afterEach(() => {
  URL.createObjectURL = realCreate;
  URL.revokeObjectURL = realRevoke;
  HTMLAnchorElement.prototype.click = realClick;
});

const answered = `/reports/${REPORT}?p.p1=${encodeURIComponent("[2024]")}`;
const exportButton = () =>
  within(screen.getByRole("group", { name: "Export" })).getByRole("button", { name: /^Export/ });
async function openExportMenu() {
  fireEvent.click(exportButton());
  return screen.findByRole("menu", { name: "Export" });
}
const exportCalls = (calls: { method: string; path: string; body: unknown }[]) =>
  calls.filter((c) => c.method === "POST" && c.path.endsWith("/export"));

describe("Export helpers", () => {
  test("file names prefer the UTF-8 name and fall back to the ASCII one", () => {
    expect(
      dispositionFileName(
        `attachment; filename="Sales _.xlsx"; filename*=UTF-8''Sales%20%C3%A9t%C3%A9.xlsx`,
        "x",
      ),
    ).toBe("Sales été.xlsx");
    expect(dispositionFileName('attachment; filename="plain.csv"', "x")).toBe("plain.csv");
    expect(dispositionFileName(null, "export.pdf")).toBe("export.pdf");
  });

  test("every export failure code has a message for the user", () => {
    const msg = (code: string, details?: unknown) =>
      exportErrorMessage(new ApiError(503, code, "", details));
    expect(msg("renderer_unavailable")).toBe(
      "PDF export is temporarily unavailable; Excel still works.",
    );
    expect(msg("export_busy", { retryAfter: 7 })).toContain("Try again in 7 seconds");
    expect(msg("export_timeout")).toContain("took too long");
    expect(msg("export_too_large")).toContain("size limit");
    expect(msg("nothing_to_export")).toContain("Nothing in this report");
    expect(msg("block_not_exportable")).toContain("no data to export");
    expect(msg("prompt_required")).toContain("required prompts");
    expect(msg("forbidden")).toContain("can’t export");
    expect(msg("source_changed")).toContain("source changed");
  });
});

describe("Report export", () => {
  test("blocks waiting for a required prompt can't be exported, and say why", async () => {
    const calls = api(viewer);
    renderApp(`/reports/${REPORT}`);
    const block = await screen.findByRole("region", { name: "By category" });
    const menu = await openExportMenu();
    const xlsx = within(menu).getByRole("menuitem", { name: /^Excel workbook \(\.xlsx\)/ });
    expect((xlsx as HTMLButtonElement).disabled).toBe(true);
    expect(xlsx.textContent).toContain("No block has data to export");
    fireEvent.keyDown(menu, { key: "Escape" });
    fireEvent.contextMenu(block);
    const blockMenu = await screen.findByRole("menu", { name: "By category actions" });
    const csv = within(blockMenu).getByRole("menuitem", { name: /^Export as CSV/ });
    expect((csv as HTMLButtonElement).disabled).toBe(true);
    expect(csv.textContent).toContain("Answer “Year” first");
    expect(exportCalls(calls)).toHaveLength(0);
  });

  test("Excel export sends the answers and drill, downloads, then shows the file's warnings", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const calls = api(viewer, {
      [`POST /api/reports/${REPORT}/export`]: async () => {
        await gate;
        return file("Sales overview.xlsx", [
          {
            code: "query_row_limit",
            message: "Only the first 100,000 rows are included",
            blockId: "t",
          },
          { code: "block_failed", message: "“Margin” failed: division by zero", blockId: "m" },
        ]);
      },
    });
    renderApp(answered);
    await screen.findByRole("cell", { name: "Toys" });
    const menu = await openExportMenu();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Excel workbook (.xlsx)" }));
    // Progress while the file is made; Export is held until it is done.
    const progress = await screen.findByRole("status", { name: "Export progress" });
    expect(progress.textContent).toContain("Preparing Excel workbook");
    expect(exportButton().getAttribute("aria-disabled")).toBe("true");
    await act(async () => release());
    const warnings = await screen.findByRole("list", { name: "Export warnings" });
    expect(warnings.textContent).toContain("Only the first 100,000 rows are included");
    expect(warnings.textContent).toContain("“Margin” failed: division by zero");
    expect(screen.getByText("Downloaded Sales overview.xlsx, with warnings")).toBeTruthy();
    expect(downloads).toEqual([{ name: "Sales overview.xlsx", href: "blob:quackui-test" }]);
    const [call] = exportCalls(calls);
    expect(call?.path).toBe(`/api/reports/${REPORT}/export`);
    // The saved definition isn't resent; the answers on screen and the drill state are.
    expect(call?.body).toEqual({ format: "xlsx", answers: { p1: [2024] }, drill: {} });
  });

  test("a block exports as CSV from its context menu", async () => {
    const calls = api(viewer, {
      [`POST /api/reports/${REPORT}/export`]: () => file("By category.csv"),
    });
    renderApp(answered);
    const block = await screen.findByRole("region", { name: "By category" });
    await within(block).findByRole("cell", { name: "Toys" });
    fireEvent.contextMenu(block);
    const menu = await screen.findByRole("menu", { name: "By category actions" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Export as CSV" }));
    await waitFor(() => expect(downloads.map((d) => d.name)).toEqual(["By category.csv"]));
    expect(exportCalls(calls)[0]?.body).toMatchObject({ format: "csv", blockId: "t" });
    expect(await screen.findByText("Downloaded By category.csv")).toBeTruthy();
  });

  test("PDF while the renderer is down says Excel still works; a busy server says when to retry", async () => {
    let n = 0;
    api(viewer, {
      [`POST /api/reports/${REPORT}/export`]: () =>
        ++n === 1
          ? failure(503, "renderer_unavailable", "Renderer down")
          : failure(503, "export_busy", "Busy", { "retry-after": "7" }),
    });
    renderApp(answered);
    await screen.findByRole("cell", { name: "Toys" });
    fireEvent.click(within(await openExportMenu()).getByRole("menuitem", { name: "PDF (.pdf)" }));
    expect(
      await screen.findByText("PDF export is temporarily unavailable; Excel still works."),
    ).toBeTruthy();
    expect(downloads).toHaveLength(0);
    fireEvent.click(
      within(await openExportMenu()).getByRole("menuitem", { name: "Excel workbook (.xlsx)" }),
    );
    expect(await screen.findByText(/Try again in 7 seconds/)).toBeTruthy();
  });

  test("an unsaved draft is sent with the export from Editing", async () => {
    // A prompt with a default answer: blocks are ready in Editing.
    const ready = {
      ...report,
      definition: {
        ...definition,
        filters: [{ ...definition.filters[0], values: [2024] }] as typeof definition.filters,
      },
    };
    const calls = api(editor, {
      [`GET /api/reports/${REPORT}`]: { body: { report: ready } },
      [`POST /api/reports/${REPORT}/export`]: () => file("Sales overview.xlsx"),
    });
    renderApp(`/reports/${REPORT}/edit`);
    await screen.findByRole("button", { name: /^Export/ });
    const docId = `report:${REPORT}`;
    // Saved and unchanged: no definition is sent.
    expect(
      await act(() => browserCommands.facade.invoke("reports.export", { docId, format: "xlsx" })),
    ).toMatchObject({ ok: true, value: { fileName: "Sales overview.xlsx" } });
    expect(exportCalls(calls)[0]?.body).not.toHaveProperty("definition");
    const block = ready.definition.blocks[0];
    const edited = await act(() =>
      browserCommands.facade.invoke("reports.applyEdits", {
        docId,
        edits: [{ type: "replaceBlock", block: { ...block, title: "Renamed" } }],
      }),
    );
    expect(edited.ok).toBe(true);
    await act(() =>
      browserCommands.facade.invoke("reports.export", { docId, format: "csv", blockId: "t" }),
    );
    const body = exportCalls(calls)[1]?.body as { definition?: { blocks: { title?: string }[] } };
    expect(body).toMatchObject({ format: "csv", blockId: "t", answers: {}, drill: {} });
    expect(body.definition?.blocks[0]?.title).toBe("Renamed");
    // Print is offered in Reading only.
    expect(await browserCommands.facade.invoke("reports.print", { docId })).toMatchObject({
      ok: false,
      error: { code: "context_unavailable" },
    });
  });
});

describe("Run export", () => {
  test("a finished run exports its stored results as a file, and per block", async () => {
    const calls = api(viewer, {
      [`POST /api/runs/${RUN}/export`]: ({ body }: { body: { format: string } }) =>
        file(body.format === "csv" ? "By category.csv" : "Sales overview.xlsx"),
    });
    renderApp(`/runs/${RUN}`);
    const block = await screen.findByRole("region", { name: "By category" });
    await within(block).findByRole("cell", { name: "Toys" });
    fireEvent.click(
      within(await openExportMenu()).getByRole("menuitem", { name: "Excel workbook (.xlsx)" }),
    );
    await waitFor(() => expect(downloads.map((d) => d.name)).toEqual(["Sales overview.xlsx"]));
    fireEvent.contextMenu(block);
    fireEvent.click(
      within(await screen.findByRole("menu", { name: "By category actions" })).getByRole(
        "menuitem",
        { name: "Export as Excel" },
      ),
    );
    await waitFor(() => expect(downloads).toHaveLength(2));
    expect(exportCalls(calls).map((c) => [c.path, c.body])).toEqual([
      [`/api/runs/${RUN}/export`, { format: "xlsx" }],
      [`/api/runs/${RUN}/export`, { format: "xlsx", blockId: "t" }],
    ]);
  });

  test("a running run can't be exported or printed yet", async () => {
    api(viewer, {
      [`GET /api/runs/${RUN}`]: {
        body: {
          run: run({
            status: "running",
            finishedAt: null,
            durationMs: null,
            queries: [{ ...run().queries[0], status: "running" } as RunDetail["queries"][number]],
          }),
        },
      },
    });
    renderApp(`/runs/${RUN}`);
    await screen.findByRole("region", { name: "By category" });
    expect(exportButton().getAttribute("aria-disabled")).toBe("true");
    expect(exportButton().title).toContain("The run hasn’t finished");
    const print = within(screen.getByRole("group", { name: "Export" })).getByRole("button", {
      name: "Print",
    });
    expect(print.getAttribute("aria-disabled")).toBe("true");
  });

  test("a block whose rows weren't kept can't be exported on its own, and says so", async () => {
    api(viewer, {
      [`GET /api/runs/${RUN}`]: {
        body: {
          run: run({
            queries: [{ ...run().queries[0], resultOmitted: true } as RunDetail["queries"][number]],
          }),
        },
      },
    });
    renderApp(`/runs/${RUN}`);
    const block = await screen.findByRole("region", { name: "By category" });
    await within(block).findByText(/returned but not kept/);
    fireEvent.contextMenu(block);
    const menu = await screen.findByRole("menu", { name: "By category actions" });
    const csv = within(menu).getByRole("menuitem", { name: /^Export as CSV/ });
    expect((csv as HTMLButtonElement).disabled).toBe(true);
    expect(csv.textContent).toContain("Its rows weren’t kept");
  });

  test("runs.export and runs.print act on the open run document", async () => {
    const calls = api(viewer, {
      [`POST /api/runs/${RUN}/export`]: () =>
        file("By category.csv", [{ code: "rows_not_kept", message: "Rows not kept" }]),
    });
    renderApp(`/runs/${RUN}`);
    await screen.findByRole("cell", { name: "Toys" });
    const docId = `run:${RUN}`;
    const out = await act(() =>
      browserCommands.facade.invoke("runs.export", { docId, format: "csv", blockId: "t" }),
    );
    expect(out).toMatchObject({
      ok: true,
      value: { fileName: "By category.csv", notices: [{ code: "rows_not_kept" }] },
    });
    expect(exportCalls(calls)[0]?.body).toEqual({ format: "csv", blockId: "t" });
    expect(
      await browserCommands.facade.invoke("runs.export", { docId, format: "csv" }),
    ).toMatchObject({ ok: false, error: { code: "invalid_input" } });

    let printed = 0;
    const realPrint = window.print;
    window.print = () => {
      printed++;
    };
    try {
      const p = await act(() => browserCommands.facade.invoke("runs.print", { docId }));
      expect(p).toEqual({ ok: true, value: { printed: true } });
      expect(printed).toBe(1);
      act(() => {
        window.dispatchEvent(new Event("afterprint"));
      });
    } finally {
      window.print = realPrint;
    }
  });
});

describe("Print from Reading", () => {
  test("Print shows every returned row of a paged table, outside the app, then cleans up", async () => {
    api(viewer);
    renderApp(answered);
    const block = await screen.findByRole("region", { name: "By category" });
    await within(block).findByRole("cell", { name: "Toys" });
    // On screen the table is paged at 10 rows.
    expect(within(block).queryByRole("cell", { name: "Item 12" })).toBeNull();
    let seen: HTMLElement | null = null;
    const realPrint = window.print;
    window.print = () => {
      seen =
        ([...document.body.children].find((el) => el.classList.contains("quackui-print-root")) as
          | HTMLElement
          | undefined) ?? null;
    };
    try {
      fireEvent.click(
        within(screen.getByRole("group", { name: "Export" })).getByRole("button", {
          name: "Print",
        }),
      );
      await waitFor(() => expect(seen).not.toBeNull());
      const root = seen as unknown as HTMLElement;
      const rows = [...root.querySelectorAll("table.print-table tbody tr")].map(
        (tr) => tr.querySelector("td")?.textContent,
      );
      expect(rows).toHaveLength(12);
      expect(rows.slice(0, 2)).toEqual(["Toys", "Home"]);
      expect(rows[11]).toBe("Item 12");
      expect(root.textContent).toContain("Prompt: Year:");
      expect(root.querySelector("[role=tablist]")).toBeNull();
      expect(root.textContent).not.toContain("Run now");
      act(() => {
        window.dispatchEvent(new Event("afterprint"));
      });
      expect(root.isConnected).toBe(false);
    } finally {
      window.print = realPrint;
    }
  });
});
