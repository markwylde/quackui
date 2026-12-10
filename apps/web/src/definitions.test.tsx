import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ImportPlan } from "@quackui/shared";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { browserCommands } from "./browser/commands";
import { admin, healthReady, mockApi, renderApp, viewer } from "./test/utils";

afterEach(() => cleanup());

const MODEL = "00000000-0000-4000-8000-0000000000a1";
const REPORT = "00000000-0000-4000-8000-0000000000b1";
const PRIVATE = "00000000-0000-4000-8000-0000000000b2";
const TEAM = "00000000-0000-4000-8000-0000000000c1";
const MINE = "00000000-0000-4000-8000-0000000000c2";
const SOURCE = "00000000-0000-4000-8000-0000000000d1";
const person = { id: admin.id, displayName: "Administrator" };
const at = "2026-01-01T00:00:00.000Z";
const model = {
  id: MODEL,
  name: "Retail",
  description: null,
  currentVersion: 1,
  status: "ok",
  sources: [],
  updatedAt: at,
  createdAt: at,
};
const reportOf = (id: string, name: string, folder: string) => ({
  id,
  name,
  description: null,
  model: { id: MODEL, name: "Retail" },
  folder: { id: folder, name: "x" },
  permission: "edit",
  blockCount: 1,
  revision: 1,
  createdBy: person,
  createdAt: at,
  updatedBy: person,
  updatedAt: at,
  tags: [],
  favourite: false,
});
const folder = (id: string, name: string, kind: "shared" | "private") => ({
  id,
  name,
  parentId: null,
  kind,
  owner: kind === "private" ? { ...person, disabled: false } : null,
  permission: "edit",
  canManage: true,
  canCreate: true,
  reportCount: 1,
});
const source = {
  id: SOURCE,
  name: "retail.duckdb",
  location: "data",
  format: "duckdb",
  relativePath: "prod/retail.duckdb",
  sizeBytes: 1,
  status: "ready",
  error: null,
  fingerprint: "f",
  tableCount: 8,
  lastScannedAt: at,
  introspectedAt: at,
  createdAt: at,
};
const plan = (over: Partial<ImportPlan> = {}): ImportPlan => ({
  planId: "a".repeat(64),
  sources: [
    {
      key: "data:prod/retail.duckdb",
      kind: "data",
      path: "prod/retail.duckdb",
      sourceId: SOURCE,
      sourceName: "retail.duckdb",
      matchedBy: "default",
    },
  ],
  folders: [{ path: ["Team (staging)"], exists: false }],
  items: [
    {
      kind: "model",
      name: "Retail",
      action: "unchanged",
      targetId: MODEL,
      problems: [],
      warnings: [],
    },
    {
      kind: "report",
      name: "Detail",
      model: "Retail",
      folder: ["Team (staging)"],
      action: "create",
      targetId: null,
      problems: [],
      warnings: ["Its image block comes without an image"],
    },
  ],
  problems: [],
  hasProblems: false,
  ...over,
});

const base = () => ({
  "GET /api/auth/me": { body: { user: admin } },
  "GET /api/health": healthReady,
  "GET /api/models": { body: { models: [model] } },
  "GET /api/reports": {
    body: { reports: [reportOf(REPORT, "Detail", TEAM), reportOf(PRIVATE, "Mine", MINE)] },
  },
  "GET /api/folders": {
    body: { folders: [folder(TEAM, "Team", "shared"), folder(MINE, "My reports", "private")] },
  },
  "GET /api/sources": { body: { sources: [source], scanning: false } },
});

// Downloads are captured instead of followed.
let downloads: string[] = [];
const realCreate = URL.createObjectURL;
const realRevoke = URL.revokeObjectURL;
const realClick = HTMLAnchorElement.prototype.click;
beforeEach(() => {
  downloads = [];
  URL.createObjectURL = () => "blob:quackui-test";
  URL.revokeObjectURL = () => {};
  HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
    downloads.push(this.download);
  };
});
afterEach(() => {
  URL.createObjectURL = realCreate;
  URL.revokeObjectURL = realRevoke;
  HTMLAnchorElement.prototype.click = realClick;
});

const file = () =>
  new File(['{"format":"quackui.definitions/v1"}\n'], "quackui-definitions.json", {
    type: "application/json",
  });

describe("File › Definitions", () => {
  test("admins find it in the File menu; others are refused", async () => {
    mockApi(base());
    renderApp("/admin/definitions");
    expect(await screen.findByRole("heading", { name: "Definitions", level: 1 })).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "File" });
    expect(within(nav).getByRole("link", { name: "Definitions" })).toBeTruthy();
    cleanup();
    mockApi({ ...base(), "GET /api/auth/me": { body: { user: viewer } } });
    renderApp("/admin/definitions");
    expect(await screen.findByText("You're not authorised to view this page")).toBeTruthy();
    expect(
      within(screen.getByRole("navigation", { name: "File" })).queryByRole("link", {
        name: "Definitions",
      }),
    ).toBeNull();
  });

  test("the export picker lists models and shared reports only, and downloads the choice", async () => {
    const calls = mockApi({
      ...base(),
      "POST /api/definitions/export": () =>
        new Response("{}\n", {
          headers: {
            "content-type": "application/json",
            "content-disposition": 'attachment; filename="quackui-definitions.json"',
          },
        }),
    });
    renderApp("/admin/definitions");
    const user = userEvent.setup();
    const models = await screen.findByRole("group", { name: "Models" });
    expect(await within(models).findByText("Retail")).toBeTruthy();
    const reports = screen.getByRole("group", { name: "Shared reports" });
    expect(await within(reports).findByText("Detail")).toBeTruthy();
    expect(within(reports).getByText("/Team · Retail")).toBeTruthy();
    expect(screen.queryByText("Mine")).toBeNull();
    const download = screen.getByRole("button", { name: "Download" }) as HTMLButtonElement;
    expect(download.disabled).toBe(true);

    await user.click(within(reports).getByRole("checkbox", { name: /Detail/ }));
    await user.click(download);
    await waitFor(() => expect(downloads).toEqual(["quackui-definitions.json"]));
    expect(calls.find((c) => c.path === "/api/definitions/export")?.body).toEqual({
      models: [],
      reports: [REPORT],
    });

    await user.click(screen.getByRole("checkbox", { name: "Select all" }));
    await user.click(download);
    await waitFor(() => expect(downloads.length).toBe(2));
    expect(calls.filter((c) => c.path === "/api/definitions/export").at(-1)?.body).toEqual({
      all: true,
    });
  });

  test("import previews with the mappings, and imports only a current, clean preview", async () => {
    const calls = mockApi({
      ...base(),
      "POST /api/definitions/import/preview": { body: plan() },
      "POST /api/definitions/import": {
        body: {
          items: [],
          counts: { created: 1, updated: 0, unchanged: 1, foldersCreated: 1 },
        },
      },
    });
    renderApp("/admin/definitions");
    const user = userEvent.setup();
    const importButton = (await screen.findByRole("button", {
      name: "Import",
    })) as HTMLButtonElement;
    expect(importButton.disabled).toBe(true);

    await user.upload(screen.getByLabelText("Definitions file"), file());
    await user.click(screen.getByRole("button", { name: "Add folder mapping" }));
    await user.type(screen.getByLabelText("From folder 1"), "/Team");
    // Half a mapping is not silently dropped.
    expect(screen.getByText(/needs both a from and a to folder/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Preview" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    await user.type(screen.getByLabelText("To folder 1"), "/Team (staging)");
    await user.click(screen.getByRole("button", { name: "Preview" }));

    expect(await screen.findByText("Ready to import")).toBeTruthy();
    expect(screen.getByText("Its image block comes without an image")).toBeTruthy();
    expect(screen.getByText("New folders: /Team (staging)")).toBeTruthy();
    const previewBody = calls.find((c) => c.path === "/api/definitions/import/preview")?.body;
    expect(previewBody).toEqual({
      bundle: '{"format":"quackui.definitions/v1"}\n',
      folderMap: [{ from: ["Team"], to: ["Team (staging)"] }],
    });

    // An edit makes the preview out of date.
    await user.selectOptions(
      screen.getByLabelText("Source for data:prod/retail.duckdb"),
      "retail.duckdb (data)",
    );
    expect(importButton.disabled).toBe(true);
    expect(screen.getByText(/Preview again to check your changes/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Preview" }));
    await screen.findByText("Ready to import");
    expect(calls.filter((c) => c.path === "/api/definitions/import/preview").at(-1)?.body).toEqual({
      bundle: '{"format":"quackui.definitions/v1"}\n',
      sourceMap: { "data:prod/retail.duckdb": SOURCE },
      folderMap: [{ from: ["Team"], to: ["Team (staging)"] }],
    });
    await waitFor(() => expect(importButton.disabled).toBe(false));
    await user.click(importButton);
    expect(
      await screen.findByText(/1 created, 0 updated, 1 unchanged, 1 folder created/),
    ).toBeTruthy();
    expect(calls.find((c) => c.path === "/api/definitions/import")?.body).toMatchObject({
      planId: "a".repeat(64),
    });
  });

  test("a preview with problems can't be imported, and says what is wrong", async () => {
    mockApi({
      ...base(),
      "POST /api/definitions/import/preview": {
        body: plan({
          hasProblems: true,
          problems: [{ code: "unbound_source", message: "No source here for data:x.duckdb" }],
          items: [
            {
              kind: "report",
              name: "Detail",
              model: "Retail",
              folder: ["Team"],
              action: "update",
              targetId: REPORT,
              problems: [{ code: "unknown_model", message: "There is no model Sales" }],
              warnings: [],
            },
          ],
        }),
      },
    });
    renderApp("/admin/definitions");
    const user = userEvent.setup();
    await user.upload(await screen.findByLabelText("Definitions file"), file());
    await user.click(screen.getByRole("button", { name: "Preview" }));
    expect(await screen.findByText("Fix these before importing")).toBeTruthy();
    expect(screen.getByText("No source here for data:x.duckdb")).toBeTruthy();
    expect(screen.getByText("There is no model Sales")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Import" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  test("a change since the preview asks to preview again", async () => {
    mockApi({
      ...base(),
      "POST /api/definitions/import/preview": { body: plan() },
      "POST /api/definitions/import": {
        status: 409,
        body: { error: { code: "plan_changed", message: "Changed since the preview" } },
      },
    });
    renderApp("/admin/definitions");
    const user = userEvent.setup();
    await user.upload(await screen.findByLabelText("Definitions file"), file());
    await user.click(screen.getByRole("button", { name: "Preview" }));
    await screen.findByText("Ready to import");
    await user.click(screen.getByRole("button", { name: "Import" }));
    expect(await screen.findByText("Changed since the preview")).toBeTruthy();
    expect(screen.getByText(/Preview again to see the import as it is now/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Import" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  test("the browser command refuses the page to non-admins", async () => {
    mockApi({ ...base(), "GET /api/auth/me": { body: { user: { ...viewer, role: "editor" } } } });
    renderApp("/home");
    await screen.findByRole("navigation", { name: "File" });
    expect(
      await browserCommands.facade.invoke("workspace.openFile", { page: "definitions" }),
    ).toMatchObject({ ok: false, error: { code: "forbidden" } });
  });
});
