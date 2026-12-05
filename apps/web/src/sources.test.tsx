import { afterEach, describe, expect, test } from "bun:test";
import type { Source } from "@quackui/shared";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { browserCommands } from "./browser/commands";
import { POLL_MS, sourcesPollInterval } from "./lib/keys";
import { admin, healthReady, mockApi, renderApp, viewer } from "./test/utils";

const OriginalXhr = globalThis.XMLHttpRequest;
afterEach(() => {
  cleanup();
  globalThis.XMLHttpRequest = OriginalXhr;
});

const base: Source = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "retail.duckdb",
  location: "data",
  format: "duckdb",
  relativePath: "samples/retail.duckdb",
  sizeBytes: 5 * 1024 * 1024,
  status: "ready",
  error: null,
  fingerprint: "abc",
  tableCount: 8,
  lastScannedAt: new Date().toISOString(),
  introspectedAt: new Date().toISOString(),
  createdAt: "2026-01-01T00:00:00.000Z",
};
const upload: Source = {
  ...base,
  id: "22222222-2222-4222-8222-222222222222",
  name: "mine.duckdb",
  location: "uploads",
  format: "duckdb",
  relativePath: "22222222-2222-4222-8222-222222222222/mine.duckdb",
};
const broken: Source = {
  ...base,
  id: "33333333-3333-4333-8333-333333333333",
  name: "broken.duckdb",
  relativePath: "broken.duckdb",
  status: "error",
  error: "Could not open the database: corrupt",
  tableCount: null,
};

const list = { body: { sources: [base, upload, broken], scanning: false } };

class UploadRequest {
  upload = {};
  onload?: () => void;
  onloadend?: () => void;
  onabort?: () => void;
  status = 201;
  responseText = "";
  aborted = false;

  open() {}
  setRequestHeader() {}
  send() {}
  abort() {
    this.aborted = true;
    this.onabort?.();
    this.onloadend?.();
  }
  respond(body: unknown) {
    this.responseText = JSON.stringify(body);
    this.onload?.();
    this.onloadend?.();
  }
}

function interceptUploads() {
  const requests: UploadRequest[] = [];
  globalThis.XMLHttpRequest = class extends UploadRequest {
    constructor() {
      super();
      requests.push(this);
    }
  } as unknown as typeof XMLHttpRequest;
  return requests;
}

const pending = { ...upload, status: "pending" } as const;
const draft = {
  sources: [{ sourceId: upload.id, alias: "mine" }],
  definition: { tables: [], dimensions: [], measures: [], joins: [], hierarchies: [] },
  stamps: [{ sourceId: upload.id, alias: "mine", fingerprint: "abc" }],
  review: { offered: [], dismissed: [], inventories: [] },
};
const chooseUpload = (name = upload.name) =>
  fireEvent.change(screen.getByLabelText("Data file to upload"), {
    target: { files: [new File(["DuckDB"], name)] },
  });

describe("Sources", () => {
  const row = (name: string) => screen.getByRole("row", { name: new RegExp(`^${name}`) });
  const preview = () => screen.getByRole("complementary", { name: "Preview" });

  test("admins get rescan, upload and delete (uploads only); errors are shown", async () => {
    mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      "GET /api/sources": list,
    });
    renderApp("/sources");
    const user = userEvent.setup();
    await screen.findByRole("row", { name: /^retail.duckdb/ });
    expect(screen.getByRole("button", { name: "Rescan folder" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Upload…" })).toBeTruthy();
    // The first row is selected: a folder file can't be deleted.
    expect(within(preview()).getByRole("heading", { name: "retail.duckdb" })).toBeTruthy();
    expect(within(preview()).getByRole("button", { name: "Rescan" })).toBeTruthy();
    expect(within(preview()).queryByRole("button", { name: "Delete" })).toBeNull();
    await user.click(row("mine.duckdb"));
    expect(await within(preview()).findByRole("button", { name: "Delete" })).toBeTruthy();
    await user.click(row("broken.duckdb"));
    expect((await within(preview()).findByRole("alert")).textContent).toContain(
      "Could not open the database: corrupt",
    );
  });

  test("takes Parquet files too, and counts a single table", async () => {
    const orders = { ...upload, name: "orders.parquet", tableCount: 1, status: "ready" } as const;
    mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      "GET /api/sources": { body: { sources: [orders], scanning: false } },
    });
    renderApp("/sources");
    await screen.findByRole("row", { name: /^orders.parquet/ });
    const input = screen.getByLabelText("Data file to upload") as HTMLInputElement;
    expect(input.accept.split(",")).toEqual([".duckdb", ".ddb", ".db", ".parquet", ".csv", ".tsv"]);
    expect(preview().textContent).toMatch(/\b1 table\b/);
  });

  test("opens one stamped draft when an unfiltered uploaded source is ready", async () => {
    const transfers = interceptUploads();
    let state: Source[] = [base];
    let releaseDraft: () => void = () => {};
    const response = new Promise<void>((resolve) => {
      releaseDraft = resolve;
    });
    const calls = mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      "GET /api/sources": () => ({ body: { sources: state, scanning: false } }),
      "POST /api/models/draft": async () => {
        await response;
        return { body: draft };
      },
    });
    const { qc, router } = renderApp("/sources");
    await screen.findByRole("row", { name: /^retail.duckdb/ });
    await userEvent.type(screen.getByLabelText("Filter sources"), "retail");
    chooseUpload();
    state = [base, pending];
    await act(async () => transfers[0]?.respond({ source: pending }));
    expect(await screen.findByText("Waiting for the uploaded catalog…")).toBeTruthy();
    state = [base, upload];
    await act(() => qc.invalidateQueries({ queryKey: ["sources"] }));
    expect(await screen.findByText("Preparing the model draft…")).toBeTruthy();
    await act(() => qc.invalidateQueries({ queryKey: ["sources"] }));
    expect(calls.filter(({ path }) => path === "/api/models/draft")).toHaveLength(1);
    await act(async () => releaseDraft());
    expect(await screen.findByText("Not saved yet")).toBeTruthy();
    expect(router.state.location.pathname).toMatch(/^\/models\/new\//);
    const saved = Object.keys(localStorage)
      .filter((key) => key.startsWith("quackui.ws."))
      .map((key) => localStorage.getItem(key));
    expect(saved.some((value) => value?.includes('"stamps":[{"alias":"mine"'))).toBe(true);
  });

  test("recovers a scan scheduling failure and a failed draft from the registered ID", async () => {
    const transfers = interceptUploads();
    let state: Source[] = [base, pending];
    let draftRequests = 0;
    const calls = mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      "GET /api/sources": () => ({ body: { sources: state, scanning: false } }),
      "POST /api/sources/scan": () => {
        state = [base, upload];
        return { status: 202, body: { scanning: true } };
      },
      "POST /api/models/draft": () => {
        draftRequests++;
        return draftRequests === 1
          ? { status: 500, body: { error: { code: "error", message: "Inference failed" } } }
          : { body: draft };
      },
    });
    renderApp("/sources");
    await screen.findByRole("row", { name: /^mine.duckdb/ });
    chooseUpload();
    await act(async () =>
      transfers[0]?.respond({ source: pending, scanWarning: "Queue unavailable" }),
    );
    const warning = screen.getByText("Queue unavailable").closest('[role="alert"]');
    expect(warning).toBeTruthy();
    if (!warning) throw new Error("Missing upload warning");
    await userEvent.click(
      within(warning as HTMLElement).getByRole("button", { name: "Retry scan" }),
    );
    expect(await screen.findByText("Inference failed")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Retry draft" }));
    expect(await screen.findByText("Not saved yet")).toBeTruthy();
    expect(transfers).toHaveLength(1);
    expect(
      calls.filter(({ path }) => path === "/api/models/draft").map(({ body }) => body),
    ).toEqual([{ sources: draft.sources }, { sources: draft.sources }]);
  });

  test("only the second completed upload is eligible to open a draft", async () => {
    const transfers = interceptUploads();
    const second = { ...upload, id: broken.id, name: "second.duckdb", status: "pending" } as const;
    let state: Source[] = [base, pending, second];
    const calls = mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      "GET /api/sources": () => ({ body: { sources: state, scanning: false } }),
      "POST /api/models/draft": { body: draft },
    });
    const { qc } = renderApp("/sources");
    await screen.findByRole("row", { name: /^retail.duckdb/ });
    chooseUpload();
    await act(async () => transfers[0]?.respond({ source: pending }));
    chooseUpload("second.duckdb");
    await act(async () => transfers[1]?.respond({ source: second }));
    state = [base, upload, second];
    await act(() => qc.invalidateQueries({ queryKey: ["sources"] }));
    expect(calls.filter(({ path }) => path === "/api/models/draft")).toHaveLength(0);
    state = [base, upload, { ...second, status: "ready" }];
    await act(() => qc.invalidateQueries({ queryKey: ["sources"] }));
    expect(await screen.findByText("Not saved yet")).toBeTruthy();
    expect(
      calls.filter(({ path }) => path === "/api/models/draft").map(({ body }) => body),
    ).toEqual([{ sources: [{ sourceId: second.id, alias: "second" }] }]);
  });

  test("leaving Sources cancels transfer and readiness, and returning can draft manually", async () => {
    const transfers = interceptUploads();
    let state: Source[] = [base, pending];
    const calls = mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      "GET /api/sources": () => ({ body: { sources: state, scanning: false } }),
      "POST /api/models/draft": { body: draft },
    });
    const { router } = renderApp("/sources");
    await screen.findByRole("row", { name: /^retail.duckdb/ });
    chooseUpload();
    await act(() => router.navigate("/models"));
    expect(transfers[0]?.aborted).toBe(true);
    await act(() => router.navigate("/sources"));
    await screen.findByRole("row", { name: /^mine.duckdb/ });
    chooseUpload();
    await act(async () => transfers[1]?.respond({ source: pending }));
    await act(() => router.navigate("/models"));
    state = [base, upload];
    await act(() => router.navigate(`/sources?selected=${upload.id}`));
    await waitFor(() => expect(row("mine.duckdb").getAttribute("aria-label")).toContain("Ready"));
    expect(calls.filter(({ path }) => path === "/api/models/draft")).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "New model from this source" }));
    expect(await screen.findByText("Not saved yet")).toBeTruthy();
  });

  test("a response in flight can neither open a draft nor resume after returning to Sources", async () => {
    const transfers = interceptUploads();
    let release: () => void = () => {};
    const drafted = new Promise<void>((resolve) => {
      release = resolve;
    });
    const calls = mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      "GET /api/sources": list,
      "POST /api/models/draft": async () => {
        await drafted;
        return { body: draft };
      },
    });
    const { router } = renderApp("/sources");
    await screen.findByRole("row", { name: /^mine.duckdb/ });
    chooseUpload();
    await act(async () => transfers[0]?.respond({ source: pending }));
    expect(await screen.findByText("Preparing the model draft…")).toBeTruthy();
    await act(() => router.navigate("/models"));
    await act(async () => release());
    await act(() => router.navigate("/sources"));
    expect(router.state.location.pathname).toBe("/sources");
    expect(calls.filter(({ path }) => path === "/api/models/draft")).toHaveLength(1);
    expect(screen.queryByText("Not saved yet")).toBeNull();
  });

  test("viewers browse without actions", async () => {
    mockApi({
      "GET /api/auth/me": { body: { user: viewer } },
      "GET /api/health": healthReady,
      "GET /api/sources": list,
    });
    renderApp("/sources");
    await screen.findByRole("row", { name: /^retail.duckdb/ });
    expect(screen.queryByRole("button", { name: /Rescan/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Upload/ })).toBeNull();
    await userEvent.click(row("mine.duckdb"));
    expect(within(preview()).getByRole("heading", { name: "mine.duckdb" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Delete/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /New model/ })).toBeNull();
  });

  test("deleting an upload that a model uses shows the server's reason", async () => {
    mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      "GET /api/sources": list,
      [`DELETE /api/sources/${upload.id}`]: {
        status: 409,
        body: { error: { code: "conflict", message: 'This source is used by model "Retail"' } },
      },
    });
    renderApp(`/sources?selected=${upload.id}`);
    const user = userEvent.setup();
    await screen.findByRole("row", { name: /^mine.duckdb/ });
    await user.click(within(preview()).getByRole("button", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Delete source" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      'used by model "Retail"',
    );
  });

  test("Open on a source opens it as a document tab", async () => {
    mockApi({
      "GET /api/auth/me": { body: { user: viewer } },
      "GET /api/health": healthReady,
      "GET /api/sources": list,
    });
    const { router } = renderApp("/sources");
    await screen.findByRole("row", { name: /^retail.duckdb/ });
    await userEvent.click(within(preview()).getByRole("button", { name: "Open" }));
    expect(router.state.location.pathname).toBe(`/sources/${base.id}`);
    const tabs = await screen.findByRole("tablist", { name: "Documents" });
    expect((await within(tabs).findAllByRole("tab")).length).toBe(1);
  });

  test("polling runs while scanning or pending and stops when idle", () => {
    expect(sourcesPollInterval({ sources: [base], scanning: true })).toBe(POLL_MS);
    expect(
      sourcesPollInterval({ sources: [{ ...base, status: "pending" }], scanning: false }),
    ).toBe(POLL_MS);
    expect(sourcesPollInterval({ sources: [base, broken], scanning: false })).toBe(false);
    expect(sourcesPollInterval(undefined)).toBe(false);
  });

  test("source detail shows columns with keys and the foreign-key target", async () => {
    mockApi({
      "GET /api/auth/me": { body: { user: viewer } },
      "GET /api/health": healthReady,
      [`GET /api/sources/${base.id}`]: {
        body: {
          source: base,
          catalog: {
            tables: [
              {
                schema: "main",
                name: "sales",
                comment: "Sales lines",
                rowCount: 1200,
                columns: [
                  {
                    name: "sales_line_id",
                    type: "INTEGER",
                    nullable: false,
                    comment: null,
                    supported: true,
                  },
                  {
                    name: "product_id",
                    type: "INTEGER",
                    nullable: false,
                    comment: "Product sold",
                    supported: true,
                  },
                ],
                primaryKey: ["sales_line_id"],
                uniqueKeys: [],
                foreignKeys: [
                  {
                    columns: ["product_id"],
                    refSchema: "main",
                    refTable: "dim_product",
                    refColumns: ["product_id"],
                  },
                ],
              },
            ],
          },
          stats: { columns: {}, dependencies: [], sampled: false },
        },
      },
    });
    renderApp(`/sources/${base.id}`);
    expect(await screen.findByText("Product sold")).toBeTruthy();
    expect(screen.getAllByText(/dim_product\.product_id/).length).toBeGreaterThan(0);
    expect(screen.getByText("PK")).toBeTruthy();
  });
});

describe("Sources folders", () => {
  const at = (id: number, relativePath: string, over: Partial<Source> = {}): Source => ({
    ...base,
    id: `44444444-4444-4444-8444-${String(id).padStart(12, "0")}`,
    name: relativePath.split("/").at(-1) as string,
    relativePath,
    ...over,
  });
  const geocodes = at(1, "silver/dnb/country=BE/be_geocodes_dnb.parquet", { sizeBytes: 2048 });
  const prepared = at(2, "silver/dnb/country=BE/be_prepared_dnb.parquet", { sizeBytes: 1024 });
  const gold = at(3, "gold/company/country=LU/lu_gold_company.parquet", { sizeBytes: 512 });
  const lake = [geocodes, prepared, gold, broken, upload];
  const row = (name: string) => screen.getByRole("row", { name: new RegExp(`^${name}`) });
  const rows = () =>
    screen
      .getAllByRole("row")
      .slice(1)
      .map((r) => r.getAttribute("aria-label")?.split(",")[0]);
  const preview = () => screen.getByRole("complementary", { name: "Preview" });
  const serve = (user = admin) =>
    mockApi({
      "GET /api/auth/me": { body: { user } },
      "GET /api/health": healthReady,
      "GET /api/sources": { body: { sources: lake, scanning: false } },
    });
  afterEach(() => {
    for (const k of Object.keys(localStorage))
      if (k.startsWith("quackui.sources.")) localStorage.removeItem(k);
  });

  test("groups files into nested folders with counts and sizes, uploads last", async () => {
    serve();
    renderApp("/sources");
    await screen.findByRole("treegrid", { name: "Sources" });
    expect(rows()).toEqual([
      "gold/",
      "company/",
      "country=LU/",
      "lu_gold_company.parquet",
      "silver/",
      "dnb/",
      "country=BE/",
      "be_geocodes_dnb.parquet",
      "be_prepared_dnb.parquet",
      "broken.duckdb",
      "uploads/",
      "mine.duckdb",
    ]);
    const silver = row("silver/");
    expect(silver.getAttribute("aria-label")).toBe("silver/, 2 files");
    expect(silver.getAttribute("aria-level")).toBe("1");
    expect(silver.getAttribute("aria-expanded")).toBe("true");
    expect(silver.textContent).toContain("3.0 KB");
    expect(row("be_geocodes_dnb.parquet").getAttribute("aria-level")).toBe("4");
    expect(row("be_geocodes_dnb.parquet").hasAttribute("aria-expanded")).toBe(false);
    // The first file is still selected by default.
    expect(
      within(preview()).getByRole("heading", { name: "lu_gold_company.parquet" }),
    ).toBeTruthy();
    await userEvent.click(row("dnb/"));
    expect(within(preview()).getByRole("heading", { name: "dnb/" })).toBeTruthy();
    expect(preview().textContent).toContain("data/silver/dnb/ · 2 files · 3.0 KB");
    await userEvent.click(row("uploads/"));
    expect(preview().textContent).toContain("Uploads · 1 file");
  });

  test("collapsed folders are remembered per user", async () => {
    serve();
    renderApp("/sources");
    await screen.findByRole("treegrid", { name: "Sources" });
    await userEvent.click(screen.getByRole("button", { name: "Collapse silver" }));
    expect(row("silver/").getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("row", { name: /^dnb\// })).toBeNull();
    cleanup();

    serve();
    renderApp("/sources");
    await screen.findByRole("treegrid", { name: "Sources" });
    expect(row("silver/").getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("row", { name: /^be_geocodes/ })).toBeNull();
    cleanup();

    serve(viewer);
    renderApp("/sources");
    await screen.findByRole("treegrid", { name: "Sources" });
    expect(row("silver/").getAttribute("aria-expanded")).toBe("true");
  });

  test("the filter shows matches with their folders, and leaves collapsed folders alone", async () => {
    serve();
    renderApp("/sources");
    await screen.findByRole("treegrid", { name: "Sources" });
    await userEvent.click(screen.getByRole("button", { name: "Collapse silver" }));
    await userEvent.type(screen.getByLabelText("Filter sources"), "geocodes");
    await waitFor(() =>
      expect(rows()).toEqual(["silver/", "dnb/", "country=BE/", "be_geocodes_dnb.parquet"]),
    );
    expect(row("silver/").getAttribute("aria-label")).toBe("silver/, 1 file");
    await userEvent.click(row("be_geocodes_dnb.parquet"));
    expect(
      (screen.getByRole("button", { name: "Collapse silver" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    await userEvent.clear(screen.getByLabelText("Filter sources"));
    await waitFor(() => expect(row("silver/").getAttribute("aria-expanded")).toBe("false"));
    expect(
      JSON.parse(localStorage.getItem(`quackui.sources.collapsed.${admin.id}`) ?? "[]"),
    ).toEqual(["folder:data/silver"]);
    // Spaces alone are no filter: folders still toggle.
    await userEvent.type(screen.getByLabelText("Filter sources"), "  ");
    await userEvent.click(screen.getByRole("button", { name: "Expand silver" }));
    expect(row("silver/").getAttribute("aria-expanded")).toBe("true");
    await userEvent.clear(screen.getByLabelText("Filter sources"));
    // Folder paths match too.
    await userEvent.type(screen.getByLabelText("Filter sources"), "country=LU");
    await waitFor(() => expect(rows().at(-1)).toBe("lu_gold_company.parquet"));
    expect(rows()).toHaveLength(4);
  });

  test("keyboard and double-click open and close folders; collapsing selects the folder", async () => {
    serve();
    renderApp(`/sources?selected=${geocodes.id}`);
    await screen.findByRole("treegrid", { name: "Sources" });
    const user = userEvent.setup();
    expect(row("be_geocodes_dnb.parquet").getAttribute("aria-selected")).toBe("true");
    row("be_geocodes_dnb.parquet").focus();
    await user.keyboard("{ArrowLeft}");
    expect(row("country=BE/").getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(row("country=BE/"));
    await user.keyboard("{ArrowLeft}");
    expect(row("country=BE/").getAttribute("aria-expanded")).toBe("false");
    await user.keyboard("{ArrowRight}");
    expect(row("country=BE/").getAttribute("aria-expanded")).toBe("true");
    await user.keyboard("{ArrowRight}");
    expect(row("be_geocodes_dnb.parquet").getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{ArrowLeft}{Enter}");
    expect(row("country=BE/").getAttribute("aria-expanded")).toBe("false");
    await user.dblClick(row("country=BE/"));
    expect(row("country=BE/").getAttribute("aria-expanded")).toBe("true");
    await user.dblClick(screen.getByRole("button", { name: "Collapse country=BE" }));
    expect(row("country=BE/").getAttribute("aria-expanded")).toBe("true");
    row("country=BE/").focus();
    await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");
    expect(row("country=BE/").getAttribute("aria-expanded")).toBe("true");

    // Collapsing an outer folder that hides the selected file selects that folder.
    await user.click(row("be_prepared_dnb.parquet"));
    await user.click(screen.getByRole("button", { name: "Collapse silver" }));
    expect(row("silver/").getAttribute("aria-selected")).toBe("true");
    expect(within(preview()).getByRole("heading", { name: "silver/" })).toBeTruthy();
    await user.click(within(preview()).getByRole("button", { name: "Expand" }));
    expect(row("silver/").getAttribute("aria-expanded")).toBe("true");
  });

  test("a file selected inside collapsed folders opens them, by link or by command", async () => {
    localStorage.setItem(
      `quackui.sources.collapsed.${admin.id}`,
      JSON.stringify(["folder:data/silver", "folder:data/gold", "folder:uploads"]),
    );
    serve();
    const { router } = renderApp(`/sources?selected=${prepared.id}`);
    await waitFor(() =>
      expect(row("be_prepared_dnb.parquet").getAttribute("aria-selected")).toBe("true"),
    );
    expect(row("silver/").getAttribute("aria-expanded")).toBe("true");
    expect(row("gold/").getAttribute("aria-expanded")).toBe("false");

    const { invoke } = browserCommands.facade;
    const state = await invoke("workspace.listState");
    expect(state).toMatchObject({
      ok: true,
      value: {
        ids: [gold.id, geocodes.id, prepared.id, broken.id, upload.id],
        selected: prepared.id,
      },
    });
    expect(await invoke("workspace.selectRecord", { id: upload.id })).toMatchObject({ ok: true });
    await waitFor(() => expect(row("mine.duckdb").getAttribute("aria-selected")).toBe("true"));
    expect(row("uploads/").getAttribute("aria-expanded")).toBe("true");

    await act(() => router.navigate(`/sources?selected=folder:data/gold`));
    await waitFor(() => expect(row("gold/").getAttribute("aria-selected")).toBe("true"));
    expect(await invoke("workspace.listState")).toMatchObject({ value: { selected: null } });
    expect(await invoke("workspace.inspect")).toMatchObject({
      value: { selection: "folder:data/gold" },
    });
  });

  test("an upload into a collapsed uploads folder opens it", async () => {
    localStorage.setItem(
      `quackui.sources.collapsed.${admin.id}`,
      JSON.stringify(["folder:uploads"]),
    );
    const transfers = interceptUploads();
    mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      "GET /api/sources": { body: { sources: [base, upload], scanning: false } },
    });
    renderApp("/sources");
    await screen.findByRole("row", { name: /^retail.duckdb/ });
    expect(screen.queryByRole("row", { name: /^mine.duckdb/ })).toBeNull();
    chooseUpload();
    await act(async () => transfers[0]?.respond({ source: { ...upload, status: "pending" } }));
    await waitFor(() => expect(row("mine.duckdb").getAttribute("aria-selected")).toBe("true"));
    expect(row("uploads/").getAttribute("aria-expanded")).toBe("true");
  });
});

describe("CSV sources", () => {
  const csvSource: Source = {
    ...base,
    id: "44444444-4444-4444-8444-444444444444",
    name: "budget.csv",
    format: "csv",
    relativePath: "budget.csv",
    tableCount: 1,
  };
  const dialect = {
    delimiter: ";",
    quote: '"',
    escape: "",
    newLine: "\n",
    skipRows: 0,
    header: true,
    dateFormat: "%Y-%m-%d",
    timestampFormat: null,
    decimalSeparator: ".",
    nullString: "",
    encoding: "utf-8",
  };
  const detail = (settings = {}) => ({
    body: {
      source: csvSource,
      catalog: {
        tables: [
          {
            schema: "main",
            name: "budget",
            comment: null,
            rowCount: 3,
            columns: [
              { name: "amount", type: "DOUBLE", nullable: true, comment: null, supported: true },
            ],
            primaryKey: null,
            uniqueKeys: [],
            foreignKeys: [],
          },
        ],
      },
      stats: { columns: {}, dependencies: [], sampled: false },
      csv: { settings, dialect },
    },
  });

  test("the preview shows the format and detected dialect", async () => {
    mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      "GET /api/sources": { body: { sources: [csvSource, base], scanning: false } },
      [`GET /api/sources/${csvSource.id}`]: detail(),
      [`GET /api/sources/${base.id}`]: {
        body: { source: base, catalog: null, stats: null, csv: null },
      },
    });
    renderApp("/sources");
    const preview = () => screen.getByRole("complementary", { name: "Preview" });
    await userEvent.click(await screen.findByRole("row", { name: /^budget.csv/ }));
    expect(await within(preview()).findByText("CSV · delimiter ; · header")).toBeTruthy();
    await userEvent.click(screen.getByRole("row", { name: /^retail.duckdb/ }));
    expect(await within(preview()).findByText("DuckDB")).toBeTruthy();
  });

  test("admins change read settings and save them; the source is read again", async () => {
    const calls = mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      [`GET /api/sources/${csvSource.id}`]: detail(),
      [`PUT /api/sources/${csvSource.id}/csv-settings`]: {
        body: { source: { ...csvSource, status: "pending" } },
      },
    });
    renderApp(`/sources/${csvSource.id}`);
    const user = userEvent.setup();
    const delimiter = (await screen.findByLabelText("Delimiter")) as HTMLSelectElement;
    expect(delimiter.selectedOptions[0]?.textContent).toBe("Detect (found ;)");
    const save = screen.getByRole("button", { name: "Save and re-read" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await user.selectOptions(delimiter, "tab");
    await user.selectOptions(screen.getByLabelText("Header row"), "no");
    await user.type(screen.getByLabelText("Null text"), "NA");
    await user.selectOptions(screen.getByLabelText("Decimal separator"), ",");
    await user.click(screen.getByLabelText("Read every column as text"));
    await user.click(save);
    await waitFor(() =>
      expect(calls.find((c) => c.method === "PUT")?.body).toEqual({
        settings: {
          delimiter: "\t",
          header: false,
          nullString: "NA",
          decimalSeparator: ",",
          allText: true,
        },
      }),
    );
  });

  test("a rejected save shows the server's reason; Other takes one typed character", async () => {
    mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      [`GET /api/sources/${csvSource.id}`]: detail({ delimiter: "#" }),
      [`PUT /api/sources/${csvSource.id}/csv-settings`]: {
        status: 400,
        body: {
          error: { code: "invalid_request", message: "The quote must differ from the delimiter" },
        },
      },
    });
    renderApp(`/sources/${csvSource.id}`);
    const user = userEvent.setup();
    const other = (await screen.findByLabelText("Delimiter character")) as HTMLInputElement;
    expect(other.value).toBe("#");
    await user.selectOptions(screen.getByLabelText("Quote"), "'");
    await user.clear(other);
    await user.type(other, "'");
    await user.click(screen.getByRole("button", { name: "Save and re-read" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "The quote must differ from the delimiter",
    );
  });

  test("viewers see the settings and what was detected, without a form", async () => {
    mockApi({
      "GET /api/auth/me": { body: { user: viewer } },
      "GET /api/health": healthReady,
      [`GET /api/sources/${csvSource.id}`]: detail({ skipRows: 2 }),
    });
    renderApp(`/sources/${csvSource.id}`);
    expect(await screen.findByText("Only admins change these")).toBeTruthy();
    expect(screen.getByText("Detect (found ;)")).toBeTruthy();
    expect(screen.getByText("2")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save and re-read" })).toBeNull();
  });
});
