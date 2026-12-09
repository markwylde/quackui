import { afterEach, describe, expect, test } from "bun:test";
import type { PostgresConnectionDetail, Source } from "@quackui/shared";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { browserCommands } from "./browser/commands";
import { needsPasswordAgain, parseSchemas } from "./components/sources/PostgresSourceDialog";
import { buildSourceTree, POSTGRES_FOLDER, sourceGroups } from "./lib/source-tree";
import { admin, healthReady, mockApi, renderApp, viewer } from "./test/utils";

afterEach(cleanup);

const file: Source = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "retail.duckdb",
  location: "data",
  format: "duckdb",
  relativePath: "retail.duckdb",
  sizeBytes: 1024,
  status: "ready",
  error: null,
  fingerprint: "abc",
  tableCount: 8,
  lastScannedAt: new Date().toISOString(),
  introspectedAt: new Date().toISOString(),
  createdAt: "2026-01-01T00:00:00.000Z",
};
const upload: Source = {
  ...file,
  id: "22222222-2222-4222-8222-222222222222",
  name: "mine.duckdb",
  location: "uploads",
  relativePath: "22222222-2222-4222-8222-222222222222/mine.duckdb",
};
const shop: Source = {
  ...file,
  id: "44444444-4444-4444-8444-444444444444",
  name: "Shop",
  location: "postgres",
  format: "postgres",
  relativePath: "Shop",
  sizeBytes: null,
  tableCount: 5,
};
const connection: PostgresConnectionDetail = {
  host: "db.example.com",
  port: 5432,
  database: "shop",
  username: "reader",
  sslMode: "verify-full",
  schemas: [],
  passwordSet: true,
};
const catalog = { tables: [] };
const stats = null;

describe("Postgres sources in the tree", () => {
  test("a top-level postgres/ folder after uploads/, with no size", () => {
    const tree = buildSourceTree([shop, upload, file], { collapsed: new Set() });
    expect(tree.rows.map((r) => (r.kind === "folder" ? `${r.name}/` : r.source.name))).toEqual([
      "retail.duckdb",
      "uploads/",
      "mine.duckdb",
      "postgres/",
      "Shop",
    ]);
    expect(tree.folders.get(POSTGRES_FOLDER)).toMatchObject({ count: 1, sizeBytes: null });
  });

  test("pickers group them under postgres/", () => {
    expect(sourceGroups([shop, file]).map((g) => [g.label, g.sources.map((s) => s.name)])).toEqual([
      ["data/", ["retail.duckdb"]],
      ["postgres/", ["Shop"]],
    ]);
  });
});

describe("Postgres source dialog rules", () => {
  test("schemas split by lines or commas, without blanks or repeats", () => {
    expect(parseSchemas(" public,\nsales\n\n, public ")).toEqual(["public", "sales"]);
  });

  test("the password is needed again for a new place, role or weaker TLS", () => {
    const was = { ...connection };
    expect(needsPasswordAgain(was, { ...was, schemas: ["x"] })).toBe(false);
    expect(needsPasswordAgain(was, { ...was, host: "DB.example.com" })).toBe(false);
    expect(needsPasswordAgain(was, { ...was, host: "other" })).toBe(true);
    expect(needsPasswordAgain(was, { ...was, port: 5433 })).toBe(true);
    expect(needsPasswordAgain(was, { ...was, database: "x" })).toBe(true);
    expect(needsPasswordAgain(was, { ...was, username: "x" })).toBe(true);
    expect(needsPasswordAgain(was, { ...was, sslMode: "require" })).toBe(true);
    expect(needsPasswordAgain({ ...was, sslMode: "require" }, { ...was })).toBe(false);
  });
});

describe("File › Sources with Postgres", () => {
  const preview = () => screen.getByRole("complementary", { name: "Preview" });
  const row = (name: string) => screen.getByRole("row", { name: new RegExp(`^${name}`) });

  test("admins add one: Test connection reports the result, Save sends the details", async () => {
    let state: Source[] = [file];
    const calls = mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      "GET /api/sources": () => ({ body: { sources: state, scanning: false } }),
      "POST /api/sources/postgres/test": ({ body }) =>
        (body as { password?: string }).password === "right"
          ? { body: { ok: true, tables: 5 } }
          : {
              body: {
                ok: false,
                category: "auth_failed",
                message: "The username or password was not accepted",
              },
            },
      "POST /api/sources/postgres": () => {
        state = [file, { ...shop, status: "pending" }];
        return { status: 201, body: { source: { ...shop, status: "pending" } } };
      },
      [`GET /api/sources/${shop.id}`]: {
        body: { source: shop, catalog, stats, postgres: connection },
      },
    });
    renderApp("/sources");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Add Postgres…" }));
    const dialog = await screen.findByRole("dialog", { name: "New Postgres source" });
    const d = within(dialog);
    await user.type(d.getByLabelText("Name"), "Shop");
    await user.type(d.getByLabelText("Host"), "db.example.com");
    await user.type(d.getByLabelText("Database"), "shop");
    await user.type(d.getByLabelText("Username"), "reader");
    // No password yet: nothing to test with.
    expect((d.getByRole("button", { name: "Test connection" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    await user.type(d.getByLabelText("Password"), "wrong");
    await user.click(d.getByRole("button", { name: "Test connection" }));
    expect((await d.findByRole("alert")).textContent).toContain("password was not accepted");
    await user.clear(d.getByLabelText("Password"));
    await user.type(d.getByLabelText("Password"), "right");
    await user.selectOptions(d.getByLabelText("TLS"), "verify-full");
    await user.type(d.getByLabelText("Schemas (optional)"), "public, sales");
    await user.click(d.getByRole("button", { name: "Test connection" }));
    expect(await d.findByText(/can read 5 tables/)).toBeTruthy();
    await user.click(d.getByRole("button", { name: "Add source" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      calls.find((c) => c.method === "POST" && c.path === "/api/sources/postgres")?.body,
    ).toEqual({
      name: "Shop",
      connection: {
        host: "db.example.com",
        port: 5432,
        database: "shop",
        username: "reader",
        sslMode: "verify-full",
        schemas: ["public", "sales"],
      },
      password: "right",
    });
    await waitFor(() => expect(row("Shop").getAttribute("aria-selected")).toBe("true"));
  });

  test("the preview shows the connection with Edit and Delete; editing asks for the password when the host changes", async () => {
    const calls = mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      "GET /api/sources": { body: { sources: [shop], scanning: false } },
      [`GET /api/sources/${shop.id}`]: {
        body: { source: shop, catalog, stats, postgres: connection },
      },
      [`PUT /api/sources/${shop.id}/postgres`]: {
        body: { source: { ...shop, status: "pending" } },
      },
    });
    renderApp(`/sources?selected=${shop.id}`);
    const user = userEvent.setup();
    await screen.findByRole("row", { name: /^Shop/ });
    expect(await within(preview()).findByText("reader@db.example.com:5432/shop")).toBeTruthy();
    expect(preview().textContent).toContain("Postgres");
    expect(preview().textContent).not.toMatch(/\bKB\b|\bB\b/);
    expect(within(preview()).getByRole("button", { name: "Delete" })).toBeTruthy();
    await user.click(within(preview()).getByRole("button", { name: "Edit" }));
    const d = within(await screen.findByRole("dialog", { name: "Edit Shop" }));
    const password = d.getByLabelText("Password") as HTMLInputElement;
    expect(password.required).toBe(false);
    expect(d.getByText("Set. Leave empty to keep it.")).toBeTruthy();
    await user.clear(d.getByLabelText("Host"));
    await user.type(d.getByLabelText("Host"), "replica.example.com");
    expect(password.required).toBe(true);
    await user.clear(d.getByLabelText("Host"));
    await user.type(d.getByLabelText("Host"), "db.example.com");
    await user.type(d.getByLabelText("Schemas (optional)"), "sales");
    await user.click(d.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const put = calls.find((c) => c.method === "PUT");
    expect(put?.body).toMatchObject({ name: "Shop", connection: { schemas: ["sales"] } });
    expect(put?.body).not.toHaveProperty("password");
  });

  test("viewers see no add action, connection details, Edit or Delete", async () => {
    mockApi({
      "GET /api/auth/me": { body: { user: viewer } },
      "GET /api/health": healthReady,
      "GET /api/sources": { body: { sources: [shop], scanning: false } },
      [`GET /api/sources/${shop.id}`]: { body: { source: shop, catalog, stats, postgres: null } },
    });
    renderApp(`/sources?selected=${shop.id}`);
    await screen.findByRole("row", { name: /^Shop/ });
    expect(screen.queryByRole("button", { name: "Add Postgres…" })).toBeNull();
    expect(within(preview()).queryByRole("button", { name: "Edit" })).toBeNull();
    expect(within(preview()).queryByRole("button", { name: "Delete" })).toBeNull();
    expect(preview().textContent).not.toContain("db.example.com");
  });
});

describe("Postgres browser commands", () => {
  test("are described and need a session with the workspace", async () => {
    const { help } = browserCommands.facade;
    for (const id of [
      "sources.postgres.create",
      "sources.postgres.update",
      "sources.postgres.test",
    ])
      expect(help(id)).toMatchObject({ id, effects: expect.any(String) });
    expect(help("sources.delete")?.summary).toContain("Postgres");
  });

  test("create and test call the API as admin; a refusal never repeats the password", async () => {
    const calls = mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      "GET /api/sources": { body: { sources: [file], scanning: false } },
      "POST /api/sources/postgres/test": { body: { ok: true, tables: 2 } },
      "POST /api/sources/postgres": {
        status: 400,
        body: { error: { code: "postgres_connection_failed", message: "bad s3cret here" } },
      },
    });
    renderApp("/sources");
    await screen.findByRole("row", { name: /^retail.duckdb/ });
    const { invoke } = browserCommands.facade;
    const c = { host: "db", database: "shop", username: "reader" };
    expect(
      await invoke("sources.postgres.test", { connection: c, password: "s3cret" }),
    ).toMatchObject({ ok: true, value: { ok: true, tables: 2 } });
    const made = await invoke("sources.postgres.create", {
      name: "Shop",
      connection: c,
      password: "s3cret",
    });
    expect(made).toMatchObject({ ok: false, error: { code: "postgres_connection_failed" } });
    expect(JSON.stringify(made)).not.toContain("s3cret");
    expect(calls.filter((x) => x.path.startsWith("/api/sources/postgres"))).toHaveLength(2);
  });
});
