import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { copyEnvelope } from "@quackui/report";
import {
  type ModelDefinition,
  type ReportDefinitionInput,
  ReportDefinitionSchema,
  type User,
} from "@quackui/shared";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { browserCommands } from "./browser/commands";
import { CLIPBOARD_KEY, readClipboard } from "./components/report/clipboard";
import { admin, healthReady, mockApi, renderApp } from "./test/utils";

const MODEL = "44444444-4444-4444-8444-444444444444";
const OTHER_MODEL = "44444444-4444-4444-8444-444444444445";
const REPORT = "55555555-5555-4555-8555-555555555555";
const OTHER_REPORT = "55555555-5555-4555-8555-555555555556";
const IMAGE = "7b0d1c2e-0000-4000-8000-000000000001";
const NEW_IMAGE = "7b0d1c2e-0000-4000-8000-000000000002";
const editor: User = {
  ...admin,
  id: "00000000-0000-4000-8000-000000000003",
  role: "editor",
  displayName: "Ed",
};
const ref = (table: string) => ({ alias: "s", schema: "main", table });
const definition: ModelDefinition = {
  tables: [{ id: "t:f", ref: ref("f"), role: "fact", label: "Sales" }],
  dimensions: [{ id: "d:cat", label: "Category", table: ref("f"), column: "cat", kind: "text" }],
  measures: [
    {
      id: "m:qty",
      label: "Quantity",
      table: ref("f"),
      column: "qty",
      aggregation: "sum",
      additivity: { kind: "additive" },
    },
  ],
  joins: [],
  hierarchies: [],
};
const model = {
  id: MODEL,
  name: "Retail",
  description: null,
  currentVersion: 1,
  status: "ok",
  sources: [],
  updatedAt: "2026-01-01T00:00:00.000Z",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const modelDetail = {
  model,
  version: { version: 1, definition, sources: [], createdBy: null, createdAt: model.createdAt },
  changes: [],
  problems: [],
};
const reportBody = (def: ReportDefinitionInput) => ({
  report: {
    id: REPORT,
    name: "Sales overview",
    description: null,
    model: { id: MODEL, name: "Retail" },
    folder: { id: "77777777-7777-4777-8777-777777777777", name: "Shared" },
    permission: "edit" as const,
    blockCount: 1,
    revision: 1,
    createdBy: { id: editor.id, displayName: "Ed" },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedBy: { id: editor.id, displayName: "Ed" },
    updatedAt: new Date().toISOString(),
    definition: ReportDefinitionSchema.parse(def),
    modelVersion: 1,
  },
});
const empty = (spec: { dimensions: string[]; measures: string[] }) => ({
  columns: [...spec.dimensions, ...spec.measures].map((id) => ({
    id,
    label: id,
    role: id.startsWith("m:") ? "measure" : "dimension",
    kind: "text",
    type: "X",
  })),
  rows: [],
  rowCount: 0,
  truncated: false,
  sql: "SELECT 1",
  params: [],
  durationMs: 1,
  cached: false,
  modelVersion: 1,
  ranAt: new Date().toISOString(),
});
function api(def: ReportDefinitionInput, extra: Record<string, unknown> = {}) {
  return mockApi({
    "GET /api/auth/me": { body: { user: editor } },
    "GET /api/health": healthReady,
    "GET /api/reports": { body: { reports: [reportBody(def).report] } },
    [`GET /api/reports/${REPORT}`]: { body: reportBody(def) },
    [`GET /api/models/${MODEL}`]: { body: modelDetail },
    "GET /api/models": { body: { models: [model] } },
    [`POST /api/models/${MODEL}/query`]: ({ body }: { body: unknown }) => ({
      body: empty((body as { spec: { dimensions: string[]; measures: string[] } }).spec),
    }),
    [`POST /api/models/${MODEL}/query/batch`]: ({
      body,
    }: {
      body: { specs: { dimensions: string[]; measures: string[] }[]; expectedModelVersion: number };
    }) => ({
      body: {
        completedAt: new Date().toISOString(),
        outcomes: body.specs.map((s) => ({ result: empty(s) })),
      },
    }),
    ...extra,
  } as Parameters<typeof mockApi>[0]);
}

const docId = `report:${REPORT}`;
const draft = async () => {
  let out: unknown;
  await act(async () => {
    out = await browserCommands.facade.invoke("reports.inspectDraft", { docId });
  });
  return (out as { value: { def: ReturnType<typeof ReportDefinitionSchema.parse> } }).value.def;
};
const undo = () =>
  act(async () => {
    await browserCommands.facade.invoke("reports.undo", { docId });
  });
const key = (el: Element, k: string) => fireEvent.keyDown(el, { key: k, ctrlKey: true });
const bar = () => within(screen.getByRole("tablist", { name: "Report tabs" }));

const twoTabs: ReportDefinitionInput = {
  tabs: [
    { id: "tab1", name: "Page 1" },
    { id: "tab2", name: "Details" },
  ],
  blocks: [
    { id: "a", tabId: "tab1", type: "table", title: "Sales", columns: ["d:cat", "m:qty"] },
    {
      id: "n",
      tabId: "tab1",
      type: "text",
      title: "Note",
      markdown: "Hi",
      layout: { x: 0, y: 400, w: 200, h: 80 },
    },
  ],
};
/** An envelope as another report would have written it. */
const foreign = (
  def: ReportDefinitionInput,
  blockId: string,
  modelId = MODEL,
  modelName = "Retail",
) => {
  const e = copyEnvelope(ReportDefinitionSchema.parse(def), blockId, {
    reportId: OTHER_REPORT,
    modelId,
    modelName,
  });
  localStorage.setItem(CLIPBOARD_KEY, JSON.stringify(e));
  // As another browser tab's copy arrives.
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key: CLIPBOARD_KEY }));
  });
};

beforeEach(() => localStorage.removeItem(CLIPBOARD_KEY));
afterEach(() => cleanup());

describe("copy and paste blocks", () => {
  test("a copy in another browser tab enables Paste", async () => {
    api(twoTabs);
    renderApp(`/reports/${REPORT}/edit`);
    await screen.findByRole("group", { name: /Sales/ });
    const paste = () => screen.getByRole("button", { name: /^Paste/ });
    expect(
      paste().hasAttribute("disabled") || paste().getAttribute("aria-disabled") === "true",
    ).toBe(true);
    foreign(twoTabs, "n");
    await waitFor(() =>
      expect(
        paste().hasAttribute("disabled") || paste().getAttribute("aria-disabled") === "true",
      ).toBe(false),
    );
  });

  test("Paste in the ribbon pastes a KPI with its target and comparison", async () => {
    api(twoTabs);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderApp(`/reports/${REPORT}/edit`);
    await screen.findByRole("group", { name: /Sales/ });
    const kpi = {
      id: "k",
      type: "kpi",
      title: "Units",
      measure: "m:qty",
      target: { kind: "value", value: 100 },
      comparison: { field: "d:cat", against: "year" },
    };
    foreign({ blocks: [kpi] } as ReportDefinitionInput, "k");
    await user.click(screen.getByRole("button", { name: /^Paste/ }));
    expect((await draft()).blocks.at(-1)).toMatchObject({
      type: "kpi",
      measure: "m:qty",
      target: { kind: "value", value: 100 },
      comparison: { field: "d:cat", against: "year" },
    });
  });

  test("Ctrl+C then Ctrl+V adds an offset copy, selected, undone in one step", async () => {
    api(twoTabs);
    renderApp(`/reports/${REPORT}/edit`);
    const block = await screen.findByRole("group", { name: /Sales/ });
    fireEvent.pointerDown(block, { button: 0 });
    key(block, "c");
    expect(readClipboard()?.block.id).toBe("a");
    key(block, "v");
    const def = await draft();
    expect(def.blocks).toHaveLength(3);
    const copy = def.blocks[2];
    expect(copy).toMatchObject({ type: "table", title: "Sales", tabId: "tab1" });
    expect(copy?.id).not.toBe("a");
    expect(copy?.layout.x).toBe((def.blocks[0]?.layout.x ?? 0) + 24);
    await undo();
    expect((await draft()).blocks).toHaveLength(2);
  });

  test("Ctrl+X then Ctrl+V on another tab moves it; two undos restore it", async () => {
    api(twoTabs);
    renderApp(`/reports/${REPORT}/edit`);
    const note = await screen.findByRole("group", { name: /Note/ });
    fireEvent.pointerDown(note, { button: 0 });
    key(note, "x");
    expect((await draft()).blocks.map((b) => b.id)).toEqual(["a"]);
    fireEvent.click(bar().getByRole("tab", { name: "Details" }));
    key(document.body, "v");
    const def = await draft();
    expect(def.blocks.map((b) => [b.type, b.tabId])).toEqual([
      ["table", "tab1"],
      ["text", "tab2"],
    ]);
    await undo();
    await undo();
    expect((await draft()).blocks.map((b) => [b.id, b.tabId])).toEqual([
      ["a", "tab1"],
      ["n", "tab1"],
    ]);
  });

  test("keys typed into a field are the field's", async () => {
    api(twoTabs);
    renderApp(`/reports/${REPORT}/edit`);
    const name = await screen.findByLabelText("Report name");
    const block = await screen.findByRole("group", { name: /Sales/ });
    fireEvent.pointerDown(block, { button: 0 });
    key(name, "c");
    expect(readClipboard()).toBeNull();
    foreign(twoTabs, "n");
    key(name, "v");
    expect((await draft()).blocks).toHaveLength(2);
  });

  test("Ctrl+C with text selected on the page copies the text, not the block", async () => {
    api(twoTabs);
    renderApp(`/reports/${REPORT}/edit`);
    const block = await screen.findByRole("group", { name: /Sales/ });
    fireEvent.pointerDown(block, { button: 0 });
    window.getSelection()?.selectAllChildren(block);
    key(block, "c");
    expect(readClipboard()).toBeNull();
    window.getSelection()?.removeAllRanges();
  });

  test("Paste waits for a copy, and the menus copy", async () => {
    api(twoTabs);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderApp(`/reports/${REPORT}/edit`);
    const block = await screen.findByRole("group", { name: /Sales/ });
    fireEvent.contextMenu(block);
    let menu = within(await screen.findByRole("menu"));
    expect(menu.getByRole("menuitem", { name: /Paste/ }).hasAttribute("disabled")).toBe(true);
    await user.click(menu.getByRole("menuitem", { name: "Copy" }));
    fireEvent.contextMenu(block);
    menu = within(await screen.findByRole("menu"));
    await user.click(menu.getByRole("menuitem", { name: "Paste" }));
    expect((await draft()).blocks).toHaveLength(3);
  });

  test("a block from another model is refused; from the same model it brings its calculations", async () => {
    api(twoTabs);
    renderApp(`/reports/${REPORT}/edit`);
    await screen.findByRole("group", { name: /Sales/ });
    const other: ReportDefinitionInput = {
      calculations: [{ id: "rc:double", label: "Double", role: "measure", formula: "[m:qty] * 2" }],
      blocks: [{ id: "x", type: "table", title: "Doubled", columns: ["d:cat", "rc:double"] }],
    };
    foreign(other, "x", OTHER_MODEL, "HR");
    key(document.body, "v");
    expect(await screen.findByText("This block needs the HR model")).toBeTruthy();
    expect((await draft()).blocks).toHaveLength(2);

    foreign(other, "x");
    key(document.body, "v");
    const def = await draft();
    expect(def.blocks.at(-1)).toMatchObject({ title: "Doubled" });
    expect(def.calculations?.map((c) => c.id)).toEqual(["rc:double"]);
  });

  test("an image from another report is uploaded to this one", async () => {
    const uploads: FormData[] = [];
    api(twoTabs, {
      [`GET /api/reports/${OTHER_REPORT}/images/${IMAGE}`]: () =>
        new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } }),
      [`POST /api/reports/${REPORT}/images`]: ({ body }: { body: FormData }) => {
        uploads.push(body);
        return {
          status: 201,
          body: { image: { id: NEW_IMAGE, mime: "image/png", width: 1, height: 1, size: 3 } },
        };
      },
    });
    renderApp(`/reports/${REPORT}/edit`);
    await screen.findByRole("group", { name: /Sales/ });
    foreign(
      { blocks: [{ id: "i", type: "image", imageId: IMAGE, alt: "Logo" }] },
      "i",
      OTHER_MODEL,
    );
    key(document.body, "v");
    await waitFor(async () =>
      expect((await draft()).blocks.at(-1)).toMatchObject({ type: "image", imageId: NEW_IMAGE }),
    );
    expect(uploads).toHaveLength(1);
  });

  test("an image copied in this report is checked, not uploaded again", async () => {
    const calls = api(twoTabs, {
      [`GET /api/reports/${REPORT}/images/${IMAGE}`]: {
        status: 404,
        body: { error: { code: "not_found", message: "Image not found" } },
      },
    });
    renderApp(`/reports/${REPORT}/edit`);
    await screen.findByRole("group", { name: /Sales/ });
    const e = copyEnvelope(
      ReportDefinitionSchema.parse({ blocks: [{ id: "i", type: "image", imageId: IMAGE }] }),
      "i",
      { reportId: REPORT, modelId: MODEL, modelName: "Retail" },
    );
    localStorage.setItem(CLIPBOARD_KEY, JSON.stringify(e));
    key(document.body, "v");
    expect(await screen.findByText(/Image not found/)).toBeTruthy();
    expect(calls.some((c) => c.method === "POST" && c.path.endsWith("/images"))).toBe(false);
    expect((await draft()).blocks).toHaveLength(2);
  });

  test("a failed image upload refuses the paste", async () => {
    api(twoTabs, {
      [`GET /api/reports/${OTHER_REPORT}/images/${IMAGE}`]: () =>
        new Response(new Uint8Array([1]), { headers: { "content-type": "image/png" } }),
      [`POST /api/reports/${REPORT}/images`]: {
        status: 409,
        body: { error: { code: "image_quota", message: "A report can hold at most 50 images" } },
      },
    });
    renderApp(`/reports/${REPORT}/edit`);
    await screen.findByRole("group", { name: /Sales/ });
    foreign({ blocks: [{ id: "i", type: "image", imageId: IMAGE }] }, "i");
    key(document.body, "v");
    expect(await screen.findByText(/at most 50 images/)).toBeTruthy();
    expect((await draft()).blocks).toHaveLength(2);
  });
});
