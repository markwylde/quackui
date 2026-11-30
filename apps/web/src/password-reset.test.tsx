import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { browserCommands } from "./browser/commands";
import { admin, healthReady, mockApi, renderApp, viewer } from "./test/utils";

afterEach(cleanup);

const signedOut = { status: 401 };
const options = (passwordReset: boolean) => ({
  body: { password: "all", sso: null, passwordReset },
});
const TOKEN = "t".repeat(43);

describe("forgot password", () => {
  test("is linked from sign-in and says the same whatever the account", async () => {
    const calls = mockApi({
      "GET /api/auth/me": signedOut,
      "GET /api/auth/options": options(true),
      "POST /api/auth/forgot-password": { status: 204 },
    });
    const { router } = renderApp("/login?next=%2Fruns");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("link", { name: "Forgot password?" }));
    await screen.findByRole("heading", { name: "Forgot your password?" });
    await user.type(screen.getByLabelText("Email"), "ann@x.io");
    await user.click(screen.getByRole("button", { name: "Send link" }));
    expect((await screen.findByRole("status")).textContent).toContain(
      "If that address belongs to an account",
    );
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ email: "ann@x.io" });
    await user.click(screen.getByRole("link", { name: "Back to sign in" }));
    await screen.findByRole("heading", { name: "Sign in to QuackUI" });
    expect(router.state.location.search).toBe("?next=%2Fruns");
  });

  test("isn't linked when reset isn't offered", async () => {
    mockApi({ "GET /api/auth/me": signedOut, "GET /api/auth/options": options(false) });
    renderApp("/login");
    await screen.findByRole("heading", { name: "Sign in to QuackUI" });
    await act(async () => {});
    expect(screen.queryByRole("link", { name: "Forgot password?" })).toBeNull();
  });

  test("shows a refusal", async () => {
    mockApi({
      "GET /api/auth/me": signedOut,
      "POST /api/auth/forgot-password": {
        status: 429,
        body: { error: { code: "rate_limited", message: "Too many reset requests." } },
      },
    });
    renderApp("/forgot-password");
    await userEvent.type(await screen.findByLabelText("Email"), "ann@x.io");
    await userEvent.click(screen.getByRole("button", { name: "Send link" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Too many");
  });

  for (const [who, me] of [
    ["signed-in", { body: { user: viewer } }],
    ["restricted", { body: { user: { ...admin, mustChangePassword: true } } }],
  ] as const)
    test(`both pages open for a ${who} user`, async () => {
      mockApi({ "GET /api/auth/me": me, "GET /api/health": healthReady });
      const { unmount } = renderApp("/forgot-password");
      await screen.findByRole("heading", { name: "Forgot your password?" });
      unmount();
      renderApp(`/reset-password#token=${TOKEN}`);
      expect(await screen.findByRole("button", { name: "Set new password" })).toBeTruthy();
    });
});

describe("reset password", () => {
  const fill = async (next: string, confirm: string) => {
    await userEvent.type(await screen.findByLabelText("New password"), next);
    await userEvent.type(screen.getByLabelText("Confirm new password"), confirm);
  };

  test("takes the token out of the address, resets, and sign-in says so", async () => {
    const calls = mockApi({
      "GET /api/auth/me": signedOut,
      "GET /api/auth/options": options(true),
      "POST /api/auth/reset-password": { status: 204 },
    });
    const { router } = renderApp(`/reset-password#token=${TOKEN}`);
    await screen.findByText(/signed out everywhere.*API tokens will stop working/);
    await waitFor(() => expect(router.state.location.hash).toBe(""));
    await fill("new-password-1", "new-password-1");
    await userEvent.click(screen.getByRole("button", { name: "Set new password" }));
    expect(await screen.findByText(/Your password was changed/)).toBeTruthy();
    expect(router.state.location.pathname).toBe("/login");
    expect(calls.find((c) => c.path === "/api/auth/reset-password")?.body).toEqual({
      token: TOKEN,
      newPassword: "new-password-1",
    });
    expect(calls.some((c) => c.search?.includes(TOKEN))).toBe(false);
  });

  test("someone signed in to another account still sees the notice", async () => {
    mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      "POST /api/auth/reset-password": { status: 204 },
    });
    const { router } = renderApp(`/reset-password#token=${TOKEN}`);
    await fill("new-password-1", "new-password-1");
    await userEvent.click(screen.getByRole("button", { name: "Set new password" }));
    expect(await screen.findByText(/Your password was changed/)).toBeTruthy();
    expect(router.state.location.pathname).toBe("/login");
  });

  test("sends nothing while the passwords differ", async () => {
    const calls = mockApi({ "GET /api/auth/me": signedOut });
    renderApp(`/reset-password#token=${TOKEN}`);
    await fill("new-password-1", "new-password-2");
    expect(screen.getByText(/don’t match/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Set new password" }).hasAttribute("disabled")).toBe(
      true,
    );
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  test("a refused password keeps the form", async () => {
    mockApi({
      "GET /api/auth/me": signedOut,
      "POST /api/auth/reset-password": {
        status: 400,
        body: { error: { code: "bad_request", message: "The new password must be different" } },
      },
    });
    renderApp(`/reset-password#token=${TOKEN}`);
    await fill("new-password-1", "new-password-1");
    await userEvent.click(screen.getByRole("button", { name: "Set new password" }));
    expect((await screen.findByRole("alert")).textContent).toContain("different");
    expect(screen.getByLabelText("New password")).toBeTruthy();
  });

  for (const offered of [true, false])
    test(`a refused link is explained${offered ? ", with a way to get another" : ""}`, async () => {
      mockApi({
        "GET /api/auth/me": signedOut,
        "GET /api/auth/options": options(offered),
        "POST /api/auth/reset-password": {
          status: 400,
          body: { error: { code: "invalid_reset_link", message: "This link isn't valid" } },
        },
      });
      renderApp(`/reset-password#token=${TOKEN}`);
      await fill("new-password-1", "new-password-1");
      await userEvent.click(screen.getByRole("button", { name: "Set new password" }));
      expect((await screen.findByRole("alert")).textContent).toContain("This link doesn’t work");
      await act(async () => {});
      expect(screen.queryByRole("link", { name: "Get a new link" }) !== null).toBe(offered);
      expect(screen.getByRole("link", { name: "Back to sign in" })).toBeTruthy();
    });

  test("an address without a token is explained", async () => {
    mockApi({ "GET /api/auth/me": signedOut, "GET /api/auth/options": options(true) });
    renderApp("/reset-password");
    expect((await screen.findByRole("alert")).textContent).toContain("This link doesn’t work");
    expect(await screen.findByRole("link", { name: "Get a new link" })).toBeTruthy();
  });
});

describe("commands", () => {
  const { invoke } = browserCommands.facade;

  test("request and reset work signed out, and return nothing", async () => {
    mockApi({
      "GET /api/auth/me": signedOut,
      "GET /api/auth/options": options(true),
      "POST /api/auth/forgot-password": { status: 204 },
      "POST /api/auth/reset-password": {
        status: 400,
        body: { error: { code: "invalid_reset_link", message: `no ${TOKEN}` } },
      },
    });
    renderApp("/login");
    await screen.findByRole("heading", { name: "Sign in to QuackUI" });
    const sent = await invoke("auth.requestPasswordReset", { email: "ann@x.io" });
    expect(sent).toMatchObject({ ok: true });
    expect((sent as { value?: unknown }).value ?? null).toBeNull();
    const reset = { token: TOKEN, newPassword: "new-password-1" };
    const refused = await invoke("auth.resetPassword", reset);
    expect(refused).toMatchObject({ ok: false, error: { code: "invalid_reset_link" } });
    expect(JSON.stringify(refused)).not.toContain(TOKEN);
  });

  test("are refused while a password change is required", async () => {
    const calls = mockApi({
      "GET /api/auth/me": { body: { user: { ...admin, mustChangePassword: true } } },
    });
    renderApp("/reports");
    await screen.findByRole("heading", { name: "Choose a new password" });
    for (const [id, input] of [
      ["auth.requestPasswordReset", { email: "ann@x.io" }],
      ["auth.resetPassword", { token: TOKEN, newPassword: "new-password-1" }],
    ] as const)
      expect(await invoke(id, input)).toMatchObject({
        ok: false,
        error: { code: "password_change_required" },
      });
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });
});

describe("destinations", () => {
  const id = "00000000-0000-4000-8000-000000000111";
  const destination = {
    id,
    type: "email",
    name: "Company mail",
    enabled: true,
    email: {
      host: "smtp.corp.example",
      port: 465,
      tls: "implicit",
      username: null,
      from: "bi@corp.example",
      fromName: "",
      allowedDomains: [],
    },
    secrets: {},
    scheduleCount: 0,
    accountEmail: false,
  };
  const path = `PUT /api/destinations/${id}/account-email`;

  test("an admin chooses and clears the one for password resets", async () => {
    const state = { ...destination };
    const calls = mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      "GET /api/destinations": () => ({ body: { destinations: [state], missingSettings: [] } }),
      [path]: ({ body }) => {
        state.accountEmail = (body as { enabled: boolean }).enabled;
        return { body: { destination: state } };
      },
    });
    renderApp(`/admin/destinations?selected=${id}`);
    const preview = await screen.findByRole("complementary", { name: "Preview" });
    const user = userEvent.setup();
    await user.click(
      await within(preview).findByRole("button", { name: "Use for password resets" }),
    );
    await user.click(await within(preview).findByRole("button", { name: "Stop using" }));
    await within(preview).findByRole("button", { name: "Use for password resets" });
    expect(calls.filter((c) => c.method === "PUT").map((c) => c.body)).toEqual([
      { enabled: true },
      { enabled: false },
    ]);
  });

  test("the command needs an admin", async () => {
    for (const [user, ok] of [
      [admin, true],
      [{ ...viewer, role: "editor" }, false],
    ] as const) {
      const calls = mockApi({
        "GET /api/auth/me": { body: { user } },
        "GET /api/health": healthReady,
        [path]: { body: { destination: { ...destination, accountEmail: true } } },
      });
      renderApp("/account");
      await screen.findByRole("navigation", { name: "File" });
      const out = await browserCommands.facade.invoke("destinations.setAccountEmail", {
        destinationId: id,
        enabled: true,
      });
      expect(out).toMatchObject(
        ok ? { ok, value: { accountEmail: true } } : { ok, error: { code: "forbidden" } },
      );
      expect(calls.some((c) => c.method === "PUT")).toBe(ok);
      cleanup();
    }
  });
});
