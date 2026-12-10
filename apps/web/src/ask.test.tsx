import { afterEach, describe, expect, test } from "bun:test";
import type { Folder, ModelDefinition, User } from "@quackui/shared";
import { ReportDefinitionSchema } from "@quackui/shared";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { admin, healthReady, mockApi, renderApp, viewer } from "./test/utils";

afterEach(() => cleanup());

const MODEL = "44444444-4444-4444-8444-444444444444";
const MINE = "00000001-1111-4111-8111-111111111111";
const TEAM = "00000002-1111-4111-8111-111111111111";
const REPORT = "00000011-1111-4111-8111-111111111111";
const editor: User = {
  ...admin,
  id: "00000000-0000-4000-8000-000000000003",
  role: "editor",
  displayName: "Ed",
};
const folder = (over: Partial<Folder> & Pick<Folder, "id" | "name">): Folder => ({
  parentId: null,
  kind: "shared",
  owner: null,
  permission: "edit",
  canManage: false,
  canCreate: true,
  reportCount: 0,
  ...over,
});
const folders = [
  folder({
    id: MINE,
    name: "My reports",
    kind: "private",
    owner: { id: editor.id, displayName: "Ed", disabled: false },
  }),
  folder({ id: TEAM, name: "Team" }),
];
const model: ModelDefinition = {
  tables: [],
  dimensions: [],
  measures: [],
  joins: [],
  hierarchies: [],
};
const summary = {
  id: MODEL,
  name: "Retail",
  description: null,
  currentVersion: 3,
  status: "ok",
  sources: [],
  updatedAt: "2026-01-01T00:00:00.000Z",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const modelDetail = {
  model: summary,
  version: {
    version: 3,
    definition: model,
    sources: [],
    createdBy: null,
    createdAt: summary.createdAt,
  },
  changes: [],
  problems: [],
};
const answer = (title = "Revenue by region") => ({
  definition: ReportDefinitionSchema.parse({
    filters: [],
    blocks: [{ id: "answer", type: "table", title, columns: ["d:region", "m:revenue"] }],
    calculations: [
      { id: "rc:margin", label: "Margin %", role: "measure", formula: "[m:profit] / [m:revenue]" },
    ],
  }),
  modelVersion: 3,
  title,
  explanation: "Total revenue for each region.",
  interpretation: {
    visual: "Table",
    fields: [
      { id: "d:region", label: "Region", role: "dimension" },
      { id: "m:revenue", label: "Revenue", role: "measure" },
    ],
    filters: ["Region is North", "Order date in Last 3 months"],
    calculations: [
      { id: "rc:margin", label: "Margin %", role: "measure", formula: "[Profit] / [Revenue]" },
    ],
  },
  attempts: 1,
});
const created = {
  report: {
    id: REPORT,
    name: "Revenue by region",
    description: null,
    model: { id: MODEL, name: "Retail" },
    folder: { id: TEAM, name: "Team" },
    permission: "edit",
    blockCount: 1,
    revision: 1,
    createdBy: null,
    createdAt: summary.createdAt,
    updatedBy: null,
    updatedAt: summary.createdAt,
    definition: ReportDefinitionSchema.parse({ blocks: [] }),
    modelVersion: 3,
  },
};

function api(user: User, available: boolean, extra: Parameters<typeof mockApi>[0] = {}) {
  return mockApi({
    "GET /api/auth/me": { body: { user } },
    "GET /api/health": healthReady,
    "GET /api/ask": { body: { available } },
    "GET /api/folders": { body: { folders } },
    "GET /api/reports": { body: { reports: [] } },
    "GET /api/models": { body: { models: [summary] } },
    [`GET /api/models/${MODEL}`]: { body: modelDetail },
    "GET /api/runs": { body: { runs: [], next: null } },
    "GET /api/sources": { body: { sources: [] } },
    [`GET /api/reports/${REPORT}`]: { body: created },
    [`GET /api/reports/${REPORT}/schedules`]: { body: { schedules: [] } },
    ...extra,
  });
}

const question = () => screen.getByLabelText("Question") as HTMLTextAreaElement;

describe("Ask your data", () => {
  test("hidden on File › New and Home when the server has no provider", async () => {
    api(editor, false);
    renderApp("/new?kind=ask");
    await screen.findByLabelText("Name");
    expect(screen.queryByLabelText("Question")).toBeNull();
    cleanup();
    api(editor, false);
    renderApp("/");
    await screen.findByRole("link", { name: /New report/ });
    expect(screen.queryByRole("link", { name: /Ask your data/ })).toBeNull();
  });

  test("Home offers it to editors when available, not to viewers", async () => {
    api(editor, true);
    renderApp("/");
    const card = await screen.findByRole("link", { name: /Ask your data/ });
    expect(card.getAttribute("href")).toBe("/new?kind=ask");
    cleanup();
    const calls = api(viewer, true);
    renderApp("/");
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("link", { name: /Ask your data/ })).toBeNull();
    expect(calls.some((c) => c.path === "/api/ask")).toBe(false);
  });

  test("asks, shows what was chosen and a preview, and creates the report in the browser zone", async () => {
    const calls = api(editor, true, {
      [`POST /api/models/${MODEL}/ask`]: { body: answer() },
      "POST /api/reports": { status: 201, body: created },
    });
    const user = userEvent.setup();
    renderApp("/new?kind=ask");
    await screen.findByLabelText("Question");
    await waitFor(() => expect(document.activeElement).toBe(question()));
    await user.type(question(), "revenue by region");
    await user.click(screen.getByRole("button", { name: "Ask" }));
    const found = await screen.findByRole("region", { name: "Answer" });
    expect(calls.find((c) => c.path === `/api/models/${MODEL}/ask`)?.body).toEqual({
      question: "revenue by region",
    });
    const fields = within(found).getByRole("list", { name: "Fields" });
    expect(within(fields).getByText("Region")).toBeTruthy();
    const filters = within(found).getByRole("list", { name: "Filters" });
    expect(
      within(filters)
        .getAllByRole("listitem")
        .map((l) => l.textContent),
    ).toEqual(["Region is North", "Order date in Last 3 months"]);
    expect(within(found).getByText("[Profit] / [Revenue]")).toBeTruthy();
    expect(within(found).getByLabelText("Preview")).toBeTruthy();
    expect((within(found).getByLabelText("Report name") as HTMLInputElement).value).toBe(
      "Revenue by region",
    );
    await user.selectOptions(within(found).getByLabelText("Folder"), TEAM);
    await user.click(within(found).getByRole("button", { name: "Create report" }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "POST" && c.path === "/api/reports")).toBe(true),
    );
    const body = calls.find((c) => c.method === "POST" && c.path === "/api/reports")?.body as {
      name: string;
      modelId: string;
      folderId: string;
      definition: { timeZone: string; blocks: unknown[] };
    };
    expect(body).toMatchObject({ name: "Revenue by region", modelId: MODEL, folderId: TEAM });
    expect(body.definition.timeZone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(body.definition.blocks).toHaveLength(1);
    // It opens in Editing.
    await waitFor(() => expect(calls.some((c) => c.path === `/api/reports/${REPORT}`)).toBe(true));
  });

  test("a failed create keeps the answer on screen", async () => {
    api(editor, true, {
      [`POST /api/models/${MODEL}/ask`]: { body: answer() },
      "POST /api/reports": {
        status: 409,
        body: { error: { code: "name_taken", message: "A report with that name already exists" } },
      },
    });
    const user = userEvent.setup();
    renderApp("/new?kind=ask");
    await user.type(await screen.findByLabelText("Question"), "revenue by region");
    await user.click(screen.getByRole("button", { name: "Ask" }));
    const found = await screen.findByRole("region", { name: "Answer" });
    await user.click(within(found).getByRole("button", { name: "Create report" }));
    expect(await within(found).findByText("A report with that name already exists")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Answer" })).toBeTruthy();
  });

  test("errors keep the question; an invalid answer lists its problems", async () => {
    api(editor, true, {
      [`POST /api/models/${MODEL}/ask`]: {
        status: 422,
        body: {
          error: {
            code: "ai_invalid",
            message: "Couldn't turn that question into a valid report; try rephrasing it",
            details: {
              problems: [{ code: "unknown_field", message: '"m:x" isn\'t in the model' }],
            },
          },
        },
      },
    });
    const user = userEvent.setup();
    renderApp("/new?kind=ask");
    await user.type(await screen.findByLabelText("Question"), "what about x?");
    await user.click(screen.getByRole("button", { name: "Ask" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("try rephrasing it");
    expect(alert.textContent).toContain('"m:x" isn\'t in the model');
    expect(question().value).toBe("what about x?");
    expect(screen.queryByRole("region", { name: "Answer" })).toBeNull();
  });

  test("cancel aborts the request, keeps the question and ignores a late answer", async () => {
    let release!: () => void;
    let aborted = false;
    api(editor, true, {
      [`POST /api/models/${MODEL}/ask`]: () =>
        new Promise((resolve) => {
          release = () => resolve({ body: answer() });
        }),
    });
    // The fake fetch ignores signals; watch for the abort on the real one.
    const fake = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      init?.signal?.addEventListener("abort", () => {
        aborted = true;
      });
      return fake(input, init);
    }) as typeof fetch;
    const user = userEvent.setup();
    renderApp("/new?kind=ask");
    await user.type(await screen.findByLabelText("Question"), "revenue by region");
    await user.click(screen.getByRole("button", { name: "Ask" }));
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(aborted).toBe(true);
    release();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("region", { name: "Answer" })).toBeNull();
    expect(question().value).toBe("revenue by region");
    expect((screen.getByRole("button", { name: "Ask" }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("asking again replaces the answer", async () => {
    let n = 0;
    api(editor, true, {
      [`POST /api/models/${MODEL}/ask`]: () => ({
        body: answer(++n === 1 ? "Revenue by region" : "Revenue by month"),
      }),
    });
    const user = userEvent.setup();
    renderApp("/new?kind=ask");
    await user.type(await screen.findByLabelText("Question"), "revenue by region");
    await user.click(screen.getByRole("button", { name: "Ask" }));
    await screen.findByRole("heading", { name: "Revenue by region" });
    await user.clear(question());
    await user.type(question(), "revenue by month");
    await user.click(screen.getByRole("button", { name: "Ask" }));
    await screen.findByRole("heading", { name: "Revenue by month" });
    expect(screen.queryByRole("heading", { name: "Revenue by region" })).toBeNull();
    expect(screen.getAllByRole("region", { name: "Answer" })).toHaveLength(1);
  });
});
