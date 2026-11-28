import { afterEach, describe, expect, test } from "bun:test";
import {
  type ModelDefinition,
  type QueryBatchRequest,
  type QuerySpec,
  type ReportDefinitionInput,
  ReportDefinitionSchema,
  type User,
} from "@quackui/shared";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { browserCommands } from "./browser/commands";
import { admin, healthReady, mockApi, renderApp, viewer } from "./test/utils";

afterEach(() => cleanup());

const MODEL = "44444444-4444-4444-8444-444444444444";
const REPORT = "55555555-5555-4555-8555-555555555555";
const editor: User = {
  ...admin,
  id: "00000000-0000-4000-8000-000000000003",
  role: "editor",
  displayName: "Ed",
};
const ref = (table: string) => ({ alias: "s", schema: "main", table });

const definition: ModelDefinition = {
  tables: [{ id: "t:f", ref: ref("f"), role: "fact", label: "Sales" }],
  dimensions: [
    { id: "d:cat", label: "Category", table: ref("f"), column: "cat", kind: "text" },
    { id: "d:year", label: "Year", table: ref("f"), column: "year", kind: "number" },
    { id: "d:quarter", label: "Quarter", table: ref("f"), column: "quarter", kind: "number" },
  ],
  measures: [
    {
      id: "m:qty",
      label: "Quantity",
      table: ref("f"),
      column: "qty",
      aggregation: "sum",
      additivity: { kind: "additive" },
    },
    {
      id: "m:price",
      label: "Avg price",
      table: ref("f"),
      column: "price",
      aggregation: "avg",
      additivity: { kind: "non_additive" },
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

const DATA = [
  { "d:cat": "Toys", "d:year": 2023, "d:quarter": 1, qty: 5 },
  { "d:cat": "Toys", "d:year": 2024, "d:quarter": 1, qty: 7 },
  { "d:cat": "Toys", "d:year": 2024, "d:quarter": 2, qty: 3 },
  { "d:cat": "Home", "d:year": 2024, "d:quarter": 2, qty: 10 },
] as Record<string, string | number>[];
const LABEL: Record<string, string> = {
  "d:cat": "Category",
  "d:year": "Year",
  "d:quarter": "Quarter",
  "m:qty": "Quantity",
  "m:price": "Avg price",
};

/** A tiny stand-in for the query engine: group, sum, filter (eq/in), sort, limit. */
function fakeQuery(asked: QuerySpec) {
  const { partition } = asked;
  // Like the engine: the partition's column comes first unless the query has it.
  const spec = {
    ...asked,
    dimensions:
      partition && !asked.dimensions.includes(partition)
        ? [partition, ...asked.dimensions]
        : asked.dimensions,
  };
  const rows = DATA.filter((r) =>
    spec.filters.every((f) => {
      if (f.field.startsWith("m:")) return true;
      const v = r[f.field];
      if (f.op === "eq") return v === f.values?.[0];
      if (f.op === "in") return (f.values ?? []).includes(v as string);
      return true;
    }),
  );
  const groups = new Map<string, (string | number | null)[]>();
  for (const r of rows) {
    const key = JSON.stringify(spec.dimensions.map((d) => r[d]));
    const g = groups.get(key) ?? [
      ...spec.dimensions.map((d) => r[d] ?? null),
      ...spec.measures.map(() => 0),
    ];
    spec.measures.forEach((m, i) => {
      const at = spec.dimensions.length + i;
      g[at] = m === "m:qty" ? Number(g[at]) + Number(r.qty) : 9.5;
    });
    groups.set(key, g);
  }
  let out = [...groups.values()];
  const s = spec.sort[0];
  if (s) {
    const i = [...spec.dimensions, ...spec.measures].indexOf(s.field);
    out.sort(
      (a, b) =>
        (Number(a[i]) > Number(b[i]) || String(a[i]) > String(b[i]) ? 1 : -1) *
        (s.dir === "asc" ? 1 : -1),
    );
  }
  if (spec.limit && !partition) out = out.slice(0, spec.limit);
  return {
    columns: [...spec.dimensions, ...spec.measures].map((id) => ({
      id,
      label: LABEL[id] ?? id,
      role: id.startsWith("m:") ? "measure" : "dimension",
      kind: id === "d:cat" ? "text" : "number",
      type: "X",
    })),
    rows: out,
    rowCount: out.length,
    truncated: false,
    sql: "SELECT 1",
    params: [],
    durationMs: 1,
    cached: false,
    modelVersion: 1,
    ranAt: new Date().toISOString(),
  };
}

const batchRoute = `POST /api/models/${MODEL}/query/batch`;
const previewRoute = `POST /api/models/${MODEL}/query`;
const refreshBody = ({ specs, expectedModelVersion }: QueryBatchRequest, delta = 100) => ({
  completedAt: new Date().toISOString(),
  outcomes: specs.map((spec) => {
    const result = fakeQuery(spec);
    return {
      result: {
        ...result,
        modelVersion: expectedModelVersion,
        rows: result.rows.map((row) =>
          row.map((v, i) => (typeof v === "number" && i >= spec.dimensions.length ? v + delta : v)),
        ),
      },
    };
  }),
});

const reportBody = (def: ReportDefinitionInput, revision = 1) => ({
  report: {
    id: REPORT,
    name: "Sales overview",
    description: null,
    model: { id: MODEL, name: "Retail" },
    folder: { id: "77777777-7777-4777-8777-777777777777", name: "Shared" },
    permission: "edit" as const,
    blockCount: 1,
    revision,
    createdBy: { id: editor.id, displayName: "Ed" },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedBy: { id: editor.id, displayName: "Ed" },
    updatedAt: new Date().toISOString(),
    definition: ReportDefinitionSchema.parse(def),
    modelVersion: 1,
  },
});

type Call = { method: string; path: string; body: unknown };

function api(user: User, def: ReportDefinitionInput, extra: Record<string, unknown> = {}) {
  return mockApi({
    "GET /api/auth/me": { body: { user } },
    "GET /api/health": healthReady,
    "GET /api/reports": { body: { reports: [reportBody(def).report] } },
    [`GET /api/reports/${REPORT}`]: { body: reportBody(def) },
    [`GET /api/models/${MODEL}`]: { body: modelDetail },
    "GET /api/models": { body: { models: [modelDetail.model] } },
    [previewRoute]: ({ body }: { body: unknown }) => ({
      body: fakeQuery((body as { spec: QuerySpec }).spec),
    }),
    [batchRoute]: ({ body }: { body: QueryBatchRequest }) => ({ body: refreshBody(body) }),
    ...extra,
  } as Parameters<typeof mockApi>[0]);
}

const queries = (calls: Call[]) =>
  calls
    .filter((c) => c.path.endsWith("/query"))
    .map((c) => c.body as { spec: QuerySpec; cache: string });
const batches = (calls: Call[]) =>
  calls
    .filter(({ path }) => path.endsWith("/query/batch"))
    .map(({ body }) => body as QueryBatchRequest);

const invalidOutcome = {
  error: {
    code: "invalid_query",
    message: "Incompatible fields",
    details: {
      problems: [{ code: "incompatible", itemId: "d:cat", message: "d:cat can't be combined" }],
    },
  },
};

const IMAGE = "7b0d1c2e-0000-4000-8000-000000000001";
const docId = `report:${REPORT}`;
const invoke = (command: string, input: object = {}) =>
  browserCommands.facade.invoke(command, { docId, ...input });
const run = async (command: string, input: object = {}) => {
  let out: Awaited<ReturnType<typeof invoke>> | undefined;
  await act(async () => {
    out = await invoke(command, input);
  });
  return out as { ok: boolean; value?: never; error?: { code: string } };
};
const draft = async () => {
  const r = (await run("reports.inspectDraft")) as unknown as {
    value: { def: ReturnType<typeof ReportDefinitionSchema.parse> };
  };
  return r.value.def;
};

const table = (id: string, tabId: string, title: string, extra: object = {}) => ({
  id,
  tabId,
  type: "table" as const,
  title,
  columns: ["d:cat", "m:qty"],
  ...extra,
});
const twoTabs: ReportDefinitionInput = {
  tabs: [
    { id: "tab1", name: "Page 1" },
    { id: "tab2", name: "Details" },
  ],
  blocks: [table("a", "tab1", "Sales"), table("b", "tab2", "Detail")],
};
const sectioned: ReportDefinitionInput = {
  tabs: [{ id: "tab1", name: "By category", section: { field: "d:cat", dir: "asc" } }],
  blocks: [
    {
      id: "a",
      tabId: "tab1",
      type: "table",
      title: "Years",
      columns: ["d:year", "m:qty"],
      sort: [{ field: "d:year", dir: "asc" }],
    },
  ],
};
const bar = () => within(screen.getByRole("tablist", { name: "Report tabs" }));
const tabNames = () =>
  bar()
    .getAllByRole("tab")
    .map((t) => t.textContent);
const selectedTab = () =>
  bar()
    .getAllByRole("tab")
    .find((t) => t.getAttribute("aria-selected") === "true")?.textContent;

describe("report tabs", () => {
  test("Reading queries only the shown tab, and the address keeps it", async () => {
    const calls = api(viewer, twoTabs);
    const { router } = renderApp(`/reports/${REPORT}`);
    await screen.findByRole("heading", { name: "Sales" });
    await waitFor(() => expect(queries(calls)).toHaveLength(1));
    expect(screen.queryByText("Detail")).toBeNull();
    await userEvent
      .setup({ pointerEventsCheck: 0 })
      .click(bar().getByRole("tab", { name: "Details" }));
    await screen.findByRole("heading", { name: "Detail" });
    expect(router.state.location.search).toContain("tab=tab2");
    cleanup();

    api(viewer, twoTabs);
    renderApp(`/reports/${REPORT}?tab=tab2`);
    await screen.findByRole("heading", { name: "Detail" });
    cleanup();

    api(viewer, twoTabs);
    renderApp(`/reports/${REPORT}?tab=gone`);
    await screen.findByRole("heading", { name: "Sales" });
  });

  test("a lone tab that was never renamed has no bar in Reading", async () => {
    api(viewer, { blocks: [table("a", "tab1", "Sales")] });
    renderApp(`/reports/${REPORT}`);
    await screen.findByRole("heading", { name: "Sales" });
    expect(screen.queryByRole("tablist", { name: "Report tabs" })).toBeNull();
  });

  test("arrow keys, Home and End move between tabs", async () => {
    api(viewer, twoTabs);
    renderApp(`/reports/${REPORT}`);
    await screen.findByRole("heading", { name: "Sales" });
    const key = (k: string) =>
      fireEvent.keyDown(bar().getByRole("tab", { selected: true }), { key: k });
    key("ArrowRight");
    expect(selectedTab()).toBe("Details");
    key("ArrowRight");
    expect(selectedTab()).toBe("Page 1");
    key("End");
    expect(selectedTab()).toBe("Details");
    key("Home");
    expect(selectedTab()).toBe("Page 1");
  });

  test("a failed block marks its tab", async () => {
    const other = {
      ...twoTabs,
      blocks: [
        table("a", "tab1", "Sales"),
        table("b", "tab2", "Detail", { columns: ["d:year", "m:qty"] }),
      ],
    };
    api(viewer, other, {
      [batchRoute]: ({ body }: { body: QueryBatchRequest }) => ({
        body: {
          completedAt: new Date().toISOString(),
          outcomes: body.specs.map((_, i) =>
            i === 0 ? refreshBody(body).outcomes[0] : invalidOutcome,
          ),
        },
      }),
    });
    renderApp(`/reports/${REPORT}?tab=tab2`);
    await screen.findByRole("heading", { name: "Detail" });
    await run("reports.refresh");
    expect(bar().getByRole("tab", { name: /Details.*has errors/ })).toBeTruthy();
    expect(bar().getByRole("tab", { name: "Page 1" })).toBeTruthy();
  });

  test("adding, renaming, moving, duplicating and deleting tabs, with undo", async () => {
    api(editor, twoTabs);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderApp(`/reports/${REPORT}/edit`);
    await screen.findByLabelText("Report name");
    await user.click(screen.getByRole("button", { name: "Add tab" }));
    expect(tabNames()).toEqual(["Page 1", "Page 3", "Details"]);
    expect(selectedTab()).toBe("Page 3");

    fireEvent.doubleClick(bar().getByRole("tab", { name: "Page 3" }));
    const input = bar().getByRole("textbox", { name: "Tab name" });
    await user.clear(input);
    await user.type(input, "details{Enter}");
    expect(bar().getByRole("alert").textContent).toMatch(/already called/);
    await user.clear(input);
    await user.type(input, "Notes{Enter}");
    expect(tabNames()).toEqual(["Page 1", "Notes", "Details"]);

    fireEvent.keyDown(bar().getByRole("tab", { name: "Notes" }), {
      key: "ArrowRight",
      altKey: true,
    });
    expect(tabNames()).toEqual(["Page 1", "Details", "Notes"]);

    // Empty: no question.
    fireEvent.keyDown(bar().getByRole("tab", { name: "Notes" }), { key: "Delete" });
    expect(tabNames()).toEqual(["Page 1", "Details"]);

    fireEvent.contextMenu(bar().getByRole("tab", { name: "Details" }));
    await user.click(await screen.findByRole("menuitem", { name: "Duplicate" }));
    expect(tabNames()).toHaveLength(3);
    expect((await draft()).blocks).toHaveLength(3);

    fireEvent.keyDown(bar().getByRole("tab", { name: "Details" }), { key: "Delete" });
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Delete tab" }));
    await waitFor(() => expect(tabNames()).not.toContain("Details"));
    await run("reports.undo");
    expect(tabNames()).toContain("Details");
    expect((await draft()).blocks).toHaveLength(3);
  });

  test("the canvas, Outline and limit are the tab's; a block can move to another", async () => {
    api(editor, twoTabs);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderApp(`/reports/${REPORT}/edit`);
    const block = await screen.findByRole("group", { name: /Sales/ });
    expect(screen.queryByRole("group", { name: /Detail/ })).toBeNull();
    fireEvent.contextMenu(block);
    const menu = await screen.findByRole("menu");
    await user.click(within(menu).getAllByRole("menuitem", { name: "Details" })[0] as HTMLElement);
    expect(selectedTab()).toBe("Details");
    expect(screen.getAllByRole("group", { name: /Sales|Detail/ })).toHaveLength(2);
    expect((await draft()).blocks.map((b) => b.tabId)).toEqual(["tab2", "tab2"]);
  });
});

test("leaving a rename for another field keeps focus there", async () => {
  api(editor, twoTabs);
  renderApp(`/reports/${REPORT}/edit`);
  const name = await screen.findByLabelText("Report name");
  fireEvent.doubleClick(bar().getByRole("tab", { name: "Details" }));
  const input = bar().getByRole("textbox", { name: "Tab name" });
  fireEvent.change(input, { target: { value: "Notes" } });
  act(() => name.focus());
  await waitFor(() => expect(tabNames()).toEqual(["Page 1", "Notes"]));
  await new Promise((r) => setTimeout(r, 60));
  expect(document.activeElement).toBe(name);
});

test("text being typed is kept by Ctrl+S and by a click on another block", async () => {
  const saves: { definition: { blocks: { markdown?: string }[] } }[] = [];
  const def: ReportDefinitionInput = {
    blocks: [
      { id: "n", tabId: "tab1", type: "text", title: "Note", markdown: "Old" },
      table("a", "tab1", "Sales"),
    ],
  };
  api(editor, def, {
    [`PUT /api/reports/${REPORT}`]: ({ body }: { body: (typeof saves)[number] }) => {
      saves.push(body);
      return { body: reportBody(def, 2) };
    },
  });
  renderApp(`/reports/${REPORT}/edit`);
  fireEvent.focus(await screen.findByRole("group", { name: /Note/ }));
  const area = (await screen.findByLabelText("Markdown")) as HTMLTextAreaElement;
  act(() => area.focus());
  fireEvent.change(area, { target: { value: "Typed" } });
  await act(async () => {
    fireEvent.keyDown(area, { key: "s", ctrlKey: true });
  });
  await waitFor(() => expect(saves[0]?.definition.blocks[0]?.markdown).toBe("Typed"));

  act(() => area.focus());
  fireEvent.change(area, { target: { value: "Typed more" } });
  await act(async () => {
    fireEvent.pointerDown(screen.getByRole("group", { name: /Sales/ }), { button: 0 });
  });
  expect((await draft()).blocks[0]).toMatchObject({ markdown: "Typed more" });
});

describe("sections", () => {
  test("Reading repeats the tab per value, one query, without the section column", async () => {
    const calls = api(viewer, sectioned);
    renderApp(`/reports/${REPORT}`);
    const home = within(await screen.findByRole("region", { name: "Category: Home" }));
    const toys = within(screen.getByRole("region", { name: "Category: Toys" }));
    expect(home.getByRole("cell", { name: "10" })).toBeTruthy();
    expect(toys.getAllByRole("row")).toHaveLength(3);
    expect(toys.queryByRole("columnheader", { name: /Category/ })).toBeNull();
    expect(queries(calls)).toHaveLength(1);
    expect(queries(calls)[0]?.spec.partition).toBe("d:cat");
  });

  test("no rows say there is no data, and editing still shows the canvas", async () => {
    const none = {
      [previewRoute]: ({ body }: { body: unknown }) => ({
        body: { ...fakeQuery((body as { spec: QuerySpec }).spec), rows: [], rowCount: 0 },
      }),
    };
    api(viewer, sectioned, none);
    renderApp(`/reports/${REPORT}`);
    expect(await screen.findByText(/No data: there are no Category sections/)).toBeTruthy();
    cleanup();
    api(editor, sectioned, none);
    renderApp(`/reports/${REPORT}/edit`);
    expect(await screen.findByRole("group", { name: /Years/ })).toBeTruthy();
    expect(await screen.findByText(/No data: there are no Category sections/)).toBeTruthy();
  });

  test("editing: one canvas, then read-only sections; the section is set in Properties", async () => {
    api(editor, { ...sectioned, tabs: [{ id: "tab1", name: "Page 1" }] });
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderApp(`/reports/${REPORT}/edit`);
    await screen.findByRole("group", { name: /Years/ });
    await user.selectOptions(screen.getByLabelText("Section by"), "d:cat");
    const home = within(await screen.findByRole("region", { name: "Category: Home" }));
    expect(home.getByRole("group", { name: /Years/ })).toBeTruthy();
    const toys = within(screen.getByRole("region", { name: "Category: Toys" }));
    expect(toys.queryByRole("group", { name: /Years/ })).toBeNull();
    expect(toys.queryByRole("group", { name: "Columns" })).toBeNull();
    // Changing what the tab shows reloads it without replacing the canvas.
    const frame = home.getByRole("group", { name: /Years/ });
    await user.click(screen.getByRole("button", { name: "Sort sections descending" }));
    await screen.findByRole("region", { name: "Category: Toys" });
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Category: Toys" }).contains(frame)).toBe(true),
    );
    expect((await draft()).tabs[0]?.section).toEqual({ field: "d:cat", dir: "desc" });
    await user.selectOptions(screen.getByLabelText("Section by"), "");
    expect((await draft()).tabs[0]?.section).toBeUndefined();
  });

  test("commands read one section and refuse a drill on the section field", async () => {
    api(viewer, sectioned);
    renderApp(`/reports/${REPORT}`);
    await screen.findByRole("region", { name: "Category: Home" });
    const all = (await run("reports.results", { blockId: "a" })) as unknown as {
      value: { sections: { values: string[] } };
    };
    expect(all.value.sections.values).toEqual(["Home", "Toys"]);
    const one = (await run("reports.results", { blockId: "a", section: "Home" })) as unknown as {
      value: { results: { main: { rows: unknown[] } } };
    };
    expect(one.value.results.main.rows).toEqual([[2024, 10]]);
    expect(
      await run("reports.drill", { blockId: "a", fieldId: "d:cat", value: "Home" }),
    ).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  });
});

test("a block that can't be sectioned says why once; the others go on", async () => {
  api(
    viewer,
    {
      ...sectioned,
      blocks: [
        ...(sectioned.blocks ?? []),
        table("bad", "tab1", "Prices", { columns: ["d:quarter", "m:price"] }),
      ],
    },
    {
      [previewRoute]: ({ body }: { body: unknown }) => {
        const { spec } = body as { spec: QuerySpec };
        return spec.measures.includes("m:price")
          ? { status: 400, body: invalidOutcome }
          : { body: fakeQuery(spec) };
      },
    },
  );
  renderApp(`/reports/${REPORT}`);
  await screen.findByRole("region", { name: "Category: Toys" });
  await waitFor(() =>
    expect(screen.getAllByText(/can't be combined|Incompatible/)).toHaveLength(1),
  );
  expect(screen.getAllByRole("heading", { name: "Years" })).toHaveLength(2);
});

test("a Max rows cut is noted in its section, a server cut in all with a tab warning", async () => {
  const cut = (extra: object) => ({
    [previewRoute]: ({ body }: { body: unknown }) => ({
      body: { ...fakeQuery((body as { spec: QuerySpec }).spec), ...extra },
    }),
  });
  const limited = {
    ...sectioned,
    blocks: sectioned.blocks?.map((b) => ({ ...b, limit: 2 })),
  } as ReportDefinitionInput;
  const sections = async () => ({
    home: await screen.findByRole("region", { name: "Category: Home" }),
    toys: await screen.findByRole("region", { name: "Category: Toys" }),
  });
  api(viewer, limited, cut({ limitedPartitions: ["Toys"] }));
  renderApp(`/reports/${REPORT}`);
  let s = await sections();
  expect(s.toys.textContent).not.toBe(s.home.textContent);
  expect(screen.queryByText(/Some sections may be missing/)).toBeNull();
  cleanup();

  api(viewer, sectioned, cut({ truncated: true, limitedPartitions: [] }));
  renderApp(`/reports/${REPORT}`);
  s = await sections();
  expect(screen.getByText(/Some sections may be missing/)).toBeTruthy();
});

test("at most 100 sections show, and the tab says so", async () => {
  api(viewer, sectioned, {
    [previewRoute]: ({ body }: { body: unknown }) => {
      const r = fakeQuery((body as { spec: QuerySpec }).spec);
      return {
        body: {
          ...r,
          rows: Array.from({ length: 130 }, (_, i) => [`S${String(i).padStart(3, "0")}`, 2024, i]),
          rowCount: 130,
        },
      };
    },
  });
  renderApp(`/reports/${REPORT}`);
  expect(await screen.findByText("Showing the first 100 of 130 sections.")).toBeTruthy();
  expect(screen.getAllByRole("region", { name: /^Category: / })).toHaveLength(100);
});

describe("text and images", () => {
  const content: ReportDefinitionInput = {
    blocks: [
      {
        id: "t",
        tabId: "tab1",
        type: "text",
        markdown:
          "# Hello **you**\n\n<img src=x onerror=alert(1)>\n\n[ok](https://example.com) [bad](javascript:alert(1))",
      },
      { id: "i", tabId: "tab1", type: "image", imageId: IMAGE, alt: "Logo" },
    ],
  };

  test("Reading draws Markdown, keeps HTML literal and drops unsafe links", async () => {
    const calls = api(viewer, content);
    renderApp(`/reports/${REPORT}`);
    expect(
      (await screen.findByRole("heading", { name: "Hello you" })).querySelector("strong"),
    ).toBeTruthy();
    expect(screen.getByText(/<img src=x onerror=alert\(1\)>/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "ok" }).getAttribute("rel")).toContain("noopener");
    expect(screen.queryByRole("link", { name: "bad" })).toBeNull();
    const img = screen.getByRole("img", { name: "Logo" });
    expect(img.getAttribute("src")).toBe(`/api/reports/${REPORT}/images/${IMAGE}`);
    fireEvent.error(img);
    expect(screen.getByText("Logo")).toBeTruthy();
    expect(queries(calls)).toHaveLength(0);
  });

  test("inserting text and editing it; fields and Turn into are refused", async () => {
    api(editor, { blocks: [] });
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderApp(`/reports/${REPORT}/edit`);
    await screen.findByLabelText("Report name");
    await user.click(screen.getByRole("tab", { name: "Insert" }));
    await user.click(screen.getByRole("button", { name: "Text" }));
    const area = await screen.findByLabelText("Markdown");
    await user.type(area, "A **note**");
    fireEvent.blur(area);
    expect((await draft()).blocks).toMatchObject([{ type: "text", markdown: "A **note**" }]);
    const frame = screen.getByRole("group", { name: /\(text\)/ });
    fireEvent.contextMenu(frame);
    const menu = within(await screen.findByRole("menu"));
    expect(menu.queryByText("Turn into")).toBeNull();
    expect(menu.getByRole("menuitem", { name: "Duplicate" })).toBeTruthy();
    const id = (await draft()).blocks[0]?.id;
    for (const [command, input] of [
      ["blocks.convert", { target: { type: "table" } }],
      ["blocks.setSort", { sort: [] }],
      ["formatting.clear", { fieldId: "m:qty" }],
    ] as const)
      expect(await run(command, { blockId: id, ...input })).toMatchObject({ ok: false });
    expect((await draft()).blocks[0]).toMatchObject({ type: "text", markdown: "A **note**" });
  });

  test("an image uploads, then takes alternative text and fit", async () => {
    const uploads: FormData[] = [];
    api(
      editor,
      { blocks: [] },
      {
        [`POST /api/reports/${REPORT}/images`]: ({ body }: { body: FormData }) => {
          uploads.push(body);
          return {
            status: 201,
            body: {
              image: { id: IMAGE, mime: "image/png", width: 10, height: 10, size: 4 },
            },
          };
        },
      },
    );
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderApp(`/reports/${REPORT}/edit`);
    await screen.findByLabelText("Report name");
    await user.click(screen.getByRole("tab", { name: "Insert" }));
    await user.click(screen.getByRole("button", { name: "Image" }));
    await user.click(await screen.findByRole("button", { name: /Upload image/ }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText(/EXIF/)).toBeTruthy();
    await user.upload(
      dialog.getByLabelText("Image file"),
      new File(["abcd"], "logo.png", { type: "image/png" }),
    );
    await user.click(dialog.getByRole("button", { name: "Upload" }));
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(((uploads[0] as FormData).get("file") as File).name).toBe("logo.png");
    const alt = await screen.findByLabelText("Alternative text");
    await user.type(alt, "Our logo");
    fireEvent.blur(alt);
    await user.selectOptions(screen.getByLabelText("Fit"), "cover");
    expect((await draft()).blocks).toMatchObject([
      { type: "image", imageId: IMAGE, alt: "Our logo", fit: "cover", decorative: false },
    ]);
  });
});

describe("browser commands", () => {
  test("tabs, sections and content blocks", async () => {
    api(editor, twoTabs);
    renderApp(`/reports/${REPORT}/edit`);
    await screen.findByRole("group", { name: /Sales/ });
    expect(await run("tabs.add", { name: "details" })).toMatchObject({
      ok: false,
      error: { code: "invalid_tab" },
    });
    expect(await run("tabs.add", { name: "Notes" })).toMatchObject({
      ok: true,
      value: { tabId: "tab3" },
    });
    expect(selectedTab()).toBe("Notes");
    expect(await run("texts.add", { markdown: "Hi" })).toMatchObject({ ok: true });
    expect(await run("images.add", { tabId: "tab1", imageId: IMAGE, alt: "Logo" })).toMatchObject({
      ok: true,
    });
    expect(await run("tables.add", { tabId: "nope" })).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    expect(
      await run("tabs.setSection", { tabId: "tab1", section: { field: "m:qty", dir: "asc" } }),
    ).toMatchObject({ ok: false });
    expect(
      await run("tabs.setSection", { tabId: "tab1", section: { field: "d:cat", dir: "asc" } }),
    ).toMatchObject({ ok: true });
    expect(await run("blocks.moveToTab", { blockId: "a", tabId: "tab2" })).toMatchObject({
      ok: true,
    });
    const def = await draft();
    expect(def.blocks.map((b) => [b.type, b.tabId])).toEqual([
      ["table", "tab2"],
      ["text", "tab3"],
      ["image", "tab1"],
      ["table", "tab2"],
    ]);
    expect(await run("tabs.move", { tabId: "tab3", index: 0 })).toMatchObject({ ok: true });
    expect(await run("tabs.rename", { tabId: "tab3", name: "Intro" })).toMatchObject({ ok: true });
    expect(await run("tabs.duplicate", { tabId: "tab3" })).toMatchObject({ ok: true });
    expect(await run("tabs.select", { tabId: "tab2" })).toMatchObject({ ok: true });
    expect(selectedTab()).toBe("Details");
    const asked = await run("tabs.remove", { tabId: "tab2" });
    expect(asked).toMatchObject({ ok: true, value: { state: "pending" } });
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });
});
