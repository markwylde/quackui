import { afterEach, describe, expect, test } from "bun:test";
import type { Folder, ModelDefinition, Schedule, User } from "@quackui/shared";
import { ReportDefinitionSchema } from "@quackui/shared";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { browserCommands } from "./browser/commands";
import { admin, healthReady, mockApi, renderApp, viewer } from "./test/utils";

afterEach(() => cleanup());

const MODEL = "44444444-4444-4444-8444-444444444444";
const editor: User = {
  ...admin,
  id: "00000000-0000-4000-8000-000000000003",
  role: "editor",
  displayName: "Ed",
};
const uuid = (n: number) => `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;
const MINE = uuid(1);
const SALES = uuid(2);
const EMEA = uuid(3);
const PUBLIC = uuid(4);
const OTHERS = uuid(5);
const R_EMEA = uuid(11);
const R_PUBLIC = uuid(12);
const R_MINE = uuid(13);
const G_EVERYONE = uuid(21);
const G_FINANCE = uuid(22);

const folder = (over: Partial<Folder> & Pick<Folder, "id" | "name">): Folder => ({
  parentId: null,
  kind: "shared",
  owner: null,
  permission: "view",
  canManage: false,
  canCreate: false,
  reportCount: 0,
  ...over,
});
/** An editor's folders: Sales (view) with EMEA (edit) inside; Public, whose parent HR is hidden. */
const folders: Folder[] = [
  folder({
    id: MINE,
    name: "My reports",
    kind: "private",
    owner: { id: editor.id, displayName: "Ed", disabled: false },
    permission: "edit",
    canCreate: true,
    reportCount: 1,
  }),
  folder({ id: SALES, name: "Sales", reportCount: 0 }),
  folder({
    id: EMEA,
    name: "EMEA",
    parentId: SALES,
    permission: "edit",
    canCreate: true,
    canManage: false,
    reportCount: 1,
  }),
  folder({ id: PUBLIC, name: "Public", reportCount: 1 }),
];

const model: ModelDefinition = {
  tables: [],
  dimensions: [],
  measures: [],
  joins: [],
  hierarchies: [],
};
const modelSummary = (grantCount?: number) => ({
  id: MODEL,
  name: "Retail",
  description: null,
  currentVersion: 1,
  status: "ok",
  sources: [],
  ...(grantCount === undefined ? {} : { grantCount }),
  updatedAt: "2026-01-01T00:00:00.000Z",
  createdAt: "2026-01-01T00:00:00.000Z",
});
const modelDetail = (grantCount?: number) => ({
  model: modelSummary(grantCount),
  version: {
    version: 1,
    definition: model,
    sources: [],
    createdBy: null,
    createdAt: "2026-01-01T00:00:00.000Z",
  },
  changes: [],
  problems: [],
});
const report = (
  id: string,
  name: string,
  f: { id: string; name: string },
  permission: "view" | "edit",
) => ({
  id,
  name,
  description: null,
  model: { id: MODEL, name: "Retail" },
  folder: f,
  permission,
  blockCount: 0,
  revision: 1,
  createdBy: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedBy: null,
  updatedAt: "2026-01-01T00:00:00.000Z",
});
const emea = report(R_EMEA, "EMEA pipeline", { id: EMEA, name: "EMEA" }, "edit");
const holiday = report(R_PUBLIC, "Holiday calendar", { id: PUBLIC, name: "Public" }, "view");
const scratch = report(R_MINE, "Scratch", { id: MINE, name: "My reports" }, "edit");
const reports = [emea, holiday, scratch];
const detail = (r: (typeof reports)[number]) => ({
  report: { ...r, definition: ReportDefinitionSchema.parse({ blocks: [] }), modelVersion: 1 },
});
const groups = [
  {
    id: G_EVERYONE,
    name: "Everyone",
    builtin: true,
    memberCount: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: G_FINANCE,
    name: "Finance",
    builtin: false,
    memberCount: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
  },
];

function api(user: User, extra: Parameters<typeof mockApi>[0] = {}) {
  return mockApi({
    "GET /api/auth/me": { body: { user } },
    "GET /api/health": healthReady,
    "GET /api/folders": { body: { folders } },
    "GET /api/reports": ({ search }) => {
      // The server's search, by name only here.
      const q = new URLSearchParams(search ?? "").get("q")?.toLowerCase();
      return {
        body: { reports: q ? reports.filter((r) => r.name.toLowerCase().includes(q)) : reports },
      };
    },
    "GET /api/models": { body: { models: [modelSummary()] } },
    [`GET /api/models/${MODEL}`]: { body: modelDetail() },
    ...Object.fromEntries(reports.map((r) => [`GET /api/reports/${r.id}`, { body: detail(r) }])),
    ...Object.fromEntries(
      reports.map((r) => [`GET /api/reports/${r.id}/schedules`, { body: { schedules: [] } }]),
    ),
    "GET /api/runs": { body: { runs: [], next: null } },
    ...extra,
  });
}

const tree = () => screen.getByRole("navigation", { name: "Folders" });
const preview = () => screen.getByRole("complementary", { name: "Preview" });
const rowNames = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((r) => r.getAttribute("aria-label"));

describe("File › Reports folders", () => {
  test("the tree shows visible folders only; a folder under a hidden parent is a top entry", async () => {
    api(editor);
    renderApp("/reports");
    await screen.findByRole("row", { name: "EMEA pipeline" });
    const t = tree();
    for (const name of ["All reports", "My reports", "Sales", "EMEA", "Public"])
      expect(within(t).getByRole("button", { name })).toBeTruthy();
    // Nothing about Public's hidden parent shows.
    expect(within(t).queryByText("HR")).toBeNull();
    const top = within(t)
      .getByRole("heading", { name: "Shared" })
      .parentElement?.querySelector("ul") as HTMLElement;
    const topNames = [...top.children].map((li) =>
      li.querySelector("button[aria-current], button[title]")?.getAttribute("title"),
    );
    expect(topNames).toEqual(["Public", "Sales"]);
    // EMEA sits inside Sales, one level in, and can be collapsed.
    await userEvent.click(within(t).getByRole("button", { name: "Collapse Sales" }));
    expect(within(t).queryByRole("button", { name: "EMEA" })).toBeNull();
  });

  test("a folder lists its own reports; search covers every folder and shows each one's folder", async () => {
    api(editor);
    const user = userEvent.setup();
    const { router } = renderApp("/reports");
    await screen.findByRole("row", { name: "EMEA pipeline" });
    expect(rowNames()).toEqual(["EMEA pipeline", "Holiday calendar", "Scratch"]);
    await user.click(within(tree()).getByRole("button", { name: "EMEA" }));
    await waitFor(() => expect(rowNames()).toEqual(["EMEA pipeline"]));
    expect(router.state.location.search).toContain(`folder=${EMEA}`);

    await user.type(screen.getByLabelText("Search reports"), "holiday");
    await waitFor(() => expect(rowNames()).toEqual(["Holiday calendar"]));
    expect(screen.getByText("Showing all folders")).toBeTruthy();
    const row = screen.getByRole("row", { name: "Holiday calendar" });
    expect(within(row).getByText("Public")).toBeTruthy();
    await user.clear(screen.getByLabelText("Search reports"));
    await user.type(screen.getByLabelText("Search reports"), "pipeline");
    // The server answers the search once typing settles.
    expect(
      within(await screen.findByRole("row", { name: "EMEA pipeline" })).getByText("Sales / EMEA"),
    ).toBeTruthy();
  });

  test("Move is offered only on reports the user can edit, and names the target", async () => {
    const calls = api(editor, {
      [`POST /api/reports/${R_MINE}/move`]: {
        body: detail({ ...scratch, folder: { id: EMEA, name: "EMEA" } }),
      },
    });
    const user = userEvent.setup();
    renderApp(`/reports?selected=${R_PUBLIC}`);
    await screen.findByRole("row", { name: "Holiday calendar" });
    // View only: Open, Run now and Duplicate, but no Edit, Move or Delete.
    expect(within(preview()).getByRole("button", { name: "Duplicate" })).toBeTruthy();
    for (const name of ["Edit", "Move", "Delete"])
      expect(within(preview()).queryByRole("button", { name })).toBeNull();

    await user.click(screen.getByRole("row", { name: "Scratch" }));
    await user.click(within(preview()).getByRole("button", { name: "Move" }));
    const dialog = await screen.findByRole("dialog");
    const select = within(dialog).getByLabelText("Move to") as HTMLSelectElement;
    // Only folders the user can edit, and not the one it's in.
    expect([...select.options].map((o) => o.textContent)).toEqual(["Sales / EMEA"]);
    expect(
      within(dialog).getByText(/People who can view Sales \/ EMEA and use Retail/),
    ).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Move report" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.find((c) => c.path.endsWith("/move"))?.body).toEqual({ folderId: EMEA });
  });

  test("duplicating a view-only report defaults to My reports", async () => {
    const calls = api(editor, {
      [`POST /api/reports/${R_PUBLIC}/duplicate`]: {
        status: 201,
        body: detail({ ...scratch, id: uuid(14), name: "Holiday calendar (copy)" }),
      },
      [`GET /api/reports/${uuid(14)}`]: {
        body: detail({ ...scratch, id: uuid(14), name: "Holiday calendar (copy)" }),
      },
    });
    const user = userEvent.setup();
    renderApp(`/reports?selected=${R_PUBLIC}`);
    await screen.findByRole("row", { name: "Holiday calendar" });
    await user.click(within(preview()).getByRole("button", { name: "Duplicate" }));
    const dialog = await screen.findByRole("dialog");
    const select = within(dialog).getByLabelText("Save the copy in") as HTMLSelectElement;
    expect(select.value).toBe(MINE);
    expect([...select.options].map((o) => o.textContent)).toEqual(["My reports", "Sales / EMEA"]);
    await user.click(within(dialog).getByRole("button", { name: "Duplicate" }));
    expect(await screen.findByLabelText("Report name")).toBeTruthy();
    expect(calls.find((c) => c.path.endsWith("/duplicate"))?.body).toEqual({ folderId: MINE });
  });

  test("folder actions follow canCreate and canManage; a non-empty folder can't be deleted", async () => {
    const managed = folders.map((f) => (f.id === EMEA ? { ...f, canManage: true } : f));
    const calls = api(editor, {
      "GET /api/folders": { body: { folders: managed } },
      "POST /api/folders": {
        status: 201,
        body: { folder: folder({ id: uuid(6), name: "Q1", parentId: EMEA, permission: "edit" }) },
      },
      [`DELETE /api/folders/${EMEA}`]: {
        status: 409,
        body: { error: { code: "folder_not_empty", message: "Folder is not empty" } },
      },
    });
    const user = userEvent.setup();
    renderApp(`/reports?folder=${SALES}`);
    await screen.findByRole("heading", { name: "Sales", level: 2 });
    const list = () => screen.getByRole("region", { name: "Folder list" });
    // View on Sales: nothing to manage. Editors can't make top-level folders either.
    expect(within(list()).queryByRole("button", { name: /^New folder/ })).toBeNull();
    expect(within(list()).queryByRole("button", { name: "Rename Sales" })).toBeNull();
    expect(within(list()).queryByRole("button", { name: /Permissions/ })).toBeNull();
    await user.click(within(tree()).getByRole("button", { name: "All reports" }));
    expect(within(list()).queryByRole("button", { name: "New top-level folder" })).toBeNull();

    await user.click(within(tree()).getByRole("button", { name: "EMEA" }));
    await user.click(within(list()).getByRole("button", { name: "New folder in EMEA" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Name"), "Q1");
    await user.click(within(dialog).getByRole("button", { name: "Create folder" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.find((c) => c.method === "POST" && c.path === "/api/folders")?.body).toEqual({
      name: "Q1",
      parentId: EMEA,
    });

    await user.click(within(tree()).getByRole("button", { name: "EMEA" }));
    await user.click(within(list()).getByRole("button", { name: "Delete EMEA" }));
    const confirm = await screen.findByRole("dialog");
    await user.click(within(confirm).getByRole("button", { name: "Delete folder" }));
    expect((await screen.findByText(/This folder isn’t empty/)).textContent).toContain(
      "including anything you can’t see",
    );
  });

  test("admins also browse each user's private folders", async () => {
    const adminFolders = [
      ...folders.map((f) => ({ ...f, permission: "edit" as const, canManage: true })),
      folder({
        id: OTHERS,
        name: "My reports",
        kind: "private",
        owner: { id: viewer.id, displayName: "Vera Viewer", disabled: true },
        permission: "edit",
      }),
    ].map((f) =>
      f.id === MINE ? { ...f, owner: { id: admin.id, displayName: "A", disabled: false } } : f,
    );
    const veraReport = report(uuid(15), "Vera’s draft", { id: OTHERS, name: "My reports" }, "edit");
    api(admin, {
      "GET /api/folders": { body: { folders: adminFolders } },
      "GET /api/folders/private": {
        body: {
          folders: [
            {
              folder: adminFolders.at(-1),
              owner: { id: viewer.id, displayName: "Vera Viewer", email: "v@x.io", disabled: true },
              reportCount: 1,
            },
          ],
        },
      },
      "GET /api/reports": { body: { reports: [...reports, veraReport] } },
    });
    const user = userEvent.setup();
    renderApp("/reports");
    const people = await screen.findByRole("heading", { name: "People’s folders" });
    expect(people).toBeTruthy();
    await user.click(
      within(tree()).getByRole("button", { name: "Vera Viewer’s reports (disabled)" }),
    );
    await waitFor(() => expect(rowNames()).toEqual(["Vera’s draft"]));
    expect(within(preview()).getByRole("button", { name: "Move" })).toBeTruthy();
  });

  test("File › New files a report in the chosen folder, My reports by default", async () => {
    const calls = api(editor, {
      "POST /api/reports": { status: 201, body: detail(emea) },
    });
    const user = userEvent.setup();
    renderApp(`/new?kind=report&folder=${EMEA}`);
    const select = (await screen.findByLabelText("Folder")) as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe(EMEA));
    expect([...select.options].map((o) => o.textContent)).toEqual(["My reports", "Sales / EMEA"]);
    await user.type(screen.getByLabelText("Name"), "Pipeline");
    await waitFor(() =>
      expect((screen.getByLabelText("Model") as HTMLSelectElement).value).toBe(MODEL),
    );
    await user.click(screen.getByRole("button", { name: "Create report" }));
    await screen.findByLabelText("Report name");
    expect(calls.find((c) => c.method === "POST" && c.path === "/api/reports")?.body).toMatchObject(
      { name: "Pipeline", modelId: MODEL, folderId: EMEA },
    );
  });
});

describe("Permissions", () => {
  test("a folder's Permissions edits its own grants and shows inherited ones read-only", async () => {
    const adminFolders = folders.map((f) => ({
      ...f,
      permission: "edit" as const,
      canManage: true,
    }));
    const calls = api(admin, {
      "GET /api/folders": { body: { folders: adminFolders } },
      "GET /api/folders/private": { body: { folders: [] } },
      "GET /api/groups": { body: { groups } },
      [`GET /api/folders/${EMEA}/grants`]: {
        body: {
          grants: [{ groupId: G_FINANCE, groupName: "Finance", builtin: false, level: "view" }],
          inherited: [
            {
              groupId: G_EVERYONE,
              groupName: "Everyone",
              builtin: true,
              level: "view",
              from: { id: SALES, name: "Sales" },
            },
          ],
        },
      },
      [`PUT /api/folders/${EMEA}/grants`]: ({ body }) => ({
        body: { grants: [], inherited: [], echo: body },
      }),
    });
    const user = userEvent.setup();
    renderApp(`/reports?folder=${EMEA}`);
    await user.click(await screen.findByRole("button", { name: "Permissions for EMEA" }));
    const dialog = await screen.findByRole("dialog");
    const inherited = await within(dialog).findByRole("region", { name: "Inherited" });
    expect(within(inherited).getByText("Everyone")).toBeTruthy();
    expect(within(inherited).getByText("from Sales")).toBeTruthy();
    // Inherited grants can't be changed here.
    expect(within(inherited).queryByRole("combobox")).toBeNull();
    expect(within(inherited).queryByRole("button")).toBeNull();

    fireEvent.change(within(dialog).getByLabelText("Access for Finance"), {
      target: { value: "edit" },
    });
    // Everyone can be granted directly too.
    expect((within(dialog).getByLabelText("Group") as HTMLSelectElement).value).toBe(G_EVERYONE);
    await user.click(within(dialog).getByRole("button", { name: "Add" }));
    await user.click(within(dialog).getByRole("button", { name: "Save permissions" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({
      grants: [
        { groupId: G_FINANCE, level: "edit" },
        { groupId: G_EVERYONE, level: "view" },
      ],
    });
  });

  test("Permissions are for admins only; private folders have none", async () => {
    api(editor, {
      "GET /api/folders": {
        body: { folders: folders.map((f) => ({ ...f, canManage: true, canCreate: true })) },
      },
    });
    renderApp(`/reports?folder=${EMEA}`);
    await screen.findByRole("button", { name: "Rename EMEA" });
    expect(screen.queryByRole("button", { name: /^Permissions/ })).toBeNull();
    cleanup();
    api(admin, { "GET /api/folders/private": { body: { folders: [] } } });
    renderApp(`/reports?folder=${MINE}`);
    // An admin sees Ed's My reports under his name.
    await screen.findByRole("heading", { name: "Ed’s reports", level: 2 });
    expect(screen.queryByRole("button", { name: /^Permissions/ })).toBeNull();
  });

  test("a model no group may use says only admins can use it; Permissions grants use", async () => {
    const calls = api(admin, {
      "GET /api/models": { body: { models: [modelSummary(0)] } },
      [`GET /api/models/${MODEL}`]: { body: modelDetail(0) },
      [`GET /api/models/${MODEL}/versions`]: { body: { versions: [] } },
      "GET /api/groups": { body: { groups } },
      [`GET /api/models/${MODEL}/grants`]: { body: { grants: [] } },
      [`PUT /api/models/${MODEL}/grants`]: {
        body: { grants: [{ groupId: G_FINANCE, groupName: "Finance", builtin: false }] },
      },
    });
    const user = userEvent.setup();
    renderApp(`/models/${MODEL}`);
    expect(await screen.findByText("Only admins can use this model")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Permissions" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(await within(dialog).findByRole("checkbox", { name: "Finance" }));
    await user.click(within(dialog).getByRole("button", { name: "Save permissions" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ groupIds: [G_FINANCE] });
  });

  test("when an open model loses use, it says so and drops what it showed", async () => {
    let lost = false;
    api(editor, {
      [`GET /api/models/${MODEL}`]: () => (lost ? undefined : { body: modelDetail(1) }),
      [`GET /api/models/${MODEL}/versions`]: { body: { versions: [] } },
    });
    const { qc } = renderApp(`/models/${MODEL}`);
    await screen.findByRole("heading", { name: "Retail", level: 1 });
    lost = true;
    await act(() => qc.invalidateQueries({ queryKey: ["model", MODEL], exact: true }));
    expect(await screen.findByText("This model isn’t available")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Retail", level: 1 })).toBeNull();
    expect(qc.getQueryData(["model", MODEL])).toBeUndefined();
  });

  test("editors see no model Permissions and no only-admins notice", async () => {
    api(editor, { [`GET /api/models/${MODEL}/versions`]: { body: { versions: [] } } });
    renderApp(`/models/${MODEL}`);
    await screen.findByRole("heading", { name: "Retail", level: 1 });
    expect(screen.queryByRole("button", { name: "Permissions" })).toBeNull();
    expect(screen.queryByText("Only admins can use this model")).toBeNull();
  });
});

describe("File › Groups", () => {
  test("admins manage members; Everyone is read-only", async () => {
    const calls = api(admin, {
      "GET /api/groups": { body: { groups } },
      "GET /api/users": { body: { users: [admin, viewer] } },
      [`GET /api/groups/${G_FINANCE}`]: {
        body: {
          group: groups[1],
          members: [
            {
              id: admin.id,
              email: admin.email,
              displayName: admin.displayName,
              role: "admin",
              disabled: false,
            },
          ],
        },
      },
      [`POST /api/groups/${G_FINANCE}/members`]: {
        body: {
          group: { ...groups[1], memberCount: 2 },
          members: [
            {
              id: admin.id,
              email: admin.email,
              displayName: admin.displayName,
              role: "admin",
              disabled: false,
            },
            {
              id: viewer.id,
              email: viewer.email,
              displayName: viewer.displayName,
              role: "viewer",
              disabled: false,
            },
          ],
        },
      },
    });
    const user = userEvent.setup();
    renderApp(`/admin/groups?selected=${G_EVERYONE}`);
    await screen.findByRole("row", { name: "Everyone" });
    expect(within(preview()).getByText("Everyone is built in")).toBeTruthy();
    for (const name of ["Rename", "Delete", "Add"])
      expect(within(preview()).queryByRole("button", { name })).toBeNull();

    await user.click(screen.getByRole("row", { name: "Finance" }));
    await within(preview()).findByRole("button", { name: "Remove Administrator" });
    const add = within(preview()).getByLabelText("Add a member") as HTMLSelectElement;
    await waitFor(() => expect(add.value).toBe(viewer.id));
    await user.click(within(preview()).getByRole("button", { name: "Add" }));
    expect(
      await within(preview()).findByRole("button", { name: "Remove Vera Viewer" }),
    ).toBeTruthy();
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ userId: viewer.id });
  });
});

describe("Report access", () => {
  test("a view-only report offers no Edit, Delete or Move, and its edit address is refused", async () => {
    api(editor);
    renderApp(`/reports/${R_PUBLIC}`);
    expect(await screen.findByText(/Reading · view only/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Duplicate" })).toBeTruthy();
    for (const name of ["Edit", "Delete", "Move"])
      expect(screen.queryByRole("button", { name })).toBeNull();
    cleanup();

    api(editor);
    renderApp(`/reports/${R_PUBLIC}/edit`);
    expect(await screen.findByText("You're not authorised to view this page")).toBeTruthy();
    expect(screen.queryByLabelText("Report name")).toBeNull();
  });

  test("an editable report offers Move in its ribbon", async () => {
    api(editor);
    renderApp(`/reports/${R_EMEA}`);
    await screen.findByRole("heading", { name: "EMEA pipeline", level: 1 });
    for (const name of ["Edit", "Duplicate", "Move", "Delete"])
      expect(screen.getByRole("button", { name })).toBeTruthy();
  });

  test("when an open report answers not found, it says so and drops what it showed", async () => {
    let lost = false;
    api(editor, {
      [`GET /api/reports/${R_EMEA}`]: () => (lost ? undefined : { body: detail(emea) }),
    });
    const { qc } = renderApp(`/reports/${R_EMEA}`);
    await screen.findByRole("heading", { name: "EMEA pipeline", level: 1 });
    lost = true;
    await act(() => qc.invalidateQueries({ queryKey: ["report", R_EMEA] }));
    expect(await screen.findByText("This report isn’t available")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "EMEA pipeline", level: 1 })).toBeNull();
    expect(qc.getQueryData(["report", R_EMEA])).toBeUndefined();
    expect(qc.getQueryData(["schedules", R_EMEA])).toBeUndefined();
  });
});

describe("Schedule owners", () => {
  const schedule = (over: Partial<Schedule>): Schedule => ({
    id: uuid(31),
    reportId: R_EMEA,
    name: "Morning",
    cron: "0 7 * * *",
    timezone: "UTC",
    answers: {},
    enabled: true,
    next: [],
    lastRun: null,
    createdBy: null,
    owner: { id: admin.id, displayName: "Administrator" },
    ownerCanRun: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...over,
  });

  test("the Schedules tab shows each owner, flags one who can't run it, and warns before taking over", async () => {
    const calls = api(editor, {
      [`GET /api/reports/${R_EMEA}/schedules`]: {
        body: {
          schedules: [
            schedule({ ownerCanRun: false }),
            schedule({
              id: uuid(32),
              name: "Evening",
              owner: { id: editor.id, displayName: "Ed" },
            }),
          ],
        },
      },
      "POST /api/schedules/preview": { body: { next: [] } },
      [`PUT /api/schedules/${uuid(31)}`]: { body: { schedule: schedule({ enabled: false }) } },
    });
    const user = userEvent.setup();
    renderApp(`/reports/${R_EMEA}?pane=schedules`);
    expect(await screen.findByText(/Runs as Administrator/)).toBeTruthy();
    expect(screen.getByText("Owner can’t run it")).toBeTruthy();
    expect(screen.getByText(/Runs as you/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Edit Morning" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Ownership will change")).toBeTruthy();
    expect(within(dialog).getByText(/instead of as Administrator/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Edit Evening" }));
    expect(
      within(await screen.findByRole("dialog")).queryByText("Ownership will change"),
    ).toBeNull();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));

    // Turning someone else's schedule off saves it too, so it asks first.
    await user.click(screen.getByRole("button", { name: "Turn off Morning" }));
    const ask = await screen.findByRole("dialog");
    expect(within(ask).getByText(/Saving makes you its owner/)).toBeTruthy();
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
    await user.click(within(ask).getByRole("button", { name: "Turn off" }));
    await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));
  });

  test("schedules can't be changed on a view-only report", async () => {
    api(editor, {
      [`GET /api/reports/${R_PUBLIC}/schedules`]: {
        body: { schedules: [schedule({ reportId: R_PUBLIC })] },
      },
    });
    renderApp(`/reports/${R_PUBLIC}?pane=schedules`);
    await screen.findByText(/Runs as Administrator/);
    expect(screen.queryByRole("button", { name: "Edit Morning" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Add schedule/ })).toBeNull();
  });
});

describe("Browser commands", () => {
  test("folder and move commands follow roles; group commands are for admins", async () => {
    const calls = api(editor, {
      [`POST /api/reports/${R_MINE}/move`]: { body: detail(scratch) },
    });
    renderApp("/reports");
    await screen.findByRole("row", { name: "EMEA pipeline" });
    const { help, invoke } = browserCommands.facade;
    expect(help("folders.list")).toMatchObject({ available: true });
    expect(help("reports.move")).toMatchObject({ available: true });
    expect(help("groups.list")).toMatchObject({
      available: false,
      reason: { code: "forbidden" },
    });
    expect(JSON.stringify(help("reports.create"))).toContain("My reports");
    const listed = await invoke("folders.list", {});
    expect(listed).toMatchObject({ ok: true });
    expect((listed as { value: Folder[] }).value.map((f) => f.name)).toContain("Public");
    expect(await invoke("reports.move", { reportId: R_MINE, folderId: EMEA })).toMatchObject({
      ok: true,
      value: { id: R_MINE },
    });
    expect(calls.find((c) => c.path.endsWith("/move"))?.body).toEqual({ folderId: EMEA });
  });
});
