import { afterEach, describe, expect, test } from "bun:test";
import type {
  ModelDefinition,
  QueryBatchRequest,
  QuerySpec,
  ReportDefinitionInput,
  User,
} from "@quackui/shared";
import { DEFAULT_TABLE_LIMIT, MAX_TAB_BLOCKS, ReportDefinitionSchema } from "@quackui/shared";
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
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
function fakeQuery(spec: QuerySpec) {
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
  if (spec.limit) out = out.slice(0, spec.limit);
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

const tableDef: ReportDefinitionInput = {
  blocks: [
    {
      id: "t",
      type: "table",
      columns: ["d:year", "m:qty"],
      sort: [{ field: "d:year", dir: "asc" }],
    },
  ],
};

const refreshDef: ReportDefinitionInput = {
  blocks: [
    ...(tableDef.blocks ?? []),
    {
      id: "x",
      title: "Breakdown",
      type: "crosstab",
      rows: ["d:cat"],
      columns: ["d:year"],
      measures: ["m:qty"],
      totals: { rows: true, columns: true, grand: true },
    },
  ],
};

const refreshButton = () => screen.getByRole("button", { name: /^Refresh Data$/ });
const invalidOutcome = {
  error: {
    code: "invalid_query",
    message: "Incompatible fields",
    details: {
      problems: [{ code: "incompatible", itemId: "d:cat", message: "d:cat can't be combined" }],
    },
  },
};

describe("Reports list", () => {
  test("viewers see reports but can't create them", async () => {
    api(viewer, tableDef);
    renderApp("/reports");
    const row = await screen.findByRole("row", { name: /^Sales overview/ });
    expect(within(row).getByText("Ed")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /New report/ })).toBeNull();
    // The preview offers Open, not Edit, to viewers.
    const preview = screen.getByRole("complementary", { name: "Preview" });
    expect(within(preview).getByRole("button", { name: "Open" })).toBeTruthy();
    expect(within(preview).queryByRole("button", { name: "Edit" })).toBeNull();
  });

  test("an editor creates a report and lands in the builder", async () => {
    const calls = api(
      editor,
      { blocks: [] },
      {
        "POST /api/reports": {
          status: 201,
          body: reportBody({ blocks: [] }),
        },
      },
    );
    const user = userEvent.setup();
    renderApp("/reports");
    await user.click(await screen.findByRole("button", { name: /New report/ }));
    await user.type(screen.getByLabelText("Name"), "Sales overview");
    await waitFor(() =>
      expect((screen.getByLabelText("Model") as HTMLSelectElement).value).toBe(MODEL),
    );
    await user.click(screen.getByRole("button", { name: "Create report" }));
    expect(await screen.findByLabelText("Report name")).toBeTruthy();
    expect(calls.find((c) => c.method === "POST" && c.path === "/api/reports")?.body).toEqual({
      name: "Sales overview",
      modelId: MODEL,
      chartWriteVersion: 1,
      writeFeatures: [
        "relativeDates",
        "calculations",
        "conditionalFormatting",
        "reportContent",
        "caseInsensitiveFilters",
        "valueFormats",
        "kpiTiles",
        "crossFilters",
        "drillThrough",
      ],
      definition: {
        filters: [],
        layout: { mode: "free", snap: true },
        tabs: [{ id: "tab1", name: "Page 1" }],
        blocks: [],
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
    });
    expect(
      within(await screen.findByTestId("report-page")).getByText(/Drag a field from the left/),
    ).toBeTruthy();
  });
});

describe("Report builder", () => {
  const empty = { blocks: [] } as ReportDefinitionInput;
  const oneTable = {
    blocks: [{ id: "b1", type: "table", layout: { x: 40, y: 40, w: 480, h: 240 } }],
  } as ReportDefinitionInput;
  const MIME = "application/x-quackui-field";
  const drag = (kind: string, id: string) => ({
    types: [MIME],
    getData: (t: string) => (t === MIME ? JSON.stringify({ kind, id }) : ""),
    dropEffect: "none",
  });
  const block = (name: RegExp | string) => screen.getByRole("group", { name });
  /** Fires a drag event at a screen point (happy-dom leaves clientX off drag events). */
  const at = (
    make: (el: Element, init: object) => Event,
    el: Element,
    dataTransfer: object,
    x: number,
    y: number,
  ) => {
    const ev = make(el, { dataTransfer });
    Object.defineProperties(ev, { clientX: { value: x }, clientY: { value: y } });
    fireEvent(el, ev);
  };

  const panel = () => screen.getByRole("region", { name: "Properties" });
  /** Selects a block (the first, unless given) so Properties shows its own settings. */
  async function selectBlock(user: ReturnType<typeof userEvent.setup>, scope?: HTMLElement) {
    const target =
      scope ??
      (screen.getAllByRole("group", { name: /\((table|chart|crosstab)\)$/ })[0] as HTMLElement);
    act(() => target.focus());
    const crumbs = within(
      await screen.findByRole("navigation", { name: "Selection" }),
    ).getAllByRole("listitem");
    if (crumbs.length === 3) await user.click(within(crumbs[1] as HTMLElement).getByRole("button"));
    await waitFor(() =>
      expect(
        within(panel()).getAllByRole("button", { name: /^Add a field to/ }).length,
      ).toBeGreaterThan(0),
    );
  }
  /** Adds a field to one of a block's roles from Properties: the keyboard path. */
  async function addField(
    user: ReturnType<typeof userEvent.setup>,
    zone: string,
    field: string,
    scope?: HTMLElement,
  ) {
    await selectBlock(user, scope);
    await user.click(
      within(panel()).getAllByRole("button", { name: `Add a field to ${zone}` })[0] as HTMLElement,
    );
    const list = await screen.findByRole("list", { name: "Fields to add" });
    await user.click(within(list).getByRole("button", { name: new RegExp(`^${field}`) }));
  }
  /** Lays a table's headers out side by side, 100px each (happy-dom has no layout). */
  function layOut(table: HTMLElement) {
    const ths = within(table).getAllByRole("columnheader");
    ths.forEach((th, i) => {
      th.getBoundingClientRect = () =>
        ({
          left: i * 100,
          right: i * 100 + 100,
          width: 100,
          top: 0,
          bottom: 20,
          height: 20,
          x: i * 100,
          y: 0,
        }) as DOMRect;
    });
  }
  const headerText = (table: HTMLElement) =>
    within(table)
      .getAllByRole("columnheader")
      .map((h) => h.textContent)
      .join("|");
  /** Save in quick access: there whichever ribbon tab shows (a selected block opens its tools). */
  const saveButton = () =>
    within(screen.getByRole("toolbar", { name: "Quick access" })).getByRole("button", {
      name: "Save",
    }) as HTMLButtonElement;
  const savedPut = (calls: Call[]) =>
    calls.filter((c) => c.method === "PUT").at(-1)?.body as {
      definition: { layout: unknown; blocks: Record<string, unknown>[] };
      revision: number;
      name: string;
    };

  test("each block is its own layer, with the drag message above them all", async () => {
    api(editor, {
      blocks: [
        {
          id: "n",
          type: "text",
          markdown: "A note",
          layout: { x: 80, y: 160, w: 320, h: 160 },
        },
        {
          id: "t",
          type: "table",
          title: "Cats",
          columns: ["d:cat"],
          layout: { x: 120, y: 184, w: 320, h: 200 },
        },
      ],
    } as ReportDefinitionInput);
    renderApp(`/reports/${REPORT}/edit`);
    const page = await screen.findByTestId("report-page");
    const note = await screen.findByRole("group", { name: /\(text\)$/ });
    for (const b of [note, block("Cats (table)")])
      expect(b.classList.contains("isolate")).toBe(true);

    at(createEvent.dragOver, note, drag("dimension", "d:cat"), 60, 70);
    const message = within(page).getByText(/don’t take fields/);
    expect(message.getAttribute("role")).toBe("status");
    expect(message.closest("[data-block-id]")).toBeNull();
    expect(message.classList.contains("pointer-events-none")).toBe(true);
    // The pointer's place in the block, on the page.
    expect([message.style.left, message.style.top]).toEqual(["140px", "222px"]);
    fireEvent.dragLeave(note);
    expect(within(page).queryByText(/don’t take fields/)).toBeNull();
  });

  test("dropping a field on empty page space makes a table there; drops on it add columns", async () => {
    const calls = api(editor, empty, {
      [`PUT /api/reports/${REPORT}`]: ({ body }: { body: unknown }) => ({
        body: reportBody((body as { definition: ReportDefinitionInput }).definition, 2),
      }),
    });
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}/edit`);
    const page = await screen.findByTestId("report-page");
    expect(within(page).getByText(/Drag a field from the left onto the page/)).toBeTruthy();
    at(createEvent.dragOver, page, drag("dimension", "d:cat"), 203, 101);
    at(createEvent.drop, page, drag("dimension", "d:cat"), 203, 101);
    const table = await screen.findByRole("group", { name: "Category (table)" });
    // Snapped to the 8px grid at the drop point.
    expect(table.style.left).toBe("200px");
    expect(table.style.top).toBe("104px");
    expect(await within(table).findByRole("cell", { name: "Toys" })).toBeTruthy();

    // No field strip: the block is its title row and its data.
    expect(within(table).queryByRole("list")).toBeNull();
    // Dropped on a cell's right third: the measure goes after that column.
    layOut(table);
    const toys = within(table).getByRole("cell", { name: "Toys" });
    at(createEvent.dragOver, toys, drag("measure", "m:qty"), 90, 40);
    expect(within(table).getByTestId("insertion-bar")).toBeTruthy();
    at(createEvent.drop, toys, drag("measure", "m:qty"), 90, 40);
    expect(await within(table).findByRole("cell", { name: "15" })).toBeTruthy();
    // Dropped on the left third of the Quantity header: inserted before it.
    const header = await within(table).findByRole("columnheader", { name: "Quantity" });
    layOut(table);
    at(createEvent.drop, header, drag("dimension", "d:year"), 110, 10);
    await waitFor(() => expect(headerText(block(/table\)$/))).toBe("Category|Year|Quantity"));
    await user.click(saveButton());
    await screen.findByText(/^Saved · revision 2/);
    expect(savedPut(calls)).toMatchObject({
      revision: 1,
      definition: {
        layout: { mode: "free", snap: true },
        blocks: [
          {
            id: "b1",
            type: "table",
            columns: [{ field: "d:cat" }, { field: "d:year" }, { field: "m:qty" }],
            limit: DEFAULT_TABLE_LIMIT,
            layout: { x: 200, y: 104, w: 480, h: 240 },
          },
        ],
      },
    });
  });

  test("new tables default to 250 max rows and the limit can be changed or removed", async () => {
    const calls = api(editor, empty);
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}/edit`);
    const page = await screen.findByTestId("report-page");
    at(createEvent.drop, page, drag("dimension", "d:cat"), 40, 40);
    await screen.findByRole("group", { name: "Category (table)" });

    const limitInput = (await screen.findByLabelText("Max rows (Top N)")) as HTMLInputElement;
    expect(limitInput.value).toBe(String(DEFAULT_TABLE_LIMIT));
    await waitFor(() => expect(queries(calls).at(-1)?.spec.limit).toBe(DEFAULT_TABLE_LIMIT));

    await user.clear(limitInput);
    await user.type(limitInput, "500{Enter}");
    expect(limitInput.value).toBe("500");
    await waitFor(() => expect(queries(calls).at(-1)?.spec.limit).toBe(500));

    // Clicking All removes the limit completely.
    const panel = screen.getByRole("region", { name: "Properties" });
    await user.click(within(panel).getByRole("button", { name: "All" }));
    expect(limitInput.value).toBe("");
    await waitFor(() => expect(queries(calls).at(-1)?.spec.limit).toBeUndefined());

    // Rows per page: 250 unless chosen; Off is a choice; one undo step per change.
    const pageSize = () => within(panel).getByLabelText("Rows per page") as HTMLSelectElement;
    expect(pageSize().value).toBe("250");
    await user.selectOptions(pageSize(), "50");
    expect(pageSize().value).toBe("50");
    await user.selectOptions(pageSize(), "Off");
    expect(pageSize().value).toBe("all");
    await user.click(
      within(screen.getByRole("toolbar", { name: "Quick access" })).getByRole("button", {
        name: /^Undo/,
      }),
    );
    await waitFor(() => expect(pageSize().value).toBe("50"));
  });

  test("drops that don't fit are refused and say why", async () => {
    api(editor, {
      blocks: [
        { id: "x", type: "crosstab", layout: { x: 0, y: 0, w: 560, h: 280 } },
        {
          id: "c",
          type: "chart",
          chart: "pie",
          category: "d:cat",
          measures: ["m:qty"],
          layout: { x: 0, y: 300, w: 520, h: 320 },
        },
      ],
    });
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}/edit`);
    const x = await screen.findByRole("group", { name: "New crosstab (crosstab)" });
    // An empty crosstab offers pads for its empty roles.
    const rows = within(x).getByText("Drop rows here");
    fireEvent.dragOver(rows, { dataTransfer: drag("measure", "m:qty") });
    expect(screen.getByText("Rows take dimensions; Quantity is a measure")).toBeTruthy();
    fireEvent.drop(rows, { dataTransfer: drag("measure", "m:qty") });
    expect(await screen.findByText("Rows take dimensions; Quantity is a measure")).toBeTruthy();
    // A hierarchy adds its top level.
    fireEvent.drop(within(x).getByText("Drop rows here"), {
      dataTransfer: drag("hierarchy", "h:cal"),
    });
    expect(await screen.findByRole("group", { name: "Year (crosstab)" })).toBeTruthy();

    const pie = block(/pie chart\)$|\(chart\)$/);
    await addField(user, "Values", "Avg price", pie);
    expect(await screen.findByText("A pie shows one measure")).toBeTruthy();
  });

  test("turn a table into a column chart from its context menu, then undo", async () => {
    api(editor, {
      blocks: [
        {
          id: "t",
          type: "table",
          columns: ["d:cat", "d:year", "m:qty"],
          layout: { x: 0, y: 0, w: 480, h: 240 },
        },
      ],
    });
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}/edit`);
    const t = await screen.findByRole("group", { name: /\(table\)$/ });
    fireEvent.contextMenu(t, { clientX: 50, clientY: 50 });
    const menu = await screen.findByRole("menu");
    await user.click(within(menu).getByRole("menuitem", { name: "Column chart" }));
    await screen.findByRole("group", { name: /\(chart\)$/ });
    const roles = (name: string) =>
      within(panel()).getByRole("list", { name: `${name} fields` }).textContent;
    expect(roles("Axis")).toBe("Category");
    expect(roles("Legend")).toBe("Year");
    // Values list their aggregation choices beside the name.
    expect(roles("Values")).toMatch(/^Quantity/);
    expect(await screen.findByText("Turned into a column chart")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByRole("group", { name: /\(table\)$/ })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Redo" }));
    expect(await screen.findByRole("group", { name: /\(chart\)$/ })).toBeTruthy();
  });

  test("keys move and remove the selected block; Ctrl+Z brings it back", async () => {
    api(editor, oneTable);
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}/edit`);
    const t = await screen.findByRole("group", { name: "New table (table)" });
    t.focus();
    expect(await screen.findByLabelText("Left")).toBeTruthy();
    await user.keyboard("{ArrowRight}");
    expect(block("New table (table)").style.left).toBe("48px");
    await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
    expect(block("New table (table)").style.top).toBe("120px");
    await user.keyboard("{Delete}");
    expect(screen.queryByRole("group", { name: "New table (table)" })).toBeNull();
    await user.keyboard("{Control>}z{/Control}");
    expect(block("New table (table)").style.top).toBe("120px");
    // Keys typed into a field don't reach the canvas.
    await user.type(screen.getByLabelText("Report name"), "!");
    await user.keyboard("{Control>}z{/Control}");
    expect((screen.getByLabelText("Report name") as HTMLInputElement).value).toBe(
      "Sales overview!",
    );
  });

  test("with snapping off, arrows move by 1px; old width-based reports open laid out", async () => {
    api(editor, {
      blocks: [
        { id: "a", type: "table", width: "half" },
        { id: "b", type: "table", width: "half" },
      ],
    } as unknown as ReportDefinitionInput);
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}/edit`);
    await screen.findByTestId("report-page");
    const [a, b] = screen.getAllByRole("group", { name: "New table (table)" }) as HTMLElement[];
    expect([a?.style.left, b?.style.left, b?.style.width]).toEqual(["0px", "568px", "552px"]);
    await user.click(screen.getByRole("checkbox", { name: "Snap to grid and guides" }));
    b?.focus();
    await user.keyboard("{ArrowLeft}");
    expect(screen.getAllByRole("group", { name: "New table (table)" })[1]?.style.left).toBe(
      "567px",
    );
  });

  test("fields reorder and are added from the properties panel by keyboard", async () => {
    api(editor, {
      blocks: [
        {
          id: "x",
          type: "crosstab",
          rows: ["d:cat", "d:year"],
          measures: ["m:qty"],
          layout: { x: 0, y: 0, w: 560, h: 280 },
        },
      ],
    });
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}/edit`);
    (await screen.findByRole("group", { name: /\(crosstab\)$/ })).focus();
    const panel = await screen.findByRole("region", { name: "Properties" });
    await user.click(within(panel).getByRole("button", { name: "Move Year up" }));
    expect(within(panel).getByRole("list", { name: "Rows fields" }).textContent).toBe(
      "YearCategory",
    );
    await user.click(within(panel).getByRole("button", { name: "Add a field to Values" }));
    const list = await screen.findByRole("list", { name: "Fields to add" });
    await user.click(within(list).getByRole("button", { name: /^Avg price/ }));
    expect(within(panel).getByRole("list", { name: "Values fields" }).textContent).toContain(
      "Avg price",
    );
    await user.click(within(panel).getByRole("button", { name: "Remove Avg price" }));
    expect(within(panel).getByRole("list", { name: "Values fields" }).textContent).not.toContain(
      "Avg price",
    );
  });

  test("a measure's aggregation changes from its column in Properties; sort follows; back to the default; undo", async () => {
    const calls = api(editor, {
      blocks: [
        {
          id: "t",
          type: "table",
          columns: ["d:cat", "m:qty"],
          sort: [{ field: "m:qty", dir: "desc" }],
          layout: { x: 0, y: 0, w: 480, h: 240 },
        },
      ],
    });
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}/edit`);
    const t = await screen.findByRole("group", { name: /\(table\)$/ });
    const header = await within(t).findByRole("columnheader", { name: "Quantity" });
    // The first click selects the table, the second the column.
    await user.click(header);
    expect(within(panel()).queryByLabelText("Header text")).toBeNull();
    await user.click(header);
    const crumbs = () => within(panel()).getByRole("navigation", { name: "Selection" }).textContent;
    expect(crumbs()).toBe("Report›Category, Quantity›Quantity".replaceAll("›", ""));
    await user.selectOptions(
      within(panel()).getByRole("combobox", { name: "Aggregation of Quantity" }),
      "avg",
    );
    // The column stays selected under its new ref.
    await waitFor(() => expect(crumbs()).toContain("Quantity (Avg)"));
    await waitFor(() => {
      const last = queries(calls).at(-1)?.spec;
      expect(last?.measures).toEqual(["m:qty~avg"]);
      expect(last?.sort).toEqual([{ field: "m:qty~avg", dir: "desc" }]);
    });
    const agg = within(panel()).getByRole("combobox", {
      name: "Aggregation of Quantity (Avg)",
    }) as HTMLSelectElement;
    expect(agg.value).toBe("avg");
    await user.selectOptions(agg, "sum");
    await waitFor(() => expect(crumbs()).not.toContain("(Avg)"));
    // Undo brings the Average back; the column it selected is gone, so the table is selected.
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(within(panel()).getByRole("list", { name: "Columns fields" }).textContent).toContain(
        "Quantity (Avg)",
      ),
    );
  });

  test("an aggregation already in the block can't be chosen; the panel and filters see refs", async () => {
    const calls = api(editor, {
      blocks: [
        {
          id: "t",
          type: "table",
          columns: ["m:qty", "m:qty~max"],
          layout: { x: 0, y: 0, w: 480, h: 240 },
        },
      ],
    });
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}/edit`);
    const t = await screen.findByRole("group", { name: /\(table\)$/ });
    await selectBlock(user, t);
    const agg = within(panel()).getByRole("combobox", { name: "Aggregation of Quantity (Max)" });
    const sum = within(agg).getByRole("option", { name: /^Sum/ }) as HTMLOptionElement;
    expect(sum.disabled).toBe(true);
    await user.selectOptions(agg, "min");
    await waitFor(() =>
      expect(queries(calls).at(-1)?.spec.measures).toEqual(["m:qty", "m:qty~min"]),
    );
    await user.click(
      within(panel()).getAllByRole("button", { name: /^Add filter to/ })[0] as HTMLElement,
    );
    const list = await screen.findByRole("list", { name: "Fields to add" });
    expect(within(list).getByRole("button", { name: /^Quantity \(Min\)/ })).toBeTruthy();
  });

  const threeCols = {
    blocks: [
      {
        id: "t",
        type: "table",
        columns: ["d:cat", "d:year", "m:qty"],
        layout: { x: 0, y: 0, w: 560, h: 280 },
      },
    ],
  } as ReportDefinitionInput;
  const crumbs = () =>
    within(screen.getByRole("navigation", { name: "Selection" }))
      .getAllByRole("listitem")
      .map((li) => li.textContent);

  test("two clicks select a column; Properties edits it; keys reorder, climb and remove", async () => {
    api(editor, threeCols);
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}/edit`);
    const t = await screen.findByRole("group", { name: /\(table\)$/ });
    const year = await within(t).findByRole("columnheader", { name: "Year" });
    await user.click(year);
    expect(crumbs()).toEqual(["Report", "Category, Year, Quantity"]);
    await user.click(year);
    expect(crumbs()).toEqual(["Report", "Category, Year, Quantity", "Year"]);
    // The whole column is highlighted.
    expect(t.querySelector("style")?.textContent).toContain('[data-field="d:year"]');
    // The Outline follows the canvas.
    await user.click(screen.getByRole("tab", { name: /^Outline/ }));
    expect(
      within(screen.getByRole("tree", { name: "Blocks on the page" }))
        .getByRole("treeitem", { name: "Year" })
        .getAttribute("aria-selected"),
    ).toBe("true");

    await user.type(within(panel()).getByLabelText("Header text"), "Yr{Enter}");
    await user.type(within(panel()).getByLabelText("Width (px)"), "140{Enter}");
    await waitFor(() => expect(headerText(t)).toBe("Category|Yr|Quantity"));
    expect(within(t).getByRole("columnheader", { name: "Yr" }).style.width).toBe("140px");
    await user.click(within(panel()).getByRole("button", { name: "Right" }));
    expect(within(t).getByRole("columnheader", { name: "Yr" }).className).toContain("text-right");
    // Clearing the header text shows the field's label again.
    await user.clear(within(panel()).getByLabelText("Header text"));
    await user.keyboard("{Enter}");
    await waitFor(() => expect(headerText(t)).toBe("Category|Year|Quantity"));

    // Alt+Arrow moves the column; Escape climbs to the table, then to nothing.
    act(() => t.focus());
    await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");
    await waitFor(() => expect(headerText(t)).toBe("Year|Category|Quantity"));
    await user.keyboard("{ArrowRight}");
    expect(crumbs().at(-1)).toBe("Category");
    await user.keyboard("{Escape}");
    expect(crumbs()).toEqual(["Report", "Year, Category, Quantity"]);
    await user.keyboard("{Escape}");
    expect(crumbs()).toEqual(["Report"]);

    // Delete removes the selected column; the table stays selected; Undo restores its settings.
    await user.click(within(t).getByRole("columnheader", { name: "Year" }));
    await user.click(within(t).getByRole("columnheader", { name: "Year" }));
    await user.keyboard("{Delete}");
    await waitFor(() => expect(headerText(t)).toBe("Category|Quantity"));
    expect(crumbs()).toEqual(["Report", "Category, Quantity"]);
    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(headerText(t)).toBe("Year|Category|Quantity"));
    expect(within(t).getByRole("columnheader", { name: "Year" }).style.width).toBe("140px");
  });

  test("a column's format shows in the table; the breadcrumb climbs to the block", async () => {
    api(editor, threeCols);
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}/edit`);
    const t = await screen.findByRole("group", { name: /\(table\)$/ });
    const qty = await within(t).findByRole("columnheader", { name: "Quantity" });
    await user.click(qty);
    await user.click(qty);
    await user.selectOptions(within(panel()).getByLabelText("Format"), "number");
    await user.clear(within(panel()).getByLabelText("Decimals"));
    await user.type(within(panel()).getByLabelText("Decimals"), "2{Enter}");
    await waitFor(() =>
      expect(
        within(t)
          .getAllByRole("cell")
          .map((c) => c.textContent),
      ).toContain("10.00"),
    );
    // Dates aren't offered for a number.
    expect(
      within(within(panel()).getByLabelText("Format")).queryByRole("option", { name: "Date" }),
    ).toBeNull();
    await user.click(
      within(screen.getByRole("navigation", { name: "Selection" })).getByRole("button", {
        name: "Category, Year, Quantity",
      }),
    );
    expect(crumbs()).toEqual(["Report", "Category, Year, Quantity"]);
    expect(within(panel()).getByRole("list", { name: "Columns fields" })).toBeTruthy();
  });

  test("a crosstab field's format overrides the model default in one undo step, without re-query", async () => {
    const gbp = { kind: "currency", currency: "GBP", decimals: 2 } as const;
    const withDefault = {
      ...modelDetail,
      version: {
        ...modelDetail.version,
        definition: {
          ...definition,
          measures: definition.measures.map((m) => (m.id === "m:qty" ? { ...m, format: gbp } : m)),
        },
      },
    };
    const withFormat = (r: ReturnType<typeof fakeQuery>) => ({
      ...r,
      columns: r.columns.map((c) => (c.id === "m:qty" ? { ...c, format: gbp } : c)),
    });
    const calls = api(
      editor,
      {
        blocks: [{ id: "x", type: "crosstab", rows: ["d:cat"], measures: ["m:qty"], title: "X" }],
      },
      {
        [`GET /api/models/${MODEL}`]: { body: withDefault },
        [previewRoute]: ({ body }: { body: unknown }) => ({
          body: withFormat(fakeQuery((body as { spec: QuerySpec }).spec)),
        }),
      },
    );
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}/edit`);
    const x = await screen.findByRole("group", { name: /\(crosstab\)$/ });
    const cellTexts = () => [...x.querySelectorAll("td")].map((td) => td.textContent);
    await waitFor(() => expect(cellTexts()).toContain("£15.00"));
    const value = x.querySelector('td[data-part="value"]') as HTMLElement;
    await user.click(value);
    await user.click(value);
    const format = await within(panel()).findByLabelText("Format");
    expect((format as HTMLSelectElement).selectedOptions[0]?.textContent).toBe(
      "Automatic (Currency, GBP)",
    );
    const before = queries(calls as Call[]).length;
    await user.selectOptions(format, "compact");
    await waitFor(() => expect(cellTexts()).toContain("15"));
    await user.click(
      within(screen.getByRole("toolbar", { name: "Quick access" })).getByRole("button", {
        name: "Undo",
      }),
    );
    await waitFor(() => expect(cellTexts()).toContain("£15.00"));
    await new Promise((r) => setTimeout(r, 500));
    expect(queries(calls as Call[]).length).toBe(before);
  });

  test("conditional formatting edits apply at once, undo in one step, and never re-query", async () => {
    const calls = api(editor, threeCols);
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}/edit`);
    const t = await screen.findByRole("group", { name: /\(table\)$/ });
    const qty = await within(t).findByRole("columnheader", { name: "Quantity" });
    await user.click(qty);
    await user.click(qty);
    const before = queries(calls as Call[]).length;
    await user.click(within(panel()).getByRole("button", { name: "Add rule" }));
    const value = within(panel()).getByLabelText("Rule 1 value");
    await user.clear(value);
    await user.type(value, "6{Enter}");
    await waitFor(() => expect(t.querySelectorAll("[data-rule=r1]")).toHaveLength(1));
    expect(t.querySelector("[data-rule=r1]")?.textContent).toBe("5 (Less than 6)");
    await user.selectOptions(within(panel()).getByLabelText("Colour scale"), "blue");
    await waitFor(() => expect(t.querySelectorAll("[data-scale=blue]").length).toBeGreaterThan(0));
    await user.click(
      within(screen.getByRole("toolbar", { name: "Quick access" })).getByRole("button", {
        name: "Undo",
      }),
    );
    await waitFor(() => expect(t.querySelector("[data-scale]")).toBeNull());
    expect(t.querySelectorAll("[data-rule=r1]")).toHaveLength(1);
    // Past the editor's preview debounce: nothing ran again.
    await new Promise((r) => setTimeout(r, 500));
    expect(queries(calls as Call[]).length).toBe(before);
  });

  test("an aggregation that changes the value type removes unsuited formatting and says so", async () => {
    api(editor, {
      blocks: [
        {
          id: "t",
          type: "table",
          columns: [
            {
              field: "d:cat",
              conditional: {
                rules: [{ id: "r1", op: "contains", values: ["T"], tone: "accent", bold: true }],
              },
            },
            "m:qty",
          ],
        },
      ],
    });
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}/edit`);
    const t = await screen.findByRole("group", { name: /\(table\)$/ });
    await within(t).findByRole("cell", { name: /Toys/ });
    expect(t.querySelectorAll("[data-rule=r1]").length).toBeGreaterThan(0);
    await selectBlock(user);
    await user.selectOptions(
      within(panel()).getByLabelText("Aggregation of Category"),
      "count_distinct",
    );
    await screen.findByText(/Removed formatting that doesn't suit the new values of/);
    await user.click(
      within(screen.getByRole("toolbar", { name: "Quick access" })).getByRole("button", {
        name: "Undo",
      }),
    );
    await waitFor(() => expect(t.querySelectorAll("[data-rule=r1]").length).toBeGreaterThan(0));
  });

  test("formatting a changed model can't take is removed with a notice, so the report still saves", async () => {
    const calls = api(editor, {
      blocks: [
        {
          id: "t",
          type: "table",
          columns: [
            {
              field: "d:cat",
              conditional: {
                rules: [{ id: "r1", op: "gt", values: [5], tone: "accent", bold: true }],
              },
            },
            "m:qty",
          ],
        },
      ],
    });
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}/edit`);
    await screen.findByText(/Removed formatting that doesn't suit the new values of Category/);
    const toolbar = within(screen.getByRole("toolbar", { name: "Quick access" }));
    await user.click(toolbar.getByRole("button", { name: "Save" }));
    await waitFor(() => expect((calls as Call[]).some((c) => c.method === "PUT")).toBe(true));
    const put = (calls as Call[]).find((c) => c.method === "PUT");
    expect(JSON.stringify(put?.body)).not.toContain('conditional"');
  });

  test("a threshold being typed applies when another column is selected, and before Ctrl+S", async () => {
    const calls = api(editor, threeCols);
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}/edit`);
    const t = await screen.findByRole("group", { name: /\(table\)$/ });
    const qty = await within(t).findByRole("columnheader", { name: "Quantity" });
    await user.click(qty);
    await user.click(qty);
    await user.click(within(panel()).getByRole("button", { name: "Add rule" }));
    let value = within(panel()).getByLabelText("Rule 1 value");
    await user.clear(value);
    await user.type(value, "6");
    await user.click(within(t).getByRole("columnheader", { name: "Category" }));
    await waitFor(() => expect(t.querySelectorAll("[data-rule=r1]")).toHaveLength(1));
    await user.click(within(t).getByRole("columnheader", { name: "Quantity" }));
    value = await within(panel()).findByLabelText("Rule 1 value");
    await user.clear(value);
    await user.type(value, "77");
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() =>
      expect(JSON.stringify((calls as Call[]).find((c) => c.method === "PUT")?.body)).toContain(
        '"values":[77]',
      ),
    );
  });

  test("the Outline is a tree: arrows move, Enter selects, Alt+Up reorders, Delete removes", async () => {
    api(editor, threeCols);
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}/edit`);
    const t = await screen.findByRole("group", { name: /\(table\)$/ });
    await user.click(screen.getByRole("tab", { name: /^Outline/ }));
    const tree = screen.getByRole("tree", { name: "Blocks on the page" });
    const item = (name: string | RegExp) => within(tree).getByRole("treeitem", { name });
    act(() => item(/Category, Year, Quantity/).focus());
    await user.keyboard("{ArrowRight}");
    expect(item(/Category, Year, Quantity/).getAttribute("aria-expanded")).toBe("true");
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    expect(crumbs().at(-1)).toBe("Year");
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}");
    await waitFor(() => expect(headerText(t)).toBe("Year|Category|Quantity"));
    expect(item("Year").getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{Delete}");
    await waitFor(() => expect(headerText(t)).toBe("Category|Quantity"));
    expect(within(tree).queryByRole("treeitem", { name: "Year" })).toBeNull();
  });

  test("dropping on a column's middle replaces it, keeping its width", async () => {
    api(editor, {
      blocks: [
        {
          id: "t",
          type: "table",
          columns: ["d:cat", { field: "d:year", width: 120, label: "Yr" }, "m:qty"],
          layout: { x: 0, y: 0, w: 560, h: 280 },
        },
      ],
    } as ReportDefinitionInput);
    renderApp(`/reports/${REPORT}/edit`);
    const t = await screen.findByRole("group", { name: /\(table\)$/ });
    const yr = await within(t).findByRole("columnheader", { name: "Yr" });
    layOut(t);
    at(createEvent.dragOver, yr, drag("dimension", "d:quarter"), 150, 10);
    expect(within(t).getByText("Replace Year")).toBeTruthy();
    at(createEvent.drop, yr, drag("dimension", "d:quarter"), 150, 10);
    await waitFor(() => expect(headerText(t)).toBe("Category|Quarter|Quantity"));
    expect(within(t).getByRole("columnheader", { name: "Quarter" }).style.width).toBe("120px");
    expect(await screen.findByText("Quarter replaced Year on the columns")).toBeTruthy();
  });

  test("charts take drops on named targets, including incomplete charts", async () => {
    api(editor, {
      blocks: [
        {
          id: "c",
          type: "chart",
          chart: "column",
          category: "d:year",
          measures: ["m:qty"],
          layout: { x: 0, y: 0, w: 560, h: 320 },
        },
        { id: "e", type: "chart", layout: { x: 0, y: 340, w: 560, h: 320 } },
      ],
    });
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}/edit`);
    const c = await screen.findByRole("group", { name: "Quantity, Year (chart)" });
    expect(within(c).queryByRole("button", { name: /^Category$/ })).toBeNull();
    await user.click(c);
    const axis = within(c).getByRole("button", { name: /^Category$/ });
    fireEvent.dragOver(axis, { dataTransfer: drag("dimension", "d:cat") });
    expect(within(c).getByText("Replace Year")).toBeTruthy();
    fireEvent.drop(axis, { dataTransfer: drag("dimension", "d:cat") });
    expect(await screen.findByRole("group", { name: "Quantity, Category (chart)" })).toBeTruthy();
    // Selecting the axis shows its settings.
    const chart = screen.getByRole("group", { name: "Quantity, Category (chart)" });
    await user.click(within(chart).getByRole("button", { name: /^Category$/ }));
    expect(crumbs().at(-1)).toBe("Axis: Category");

    const empty = screen.getByRole("group", { name: "New chart (chart)" });
    await user.click(empty);
    fireEvent.drop(within(empty).getByRole("button", { name: /^Legend$/ }), {
      dataTransfer: drag("dimension", "d:cat"),
    });
    fireEvent.drop(within(empty).getByRole("button", { name: /^Category$/ }), {
      dataTransfer: drag("dimension", "d:year"),
    });
    await user.click(chart);
    expect(within(empty).queryByRole("button", { name: /^Legend$/ })).toBeNull();
  });

  test("a chart's roles sit over its body, not in it, and only while it is selected", async () => {
    api(editor, {
      blocks: [
        {
          id: "c",
          type: "chart",
          chart: "column",
          category: "d:year",
          measures: ["m:qty"],
          layout: { x: 0, y: 0, w: 560, h: 320 },
        },
        {
          id: "d",
          type: "chart",
          chart: "stackedColumn",
          layout: { x: 0, y: 340, w: 560, h: 320 },
        },
      ],
    } as ReportDefinitionInput);
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}/edit`);
    const legacy = await screen.findByRole("group", { name: "Quantity, Year (chart)" });
    const template = block("New chart (chart)");
    for (const chart of [legacy, template]) {
      expect(within(chart).queryByRole("button", { name: /^Category$/ })).toBeNull();
      await user.click(chart);
      const category = within(chart).getByRole("button", { name: /^Category$/ });
      // Beside the scrolling body, in a layer that lets the pointer through to the chart.
      expect(chart.contains(category.closest(".overflow-auto"))).toBe(false);
      expect(category.closest(".absolute.pointer-events-none")).toBeTruthy();
      expect(category.classList.contains("pointer-events-auto")).toBe(true);
      // The drop's marker is on the frame, over the roles.
      fireEvent.dragOver(category, { dataTransfer: drag("dimension", "d:cat") });
      const marker = within(chart).getByTestId("role-marker");
      expect(marker.parentElement).toBe(chart);
      expect(marker.textContent).toBe(chart === legacy ? "Replace Year" : "Add field");
      fireEvent.dragLeave(chart);
      expect(within(chart).queryByTestId("role-marker")).toBeNull();
      // A field that doesn't fit is refused, with the reason and no marker.
      fireEvent.dragOver(category, { dataTransfer: drag("measure", "m:qty") });
      expect(within(chart).queryByTestId("role-marker")).toBeNull();
      expect(
        within(screen.getByTestId("report-page")).getByText(
          chart === legacy
            ? "Axis take dimensions; Quantity is a measure"
            : "Quantity cannot be used for Category",
        ),
      ).toBeTruthy();
      fireEvent.dragLeave(chart);
    }
    expect(within(legacy).queryByRole("button", { name: /^Category$/ })).toBeNull();

    // A field that fits several roles asks for one in the same layer.
    fireEvent.drop(template, { dataTransfer: drag("dimension", "d:cat") });
    const chooser = within(template).getByText("Choose a role for Category");
    expect(template.contains(chooser.closest(".overflow-auto"))).toBe(false);
    await user.click(within(template).getByRole("button", { name: /^Category$/ }));
    expect(within(template).queryByText("Choose a role for Category")).toBeNull();
    expect(crumbs().at(-1)).toContain("Category");
  });

  test("headers drag to reorder and off the table to remove; edges resize; double-click fits", async () => {
    api(editor, threeCols);
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}/edit`);
    const t = await screen.findByRole("group", { name: /\(table\)$/ });
    const qty = await within(t).findByRole("columnheader", { name: "Quantity" });
    await user.click(qty);
    layOut(t);
    t.getBoundingClientRect = () =>
      ({ left: 0, right: 560, top: 0, bottom: 280, width: 560, height: 280 }) as DOMRect;
    // Quantity to the left edge of Year.
    fireEvent.pointerDown(qty, { button: 0, clientX: 250, clientY: 10 });
    fireEvent.pointerMove(window, { clientX: 120, clientY: 10 });
    expect(within(t).getByTestId("insertion-bar")).toBeTruthy();
    fireEvent.pointerUp(window, { clientX: 120, clientY: 10 });
    await waitFor(() => expect(headerText(t)).toBe("Category|Quantity|Year"));

    // Resize Category from 100px to 160px, undo, redo, then fit again.
    layOut(t);
    const handle = t.querySelector('[data-resize="d:cat"]') as HTMLElement;
    fireEvent.pointerDown(handle, { button: 0, clientX: 100 });
    fireEvent.pointerMove(window, { clientX: 160 });
    fireEvent.pointerUp(window, { clientX: 160 });
    const cat = () => within(t).getByRole("columnheader", { name: "Category" });
    await waitFor(() => expect(cat().style.width).toBe("160px"));
    act(() => t.focus());
    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(cat().style.width).toBe(""));
    await user.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
    await waitFor(() => expect(cat().style.width).toBe("160px"));
    fireEvent.doubleClick(t.querySelector('[data-resize="d:cat"]') as HTMLElement);
    await waitFor(() => expect(cat().style.width).toBe(""));

    // Year dragged off the table is removed.
    layOut(t);
    const year = within(t).getByRole("columnheader", { name: "Year" });
    fireEvent.pointerDown(year, { button: 0, clientX: 250, clientY: 10 });
    fireEvent.pointerMove(window, { clientX: 900, clientY: 600 });
    expect(screen.getByText("Remove Year")).toBeTruthy();
    fireEvent.pointerUp(window, { clientX: 900, clientY: 600 });
    await waitFor(() => expect(headerText(t)).toBe("Category|Quantity"));
  });

  test("switching to grid converts blocks; the page settings show with nothing selected", async () => {
    const calls = api(
      editor,
      {
        blocks: [
          { id: "a", type: "table", layout: { x: 0, y: 0, w: 552, h: 240 } },
          { id: "b", type: "table", layout: { x: 568, y: 0, w: 552, h: 240 } },
        ],
      },
      {
        [`PUT /api/reports/${REPORT}`]: ({ body }: { body: unknown }) => ({
          body: reportBody((body as { definition: ReportDefinitionInput }).definition, 2),
        }),
      },
    );
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}/edit`);
    await user.click(await screen.findByRole("radio", { name: /^Grid/ }));
    await user.click(saveButton());
    await screen.findByText(/^Saved · revision 2/);
    expect(savedPut(calls).definition).toMatchObject({
      layout: { mode: "grid" },
      blocks: [{ layout: { x: 0, w: 6 } }, { layout: { x: 6, w: 6 } }],
    });
  });

  test("Insert › Crosstab adds a block, counted on the tab and listed in the Outline", async () => {
    api(editor, { blocks: [] });
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}/edit`);
    await screen.findByLabelText("Report name");
    await user.click(screen.getByRole("tab", { name: "Insert" }));
    expect(screen.getByText("0 of 20 blocks on this tab")).toBeTruthy();
    expect(within(screen.getByRole("banner")).getByRole("group", { name: "Mode" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Crosstab" }));
    // The new block is selected, so its tools tab takes over the ribbon.
    await waitFor(() =>
      expect(
        screen.getByRole("tab", { name: "Crosstab tools" }).getAttribute("aria-selected"),
      ).toBe("true"),
    );
    expect(screen.getByText("1 block")).toBeTruthy();
    // It has no fields yet, and the status bar says so.
    expect(screen.getByText("1 block not set up yet")).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: /^Outline/ }));
    const outline = screen.getByRole("tree", { name: "Blocks on the page" });
    const item = within(outline).getByRole("treeitem", { name: /Crosstab/ });
    expect(item.getAttribute("aria-selected")).toBe("true");
  });

  test("a stale save offers to reload; leaving with changes asks first", async () => {
    api(editor, oneTable, {
      [`PUT /api/reports/${REPORT}`]: {
        status: 409,
        body: { error: { code: "stale_revision", message: "changed", details: { revision: 2 } } },
      },
    });
    const user = userEvent.setup();
    const { router } = renderApp(`/reports/${REPORT}/edit`);
    await screen.findByLabelText("Report name");
    await addField(user, "Columns", "Category");
    await user.click(saveButton());
    expect(await screen.findByText("Someone else saved this report")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Keep editing" }));
    const reading = () =>
      within(screen.getByRole("group", { name: "Mode" })).getByRole("button", { name: "Reading" });
    await user.click(reading());
    expect(
      await screen.findByRole("dialog", { name: "Save changes to Sales overview?" }),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("Unsaved changes")).toBeTruthy();
    expect(router.state.location.pathname).toBe(`/reports/${REPORT}/edit`);
    await user.click(reading());
    await user.click(await screen.findByRole("button", { name: "Don't save" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/reports/${REPORT}`));
    expect(screen.queryByLabelText("Report name")).toBeNull();
  });

  test("closing a tab with unsaved changes asks first; Cancel keeps it open", async () => {
    api(editor, oneTable);
    const user = userEvent.setup();
    const { router } = renderApp(`/reports/${REPORT}/edit`);
    await screen.findByLabelText("Report name");
    await addField(user, "Columns", "Category");
    const tabs = screen.getByRole("tablist", { name: "Documents" });
    const close = () => within(tabs).getByRole("button", { name: /^Close/ });
    await user.click(close());
    expect(
      await screen.findByRole("dialog", { name: "Save changes to Sales overview?" }),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(within(tabs).getAllByRole("tab")).toHaveLength(1);
    await user.click(close());
    await user.click(await screen.findByRole("button", { name: "Don't save" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/home"));
    expect(
      within(screen.getByRole("tablist", { name: "Documents" })).queryAllByRole("tab"),
    ).toHaveLength(0);
  });

  test("signing out through a command asks about unsaved changes", async () => {
    api(editor, oneTable);
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}/edit`);
    await screen.findByLabelText("Report name");
    await addField(user, "Columns", "Category");
    let out: unknown;
    await act(async () => {
      out = await browserCommands.facade.invoke("auth.signOut");
    });
    expect(out).toMatchObject({ ok: true, value: { state: "pending" } });
    expect(
      await screen.findByRole("dialog", { name: "Save changes to Sales overview?" }),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("Unsaved changes")).toBeTruthy();
    expect(await browserCommands.facade.invoke("auth.inspect")).toMatchObject({
      value: { id: editor.id },
    });
  });

  test("going back with unsaved changes asks first", async () => {
    api(editor, oneTable);
    const user = userEvent.setup();
    const app = renderApp(`/reports/${REPORT}`);
    await screen.findByRole("heading", { name: "Sales overview", level: 1 });
    await act(() => app.router.navigate(`/reports/${REPORT}/edit`));
    await screen.findByLabelText("Report name");
    await addField(user, "Columns", "Category");
    await act(() => app.router.navigate(-1));
    expect(
      await screen.findByRole("dialog", { name: "Save changes to Sales overview?" }),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Don't save" }));
    await waitFor(() => expect(app.router.state.location.pathname).toBe(`/reports/${REPORT}`));
    expect(screen.queryByLabelText("Report name")).toBeNull();
  });

  test("File keeps the edit open behind it; Back returns to the same unsaved state", async () => {
    api(editor, oneTable);
    const user = userEvent.setup();
    const app = renderApp(`/reports/${REPORT}/edit`);
    await screen.findByLabelText("Report name");
    await addField(user, "Columns", "Category");
    await act(() => app.router.navigate("/reports"));
    await screen.findByRole("heading", { name: "Reports", level: 1 });
    expect(screen.queryByText(/Save changes to/)).toBeNull();
    await user.click(screen.getByRole("button", { name: /Back to/ }));
    await waitFor(() => expect(app.router.state.location.pathname).toBe(`/reports/${REPORT}/edit`));
    expect(screen.getByText("Unsaved changes")).toBeTruthy();
    expect(
      await within(screen.getByRole("group", { name: /\(table\)$/ })).findByRole("columnheader", {
        name: "Category",
      }),
    ).toBeTruthy();
  });

  test("Reopen last session restores the tabs saved at sign-out; it's offered only with none open", async () => {
    api(editor, oneTable, {
      "GET /api/runs": { body: { runs: [], nextBefore: null } },
      "GET /api/sources": { body: { sources: [], scanning: false } },
    });
    const user = userEvent.setup();
    const app = renderApp("/reports");
    await screen.findByRole("heading", { name: "Reports", level: 1 });
    localStorage.setItem(
      `quackui.ws.last.${editor.id}`,
      JSON.stringify({
        docs: [{ kind: "report", ref: REPORT, mode: "read", title: "Sales overview" }],
        active: `report:${REPORT}`,
      }),
    );
    await act(() => app.router.navigate("/home"));
    await user.click(
      await screen.findByRole("button", { name: /Reopen last session \(1 document\)/ }),
    );
    await waitFor(() => expect(app.router.state.location.pathname).toBe(`/reports/${REPORT}`));
    expect(
      within(screen.getByRole("tablist", { name: "Documents" })).getByRole("tab", {
        name: /Sales overview/,
      }),
    ).toBeTruthy();
    expect(localStorage.getItem(`quackui.ws.last.${editor.id}`)).toBeNull();
    // With a document open (so nothing unsaved could be replaced), Home doesn't offer it.
    localStorage.setItem(
      `quackui.ws.last.${editor.id}`,
      JSON.stringify({ docs: [{ kind: "report", ref: REPORT, mode: "read" }], active: null }),
    );
    await act(() => app.router.navigate("/home"));
    await screen.findByRole("heading", { level: 1, name: /Ed/ });
    expect(screen.queryByRole("button", { name: /Reopen last session/ })).toBeNull();
  });

  test("leaving the page warns only while something is unsaved", async () => {
    api(editor, oneTable);
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}/edit`);
    await screen.findByLabelText("Report name");
    const unload = () => {
      const e = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(unload()).toBe(false);
    await addField(user, "Columns", "Category");
    await screen.findByText("Unsaved changes");
    expect(unload()).toBe(true);
  });

  test("ribbon tabs move with the arrow keys; disabled commands say why", async () => {
    api(editor, oneTable);
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}/edit`);
    await screen.findByLabelText("Report name");
    const tab = (name: string) => screen.getByRole("tab", { name });
    // Nothing is selected, so block commands are off, with the reason as their tooltip.
    const remove = within(screen.getByRole("group", { name: "Block" })).getByRole("button", {
      name: "Remove",
    });
    expect(remove.getAttribute("aria-disabled")).toBe("true");
    expect(remove.getAttribute("title")).toContain("Select a block on the page");
    tab("Home").focus();
    await user.keyboard("{ArrowRight}");
    expect(tab("Insert").getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tab("Insert"));
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    // Wraps round from the first tab to the last.
    expect(tab("View").getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{Home}");
    expect(tab("Home").getAttribute("aria-selected")).toBe("true");
  });

  test("Ctrl+K finds a report by part of its name and runs ribbon commands", async () => {
    api(editor, { blocks: [] });
    const user = userEvent.setup();
    const app = renderApp("/reports");
    await screen.findByRole("heading", { name: "Reports", level: 1 });
    await user.keyboard("{Control>}k{/Control}");
    const box = await screen.findByRole("combobox", { name: /Search reports/ });
    await user.type(box, "sales ov");
    expect(
      await within(screen.getByRole("listbox", { name: "Results" })).findByRole("option", {
        name: /Sales overview/,
      }),
    ).toBeTruthy();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(app.router.state.location.pathname).toBe(`/reports/${REPORT}`));
    expect(
      within(screen.getByRole("tablist", { name: "Documents" })).getByRole("tab", {
        name: /Sales overview/,
      }),
    ).toBeTruthy();
    // In Editing the ribbon's commands are searchable too.
    await act(() => app.router.navigate(`/reports/${REPORT}/edit`));
    await screen.findByLabelText("Report name");
    await user.keyboard("{Control>}k{/Control}");
    await user.type(await screen.findByRole("combobox", { name: /Search reports/ }), "crosstab");
    await within(screen.getByRole("listbox", { name: "Results" })).findByRole("option", {
      name: /^Crosstab/,
    });
    await user.keyboard("{Enter}");
    expect(await screen.findByText("1 block")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: /Search reports/ })).toBeNull();
  });

  test("edits made while a save is in flight stay unsaved", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const calls = api(editor, oneTable, {
      [`PUT /api/reports/${REPORT}`]: async ({ body }: { body: unknown }) => {
        await gate;
        return { body: reportBody((body as { definition: ReportDefinitionInput }).definition, 2) };
      },
    });
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}/edit`);
    await screen.findByLabelText("Report name");
    await addField(user, "Columns", "Category");
    await user.click(saveButton());
    await addField(user, "Columns", "Quantity");
    release();
    await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));
    // The second field survives the save and still needs saving, against the new revision.
    expect(await screen.findByText("Unsaved changes")).toBeTruthy();
    expect(saveButton().disabled).toBe(false);
    expect(within(panel()).getByRole("list", { name: "Columns fields" }).textContent).toContain(
      "Quantity",
    );
    await user.click(saveButton());
    await waitFor(() => expect(calls.filter((c) => c.method === "PUT")).toHaveLength(2));
    expect(calls.filter((c) => c.method === "PUT")[1]?.body).toMatchObject({ revision: 2 });
  });

  test("editors switch between Reading and Editing; viewers read only", async () => {
    api(editor, oneTable);
    const user = userEvent.setup();
    const { router } = renderApp(`/reports/${REPORT}`);
    const mode = await screen.findByRole("group", { name: "Mode" });
    expect(within(mode).getByRole("button", { name: "Reading" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    await user.click(within(mode).getByRole("button", { name: "Editing" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/reports/${REPORT}/edit`));
    expect(await screen.findByLabelText("Report name")).toBeTruthy();
    // Nothing changed: back to Reading without asking.
    await user.click(
      within(screen.getByRole("group", { name: "Mode" })).getByRole("button", { name: "Reading" }),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe(`/reports/${REPORT}`));
    expect(screen.queryByRole("dialog")).toBeNull();
    cleanup();

    api(viewer, oneTable);
    renderApp(`/reports/${REPORT}`);
    expect(await screen.findByText(/Reading · view only/)).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Mode" })).toBeNull();
    // Only what the user may do is offered: no Edit, Duplicate, Move or Delete.
    for (const name of ["Edit", "Duplicate", "Move", "Delete"])
      expect(screen.queryByRole("button", { name })).toBeNull();
  });

  test("viewers can't open the builder", async () => {
    api(viewer, tableDef);
    renderApp(`/reports/${REPORT}/edit`);
    expect(await screen.findByText("You're not authorised to view this page")).toBeTruthy();
  });
});

describe("Report viewer", () => {
  const prompted: ReportDefinitionInput = {
    filters: [
      {
        id: "p1",
        field: "d:year",
        op: "eq",
        values: [],
        prompt: { label: "Year", required: true },
      },
    ],
    blocks: [{ id: "t", type: "table", columns: ["d:cat", "m:qty"] }],
  };

  test("a required prompt holds blocks until answered; answers come from the URL", async () => {
    const calls = api(viewer, prompted);
    renderApp(`/reports/${REPORT}`);
    expect(await screen.findByText("Answer “Year” to see this block.")).toBeTruthy();
    expect(queries(calls)).toHaveLength(0);
    expect(screen.queryByRole("link", { name: /Edit/ })).toBeNull();
    cleanup();

    const calls2 = api(viewer, prompted);
    renderApp(`/reports/${REPORT}?p.p1=${encodeURIComponent("[2024]")}`);
    expect(await screen.findByRole("cell", { name: "Home" })).toBeTruthy();
    expect(queries(calls2)[0]?.spec.filters).toEqual([
      { field: "d:year", op: "eq", values: [2024] },
    ]);
    cleanup();

    api(viewer, prompted);
    renderApp(`/reports/${REPORT}?p.p1=${encodeURIComponent('["2024"]')}`);
    expect(await screen.findByText(/^Ignored answers that don.t fit: Year\.$/)).toBeTruthy();
    expect(screen.getByText("Answer “Year” to see this block.")).toBeTruthy();
    cleanup();

    api(viewer, prompted);
    renderApp(`/reports/${REPORT}?p.p1=${encodeURIComponent("{not json")}`);
    expect(await screen.findByText(/^Ignored answers that don.t fit: Year\.$/)).toBeTruthy();
  });

  test("an answer replaces the default; an optional prompt can be cleared", async () => {
    const def: ReportDefinitionInput = {
      filters: [
        {
          id: "p1",
          field: "d:year",
          op: "eq",
          values: [2023],
          prompt: { label: "Year", required: false },
        },
      ],
      blocks: [{ id: "t", type: "table", columns: ["d:cat", "m:qty"] }],
    };
    const calls = api(viewer, def);
    renderApp(`/reports/${REPORT}?p.p1=${encodeURIComponent("[2024]")}`);
    await screen.findByRole("cell", { name: "Home" });
    expect(queries(calls)[0]?.spec.filters).toEqual([
      { field: "d:year", op: "eq", values: [2024] },
    ]);
    cleanup();
    const calls2 = api(viewer, def);
    renderApp(`/reports/${REPORT}?p.p1=null`);
    await screen.findByRole("cell", { name: "Home" });
    expect(queries(calls2)[0]?.spec.filters).toEqual([]);
  });

  test("every query of an open report names it, for File › Queries", async () => {
    const def: ReportDefinitionInput = {
      filters: [
        {
          id: "p1",
          field: "d:cat",
          op: "in",
          values: [],
          prompt: { label: "Category", required: false },
        },
      ],
      blocks: tableDef.blocks,
    };
    const calls = api(viewer, def);
    renderApp(`/reports/${REPORT}`);
    await screen.findByRole("button", { name: "2024" });
    // The prompt's value picker lists categories with a query of its own.
    await waitFor(() =>
      expect(
        queries(calls).some((q) => q.spec.dimensions[0] === "d:cat" && q.spec.limit === 500),
      ).toBe(true),
    );
    fireEvent.click(refreshButton());
    await waitFor(() => expect(batches(calls)).toHaveLength(1));
    for (const q of queries(calls)) expect(q).toMatchObject({ reportId: REPORT });
    expect(batches(calls)[0]).toMatchObject({ reportId: REPORT });
  });

  test("Editing names the report in its queries and refreshes too", async () => {
    const calls = api(editor, tableDef);
    renderApp(`/reports/${REPORT}/edit`);
    await waitFor(() => expect(queries(calls).length).toBeGreaterThan(0));
    fireEvent.click(await screen.findByRole("button", { name: /^Refresh Data$/ }));
    await waitFor(() => expect(batches(calls)).toHaveLength(1));
    for (const q of queries(calls)) expect(q).toMatchObject({ reportId: REPORT });
    expect(batches(calls)[0]).toMatchObject({ reportId: REPORT });
  });

  test("drill from year to quarter and back up", async () => {
    const calls = api(viewer, tableDef);
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}`);
    await user.click(await screen.findByRole("button", { name: "2024" }));
    expect(await screen.findByRole("columnheader", { name: "Quarter" })).toBeTruthy();
    const q = queries(calls).at(-1);
    expect(q?.spec.dimensions).toEqual(["d:quarter"]);
    expect(q?.spec.filters).toEqual([{ field: "d:year", op: "eq", values: [2024] }]);
    // Quarter is the finest level: not drillable.
    expect(screen.queryByRole("button", { name: "1" })).toBeNull();
    const path = screen.getByRole("navigation", { name: "Drill path" });
    await user.click(within(path).getByRole("button", { name: "All" }));
    expect(await screen.findByRole("columnheader", { name: "Year" })).toBeTruthy();
  });

  test("refresh during first load suppresses previews and resumes loading on failure", async () => {
    const preview = Promise.withResolvers<void>();
    const fresh = Promise.withResolvers<void>();
    const calls = api(viewer, tableDef, {
      [previewRoute]: async ({ body }: { body: { spec: QuerySpec } }) => {
        await preview.promise;
        return { body: fakeQuery(body.spec) };
      },
      [batchRoute]: async () => {
        await fresh.promise;
        return {
          status: 409,
          body: { error: { code: "source_changed", message: "Source changed" } },
        };
      },
    });
    renderApp(`/reports/${REPORT}`);
    await waitFor(() => expect(queries(calls)).toHaveLength(1));
    fireEvent.click(refreshButton());
    await waitFor(() => expect(batches(calls)).toHaveLength(1));
    await act(async () => preview.resolve());
    expect(screen.queryByRole("button", { name: "2024" })).toBeNull();
    expect(screen.getByText("Refreshing data…")).toBeTruthy();
    fresh.resolve();
    await screen.findByText(/couldn’t refresh report data.*source changed/i);
    expect(await screen.findByRole("button", { name: "2024" })).toBeTruthy();
    expect(screen.getByText("Not refreshed yet")).toBeTruthy();
  });

  test("refresh publishes all block results and the time only after crosstab totals finish", async () => {
    const totals = Promise.withResolvers<void>();
    const calls = api(viewer, refreshDef, {
      [batchRoute]: async ({ body }: { body: QueryBatchRequest }) => {
        const result = refreshBody(body);
        await totals.promise;
        return { body: result };
      },
    });
    const app = renderApp(`/reports/${REPORT}`);
    await screen.findByRole("button", { name: "2024" });
    await screen.findByRole("rowheader", { name: "Total" });
    expect(screen.getByText("Not refreshed yet")).toBeTruthy();
    expect(screen.queryByText(/^Computed /)).toBeNull();
    fireEvent.click(refreshButton());
    await waitFor(() => expect(batches(calls)).toHaveLength(1));
    expect(batches(calls)[0]?.specs).toHaveLength(5);
    expect(screen.queryByRole("cell", { name: "105" })).toBeNull();
    expect(
      within(screen.getByRole("region", { name: "Year, Quantity" })).getByRole("cell", {
        name: "5",
      }),
    ).toBeTruthy();
    totals.resolve();
    expect((await screen.findAllByRole("cell", { name: "105" })).length).toBeGreaterThan(0);
    expect(
      within(screen.getByRole("region", { name: "Breakdown" })).getByRole("cell", { name: "125" }),
    ).toBeTruthy();
    expect(screen.getAllByText(/^Last refresh just now/)).toHaveLength(1);
    await act(() => app.qc.invalidateQueries());
    expect((await screen.findAllByRole("cell", { name: "105" })).length).toBeGreaterThan(0);
  });

  test("refresh uses applied prompts and drill state, skips an empty block, and isolates crosstab errors", async () => {
    const calls = api(
      viewer,
      {
        ...refreshDef,
        blocks: [...(refreshDef.blocks ?? []), { id: "empty", type: "table" }],
        filters: [
          { id: "p1", field: "d:year", op: "eq", prompt: { label: "Year", required: true } },
        ],
      },
      {
        [batchRoute]: ({ body }: { body: QueryBatchRequest }) => ({
          body: {
            ...refreshBody(body),
            outcomes: body.specs.map((spec, i) =>
              spec.dimensions.length === 0 ? invalidOutcome : refreshBody(body).outcomes[i],
            ),
          },
        }),
      },
    );
    renderApp(`/reports/${REPORT}?p.p1=%5B2024%5D`);
    fireEvent.click(await screen.findByRole("button", { name: "2024" }));
    await screen.findByRole("columnheader", { name: "Quarter" });
    fireEvent.click(refreshButton());
    await screen.findByText("Category can't be combined");
    expect(screen.getByText(/Last refresh .*1 block with errors/)).toBeTruthy();
    expect(
      within(screen.getByRole("region", { name: "Breakdown" })).queryByRole("table"),
    ).toBeNull();
    expect(screen.getByText("Not set up yet.")).toBeTruthy();
    expect(batches(calls)[0]?.specs).toHaveLength(5);
    expect(batches(calls)[0]?.specs[0]).toMatchObject({
      dimensions: ["d:quarter"],
      filters: [
        { field: "d:year", op: "eq", values: [2024] },
        { field: "d:year", op: "eq", values: [2024] },
      ],
    });
  });

  test("drilling away preserves other refreshed blocks and restoring the view restores its time", async () => {
    const calls = api(viewer, refreshDef, {
      [previewRoute]: ({ body }: { body: { spec: QuerySpec; cache: string } }) => ({
        body:
          body.cache === "refresh" && body.spec.dimensions[0] === "d:year"
            ? refreshBody({ specs: [body.spec], expectedModelVersion: 1 }, 300).outcomes[0]?.result
            : fakeQuery(body.spec),
      }),
    });
    renderApp(`/reports/${REPORT}`);
    const breakdown = await screen.findByRole("region", { name: "Breakdown" });
    const table = screen.getByRole("region", { name: "Year, Quantity" });
    await within(table).findByRole("button", { name: "2024" });
    fireEvent.click(refreshButton());
    await screen.findByText(/^Last refresh/);
    fireEvent.click(within(table).getByRole("button", { name: "2024" }));
    await within(table).findByRole("columnheader", { name: "Quarter" });
    await waitFor(() => expect(queries(calls).at(-1)?.cache).toBe("refresh"));
    expect(screen.getByText("Current view not refreshed")).toBeTruthy();
    expect(within(breakdown).getByRole("cell", { name: "125" })).toBeTruthy();
    fireEvent.click(within(table).getByRole("button", { name: "All" }));
    await screen.findByText(/^Last refresh/);
    expect(within(table).getByRole("cell", { name: "105" })).toBeTruthy();
    expect(batches(calls)).toHaveLength(1);

    fireEvent.click(within(table).getByRole("button", { name: "2024" }));
    await within(table).findByRole("columnheader", { name: "Quarter" });
    fireEvent.click(refreshButton());
    await screen.findByText(/^Last refresh/);
    fireEvent.click(within(table).getByRole("button", { name: "All" }));
    await within(table).findByRole("cell", { name: "305" });
    expect(screen.getByText("Current view not refreshed")).toBeTruthy();
    expect(queries(calls).at(-1)?.cache).toBe("refresh");
  });

  test("charts draw a legend and a text table; crosstabs show engine totals", async () => {
    const calls = api(viewer, {
      blocks: [
        {
          id: "c",
          type: "chart",
          category: "d:year",
          series: "d:cat",
          measures: ["m:qty"],
          title: "By year",
        },
        {
          id: "x",
          type: "crosstab",
          rows: ["d:cat"],
          columns: ["d:year"],
          measures: ["m:qty"],
          totals: { rows: true, columns: true, grand: true },
          title: "Grid",
        },
      ],
    });
    renderApp(`/reports/${REPORT}`);
    const fig = await screen.findByRole("figure", { name: "By year" });
    const legend = await within(fig).findByRole("list", { name: "Chart legend" });
    expect(
      within(legend)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["Toys", "Home"]);
    const table = within(fig).getByRole("table");
    expect(within(table).getByRole("columnheader", { name: "Toys" })).toBeTruthy();
    const data = within(fig).getByRole("button", { name: "Show chart data" });
    await userEvent.setup().click(data);
    expect(data.getAttribute("aria-expanded")).toBe("true");

    await waitFor(() => expect(queries(calls).length).toBe(5));
    const grid = screen
      .getAllByRole("table")
      .find((t) => within(t).queryByRole("columnheader", { name: "Total" }));
    if (!grid) throw new Error("no crosstab");
    const totalRow = within(grid).getAllByRole("row").at(-1) as HTMLElement;
    expect(
      within(totalRow)
        .getAllByRole("cell")
        .map((c) => c.textContent),
    ).toEqual(["5", "20", "25"]);
    const specs = queries(calls).map((q) => q.spec.dimensions);
    expect(specs).toContainEqual(["d:cat"]);
    expect(specs).toContainEqual(["d:year"]);
    expect(specs).toContainEqual([]);
  });

  test("free-form keeps its layout when narrow, scaled to fit with an Actual size toggle; grid stacks", async () => {
    const sideBySide = (mode: "free" | "grid") =>
      ({
        layout: { mode, snap: true },
        blocks: [
          {
            id: "r",
            type: "table",
            title: "Right",
            columns: ["d:cat"],
            layout: mode === "free" ? { x: 568, y: 0, w: 552, h: 200 } : { x: 6, y: 0, w: 6, h: 8 },
          },
          {
            id: "l",
            type: "table",
            title: "Left",
            columns: ["d:year"],
            layout: mode === "free" ? { x: 0, y: 0, w: 552, h: 200 } : { x: 0, y: 0, w: 6, h: 8 },
          },
        ],
      }) as ReportDefinitionInput;
    const original = window.matchMedia;
    const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    window.matchMedia = ((q: string) => ({
      matches: q.includes("max-width: 767px"),
      media: q,
      addEventListener() {},
      removeEventListener() {},
    })) as unknown as typeof window.matchMedia;
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get: () => 400,
    });
    try {
      api(viewer, sideBySide("free"));
      const user = userEvent.setup();
      renderApp(`/reports/${REPORT}`);
      const right = await screen.findByRole("region", { name: "Right" });
      const slot = right.parentElement as HTMLElement;
      expect([slot.style.left, slot.style.width]).toEqual(["568px", "552px"]);
      expect(slot.classList.contains("isolate")).toBe(true);
      const page = slot.parentElement as HTMLElement;
      expect(page.dataset.scale).toBe("0.5");
      expect((page.parentElement as HTMLElement).style.width).toBe("560px");
      const size = screen.getByRole("group", { name: "Page size" });
      await user.click(within(size).getByRole("button", { name: "Actual size" }));
      expect(page.dataset.scale).toBe("1");
      expect(screen.getByText("100%")).toBeTruthy();
      await user.click(within(size).getByRole("button", { name: "Fit" }));
      expect(page.dataset.scale).toBe("0.5");
      cleanup();

      api(viewer, sideBySide("grid"));
      renderApp(`/reports/${REPORT}`);
      await screen.findByRole("region", { name: "Right" });
      const stack = document.querySelector("[data-layout=stack]") as HTMLElement;
      for (const child of stack.children) expect(child.classList.contains("isolate")).toBe(true);
      const names = screen
        .getAllByRole("region")
        .map((r) => r.getAttribute("aria-label"))
        .filter((n) => n === "Left" || n === "Right");
      expect(names).toEqual(["Left", "Right"]);
      cleanup();

      window.matchMedia = original;
      api(viewer, sideBySide("grid"));
      renderApp(`/reports/${REPORT}`);
      const wide = (await screen.findByRole("region", { name: "Right" })).parentElement;
      expect(wide?.style.gridColumn).toBe("7 / span 6");
      expect(wide?.classList.contains("isolate")).toBe(true);
    } finally {
      window.matchMedia = original;
      if (width) Object.defineProperty(HTMLElement.prototype, "clientWidth", width);
    }
  });

  test("an empty report says so", async () => {
    api(viewer, { blocks: [] });
    renderApp(`/reports/${REPORT}`);
    expect(await screen.findByText("This report has no blocks yet.")).toBeTruthy();
  });

  test("a failing block explains itself and the rest still show", async () => {
    api(
      viewer,
      {
        blocks: [
          { id: "a", type: "table", columns: ["d:cat"], title: "Fine" },
          { id: "b", type: "table", columns: ["d:quarter"], title: "Broken" },
        ],
      },
      {
        [`POST /api/models/${MODEL}/query`]: ({ body }: { body: unknown }) => {
          const spec = (body as { spec: QuerySpec }).spec;
          return spec.dimensions[0] === "d:quarter"
            ? {
                status: 400,
                body: {
                  error: {
                    code: "invalid_query",
                    message: "bad",
                    details: {
                      problems: [
                        {
                          code: "incompatible",
                          message: "d:quarter can't be combined",
                          itemId: "d:quarter",
                        },
                      ],
                    },
                  },
                },
              }
            : { body: fakeQuery(spec) };
        },
      },
    );
    renderApp(`/reports/${REPORT}`);
    expect(await screen.findByText("Quarter can't be combined")).toBeTruthy();
    expect(await screen.findByRole("cell", { name: "Toys" })).toBeTruthy();
  });
});

describe("Browser report commands", () => {
  const invoke = (id: string, input: unknown) => browserCommands.facade.invoke(id, input);
  const docId = `report:${REPORT}`;

  test("immediate draft refresh uses the edit and undo restores already refreshed inputs", async () => {
    const calls = api(editor, refreshDef);
    renderApp(`/reports/${REPORT}/edit`);
    await screen.findByRole("columnheader", { name: /^Year$/ });
    const toysFilter = [{ id: "f", field: "d:cat", op: "eq", values: ["Toys"] }];
    const homeFilter = [{ id: "f", field: "d:cat", op: "eq", values: ["Home"] }];
    await act(async () => {
      expect(await invoke("reports.setFilters", { docId, filters: toysFilter })).toMatchObject({
        ok: true,
      });
      expect(await invoke("reports.refresh", { docId })).toMatchObject({
        ok: true,
        value: { refreshed: true },
      });
      expect(await invoke("reports.inspectDraft", { docId })).toMatchObject({
        value: { dirty: true },
      });
    });
    expect(screen.getByText(/Last refresh /)).toBeTruthy();
    expect(batches(calls)[0]?.specs.every((s) => s.filters[0]?.values?.[0] === "Toys")).toBe(true);
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(0);
    expect(await invoke("reports.results", { docId, blockId: "t" })).toMatchObject({
      value: {
        state: "ready",
        results: {
          main: {
            rows: [
              [2023, 105],
              [2024, 110],
            ],
          },
        },
      },
    });
    await act(async () => {
      expect(await invoke("reports.setFilters", { docId, filters: homeFilter })).toMatchObject({
        ok: true,
      });
    });
    expect(await screen.findByText("Current view not refreshed")).toBeTruthy();
    const undo = screen.getAllByRole("button", { name: /^Undo$/ })[0];
    if (!undo) throw new Error("Missing Undo button");
    fireEvent.click(undo);
    expect(await screen.findByText(/Last refresh /)).toBeTruthy();
  });

  test("a model-version conflict reloads the definition without discarding edits", async () => {
    let version = 1;
    const calls = api(editor, tableDef, {
      [`GET /api/models/${MODEL}`]: () => ({
        body: {
          ...modelDetail,
          version: {
            ...modelDetail.version,
            version,
            definition: {
              ...definition,
              dimensions: definition.dimensions.map((d) =>
                d.id === "d:year" && version === 2 ? { ...d, label: "Fiscal Year" } : d,
              ),
            },
          },
        },
      }),
      [batchRoute]: ({ body }: { body: QueryBatchRequest }) => {
        if (body.expectedModelVersion === 1) {
          version = 2;
          return {
            status: 409,
            body: {
              error: {
                code: "model_version_mismatch",
                message: "The model changed",
                details: { currentVersion: 2 },
              },
            },
          };
        }
        return { body: refreshBody(body) };
      },
    });
    renderApp(`/reports/${REPORT}/edit`);
    fireEvent.change(await screen.findByRole("textbox", { name: "Report name" }), {
      target: { value: "Kept draft" },
    });
    await act(async () => {
      expect(await invoke("reports.refresh", { docId })).toMatchObject({
        ok: false,
        error: { code: "model_version_mismatch" },
      });
    });
    expect(screen.getByText(/model has changed/i)).toBeTruthy();
    expect((screen.getByRole("textbox", { name: "Report name" }) as HTMLInputElement).value).toBe(
      "Kept draft",
    );
    await waitFor(async () => {
      expect(await invoke("reports.fields", { docId })).toMatchObject({
        value: expect.arrayContaining([
          expect.objectContaining({ id: "d:year", label: "Fiscal Year" }),
        ]),
      });
    });
    await act(async () => {
      expect(await invoke("reports.refresh", { docId })).toMatchObject({ ok: true });
    });
    expect(batches(calls).map((b) => b.expectedModelVersion)).toEqual([1, 2]);
    expect(screen.getByText(/Last refresh /)).toBeTruthy();
  });

  test("refresh isolates documents sharing the same model and query", async () => {
    const other = "66666666-6666-4666-8666-666666666666";
    const calls = api(viewer, tableDef, {
      [`GET /api/reports/${other}`]: {
        body: { report: { ...reportBody(tableDef).report, id: other, name: "Other report" } },
      },
    });
    renderApp(`/reports/${REPORT}`);
    await screen.findByRole("button", { name: "2024" });
    await act(async () => {
      expect(await invoke("workspace.open", { kind: "report", ref: other })).toMatchObject({
        ok: true,
      });
      expect(await invoke("workspace.activate", { docId })).toMatchObject({ ok: true });
      expect(await invoke("reports.refresh", { docId })).toMatchObject({ ok: true });
      expect(await invoke("workspace.activate", { docId: `report:${other}` })).toMatchObject({
        ok: true,
      });
      expect(
        await invoke("reports.results", { docId: `report:${other}`, blockId: "t" }),
      ).toMatchObject({
        value: {
          results: {
            main: {
              rows: [
                [2023, 5],
                [2024, 20],
              ],
            },
          },
        },
      });
    });
    expect(batches(calls)).toHaveLength(1);
    expect(queries(calls)).toHaveLength(1);
  });

  test("a column appearance edit preserves an in-flight report refresh", async () => {
    const gate = Promise.withResolvers<void>();
    const calls = api(editor, tableDef, {
      [batchRoute]: async ({ body }: { body: QueryBatchRequest }) => {
        await gate.promise;
        return { body: refreshBody(body) };
      },
    });
    const user = userEvent.setup();
    renderApp(`/reports/${REPORT}/edit`);
    const year = await screen.findByRole("columnheader", { name: /^Year$/ });
    let pending: ReturnType<typeof invoke>;
    try {
      await act(async () => {
        pending = invoke("reports.refresh", { docId });
      });
      await waitFor(() => expect(batches(calls)).toHaveLength(1));
      await user.click(year);
      await user.click(year);
      await user.click(
        within(screen.getByRole("region", { name: "Properties" })).getByRole("button", {
          name: "Right",
        }),
      );
      expect(year.className).toContain("text-right");
      await act(async () => {
        gate.resolve();
        expect(await pending).toMatchObject({ ok: true, value: { refreshed: true } });
      });
      expect(await screen.findByText(/^Last refresh/)).toBeTruthy();
      expect(batches(calls)).toHaveLength(1);
      expect(queries(calls)).toHaveLength(1);
    } finally {
      gate.resolve();
    }
  });

  test("chart appearance keeps one in-flight refresh and publishes its new data", async () => {
    const gate = Promise.withResolvers<void>();
    const calls = api(
      editor,
      {
        blocks: [
          {
            id: "chart",
            type: "chart",
            chart: "column",
            title: "Quantity chart",
            category: "d:year",
            series: "d:cat",
            measures: ["m:qty"],
          },
        ],
      },
      {
        [batchRoute]: async ({ body }: { body: QueryBatchRequest }) => {
          await gate.promise;
          return { body: refreshBody(body) };
        },
      },
    );
    renderApp(`/reports/${REPORT}/edit`);
    const chart = await screen.findByRole("figure", { name: "Quantity chart" });
    const legend = await within(chart).findByRole("list", { name: "Chart legend" });
    expect(legend.querySelector("[style]")?.getAttribute("style")).toMatch(/#e69f00|230, 159, 0/i);
    let pending: ReturnType<typeof invoke>;
    try {
      await act(async () => {
        pending = invoke("reports.refresh", { docId });
      });
      await waitFor(() => expect(batches(calls)).toHaveLength(1));
      await act(async () => {
        expect(
          await invoke("charts.setOptions", {
            docId,
            blockId: "chart",
            preset: "terracotta",
          }),
        ).toMatchObject({ ok: true });
      });
      expect(screen.getByText("Refreshing data…")).toBeTruthy();
      expect(queries(calls)).toHaveLength(1);
      await act(async () => {
        gate.resolve();
        expect(await pending).toMatchObject({ ok: true, value: { refreshed: true } });
      });
      await screen.findByText(/^Last refresh/);
      await waitFor(() =>
        expect(legend.querySelector("[style]")?.getAttribute("style")).toMatch(
          /#b45309|#b91c1c|180, 83, 9|185, 28, 28/i,
        ),
      );
      const data = within(chart).getByRole("table");
      expect(within(data).getByRole("cell", { name: "105" })).toBeTruthy();
      expect(batches(calls)).toHaveLength(1);
      expect(queries(calls)).toHaveLength(1);
    } finally {
      gate.resolve();
    }
  });

  test("an applied prompt supersedes a chart refresh and preserves freshness for matching inputs", async () => {
    const gate = Promise.withResolvers<void>();
    const calls = api(
      viewer,
      {
        filters: [
          { id: "p1", field: "d:year", op: "eq", prompt: { label: "Year", required: true } },
        ],
        blocks: [
          {
            id: "chart",
            type: "chart",
            chart: "column",
            title: "Prompt chart",
            category: "d:cat",
            measures: ["m:qty"],
          },
        ],
      },
      {
        [batchRoute]: async ({ body }: { body: QueryBatchRequest }) => {
          const old = body.specs[0]?.filters[0]?.values?.[0] === 2024;
          if (old) await gate.promise;
          return { body: refreshBody(body, old ? 300 : 100) };
        },
      },
    );
    const mocked = globalThis.fetch;
    const signals: (AbortSignal | null | undefined)[] = [];
    globalThis.fetch = ((input: RequestInfo | URL, options?: RequestInit) => {
      if (String(input).endsWith("/query/batch")) signals.push(options?.signal);
      return mocked(input, options);
    }) as typeof fetch;

    try {
      renderApp(`/reports/${REPORT}?p.p1=%5B2024%5D`);
      const chart = await screen.findByRole("figure", { name: "Prompt chart" });
      expect(await within(chart).findAllByRole("cell", { name: "10" })).toHaveLength(2);
      let old: ReturnType<typeof invoke>;
      await act(async () => {
        old = invoke("reports.refresh", { docId });
      });
      await waitFor(() => expect(signals).toHaveLength(1));
      expect(signals[0]?.aborted).toBe(false);

      await act(async () => {
        expect(
          await invoke("reports.setAnswers", { docId, answers: { p1: [2023] } }),
        ).toMatchObject({ ok: true });
      });
      expect(signals[0]?.aborted).toBe(true);
      await waitFor(() =>
        expect(
          within(screen.getByRole("figure", { name: "Prompt chart" })).getByRole("cell", {
            name: "5",
          }),
        ).toBeTruthy(),
      );
      expect(screen.getByText("Not refreshed yet")).toBeTruthy();
      await act(async () => {
        expect(await invoke("reports.refresh", { docId })).toMatchObject({ ok: true });
        gate.resolve();
        expect(await old).toMatchObject({ ok: false, error: { code: "superseded" } });
      });
      await screen.findByText(/^Last refresh/);
      const updated = within(screen.getByRole("figure", { name: "Prompt chart" }));
      expect(await updated.findByRole("cell", { name: "105" })).toBeTruthy();
      expect(updated.queryByRole("cell", { name: "310" })).toBeNull();
      expect(batches(calls).map((batch) => batch.specs[0]?.filters[0]?.values)).toEqual([
        [2024],
        [2023],
      ]);
    } finally {
      gate.resolve();
      globalThis.fetch = mocked;
    }
  });

  test("old responses remain superseded after changing inputs away and back", async () => {
    const old = Promise.withResolvers<void>();
    const calls = api(editor, tableDef, {
      [batchRoute]: async ({ body }: { body: QueryBatchRequest }) => {
        await old.promise;
        return { body: refreshBody(body) };
      },
    });
    renderApp(`/reports/${REPORT}/edit`);
    await screen.findByRole("columnheader", { name: /^Year$/ });
    let pending: ReturnType<typeof invoke>;
    await act(async () => {
      pending = invoke("reports.refresh", { docId });
    });
    await waitFor(() => expect(batches(calls)).toHaveLength(1));
    await act(async () => {
      await invoke("reports.setFilters", {
        docId,
        filters: [{ id: "f", field: "d:cat", op: "eq", values: ["Home"] }],
      });
      await invoke("reports.setFilters", { docId, filters: [] });
      old.resolve();
      expect(await pending).toMatchObject({ ok: false, error: { code: "superseded" } });
    });
    expect(screen.getByText("Not refreshed yet")).toBeTruthy();
    expect(screen.queryByText(/^Last refresh/)).toBeNull();
  });

  test("refresh command joins in-flight work, reports partial success, and inspection shows published outcomes", async () => {
    const gate = Promise.withResolvers<void>();
    api(viewer, refreshDef, {
      [batchRoute]: async ({ body }: { body: QueryBatchRequest }) => {
        const result = refreshBody(body);
        await gate.promise;
        return { body: { ...result, outcomes: [...result.outcomes.slice(0, -1), invalidOutcome] } };
      },
    });
    renderApp(`/reports/${REPORT}`);
    await screen.findByRole("button", { name: "2024" });
    await act(async () => {
      const refresh = invoke("reports.refresh", { docId });
      const repeat = invoke("reports.refresh", { docId });
      expect(await invoke("reports.results", { docId, blockId: "t" })).toMatchObject({
        value: {
          state: "ready",
          results: {
            main: {
              rows: [
                [2023, 5],
                [2024, 20],
              ],
            },
          },
        },
      });
      gate.resolve();
      for (const request of [refresh, repeat]) {
        expect(await request).toMatchObject({ value: { refreshed: true, failedBlockIds: ["x"] } });
      }
      expect(await invoke("reports.results", { docId, blockId: "t" })).toMatchObject({
        value: {
          state: "ready",
          results: {
            main: {
              rows: [
                [2023, 105],
                [2024, 120],
              ],
            },
          },
        },
      });
      expect(await invoke("reports.results", { docId, blockId: "x" })).toMatchObject({
        ok: false,
        error: { code: "invalid_query" },
      });
    });
    expect(screen.getByText(/Last refresh .*1 block with errors/)).toBeTruthy();
  });

  test("unavailable and all-block failures have named command outcomes", async () => {
    api(editor, { blocks: [] });
    renderApp(`/reports/${REPORT}/edit`);
    await screen.findByRole("textbox", { name: "Report name" });
    expect(refreshButton().getAttribute("aria-disabled")).toBe("true");
    expect(await invoke("reports.refresh", { docId })).toMatchObject({
      ok: false,
      error: { code: "no_ready_blocks" },
    });
    cleanup();
    api(viewer, tableDef, {
      [batchRoute]: ({ body }: { body: QueryBatchRequest }) => ({
        body: { ...refreshBody(body), outcomes: [invalidOutcome] },
      }),
    });
    renderApp(`/reports/${REPORT}`);
    await screen.findByRole("button", { name: "2024" });
    await act(async () => {
      expect(await invoke("reports.refresh", { docId })).toMatchObject({
        ok: false,
        error: { code: "no_blocks_refreshed", details: { failedBlockIds: ["t"] } },
      });
    });
    expect(screen.getByText(/No blocks refreshed/)).toBeTruthy();
    expect(screen.queryByText(/^Last refresh/)).toBeNull();
  });

  test("aggregate errors name the largest block and preserve results and refresh time", async () => {
    let overflow = false;
    api(viewer, refreshDef, {
      [batchRoute]: ({ body }: { body: QueryBatchRequest }) =>
        overflow
          ? {
              status: 422,
              body: {
                error: {
                  code: "batch_result_too_large",
                  message: "Too large",
                  details: { limitBytes: 128 * 1024 * 1024, largest: [{ index: 1 }] },
                },
              },
            }
          : {
              body: {
                ...refreshBody(body),
                completedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
              },
            },
    });
    renderApp(`/reports/${REPORT}`);
    await screen.findByRole("button", { name: "2024" });
    fireEvent.click(refreshButton());
    await screen.findByText("Last refresh 10 min ago");
    overflow = true;
    fireEvent.click(refreshButton());
    await screen.findByText(/128 MB.*Largest blocks: Breakdown.*Use filters or row limits/);
    expect(screen.getByText("Last refresh 10 min ago")).toBeTruthy();
    expect(
      within(screen.getByRole("region", { name: "Breakdown" })).getByRole("cell", { name: "125" }),
    ).toBeTruthy();
  });

  test("shares the visible editor and keeps concurrent inserts and undo separate", async () => {
    api(editor, { blocks: [] });
    renderApp(`/reports/${REPORT}/edit`);
    const name = await screen.findByRole("textbox", { name: "Report name" });
    fireEvent.change(name, { target: { value: "User's draft" } });
    await act(async () => {
      expect(await invoke("tables.add", { docId, fieldIds: ["missing"] })).toMatchObject({
        ok: false,
        error: { code: "invalid_field" },
      });
      const results = await Promise.all([
        invoke("tables.add", { docId, fieldIds: ["d:cat", "m:qty"] }),
        invoke("tables.add", { docId, fieldIds: ["d:year"] }),
      ]);
      expect(results).toEqual([
        { ok: true, value: { blockId: "b1" } },
        { ok: true, value: { blockId: "b2" } },
      ]);
      expect(await invoke("reports.inspectDraft", { docId })).toMatchObject({
        ok: true,
        value: { dirty: true, name: "User's draft", def: { blocks: [{ id: "b1" }, { id: "b2" }] } },
      });
    });
    fireEvent.click(
      within(screen.getByRole("toolbar", { name: "Quick access" })).getByRole("button", {
        name: "Undo",
      }),
    );
    expect(await invoke("reports.inspectDraft", { docId })).toMatchObject({
      ok: true,
      value: { name: "User's draft", def: { blocks: [{ id: "b1" }] } },
    });
  });

  test("only one same-tick insert fills the final slot", async () => {
    api(editor, {
      blocks: Array.from({ length: MAX_TAB_BLOCKS - 1 }, (_, i) => ({
        id: `b${i + 1}`,
        type: "table",
      })),
    });
    renderApp(`/reports/${REPORT}/edit`);
    await screen.findByRole("textbox", { name: "Report name" });
    await act(async () => {
      const results = await Promise.all([
        invoke("tables.add", { docId }),
        invoke("tables.add", { docId }),
      ]);
      expect(results).toMatchObject([
        { ok: true, value: { blockId: `b${MAX_TAB_BLOCKS}` } },
        { ok: false, error: { code: "block_limit" } },
      ]);
    });
  });
});

test("a command rename has its own undo step and edits keep the selected part", async () => {
  api(editor, tableDef);
  renderApp(`/reports/${REPORT}/edit`);
  const invoke = (command: string, input: object) =>
    browserCommands.facade.invoke(command, { docId: `report:${REPORT}`, ...input });
  const name = await screen.findByRole("textbox", { name: "Report name" });
  fireEvent.change(name, { target: { value: "Human edit" } });
  await act(async () => {
    expect(await invoke("reports.setMetadata", { name: "Agent edit" })).toMatchObject({ ok: true });
    await invoke("reports.undo", {});
    expect(await invoke("reports.inspectDraft", {})).toMatchObject({
      value: { name: "Human edit" },
    });
    await invoke("reports.select", { blockId: "t", part: { kind: "column", field: "d:year" } });
    expect(
      await invoke("columns.setProperties", {
        blockId: "t",
        fieldId: "m:qty",
        properties: { width: 160 },
      }),
    ).toMatchObject({ ok: true });
    expect(await invoke("reports.inspectDraft", {})).toMatchObject({
      value: { selection: { blockId: "t", part: { kind: "column", field: "d:year" } } },
    });
    expect(await invoke("reports.setLayout", { mode: "grid" })).toMatchObject({
      value: { mode: "grid" },
    });
    expect(
      await invoke("blocks.setGeometry", { blockId: "t", geometry: { x: 1, y: 1, w: 4, h: 3 } }),
    ).toMatchObject({ value: { x: 1, y: 1, w: 4, h: 3 } });
    expect(await invoke("reports.setLayout", { mode: "free", snap: false })).toMatchObject({
      value: { mode: "free" },
    });
    expect(
      await invoke("blocks.setGeometry", {
        blockId: "t",
        geometry: { x: 24, y: 24, w: 300, h: 200 },
      }),
    ).toMatchObject({ value: { x: 24, y: 24, w: 300, h: 200 } });
    expect(
      await browserCommands.facade.invoke("tables.add", { docId: "report:stale" }),
    ).toMatchObject({
      ok: false,
      error: { code: "target_changed" },
    });
  });
});

test("the command API returns stale save details and the UI can keep the draft", async () => {
  api(editor, tableDef, {
    [`PUT /api/reports/${REPORT}`]: {
      status: 409,
      body: { error: { code: "stale_revision", message: "Another editor saved" } },
    },
  });
  renderApp(`/reports/${REPORT}/edit`);
  const name = await screen.findByRole("textbox", { name: "Report name" });
  fireEvent.change(name, { target: { value: "Keep this" } });
  const facade = browserCommands.facade;
  await act(async () => {
    expect(await facade.invoke("reports.save", { docId: `report:${REPORT}` })).toMatchObject({
      ok: false,
      error: {
        code: "stale_revision",
        details: { state: "pending", operationId: expect.any(String) },
      },
    });
  });
  fireEvent.click(await screen.findByRole("button", { name: "Keep editing" }));
  expect(await facade.invoke("reports.inspectDraft", { docId: `report:${REPORT}` })).toMatchObject({
    value: { name: "Keep this", dirty: true },
  });
});

test("preview reads return superseded after an intervening draft edit", async () => {
  let release: (() => void) | undefined;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  api(editor, tableDef, {
    [`POST /api/models/${MODEL}/query`]: async ({ body }: { body: { spec: QuerySpec } }) => {
      await wait;
      return { body: fakeQuery(body.spec) };
    },
  });
  renderApp(`/reports/${REPORT}/edit`);
  await screen.findByRole("textbox", { name: "Report name" });
  const facade = browserCommands.facade;
  const docId = `report:${REPORT}`;
  await act(async () => {
    const pending = facade.invoke("reports.results", { docId, blockId: "t" });
    await facade.invoke("reports.setFilters", {
      docId,
      filters: [{ id: "cat", field: "d:cat", op: "eq", values: ["Toys"] }],
    });
    release?.();
    expect(await pending).toMatchObject({ ok: true, value: { state: "superseded" } });
    expect(await facade.invoke("reports.results", { docId, blockId: "t" })).toMatchObject({
      ok: true,
      value: { state: "ready", results: { main: { rows: expect.any(Array) } } },
    });
  });
});

test("chart inserts from the ribbon and browser commands declare the Automatic preset", async () => {
  api(editor, { blocks: [] });
  renderApp(`/reports/${REPORT}/edit`);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("tab", { name: /^Insert$/ }));
  await user.click(screen.getByRole("button", { name: /^Chart$/ }));
  const picker = await screen.findByRole("dialog", { name: "Insert chart" });
  await user.click(within(picker).getByRole("button", { name: "Candlestick" }));
  await user.click(within(picker).getByRole("button", { name: "Insert chart" }));

  const facade = browserCommands.facade;
  const docId = `report:${REPORT}`;
  await act(async () => {
    expect(await facade.invoke("charts.add", { docId, template: "map" })).toMatchObject({
      ok: true,
    });
  });
  const chartConfig = { version: 1, templateRevision: 1, preset: "automatic" };
  expect(await facade.invoke("reports.inspectDraft", { docId })).toMatchObject({
    ok: true,
    value: {
      def: {
        blocks: [
          { type: "chart", chart: "candlestick", chartConfig },
          { type: "chart", chart: "map", chartConfig },
        ],
      },
    },
  });
});

test("saving after undo restores an unversioned chart explicitly as Legacy", async () => {
  const oldChart = {
    id: "old",
    type: "chart" as const,
    chart: "column" as const,
    category: "d:year",
    measures: ["m:qty"],
  };
  let revision = 1;
  const calls = api(
    editor,
    { blocks: [oldChart] },
    {
      [`PUT /api/reports/${REPORT}`]: ({
        body,
      }: {
        body: { definition: ReportDefinitionInput };
      }) => ({
        body: reportBody(body.definition, ++revision),
      }),
    },
  );
  renderApp(`/reports/${REPORT}/edit`);
  await screen.findByRole("textbox", { name: "Report name" });
  const facade = browserCommands.facade;
  const docId = `report:${REPORT}`;
  await act(async () => {
    expect(await facade.invoke("blocks.remove", { docId, blockId: "old" })).toMatchObject({
      ok: true,
    });
    expect(await facade.invoke("reports.save", { docId })).toMatchObject({
      ok: true,
      value: { revision: 2 },
    });
  });
  const undo = screen.getAllByRole("button", { name: /^Undo$/ })[0];
  if (!undo) throw new Error("Missing Undo button");
  fireEvent.click(undo);
  await act(async () => {
    expect(await facade.invoke("reports.inspectDraft", { docId })).toMatchObject({
      ok: true,
      value: { def: { blocks: [oldChart] }, dirty: true },
    });
    expect(await facade.invoke("reports.save", { docId })).toMatchObject({
      ok: true,
      value: { revision: 3 },
    });
  });
  expect(calls.filter((c) => c.method === "PUT").map((c) => c.body)).toMatchObject([
    { revision: 1, chartWriteVersion: 1, definition: { blocks: [] } },
    {
      revision: 2,
      chartWriteVersion: 1,
      definition: {
        blocks: [
          {
            ...oldChart,
            chartConfig: { version: 1, templateRevision: 1, preset: "legacy" },
          },
        ],
      },
    },
  ]);
});

test("saving a draft snapshot leaves edits made during the save unsaved", async () => {
  const release = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  api(editor, tableDef, {
    [`PUT /api/reports/${REPORT}`]: async () => {
      started.resolve();
      await release.promise;
      return { body: { report: { ...reportBody(tableDef, 2).report, name: "Saving this" } } };
    },
  });
  renderApp(`/reports/${REPORT}/edit`);
  const name = await screen.findByRole("textbox", { name: "Report name" });
  fireEvent.change(name, { target: { value: "Saving this" } });
  const facade = browserCommands.facade;
  const docId = `report:${REPORT}`;
  await act(async () => {
    const save = facade.invoke("reports.save", { docId });
    await started.promise;
    expect(
      await facade.invoke("reports.setMetadata", { docId, name: "Still a draft" }),
    ).toMatchObject({ ok: true });
    release.resolve();
    expect(await save).toMatchObject({ ok: true, value: { revision: 2, name: "Saving this" } });
    expect(await facade.invoke("reports.inspectDraft", { docId })).toMatchObject({
      value: { name: "Still a draft", revision: 2, dirty: true },
    });
  });
});

test("advanced chart options apply atomically and leave query inputs and undo intact", async () => {
  const calls = api(editor, {
    blocks: [{ id: "c", type: "chart", category: "d:year", measures: ["m:qty"], title: "Trend" }],
  });
  const user = userEvent.setup();
  renderApp(`/reports/${REPORT}/edit`);
  const block = await screen.findByRole("group", { name: "Trend (chart)" });
  await within(block).findByRole("figure", { name: "Trend" });
  await user.click(block);
  await user.click(screen.getByRole("button", { name: "Advanced" }));
  await user.click(await screen.findByRole("button", { name: "JSON" }));
  const text = screen.getByLabelText("Option overrides");
  const facade = browserCommands.facade;
  const docId = `report:${REPORT}`;
  fireEvent.change(text, { target: { value: '{"unknownOption":1}' } });
  await user.click(screen.getByRole("button", { name: "Apply" }));
  await screen.findByText(/Unknown chart option path/);
  expect(await facade.invoke("reports.inspectDraft", { docId })).toMatchObject({
    ok: true,
    value: { dirty: false },
  });

  fireEvent.change(text, { target: { value: '{"backgroundColor":"#ffffff","animation":false}' } });
  await user.click(screen.getByRole("button", { name: "Apply" }));
  await waitFor(async () =>
    expect(await facade.invoke("reports.inspectDraft", { docId })).toMatchObject({
      ok: true,
      value: {
        dirty: true,
        def: {
          blocks: [
            {
              chartConfig: {
                preset: "legacy",
                overrides: { backgroundColor: "#ffffff", animation: false },
              },
            },
          ],
        },
      },
    }),
  );
  await waitFor(() => expect(queries(calls)).toHaveLength(1));
  await user.click(screen.getByRole("button", { name: /^Tree$/ }));
  await user.type(screen.getByLabelText("Search chart options"), "tooltip.appendTo");
  const protectedPath = await screen.findByRole("button", { name: /^tooltip\.appendTo$/ });
  protectedPath.focus();
  await user.keyboard("{Enter}");
  const policy = await waitFor(() => {
    const detail = document.querySelector('[data-option-availability="unavailable"]');
    if (!detail) throw new Error("The protected option has no availability reason");
    return detail;
  });
  expect(policy.getAttribute("data-option-reason")).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByLabelText("Value (JSON)"));
  fireEvent.change(screen.getByLabelText("Option path"), {
    target: { value: "xAxis[0].axisLabel.fontSize" },
  });
  fireEvent.change(screen.getByLabelText("Component ID"), { target: { value: "category-axis" } });
  fireEvent.change(screen.getByLabelText("Value (JSON)"), { target: { value: "14" } });
  await user.click(screen.getByRole("button", { name: "Set draft value" }));
  await user.click(screen.getByRole("button", { name: /^JSON$/ }));
  expect(
    JSON.parse((screen.getByLabelText("Option overrides") as HTMLTextAreaElement).value),
  ).toMatchObject({
    xAxis: [{ id: "category-axis", axisLabel: { fontSize: 14 } }],
  });
  await user.click(screen.getByRole("button", { name: "Discard draft" }));
  await user.click(screen.getByRole("button", { name: "Reset options" }));
  await waitFor(async () =>
    expect(await facade.invoke("reports.inspectDraft", { docId })).toMatchObject({
      ok: true,
      value: { def: { blocks: [{ chartConfig: { preset: "legacy" } }] } },
    }),
  );
  await act(async () => {
    expect(await facade.invoke("reports.undo", { docId })).toMatchObject({ ok: true });
    expect(await facade.invoke("reports.undo", { docId })).toMatchObject({ ok: true });
  });
  expect(await facade.invoke("reports.inspectDraft", { docId })).toMatchObject({
    ok: true,
    value: { dirty: false },
  });
});

test("chart appearance changes renderer and resets presets independently without a query", async () => {
  const calls = api(editor, {
    blocks: [{ id: "c", type: "chart", category: "d:year", measures: ["m:qty"], title: "Trend" }],
  });
  const user = userEvent.setup();
  renderApp(`/reports/${REPORT}/edit`);
  const block = await screen.findByRole("group", { name: "Trend (chart)" });
  const chart = await within(block).findByRole("figure", { name: "Trend" });
  await user.click(block);
  await user.click(screen.getByRole("button", { name: "Appearance" }));
  await user.selectOptions(screen.getByLabelText("Preset"), "orchid");
  await user.selectOptions(screen.getByLabelText("Renderer"), "svg");
  await waitFor(() => expect(chart.querySelector('[data-chart-renderer="svg"]')).toBeTruthy());
  await user.click(screen.getByRole("button", { name: "Reset preset" }));
  expect((screen.getByLabelText("Preset") as HTMLSelectElement).value).toBe("automatic");
  expect((screen.getByLabelText("Renderer") as HTMLSelectElement).value).toBe("svg");
  await act(async () => {
    expect(
      await browserCommands.facade.invoke("reports.undo", { docId: `report:${REPORT}` }),
    ).toMatchObject({ ok: true });
  });
  expect((screen.getByLabelText("Preset") as HTMLSelectElement).value).toBe("orchid");
  expect((screen.getByLabelText("Renderer") as HTMLSelectElement).value).toBe("svg");
  expect(queries(calls)).toHaveLength(1);
});

test("named chart role bindings preserve their slots when reordered by a browser command", async () => {
  api(editor, {
    blocks: [
      {
        id: "c",
        type: "chart",
        chart: "mixed",
        title: "Mix",
        bindings: {
          category: [{ id: "categories", field: "d:cat" }],
          values: [
            { id: "quantity", field: "m:qty" },
            { id: "price", field: "m:price" },
          ],
        },
      },
    ],
  });
  renderApp(`/reports/${REPORT}/edit`);
  await screen.findByRole("group", { name: "Mix (chart)" });
  const facade = browserCommands.facade;
  const docId = `report:${REPORT}`;
  expect(
    await facade.invoke("blocks.setFields", {
      docId,
      blockId: "c",
      fields: { bindings: { category: ["d:cat", "d:year"] } },
    }),
  ).toMatchObject({ ok: false, error: { message: "Category accepts up to 1 fields." } });
  expect(await facade.invoke("reports.inspectDraft", { docId })).toMatchObject({
    ok: true,
    value: { dirty: false },
  });
  await act(async () => {
    expect(
      await facade.invoke("blocks.setFields", {
        docId,
        blockId: "c",
        fields: { bindings: { values: ["m:price", "m:qty"] } },
      }),
    ).toMatchObject({
      ok: true,
      value: {
        bindings: {
          values: [
            { id: "price", field: "m:price" },
            { id: "quantity", field: "m:qty" },
          ],
        },
      },
    });
    expect(await facade.invoke("reports.undo", { docId })).toMatchObject({ ok: true });
  });
  expect(await facade.invoke("reports.inspectDraft", { docId })).toMatchObject({
    ok: true,
    value: { dirty: false },
  });
});

test("chart conversion keeps compatible appearance and its exact prior definition is undoable", async () => {
  api(editor, {
    blocks: [
      {
        id: "c",
        type: "chart",
        chart: "column",
        title: "Trend",
        category: "d:year",
        measures: ["m:qty"],
        limit: 5,
        chartConfig: {
          version: 1,
          templateRevision: 1,
          preset: "orchid",
          overrides: { xAxis: [{ id: "category-axis", show: false }], backgroundColor: "#ffffff" },
        },
      },
    ],
  });
  renderApp(`/reports/${REPORT}/edit`);
  await screen.findByRole("group", { name: "Trend (chart)" });
  const facade = browserCommands.facade;
  const docId = `report:${REPORT}`;
  const before = await facade.invoke("reports.inspectDraft", { docId });
  await act(async () => {
    expect(
      await facade.invoke("blocks.convert", { docId, blockId: "c", type: "gauge" }),
    ).toMatchObject({
      ok: true,
      value: {
        block: {
          chart: "gauge",
          chartConfig: { preset: "orchid", overrides: { backgroundColor: "#ffffff" } },
        },
        dropped: ["Year", "chart option xAxis", "top 5"],
      },
    });
    expect(await facade.invoke("reports.undo", { docId })).toMatchObject({ ok: true });
  });
  expect(await facade.invoke("reports.inspectDraft", { docId })).toMatchObject({
    ok: true,
    value: { def: before.ok ? (before.value as { def: unknown }).def : null, dirty: false },
  });
});

test("advanced Tree and JSON preserve component siblings and scalar settings", async () => {
  api(editor, {
    blocks: [{ id: "c", type: "chart", category: "d:year", measures: ["m:qty"], title: "Trend" }],
  });
  const user = userEvent.setup();
  renderApp(`/reports/${REPORT}/edit`);
  const block = await screen.findByRole("group", { name: "Trend (chart)" });
  await user.click(block);
  await user.click(screen.getByRole("button", { name: "Advanced" }));
  await user.click(await screen.findByRole("button", { name: /^JSON$/ }));
  fireEvent.change(screen.getByLabelText("Option overrides"), {
    target: {
      value: JSON.stringify({
        xAxis: [
          { id: "category-axis", show: false },
          { id: "outer", position: "top" },
        ],
        yAxis: { id: "value-axis", min: 0 },
        media: [{ query: { maxWidth: 360 }, option: { yAxis: { id: "value-axis", show: false } } }],
      }),
    },
  });
  await user.click(screen.getByRole("button", { name: /^Tree$/ }));
  for (const [path, id] of [
    ["xAxis.axisLabel.fontSize", "outer"],
    ["yAxis[0].axisLabel.fontSize", "value-axis"],
    ["media[0].option.yAxis[0].axisLabel.fontSize", "value-axis"],
  ]) {
    fireEvent.change(screen.getByLabelText("Option path"), { target: { value: path } });
    fireEvent.change(screen.getByLabelText("Component ID"), { target: { value: id } });
    fireEvent.change(screen.getByLabelText("Value (JSON)"), { target: { value: "14" } });
    await user.click(screen.getByRole("button", { name: "Set draft value" }));
  }
  await user.click(screen.getByRole("button", { name: /^JSON$/ }));
  expect(
    JSON.parse((screen.getByLabelText("Option overrides") as HTMLTextAreaElement).value),
  ).toEqual({
    xAxis: [
      { id: "category-axis", show: false },
      { id: "outer", position: "top", axisLabel: { fontSize: 14 } },
    ],
    yAxis: [{ id: "value-axis", min: 0, axisLabel: { fontSize: 14 } }],
    media: [
      {
        query: { maxWidth: 360 },
        option: { yAxis: [{ id: "value-axis", show: false, axisLabel: { fontSize: 14 } }] },
      },
    ],
  });
});

test("formatting commands set, read, reorder and clear with the editor's validation and undo", async () => {
  api(editor, {
    blocks: [
      { id: "t", type: "table", columns: ["d:cat", "m:qty"] },
      { id: "x", type: "crosstab", rows: ["d:cat"], measures: ["m:qty"] },
    ],
  });
  renderApp(`/reports/${REPORT}/edit`);
  await screen.findByRole("group", { name: /\(table\)$/ });
  const docId = `report:${REPORT}`;
  const run = async (id: string, input: object) => {
    let out: unknown;
    await act(async () => {
      out = await browserCommands.facade.invoke(id, { docId, ...input });
    });
    return out;
  };
  const at = { blockId: "t", fieldId: "m:qty" };
  const rule = { op: "lt", values: [0], tone: "negative", icon: "down", note: "Loss" };
  expect(await run("formatting.inspect", at)).toEqual({ ok: true, value: null });
  expect(
    await run("formatting.setRules", { ...at, rules: [rule, { ...rule, op: "gt", values: [9] }] }),
  ).toMatchObject({
    ok: true,
    value: {
      rules: [
        { id: "r1", op: "lt" },
        { id: "r2", op: "gt" },
      ],
    },
  });
  expect(await run("formatting.reorderRules", { ...at, ruleIds: ["r2"] })).toMatchObject({
    ok: false,
    error: { code: "invalid_input" },
  });
  expect(await run("formatting.reorderRules", { ...at, ruleIds: ["r2", "r1"] })).toMatchObject({
    value: { rules: [{ id: "r2" }, { id: "r1" }] },
  });
  expect(await run("formatting.setScale", { ...at, scale: { scheme: "blue" } })).toMatchObject({
    value: { rules: [{}, {}], scale: { scheme: "blue" } },
  });
  await run("reports.undo", {});
  expect(await run("formatting.inspect", at)).not.toHaveProperty("value.scale");

  // The same refusals as the editor and save.
  for (const bad of [
    { ...rule, icon: undefined },
    { ...rule, tone: "#ff0000" },
    { ...rule, color: "#ff0000" },
    { ...rule, values: [] },
  ])
    expect(await run("formatting.setRules", { ...at, rules: [bad] })).toMatchObject({ ok: false });
  const text = { blockId: "t", fieldId: "d:cat" };
  expect(await run("formatting.setRules", { ...text, rules: [rule] })).toMatchObject({
    ok: false,
    error: { code: "invalid_report" },
  });
  expect(await run("formatting.setScale", { ...text, scale: { scheme: "blue" } })).toMatchObject({
    ok: false,
    error: { code: "invalid_report" },
  });
  expect(
    await run("formatting.setRules", { ...at, rules: [rule], includeTotals: true }),
  ).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  expect(await run("formatting.inspect", { blockId: "x", fieldId: "d:cat" })).toMatchObject({
    ok: false,
    error: { code: "not_found" },
  });

  const measure = { blockId: "x", fieldId: "m:qty" };
  expect(
    await run("formatting.setRules", { ...measure, rules: [rule], includeTotals: true }),
  ).toMatchObject({ ok: true, value: { includeTotals: true } });
  // Formatting leaves with its measure.
  await run("blocks.setFields", { blockId: "x", fields: { measures: ["m:price"] } });
  expect(await run("reports.inspectDraft", {})).toMatchObject({ value: { problems: [] } });
  expect(await run("formatting.clear", at)).toEqual({ ok: true, value: null });
  expect(await run("formatting.inspect", at)).toEqual({ ok: true, value: null });
});

test("value format commands set crosstab field formats, refuse bad patterns, and undo", async () => {
  api(editor, {
    blocks: [{ id: "x", type: "crosstab", rows: ["d:cat"], measures: ["m:qty"], title: "X" }],
  });
  renderApp(`/reports/${REPORT}/edit`);
  const x = await screen.findByRole("group", { name: /\(crosstab\)$/ });
  await waitFor(() => expect(x.querySelectorAll("td").length).toBeGreaterThan(0));
  const docId = `report:${REPORT}`;
  const run = async (id: string, input: object) => {
    let out: unknown;
    await act(async () => {
      out = await browserCommands.facade.invoke(id, { docId, ...input });
    });
    return out;
  };
  const at = { blockId: "x", fieldId: "m:qty" };
  const eur = { kind: "currency", currency: "EUR", decimals: 0 };
  expect(await run("blocks.setFieldFormat", { ...at, format: eur })).toMatchObject({
    ok: true,
    value: { fieldFormats: { "m:qty": eur } },
  });
  await waitFor(() =>
    expect([...x.querySelectorAll("td")].map((td) => td.textContent)).toContain("€15"),
  );
  const bad = await run("blocks.setFieldFormat", {
    ...at,
    format: { kind: "custom", pattern: "0 units" },
  });
  expect(bad).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  expect(JSON.stringify(bad)).toContain('Put text such as \\"u\\" in double quotes');
  expect(
    await run("blocks.setFieldFormat", { ...at, fieldId: "d:year", format: eur }),
  ).toMatchObject({ ok: false, error: { code: "not_found" } });
  await run("reports.undo", {});
  await waitFor(() =>
    expect([...x.querySelectorAll("td")].map((td) => td.textContent)).not.toContain("€15"),
  );
  expect(JSON.stringify(browserCommands.facade.help("blocks.setFieldFormat"))).toContain(
    "Custom patterns are an Excel subset",
  );
});
