import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { admin, healthReady, mockApi, renderApp, viewer } from "./test/utils";

afterEach(cleanup);

const title = "Choose a new password";
const pending = { ...admin, mustChangePassword: true };
const reports = { "GET /api/reports": { body: { reports: [] } }, "GET /api/health": healthReady };

async function submit(current: string, next: string) {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("Current password"), current);
  await user.type(screen.getByLabelText("New password"), next);
  await user.type(screen.getByLabelText("Confirm new password"), next);
  await user.click(screen.getByRole("button", { name: "Change password" }));
}

describe("required password change", () => {
  test("stands in for every page, loads nothing else, then opens the requested page", async () => {
    const calls = mockApi({
      ...reports,
      "GET /api/auth/me": { body: { user: pending } },
      "POST /api/auth/password": ({ body }) =>
        (body as { currentPassword: string }).currentPassword === "initial-password"
          ? { body: { user: admin } }
          : {
              status: 400,
              body: { error: { code: "bad_request", message: "Current password is incorrect" } },
            },
    });
    const { router } = renderApp("/reports");
    expect(await screen.findByRole("heading", { name: title })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "File" })).toBeNull();
    expect(calls.map((c) => c.path)).toEqual(["/api/auth/me"]);

    await submit("wrong-password", "my-own-password");
    expect((await screen.findByRole("alert")).textContent).toContain("incorrect");
    expect(screen.getByRole("heading", { name: title })).toBeTruthy();

    await userEvent.clear(screen.getByLabelText("Current password"));
    await userEvent.type(screen.getByLabelText("Current password"), "initial-password");
    await userEvent.click(screen.getByRole("button", { name: "Change password" }));
    expect(await screen.findByRole("heading", { name: "Reports", level: 1 })).toBeTruthy();
    expect(router.state.location.pathname).toBe("/reports");
    expect(calls.findLast((c) => c.path === "/api/auth/password")?.body).toEqual({
      currentPassword: "initial-password",
      newPassword: "my-own-password",
    });
  });

  test("a change already made in another tab opens the window", async () => {
    let user = pending;
    mockApi({
      ...reports,
      "GET /api/auth/me": () => ({ body: { user } }),
      "POST /api/auth/password": {
        status: 400,
        body: { error: { code: "bad_request", message: "Current password is incorrect" } },
      },
    });
    renderApp("/reports");
    await screen.findByRole("heading", { name: title });
    user = admin;
    await submit("initial-password", "my-own-password");
    expect(await screen.findByRole("heading", { name: "Reports", level: 1 })).toBeTruthy();
  });

  test("offers sign-out", async () => {
    const calls = mockApi({
      "GET /api/auth/me": { body: { user: pending } },
      "POST /api/auth/logout": { status: 204 },
    });
    const { router } = renderApp("/reports");
    await screen.findByRole("heading", { name: title });
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("heading", { name: "Sign in to QuackUI" })).toBeTruthy();
    expect(router.state.location.search).toBe("");
    expect(calls.some((c) => c.method === "POST" && c.path === "/api/auth/logout")).toBe(true);
  });

  test("a window whose cookie now belongs to a restricted account drops what it had loaded", async () => {
    let user = viewer;
    const refused = {
      status: 403,
      body: { error: { code: "password_change_required", message: "Change your password" } },
    };
    mockApi({
      ...reports,
      "GET /api/auth/me": () => ({ body: { user } }),
      "GET /api/reports": () => (user.mustChangePassword ? refused : { body: { reports: [] } }),
      "POST /api/auth/password": () => {
        user = admin;
        return { body: { user } };
      },
    });
    const { qc } = renderApp("/reports");
    await screen.findByRole("heading", { name: "Reports", level: 1 });
    qc.setQueryData(["leftover"], "from the viewer");
    user = pending;
    await qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== "me" });
    expect(await screen.findByRole("heading", { name: title })).toBeTruthy();
    await waitFor(() => expect(qc.getQueryData(["leftover"])).toBeUndefined());
    await submit("password-123", "my-own-password");
    expect(await screen.findByRole("heading", { name: "Reports", level: 1 })).toBeTruthy();
  });
});
