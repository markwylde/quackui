import { afterEach, expect, test } from "bun:test";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { MAX_TABS } from "@/shell/workspace";
import { admin, healthReady, mockApi, renderApp, viewer } from "@/test/utils";
import { browserCommands } from "./commands";

afterEach(cleanup);
const { invoke, help } = browserCommands.facade;
const credentials = { email: admin.email, password: "example-password" };

test("session commands share sign-in, password changes and sign-out with the shell", async () => {
  const current = { ...admin, mustChangePassword: true };
  const calls = mockApi({
    "GET /api/auth/me": { status: 401 },
    "POST /api/auth/login": { body: { user: current } },
    "POST /api/auth/password": { body: { user: admin } },
    "POST /api/auth/logout": { status: 204 },
    "GET /api/health": healthReady,
    "GET /api/users": { body: { users: [current] } },
    [`PATCH /api/users/${admin.id}`]: {
      status: 409,
      body: { error: { code: "conflict", message: "The last admin cannot be demoted" } },
    },
  });
  renderApp("/login");
  await screen.findByRole("heading", { name: "Sign in to QuackUI" });
  await act(async () => {
    expect(await invoke("auth.signIn", credentials)).toEqual({ ok: true, value: current });
  });
  expect(await screen.findByRole("heading", { name: "Choose a new password" })).toBeTruthy();
  expect(help("auth.signIn")).toMatchObject({ available: false });
  const before = calls.length;
  for (const id of ["users.list", "workspace.inspect", "workspace.openFile", "samples.inspect"]) {
    expect(help(id)).toMatchObject({
      available: false,
      reason: { code: "password_change_required" },
    });
    expect(await invoke(id)).toMatchObject({
      ok: false,
      error: { code: "password_change_required" },
    });
  }
  expect(calls.length).toBe(before);
  expect(await invoke("auth.inspect")).toEqual({ ok: true, value: current });
  expect(help("auth.signOut")).toMatchObject({ available: true });
  await act(async () => {
    expect(
      await invoke("auth.changePassword", {
        currentPassword: credentials.password,
        newPassword: "changed-example",
      }),
    ).toEqual({ ok: true, value: admin });
    // Straight after, before the window has rendered.
    expect(await invoke("users.list")).toMatchObject({ ok: true });
  });
  expect(await screen.findByRole("navigation", { name: "File" })).toBeTruthy();
  expect(help("workspace.inspect")).toMatchObject({ available: true });
  expect(
    await invoke("users.update", { userId: admin.id, changes: { role: "viewer" } }),
  ).toMatchObject({
    ok: false,
    error: { code: "conflict" },
  });
  await act(async () => {
    expect(await invoke("auth.signOut")).toMatchObject({ ok: true });
  });
  expect(await screen.findByRole("heading", { name: "Sign in to QuackUI" })).toBeTruthy();
  expect(await invoke("auth.inspect")).toEqual({ ok: true, value: null });
});

test("a session that must change its password can sign out through commands", async () => {
  let signedOut = false;
  mockApi({
    "GET /api/auth/me": () =>
      signedOut ? { status: 401 } : { body: { user: { ...admin, mustChangePassword: true } } },
    "POST /api/auth/logout": () => {
      signedOut = true;
      return { status: 204 };
    },
  });
  renderApp("/reports");
  await screen.findByRole("heading", { name: "Choose a new password" });
  await act(async () => {
    expect(await invoke("auth.signOut")).toMatchObject({ ok: true });
  });
  expect(await screen.findByRole("heading", { name: "Sign in to QuackUI" })).toBeTruthy();
  expect(await invoke("auth.inspect")).toEqual({ ok: true, value: null });
});

test("updating yourself through commands refetches the session instead of trusting the account", async () => {
  const other = { ...admin, displayName: "Renamed" };
  let user = admin;
  mockApi({
    "GET /api/auth/me": () => ({ body: { user } }),
    "GET /api/reports": { body: { reports: [] } },
    "GET /api/health": healthReady,
    [`PATCH /api/users/${admin.id}`]: () => {
      user = other;
      return { body: { user: { ...other, mustChangePassword: true } } };
    },
  });
  renderApp("/reports");
  await screen.findByRole("heading", { name: "Reports" });
  await act(async () => {
    expect(
      await invoke("users.update", { userId: admin.id, changes: { role: "admin" } }),
    ).toMatchObject({ ok: true });
  });
  await waitFor(async () =>
    expect(await invoke("auth.inspect")).toEqual({ ok: true, value: other }),
  );
  expect(screen.queryByRole("heading", { name: "Choose a new password" })).toBeNull();
});

test("credential failures return no submitted or server-echoed passwords", async () => {
  mockApi({
    "GET /api/auth/me": { status: 401 },
    "POST /api/auth/login": {
      status: 401,
      body: { error: { code: "bad_login", message: credentials.password, details: credentials } },
    },
  });
  renderApp("/login");
  await screen.findByRole("heading", { name: "Sign in to QuackUI" });
  const result = await invoke("auth.signIn", credentials);
  expect(result).toMatchObject({ ok: false, error: { code: "bad_login" } });
  expect(JSON.stringify(result)).not.toContain(credentials.password);
});

test("viewer role rejects direct administrative calls before an API request", async () => {
  const calls = mockApi({ "GET /api/auth/me": { body: { user: viewer } } });
  renderApp("/reports");
  await screen.findByRole("heading", { name: "Reports" });
  for (const id of [
    "users.list",
    "users.create",
    "reports.create",
    "sources.scan",
    "models.draft",
    "schedules.create",
  ]) {
    expect(help(id)).toMatchObject({ available: false, reason: { code: "forbidden" } });
    expect(await invoke(id)).toMatchObject({ ok: false, error: { code: "forbidden" } });
  }
  expect(calls.some((call) => call.method !== "GET" || call.path === "/api/users")).toBe(false);
});

test("workspace commands report a clean tab eviction and update the live File list", async () => {
  mockApi({
    "GET /api/auth/me": { body: { user: admin } },
    "GET /api/reports": { body: { reports: [] } },
    "GET /api/health": healthReady,
  });
  renderApp("/reports");
  await screen.findByRole("heading", { name: "Reports" });
  await act(async () => {
    expect(await invoke("workspace.filterList", { query: "empty" })).toMatchObject({ ok: true });
  });
  expect(await invoke("workspace.listState")).toMatchObject({
    value: { filters: { query: "empty" }, ids: [], selected: null },
  });
  expect(await screen.findByText("No reports match these filters.")).toBeTruthy();
  for (let i = 0; i < MAX_TABS; i++) {
    await act(async () => {
      expect(await invoke("workspace.open", { kind: "source", ref: `source-${i}` })).toMatchObject({
        value: { docId: `source:source-${i}`, evicted: [] },
      });
    });
  }
  await act(async () => {
    expect(await invoke("workspace.open", { kind: "source", ref: "last-source" })).toMatchObject({
      value: { docId: "source:last-source", evicted: ["source:source-0"] },
    });
  });
  expect(await invoke("workspace.inspect")).toMatchObject({
    value: { active: "source:last-source" },
  });
});
