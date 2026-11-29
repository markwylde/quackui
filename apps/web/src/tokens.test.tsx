import { afterEach, describe, expect, test } from "bun:test";
import type { ApiToken } from "@quackui/shared";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { browserCommands } from "./browser/commands";
import { admin, healthReady, mockApi, renderApp, viewer } from "./test/utils";

afterEach(() => cleanup());
const { invoke, help } = browserCommands.facade;

const base: ApiToken = {
  id: "00000000-0000-4000-8000-0000000000a1",
  name: "Nightly export",
  scopes: ["data:read", "runs:read"],
  createdAt: "2026-01-01T00:00:00.000Z",
  expiresAt: "2999-01-01T00:00:00.000Z",
  lastUsedAt: null,
};
const SECRET = `quackui_pat_${"x".repeat(43)}`;

/** An API holding tokens for `user`, served at `path`. */
function serve(user: typeof admin, path: string, initial: ApiToken[]) {
  let tokens = initial;
  const revoke = Object.fromEntries(
    initial.map((t) => [
      `DELETE ${path}/${t.id}`,
      () => {
        tokens = tokens.filter((x) => x.id !== t.id);
        return { status: 204 };
      },
    ]),
  );
  return mockApi({
    "GET /api/auth/me": { body: { user } },
    "GET /api/auth/options": { body: { password: "all", sso: null } },
    "GET /api/health": healthReady,
    "GET /api/users": { body: { users: [admin, viewer] } },
    "GET /api/tokens": { body: { tokens: [] } },
    [`GET ${path}`]: () => ({ body: { tokens } }),
    "POST /api/tokens": ({ body }) => {
      const b = body as { name: string; scopes: ApiToken["scopes"] };
      const token = { ...base, id: "00000000-0000-4000-8000-0000000000a9", ...b };
      tokens = [token, ...tokens];
      return { status: 201, body: { token, secret: SECRET } };
    },
    ...revoke,
  });
}

const panel = () => screen.findByRole("region", { name: "API tokens" });

describe("File › Account API tokens", () => {
  test("lists tokens with access, expiry and use, marking expired ones", async () => {
    const old = { ...base, id: "00000000-0000-4000-8000-0000000000a2", name: "Old", scopes: null };
    serve(viewer, "/api/tokens", [base, { ...old, expiresAt: "2020-01-01T00:00:00.000Z" }]);
    renderApp("/account");
    const p = await panel();
    const [first, second] = await within(p).findAllByRole("listitem");
    expect(first?.textContent).toContain("data:read, runs:read");
    expect(first?.textContent).toContain("never used");
    expect(first?.textContent).not.toContain("Expired");
    expect(second?.textContent).toContain("Full access");
    expect(within(second as HTMLElement).getByText("Expired")).toBeTruthy();
  });

  test("creates a token, 90 days by default, and shows it only until dismissed", async () => {
    const calls = serve(viewer, "/api/tokens", []);
    renderApp("/account");
    const user = userEvent.setup();
    await user.click(within(await panel()).getByRole("button", { name: "Create token" }));
    const dialog = await screen.findByRole("dialog", { name: "Create API token" });
    await user.type(within(dialog).getByLabelText("Name"), "CI");
    await user.click(within(dialog).getByRole("radio", { name: /Only what I choose/ }));
    const submit = within(dialog).getByRole("button", { name: "Create token" });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    await user.click(within(dialog).getByRole("checkbox", { name: /runs:write/ }));
    const implied = within(dialog).getByRole("checkbox", { name: /runs:read/ });
    expect(implied).toMatchObject({ checked: true, disabled: true });
    await user.click(submit);

    const shown = await screen.findByRole("dialog", { name: "Copy your API token" });
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({
      name: "CI",
      expiresInDays: 90,
      scopes: ["runs:write"],
    });
    expect(within(shown).getByLabelText("Token for CI")).toMatchObject({ value: SECRET });
    await user.keyboard("{Escape}");
    await user.click(within(shown).getByRole("button", { name: "Copy" }));
    expect(await navigator.clipboard.readText()).toBe(SECRET);
    await user.click(within(shown).getByRole("button", { name: "Done" }));
    expect(screen.queryByDisplayValue(SECRET)).toBeNull();
    expect(await within(await panel()).findByText("CI")).toBeTruthy();
    const stored = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage });
    expect(stored).not.toContain(SECRET);
  });

  test("can't be dismissed while creating, so a token is never made unseen", async () => {
    let finish: (v: object) => void = () => {};
    const reply = new Promise<object>((resolve) => {
      finish = resolve;
    });
    mockApi({
      "GET /api/auth/me": { body: { user: viewer } },
      "GET /api/health": healthReady,
      "GET /api/tokens": { body: { tokens: [] } },
      "POST /api/tokens": () => reply,
    });
    renderApp("/account");
    const user = userEvent.setup();
    await user.click(within(await panel()).getByRole("button", { name: "Create token" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Name"), "CI");
    await user.click(within(dialog).getByRole("button", { name: "Create token" }));
    await user.keyboard("{Escape}");
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    finish({ status: 201, body: { token: base, secret: SECRET } });
    expect(await screen.findByDisplayValue(SECRET)).toBeTruthy();
  });

  test("a refusal is shown in the dialog", async () => {
    mockApi({
      "GET /api/auth/me": { body: { user: viewer } },
      "GET /api/health": healthReady,
      "GET /api/tokens": { body: { tokens: [] } },
      "POST /api/tokens": {
        status: 409,
        body: { error: { code: "token_limit", message: "You can have at most 50 API tokens" } },
      },
    });
    renderApp("/account");
    const user = userEvent.setup();
    await user.click(within(await panel()).getByRole("button", { name: "Create token" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Name"), "CI");
    await user.click(within(dialog).getByRole("button", { name: "Create token" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain("at most 50");
  });

  test("revokes after confirmation only", async () => {
    const calls = serve(viewer, "/api/tokens", [base]);
    renderApp("/account");
    const user = userEvent.setup();
    const revoke = () => screen.findByRole("button", { name: "Revoke Nightly export" });
    await user.click(await revoke());
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    await user.click(await revoke());
    await user.click(await screen.findByRole("button", { name: "Revoke token" }));
    expect(await screen.findByText("You have no API tokens.")).toBeTruthy();
  });

  test("not while the password must be changed", async () => {
    serve({ ...viewer, mustChangePassword: true }, "/api/tokens", []);
    renderApp("/account");
    const button = within(await panel()).getByRole("button", { name: "Create token" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("File › Users API tokens", () => {
  test("an admin sees and revokes a user's tokens", async () => {
    const calls = serve(admin, `/api/users/${viewer.id}/tokens`, [base]);
    renderApp(`/admin/users?selected=${viewer.id}`);
    const user = userEvent.setup();
    const preview = await screen.findByRole("complementary", { name: "Preview" });
    await user.click(await within(preview).findByRole("button", { name: "Revoke Nightly export" }));
    await user.click(await screen.findByRole("button", { name: "Revoke token" }));
    expect(await within(preview).findByText("No API tokens.")).toBeTruthy();
    // With none left, Disable no longer asks.
    await user.click(within(preview).getByRole("button", { name: "Disable" }));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    expect(calls.filter((c) => c.method === "DELETE").map((c) => c.path)).toEqual([
      `/api/users/${viewer.id}/tokens/${base.id}`,
    ]);
  });
});

test("disabling a user who has tokens asks first", async () => {
  const calls = serve(admin, `/api/users/${viewer.id}/tokens`, [base]);
  renderApp(`/admin/users?selected=${viewer.id}`);
  const user = userEvent.setup();
  const preview = await screen.findByRole("complementary", { name: "Preview" });
  await user.click(await within(preview).findByRole("button", { name: "Disable" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("API tokens are revoked for good");
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(calls.some((c) => c.method === "PATCH")).toBe(false);
});

describe("token commands", () => {
  test("list and revoke, for yourself and as an admin; none creates a token", async () => {
    const path = `/api/users/${viewer.id}/tokens`;
    const calls = serve(admin, path, [base]);
    renderApp("/home");
    await waitFor(() => expect(help("users.tokens")).toMatchObject({ available: true }));
    expect(await invoke("tokens.list")).toEqual({ ok: true, value: [] });
    expect(await invoke("users.tokens", { userId: viewer.id })).toEqual({
      ok: true,
      value: [base],
    });
    await act(async () => {
      const ids = { userId: viewer.id, tokenId: base.id };
      expect(await invoke("users.revokeToken", ids)).toMatchObject({ ok: true });
      expect(await invoke("tokens.revoke", { tokenId: base.id })).toMatchObject({
        ok: false,
        error: { code: "not_found" },
      });
    });
    expect(calls.filter((c) => c.method === "DELETE").map((c) => c.path)).toEqual([
      `${path}/${base.id}`,
      `/api/tokens/${base.id}`,
    ]);
    const ids = help().commands.map((c) => c.id);
    expect(ids.filter((id) => /token/i.test(id)).sort()).toEqual([
      "tokens.list",
      "tokens.revoke",
      "users.revokeToken",
      "users.tokens",
    ]);
  });

  test("a viewer can't use the admin commands", async () => {
    serve(viewer, "/api/tokens", [base]);
    renderApp("/home");
    await waitFor(() => expect(help("tokens.list")).toMatchObject({ available: true }));
    expect(help("users.tokens")).toMatchObject({ available: false });
  });
});
