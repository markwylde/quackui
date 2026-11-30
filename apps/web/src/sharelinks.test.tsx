import { afterEach, describe, expect, test } from "bun:test";
import type { ShareLink, ShareView } from "@quackui/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { browserCommands } from "./browser/commands";
import { DecisionProvider } from "./browser/decisions";
import { ShareDialog } from "./components/share/ShareDialog";
import { admin, healthReady, mockApi, renderApp, viewer } from "./test/utils";

afterEach(() => cleanup());
const { invoke, help } = browserCommands.facade;

const SECRET = "s".repeat(43);
const REPORT = "00000000-0000-4000-8000-0000000000b1";
const G1 = "00000000-0000-4000-8000-0000000000c1";
const G2 = "00000000-0000-4000-8000-0000000000c2";
const link = (over: Partial<ShareLink> = {}): ShareLink => ({
  id: "00000000-0000-4000-8000-0000000000a1",
  name: "Partner",
  report: { id: REPORT, name: "Sales" },
  group: { id: G1, name: "Everyone" },
  createdBy: { id: admin.id, displayName: "Administrator" },
  createdAt: "2026-01-01T00:00:00.000Z",
  expiresAt: "2999-01-01T00:00:00.000Z",
  lastViewedAt: null,
  hasPassword: true,
  working: true,
  stopped: null,
  ...over,
});
const view: ShareView = {
  title: "Sales by team",
  producedAt: "2026-01-01T10:00:00.000Z",
  facts: [],
  periods: [],
  rowScope: "limited",
  columnsMasked: false,
  definition: {
    filters: [],
    layout: { mode: "free", snap: true },
    tabs: [{ id: "tab1", name: "Page 1" }],
    blocks: [
      {
        type: "table",
        id: "t",
        tabId: "tab1",
        title: "Teams",
        layout: { x: 0, y: 0, w: 400, h: 200 },
        columns: [{ field: "d:team" }],
        filters: [],
        sort: [],
      },
      {
        type: "image",
        id: "i",
        tabId: "tab1",
        layout: { x: 0, y: 220, w: 200, h: 200 },
        imageId: "00000000-0000-4000-8000-0000000000d1",
        alt: "Logo",
        decorative: false,
        fit: "contain",
      },
    ],
  },
  blocks: {
    t: {
      status: "ok",
      results: {
        main: {
          columns: [
            { id: "d:team", label: "Team", role: "dimension", kind: "text", type: "VARCHAR" },
          ],
          rows: [["Ops"], ["Dev"]],
          rowCount: 2,
          truncated: false,
        },
      },
    },
  },
  labels: { "d:team": "Team" },
  maxRows: 2000,
  assets: { "00000000-0000-4000-8000-0000000000d1": { type: "image/png", data: "AAAA" } },
};
const error = (status: number, code: string) => ({
  status,
  body: { error: { code, message: code } },
});

describe("share page", () => {
  test("shows the report without signing in, and calls only the view", async () => {
    const calls = mockApi({ "POST /api/share/view": { body: view } });
    renderApp(`/share#${SECRET}`);
    expect(await screen.findByRole("heading", { name: "Sales by team" })).toBeTruthy();
    expect(screen.getByText("Ops")).toBeTruthy();
    expect(screen.getByText(/this link shows only some rows/)).toBeTruthy();
    const img = screen.getByRole("img", { name: "Logo" }) as HTMLImageElement;
    expect(img.src).toBe("data:image/png;base64,AAAA");
    expect(calls).toEqual([{ method: "POST", path: "/api/share/view", body: { secret: SECRET } }]);
    expect(screen.queryByRole("link")).toBeNull();
    expect(document.title).toContain("Sales by team");
  });

  test("asks for a password, says when it is wrong, and keeps it out of storage", async () => {
    const calls = mockApi({
      "POST /api/share/view": ({ body }) => {
        const { password } = body as { password?: string };
        if (password === undefined) return error(403, "share_password_required");
        return password === "right-password" ? { body: view } : error(403, "share_password_wrong");
      },
    });
    renderApp(`/share#${SECRET}`);
    const user = userEvent.setup();
    const field = await screen.findByLabelText("Password");
    expect(screen.queryByText(/Sales/)).toBeNull();
    await user.type(field, "wrong-password");
    await user.click(screen.getByRole("button", { name: "Open report" }));
    expect(await screen.findByText(/That isn’t the password/)).toBeTruthy();
    await user.clear(screen.getByLabelText("Password"));
    await user.type(screen.getByLabelText("Password"), "right-password");
    await user.click(screen.getByRole("button", { name: "Open report" }));
    expect(await screen.findByRole("heading", { name: "Sales by team" })).toBeTruthy();
    expect(calls).toHaveLength(3);
    const stored = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage });
    expect(stored).not.toContain("right-password");
    expect(stored).not.toContain(SECRET);
  });

  test("a link that doesn't work, and an address without a secret", async () => {
    mockApi({ "POST /api/share/view": error(404, "share_link_not_found") });
    renderApp(`/share#${SECRET}`);
    expect(await screen.findByRole("heading", { name: "This link doesn’t work" })).toBeTruthy();
    cleanup();
    const calls = mockApi({});
    renderApp("/share");
    expect(await screen.findByRole("heading", { name: "This link doesn’t work" })).toBeTruthy();
    expect(calls).toEqual([]);
  });

  test.each([
    [429, "rate_limited"],
    [503, "share_busy"],
    [504, "share_timeout"],
  ])("%d says to try again and does", async (status, code) => {
    let fail = true;
    mockApi({ "POST /api/share/view": () => (fail ? error(status, code) : { body: view }) });
    renderApp(`/share#${SECRET}`);
    const again = await screen.findByRole("button", { name: "Try again" });
    expect(screen.getByRole("alert").textContent).toMatch(/Try again/);
    fail = false;
    await userEvent.setup().click(again);
    expect(await screen.findByRole("heading", { name: "Sales by team" })).toBeTruthy();
  });
});

function dialog(
  body: object,
  over: Parameters<typeof mockApi>[0] = {},
  answers: Record<string, string[]> = {},
) {
  const calls = mockApi({
    [`GET /api/reports/${REPORT}/share-links`]: { body },
    ...over,
  });
  let closed = 0;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const out = render(
    <QueryClientProvider client={qc}>
      <DecisionProvider>
        <ShareDialog
          report={{ id: REPORT, name: "Sales" }}
          answers={answers}
          onClose={() => {
            closed++;
          }}
        />
      </DecisionProvider>
    </QueryClientProvider>,
  );
  return { calls, qc, closed: () => closed, out };
}
const groups = [
  { id: G1, name: "Everyone", rowScope: "none", columnsLimited: false },
  { id: G2, name: "UK", rowScope: "limited", columnsLimited: true },
];

describe("share dialog", () => {
  test("needs a group, says what it limits, and shows the address once", async () => {
    const { calls, qc, closed } = dialog(
      { enabled: true, links: [], groups },
      {
        [`POST /api/reports/${REPORT}/share-links`]: {
          status: 201,
          body: { link: link(), secret: SECRET },
        },
      },
      { p1: ["2024"] },
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "New link" }));
    await user.type(screen.getByLabelText("Name"), "Partner");
    const create = screen.getByRole("button", { name: "Create link" }) as HTMLButtonElement;
    expect((screen.getByLabelText("Viewed as") as HTMLSelectElement).value).toBe("");
    expect(create.disabled).toBe(true);
    await user.selectOptions(screen.getByLabelText("Viewed as"), G1);
    expect(screen.getByText(/gives this group no rows/)).toBeTruthy();
    await user.selectOptions(screen.getByLabelText("Viewed as"), G2);
    expect(screen.getByText("The link will show only some rows and not all columns.")).toBeTruthy();
    expect(screen.getByText(/prompt answers applied now are kept/)).toBeTruthy();
    await user.click(create);
    const address = (await screen.findByLabelText("Address for Partner")) as HTMLInputElement;
    expect(address.value).toEndWith(`/share#${SECRET}`);
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({
      name: "Partner",
      expiresInDays: 7,
      groupId: G2,
      password: null,
      answers: { p1: ["2024"] },
    });
    await user.click(screen.getByRole("button", { name: "Copy" }));
    expect(await navigator.clipboard.readText()).toBe(address.value);
    await user.keyboard("{Escape}");
    expect(closed()).toBe(0);
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(closed()).toBe(1);
    expect(
      JSON.stringify(
        qc
          .getQueryCache()
          .getAll()
          .map((q) => q.state.data),
      ),
    ).not.toContain(SECRET);
    const mutations = JSON.stringify(
      qc
        .getMutationCache()
        .getAll()
        .map((m) => m.state),
    );
    expect(mutations).not.toContain(SECRET);
  });

  test("off: existing links with revoke, and no create form", async () => {
    dialog({
      enabled: false,
      links: [link({ working: false, stopped: "disabled" })],
      groups,
    });
    expect(await screen.findByText("Share links are turned off")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Revoke Partner" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "New link" })).toBeNull();
  });

  test("lists state, and hides the group's name from others", async () => {
    dialog({
      enabled: true,
      links: [
        link({ group: null, working: false, stopped: null }),
        link({
          id: "00000000-0000-4000-8000-0000000000a2",
          name: "Old",
          expiresAt: "2020-01-01T00:00:00.000Z",
          working: false,
        }),
      ],
      groups,
    });
    const [first, second] = await screen.findAllByRole("listitem");
    expect(first?.textContent).toContain("Stopped");
    expect(first?.textContent).toContain("A group you aren’t in");
    expect(second?.textContent).toContain("Expired");
  });
});

function serve(me = admin, enabled = false, links = [link()]) {
  let on = enabled;
  let all = links;
  return mockApi({
    "GET /api/auth/me": { body: { user: me } },
    "GET /api/health": healthReady,
    "GET /api/share-settings": () => ({ body: { enabled: on } }),
    "PUT /api/share-settings": ({ body }) => {
      on = (body as { enabled: boolean }).enabled;
      return { body: { enabled: on } };
    },
    "GET /api/share-links": () => ({ body: { links: all } }),
    [`GET /api/reports/${REPORT}/share-links`]: () => ({
      body: { enabled: on, links: all, groups: [] },
    }),
    [`DELETE /api/share-links/${link().id}`]: () => {
      all = [];
      return { status: 204 };
    },
  });
}

describe("File › Share links", () => {
  test("turning on asks first, then saves", async () => {
    const calls = serve();
    renderApp("/admin/share-links");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Turn on share links" }));
    const ask = await screen.findByRole("dialog", { name: "Turn on share links?" });
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
    await user.click(within(ask).getByRole("button", { name: "Turn on" }));
    expect(await screen.findByRole("button", { name: "Turn off share links" })).toBeTruthy();
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ enabled: true });
  });

  test("lists links and revokes the selected one", async () => {
    const calls = serve(admin, true);
    renderApp(`/admin/share-links?selected=${link().id}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Revoke" }));
    const ask = await screen.findByRole("dialog", { name: "Revoke Partner?" });
    await user.click(within(ask).getByRole("button", { name: "Revoke link" }));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE")).toBe(true));
    expect(await screen.findByText(/No share links/)).toBeTruthy();
  });

  test("not for others", async () => {
    const calls = serve(viewer);
    renderApp("/admin/share-links");
    expect(await screen.findByText(/not authorised/)).toBeTruthy();
    expect(calls.some((c) => c.path === "/api/share-links")).toBe(false);
  });
});

describe("share link commands", () => {
  test("list, revoke and setting; none creates a link", async () => {
    const calls = serve(admin, true);
    renderApp("/home");
    await screen.findByRole("navigation", { name: "File" });
    const run = async (name: string, input: object) => {
      let out: Awaited<ReturnType<typeof invoke>> | undefined;
      await act(async () => {
        out = await invoke(name, input);
      });
      return out as { ok: boolean };
    };
    expect(await run("reports.shareLinks", { reportId: REPORT })).toMatchObject({ ok: true });
    expect(await run("shareLinks.list", {})).toMatchObject({ ok: true });
    expect(await run("shareLinks.settings", {})).toMatchObject({ ok: true });
    expect(await run("shareLinks.setSettings", { enabled: true })).toMatchObject({ ok: true });
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
    expect(await run("reports.revokeShareLink", { shareLinkId: link().id })).toMatchObject({
      ok: true,
    });
    expect(calls.some((c) => c.method === "DELETE")).toBe(true);
    expect(JSON.stringify(help())).not.toMatch(/createShareLink|shareLinks\.create/);
  });
});
