import { afterEach, describe, expect, test } from "bun:test";
import type { EmbedApp, ShareView } from "@quackui/shared";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { browserCommands } from "./browser/commands";
import { embedAppId, embedTheme, isEmbedPath } from "./components/embed/embed";
import { claimsExample } from "./file/EmbeddingPage";
import { admin, healthReady, mockApi, renderApp, viewer } from "./test/utils";

afterEach(() => {
  cleanup();
  document.documentElement.classList.remove("dark");
});
const { invoke, help } = browserCommands.facade;

const APP = "00000000-0000-4000-8000-0000000000e1";
const HR = "00000000-0000-4000-8000-0000000000c1";
const TOKEN = "eyJhbGciOiJIUzI1NiJ9.eyJpc3MiOiJ4In0.c2ln";
const app = (over: Partial<EmbedApp> = {}): EmbedApp => ({
  id: APP,
  name: "Portal",
  origins: ["https://portal.example.com"],
  groups: [{ id: HR, name: "HR" }],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  lastUsedAt: null,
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
          rows: [["Ops"]],
          rowCount: 1,
          truncated: false,
        },
      },
    },
  },
  labels: { "d:team": "Team" },
  maxRows: 2000,
  assets: {},
};
const error = (status: number, code: string) => ({
  status,
  body: { error: { code, message: code } },
});

describe("embed paths", () => {
  test("recognise the page, its app and its theme", () => {
    expect(isEmbedPath(`/embed/${APP}`)).toBe(true);
    expect(isEmbedPath(`/embed/${APP}/`)).toBe(true);
    expect(isEmbedPath("/embed")).toBe(false);
    expect(isEmbedPath(`/embed/${APP}/x`)).toBe(false);
    expect(embedAppId(`/embed/${APP.toUpperCase()}`)).toBe(APP);
    expect(embedTheme("?theme=dark")).toBe("dark");
    expect(embedTheme("?theme=light")).toBe("light");
    expect(embedTheme("?theme=pink")).toBe("system");
  });
});

describe("embed page", () => {
  test("shows the report compactly, calls only the view, and drops the token from the address", async () => {
    const calls = mockApi({ "POST /api/embed/view": { body: view } });
    const { router, container } = renderApp(`/embed/${APP}?theme=dark#${TOKEN}`);
    expect(await screen.findByRole("heading", { name: "Sales by team" })).toBeTruthy();
    expect(screen.getByText("Ops")).toBeTruthy();
    expect(screen.getByText(/you see only some rows/)).toBeTruthy();
    expect(calls).toEqual([
      { method: "POST", path: "/api/embed/view", body: { app: APP, token: TOKEN } },
    ]);
    await waitFor(() => expect(router.state.location.hash).toBe(""));
    expect(router.state.location.search).toBe("?theme=dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    // No QuackUI chrome: no logo, navigation or links.
    expect(container.querySelector("img")).toBeNull();
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    const stored = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage });
    expect(stored).not.toContain(TOKEN);
  });

  test("an expired token says to reload", async () => {
    mockApi({ "POST /api/embed/view": error(401, "embed_token_expired") });
    renderApp(`/embed/${APP}#${TOKEN}`);
    expect((await screen.findByRole("alert")).textContent).toMatch(/expired.*Reload/);
  });

  test.each([
    [401, "embed_token_invalid"],
    [404, "embed_not_found"],
  ])("%d says the report isn't available, without signing anyone out", async (status, code) => {
    let unauthorized = false;
    const on = () => {
      unauthorized = true;
    };
    window.addEventListener("quackui:unauthorized", on);
    try {
      mockApi({ "POST /api/embed/view": error(status, code) });
      renderApp(`/embed/${APP}#${TOKEN}`);
      expect((await screen.findByRole("alert")).textContent).toMatch(/isn’t available/);
      expect(unauthorized).toBe(false);
    } finally {
      window.removeEventListener("quackui:unauthorized", on);
    }
  });

  test("no token: nothing is requested", async () => {
    const calls = mockApi({});
    renderApp(`/embed/${APP}`);
    expect((await screen.findByRole("alert")).textContent).toMatch(/isn’t available/);
    expect(calls).toEqual([]);
  });

  test.each([
    [429, "rate_limited"],
    [503, "embed_busy"],
  ])("%d offers to try again", async (status, code) => {
    let fail = true;
    mockApi({ "POST /api/embed/view": () => (fail ? error(status, code) : { body: view }) });
    renderApp(`/embed/${APP}#${TOKEN}`);
    const again = await screen.findByRole("button", { name: "Try again" });
    fail = false;
    await userEvent.setup().click(again);
    expect(await screen.findByRole("heading", { name: "Sales by team" })).toBeTruthy();
  });
});

function serve(me = admin, apps = [app()]) {
  let all = apps;
  return mockApi({
    "GET /api/auth/me": { body: { user: me } },
    "GET /api/health": healthReady,
    "GET /api/embed/apps": () => ({ body: { apps: all } }),
    "GET /api/groups": {
      body: {
        groups: [
          {
            id: "00000000-0000-4000-8000-0000000000c0",
            name: "Everyone",
            builtin: true,
            ssoMapped: false,
            memberCount: 0,
            createdAt: "2026-01-01T00:00:00.000Z",
          },
          {
            id: HR,
            name: "HR",
            builtin: false,
            ssoMapped: false,
            memberCount: 1,
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      },
    },
    "POST /api/embed/apps": ({ body }) => {
      const made = app({ ...(body as object), groups: [{ id: HR, name: "HR" }] });
      all = [made];
      return { status: 201, body: { app: made, secret: "the-secret-value" } };
    },
    [`PATCH /api/embed/apps/${APP}`]: ({ body }) => {
      all = [app(body as Partial<EmbedApp>)];
      return { body: { app: all[0] } };
    },
    [`POST /api/embed/apps/${APP}/rotate`]: { body: { app: app(), secret: "rotated-secret" } },
    [`DELETE /api/embed/apps/${APP}`]: () => {
      all = [];
      return { status: 204 };
    },
  });
}

describe("File › Embedding", () => {
  test("creates an app and shows its secret once", async () => {
    const calls = serve(admin, []);
    renderApp("/admin/embedding");
    const user = userEvent.setup();
    expect(await screen.findByText(/No apps/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "New app" }));
    const form = await screen.findByRole("dialog", { name: "New embedding app" });
    expect(within(form).queryByLabelText("Everyone")).toBeNull();
    const create = within(form).getByRole("button", { name: "Create app" }) as HTMLButtonElement;
    await user.type(within(form).getByLabelText("Name"), "Portal");
    await user.type(
      within(form).getByLabelText("Allowed origins"),
      "https://portal.example.com{enter}http://localhost:5173",
    );
    expect(create.disabled).toBe(true);
    await user.click(within(form).getByLabelText("HR"));
    await user.click(create);
    const shown = await screen.findByRole("dialog", { name: "Signing secret for Portal" });
    expect((within(shown).getByLabelText("Secret") as HTMLInputElement).value).toBe(
      "the-secret-value",
    );
    expect(shown.textContent).toContain(`/embed/${APP}#<token>`);
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({
      name: "Portal",
      origins: ["https://portal.example.com", "http://localhost:5173"],
      groupIds: [HR],
    });
    await user.click(within(shown).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByText("the-secret-value")).toBeNull());
    expect(document.body.innerHTML).not.toContain("the-secret-value");
    expect(JSON.stringify({ ...localStorage })).not.toContain("the-secret-value");
  });

  test("edits, rotates after confirming, and deletes", async () => {
    const calls = serve();
    renderApp(`/admin/embedding?selected=${APP}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    const form = await screen.findByRole("dialog", { name: "Edit Portal" });
    const origins = within(form).getByLabelText("Allowed origins");
    await user.clear(origins);
    await user.type(origins, "https://b.example");
    await user.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === "PATCH")?.body).toMatchObject({
        origins: ["https://b.example"],
      }),
    );
    await user.click(await screen.findByRole("button", { name: "Rotate secret" }));
    const ask = await screen.findByRole("dialog", { name: "Rotate the secret of Portal?" });
    expect(calls.some((c) => c.path.endsWith("/rotate"))).toBe(false);
    await user.click(within(ask).getByRole("button", { name: "Rotate secret" }));
    const shown = await screen.findByRole("dialog", { name: "Signing secret for Portal" });
    expect(shown.textContent).toContain("old secret has stopped working");
    await user.click(within(shown).getByRole("button", { name: "Done" }));
    await user.click(await screen.findByRole("button", { name: "Delete" }));
    const del = await screen.findByRole("dialog", { name: "Delete Portal?" });
    await user.click(within(del).getByRole("button", { name: "Delete app" }));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE")).toBe(true));
    expect(await screen.findByText(/No apps/)).toBeTruthy();
  });

  test("not for others", async () => {
    const calls = serve(viewer);
    renderApp("/admin/embedding");
    expect(await screen.findByText(/not authorised/)).toBeTruthy();
    expect(calls.some((c) => c.path === "/api/embed/apps")).toBe(false);
  });

  test("the claims example names the app and a group", () => {
    const text = claimsExample(app());
    expect(JSON.parse(text)).toMatchObject({ iss: APP, group: HR });
  });
});

describe("embedding commands", () => {
  test("list, update and delete; none creates, rotates or returns a secret", async () => {
    const calls = serve();
    renderApp("/home");
    await screen.findByRole("navigation", { name: "File" });
    const run = async (name: string, input: object) => {
      let out: Awaited<ReturnType<typeof invoke>> | undefined;
      await act(async () => {
        out = await invoke(name, input);
      });
      return out as { ok: boolean; value?: unknown };
    };
    expect(await run("embedding.list", {})).toMatchObject({ ok: true });
    expect(
      await run("embedding.update", { appId: APP, origins: ["https://b.example"] }),
    ).toMatchObject({ ok: true });
    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({
      origins: ["https://b.example"],
    });
    const del = run("embedding.delete", { appId: APP });
    const ask = await screen.findByRole("dialog", { name: "Delete Portal?" });
    await userEvent.setup().click(within(ask).getByRole("button", { name: "Delete app" }));
    expect(await del).toMatchObject({ ok: true });
    expect(calls.some((c) => c.method === "DELETE")).toBe(true);
    expect(JSON.stringify(help())).not.toMatch(/embedding\.(create|rotate)/);
    expect(calls.some((c) => c.path.endsWith("/rotate"))).toBe(false);
  });

  test("not for editors", async () => {
    serve({ ...admin, role: "editor" });
    renderApp("/home");
    await screen.findByRole("navigation", { name: "File" });
    let out: { ok: boolean } | undefined;
    await act(async () => {
      out = (await invoke("embedding.list", {})) as { ok: boolean };
    });
    expect(out?.ok).toBe(false);
  });
});
