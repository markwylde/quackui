import { afterEach, describe, expect, test } from "bun:test";
import type { User } from "@quackui/shared";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
