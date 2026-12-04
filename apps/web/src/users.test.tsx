import { afterEach, describe, expect, test } from "bun:test";
import type { User } from "@quackui/shared";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { browserCommands } from "./browser/commands";
import { admin, healthReady, mockApi, renderApp, viewer } from "./test/utils";

afterEach(() => cleanup());

const admin2: User = {
  ...admin,
  id: "00000000-0000-4000-8000-000000000003",
  email: "a2@x.io",
  displayName: "Ada Admin",
};
const lastAdminError = {
  status: 409,
  body: { error: { code: "conflict", message: "QuackUI needs at least one active admin" } },
};
const preview = () => screen.getByRole("complementary", { name: "Preview" });

describe("File › Users", () => {
  test("the only active admin can't lose the role or be disabled; the reason is shown", async () => {
    const calls = mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      "GET /api/users": { body: { users: [admin, viewer] } },
    });
    renderApp("/admin/users");
    await screen.findByRole("row", { name: /^Administrator/ });
    expect(within(preview()).getByText("You’re the only active admin")).toBeTruthy();
    const role = within(preview()).getByRole("button", { name: "Change role" });
    const disable = within(preview()).getByRole("button", { name: "Disable" });
    expect(role.getAttribute("aria-disabled")).toBe("true");
    expect(disable.getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(role);
    await userEvent.click(disable);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  });

  test("a server rejection of a role change shows inline in the dialog", async () => {
    mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      "GET /api/users": { body: { users: [admin, admin2, viewer] } },
      [`PATCH /api/users/${admin2.id}`]: lastAdminError,
    });
    renderApp(`/admin/users?selected=${admin2.id}`);
    await screen.findByRole("row", { name: /^Ada Admin/ });
    const user = userEvent.setup();
    await user.click(within(preview()).getByRole("button", { name: "Change role" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Role"), { target: { value: "editor" } });
    await user.click(within(dialog).getByRole("button", { name: "Save role" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "at least one active admin",
    );
  });

  test("duplicate email error is shown in the add-user dialog", async () => {
    const calls = mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      "GET /api/users": { body: { users: [admin] } },
      "POST /api/users": {
        status: 409,
        body: { error: { code: "conflict", message: "A user with that email already exists" } },
      },
    });
    renderApp("/admin/users");
    await screen.findByRole("row", { name: /^Administrator/ });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Add user" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Name"), "Dup");
    await user.type(within(dialog).getByLabelText("Email"), "admin@quackui.local");
    await user.type(within(dialog).getByLabelText("Initial password"), "password-123");
    await user.click(within(dialog).getByRole("button", { name: "Add user" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain("already exists");
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({
      email: "admin@quackui.local",
      displayName: "Dup",
      role: "viewer",
      password: "password-123",
    });
  });

  test("a disable failure is surfaced in the preview", async () => {
    mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      "GET /api/users": { body: { users: [admin, admin2] } },
      [`GET /api/users/${admin2.id}/tokens`]: { body: { tokens: [] } },
      [`GET /api/users/${admin2.id}/attributes`]: { body: { attributes: [] } },
      [`PATCH /api/users/${admin2.id}`]: lastAdminError,
    });
    renderApp("/admin/users");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("row", { name: /^Ada Admin/ }));
    await user.click(within(preview()).getByRole("button", { name: "Disable" }));
    expect((await within(preview()).findByRole("alert")).textContent).toContain(
      "at least one active admin",
    );
  });

  test("a reset shows that the password must be changed", async () => {
    let target = { ...viewer };
    const calls = mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      "GET /api/users": () => ({ body: { users: [admin, target] } }),
      [`POST /api/users/${viewer.id}/password`]: () => {
        target = { ...target, mustChangePassword: true };
        return { body: { user: target } };
      },
    });
    renderApp(`/admin/users?selected=${viewer.id}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Reset password" }));
    expect(screen.queryByText(/have to choose a new password/)).toBeNull();
    const dialog = await screen.findByRole("dialog", { name: "Reset password" });
    expect(dialog.textContent).toContain("must choose a new password");
    await user.type(within(dialog).getByLabelText("New password"), "temporary-one");
    await user.click(within(dialog).getByRole("button", { name: "Reset password" }));
    expect(await screen.findByText(/have to choose a new password/)).toBeTruthy();
    expect(calls.find((c) => c.path.endsWith("/password"))?.body).toEqual({
      password: "temporary-one",
    });
  });
});

const editor: User = {
  ...viewer,
  id: "00000000-0000-4000-8000-000000000004",
  email: "ed@x.io",
  displayName: "Eddie Editor",
  role: "editor",
};
const summary = { reports: 2, folders: 1, schedules: 3, apiTokens: 1, shareLinks: 0 };

describe("Deleting users", () => {
  const setup = (onDelete?: () => { status?: number; body?: unknown }) => {
    let users = [admin, editor, viewer];
    const calls = mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      "GET /api/users": () => ({ body: { users } }),
      [`GET /api/users/${viewer.id}/tokens`]: { body: { tokens: [] } },
      [`GET /api/users/${viewer.id}/attributes`]: { body: { attributes: [] } },
      [`GET /api/users/${viewer.id}/deletion`]: { body: summary },
      [`DELETE /api/users/${viewer.id}`]: () => {
        const r = onDelete?.() ?? { status: 204 };
        if ((r.status ?? 200) < 400) users = users.filter((u) => u.id !== viewer.id);
        return r;
      },
    });
    return calls;
  };

  test("transfer to the chosen editor; the user leaves the list", async () => {
    const calls = setup();
    renderApp(`/admin/users?selected=${viewer.id}`);
    await screen.findByRole("row", { name: /^Administrator/ });
    const user = userEvent.setup();
    await user.click(await within(preview()).findByRole("button", { name: "Delete user" }));
    const dialog = await screen.findByRole("dialog", { name: `Delete ${viewer.displayName}?` });
    expect(await within(dialog).findByText(/2 reports and 1 folder/)).toBeTruthy();
    const pick = within(dialog).getByLabelText("Transfer to") as HTMLSelectElement;
    // Only active editors and admins other than the user; you by default.
    expect([...pick.options].map((o) => o.value)).toEqual([admin.id, editor.id]);
    expect(pick.value).toBe(admin.id);
    fireEvent.change(pick, { target: { value: editor.id } });
    expect(dialog.textContent).toContain("go to Eddie Editor");
    await user.click(within(dialog).getByRole("button", { name: "Delete user" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.find((c) => c.method === "DELETE")?.body).toEqual({
      content: "transfer",
      transferTo: editor.id,
    });
    await waitFor(() =>
      expect(screen.queryByRole("row", { name: new RegExp(`^${viewer.displayName}`) })).toBeNull(),
    );
  });

  test("delete their content instead; a refusal shows in the dialog", async () => {
    const calls = setup(() => ({
      status: 409,
      body: { error: { code: "conflict", message: "QuackUI needs at least one active admin" } },
    }));
    renderApp(`/admin/users?selected=${viewer.id}`);
    await screen.findByRole("row", { name: /^Administrator/ });
    const user = userEvent.setup();
    await user.click(await within(preview()).findByRole("button", { name: "Delete user" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(/2 reports/);
    await user.click(within(dialog).getByLabelText("Delete them"));
    expect(within(dialog).queryByLabelText("Transfer to")).toBeNull();
    expect(dialog.textContent).toContain("are deleted");
    await user.click(within(dialog).getByRole("button", { name: "Delete user" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "at least one active admin",
    );
    expect(calls.find((c) => c.method === "DELETE")?.body).toEqual({ content: "delete" });
  });

  test("you can't delete your own account", async () => {
    const calls = setup();
    renderApp(`/admin/users?selected=${admin.id}`);
    await screen.findByRole("row", { name: /^Administrator/ });
    const del = await within(preview()).findByRole("button", { name: "Delete user" });
    expect(del.getAttribute("aria-disabled")).toBe("true");
    expect(del.getAttribute("title")).toContain("your own account");
    await userEvent.click(del);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  test("commands read the summary and delete after the same confirmation", async () => {
    const calls = setup();
    renderApp("/admin/users");
    await screen.findByRole("row", { name: /^Administrator/ });
    const { invoke } = browserCommands.facade;
    expect(await invoke("users.deletion", { userId: viewer.id })).toEqual({
      ok: true,
      value: summary,
    });
    const decide = async (content: unknown, button: string) => {
      const r = await invoke("users.delete", { userId: viewer.id, content });
      expect(r).toMatchObject({ ok: true, value: { state: "pending" } });
      const d = await screen.findByRole("dialog");
      if (button !== "Cancel") expect(d.textContent).toContain("Eddie Editor");
      await userEvent.click(within(d).getByRole("button", { name: button }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    };
    const transfer = { content: "transfer", transferTo: editor.id };
    await decide(transfer, "Cancel");
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    await decide(transfer, "Delete user");
    await waitFor(() => expect(calls.find((c) => c.method === "DELETE")?.body).toEqual(transfer));
  });
});
