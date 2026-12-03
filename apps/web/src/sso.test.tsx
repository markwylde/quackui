import { afterEach, describe, expect, test } from "bun:test";
import type { Group, User } from "@quackui/shared";
import { act, cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { browserCommands } from "./browser/commands";
import { signInMethods } from "./file/UsersPage";
import { admin, healthReady, mockApi, renderApp, viewer } from "./test/utils";

afterEach(() => cleanup());
const { invoke } = browserCommands.facade;

const unauthorized = { status: 401, body: { error: { code: "unauthorized", message: "No" } } };
const ssoOn = { body: { password: "all", sso: { label: "Sign in with Acme" } } };
const ssoOff = { body: { password: "all", sso: null } };
const ssoUser: User = {
  ...viewer,
  id: "00000000-0000-4000-8000-000000000003",
  email: "sso@x.io",
  displayName: "Sam Sso",
  hasPassword: false,
  ssoLinked: true,
  mustChangePassword: false,
};

describe("login page", () => {
  test("without SSO the page is unchanged", async () => {
    mockApi({ "GET /api/auth/me": unauthorized, "GET /api/auth/options": ssoOff });
    renderApp("/login");
    await screen.findByRole("heading", { name: "Sign in to QuackUI" });
    expect(screen.queryByRole("link", { name: /SSO|Acme/ })).toBeNull();
    expect(screen.queryByText(/sign in with a password/i)).toBeNull();
  });

  test("offers the SSO button with the requested page as its return path", async () => {
    mockApi({ "GET /api/auth/me": unauthorized, "GET /api/auth/options": ssoOn });
    renderApp("/login?next=%2Freports%2Fabc");
    const link = await screen.findByRole("link", { name: "Sign in with Acme" });
    expect(link.getAttribute("href")).toBe("/api/auth/oidc/start?next=%2Freports%2Fabc");
    expect(screen.getByText("Or sign in with a password")).toBeTruthy();
  });

  test("labels the password form as admin sign-in when limited", async () => {
    mockApi({
      "GET /api/auth/me": unauthorized,
      "GET /api/auth/options": { body: { password: "admins", sso: { label: "SSO" } } },
    });
    renderApp("/login");
    expect(await screen.findByRole("heading", { name: "Admin sign-in" })).toBeTruthy();
    expect(screen.getByRole("form", { name: "Admin sign-in" })).toBeTruthy();
  });

  test("shows the fixed message for a callback error and ignores unknown codes", async () => {
    mockApi({ "GET /api/auth/me": unauthorized, "GET /api/auth/options": ssoOn });
    renderApp("/login?error=refused");
    expect((await screen.findByRole("alert")).textContent).toContain(
      "link single sign-on from Account",
    );
    cleanup();
    mockApi({ "GET /api/auth/me": unauthorized, "GET /api/auth/options": ssoOn });
    renderApp("/login?error=<script>provider text");
    await screen.findByRole("link", { name: "Sign in with Acme" });
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("account", () => {
  test("a password account links SSO after re-entering its password", async () => {
    const calls = mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      "GET /api/auth/options": ssoOn,
      "POST /api/auth/oidc/link": {
        status: 400,
        body: { error: { code: "bad_request", message: "Current password is incorrect" } },
      },
    });
    renderApp("/account");
    const panel = (await screen.findByRole("heading", { name: "Link single sign-on" })).closest(
      "section,div",
    ) as HTMLElement;
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Your password"), "pw-123456");
    await user.click(screen.getByRole("button", { name: "Link single sign-on" }));
    expect((await screen.findByText("Current password is incorrect")).textContent).toBeTruthy();
    expect(calls.find((c) => c.path === "/api/auth/oidc/link")?.body).toEqual({
      currentPassword: "pw-123456",
    });
    expect(panel).toBeTruthy();
  });

  test("an SSO-only account has no password change and shows it is linked", async () => {
    mockApi({
      "GET /api/auth/me": { body: { user: ssoUser } },
      "GET /api/health": healthReady,
      "GET /api/auth/options": ssoOn,
    });
    renderApp("/account?sso=linked");
    expect(await screen.findByText(/single sign-on is linked/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Change password" })).toBeNull();
    expect(screen.getByText(/this account has no password/)).toBeTruthy();
    expect(screen.getByText(/Linked\. You can sign in with “Sign in with Acme”/)).toBeTruthy();
  });

  test("a failed link shows its fixed message", async () => {
    mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      "GET /api/auth/options": ssoOn,
    });
    renderApp("/account?sso=link_conflict");
    // Other Account panels may show their own alerts (unmocked requests); find the link's one.
    const alert = (await screen.findByText(/belongs to another account/)).closest('[role="alert"]');
    expect(alert?.textContent).toContain("Single sign-on wasn’t linked");
  });
});

describe("administration", () => {
  test("users show how they sign in", async () => {
    expect(signInMethods({ ...admin, hasPassword: true, ssoLinked: true })).toBe("Password, SSO");
    expect(signInMethods(ssoUser)).toBe("SSO only");
    expect(signInMethods(admin)).toBe("Password");
    mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      "GET /api/users": { body: { users: [admin, ssoUser] } },
    });
    renderApp("/admin/users");
    expect(await screen.findByText("SSO only")).toBeTruthy();
  });

  test("mapped groups and managed members are marked", async () => {
    const finance: Group = {
      id: "00000000-0000-4000-8000-0000000000f1",
      name: "Finance",
      builtin: false,
      memberCount: 1,
      ssoMapped: true,
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      "GET /api/groups": { body: { groups: [finance] } },
      [`GET /api/groups/${finance.id}`]: {
        body: {
          group: finance,
          members: [{ ...ssoUser, disabled: false, ssoManaged: true }],
        },
      },
      "GET /api/users": { body: { users: [admin, ssoUser] } },
    });
    renderApp("/admin/groups");
    const user = userEvent.setup();
    const [row] = await screen.findAllByText("Managed by single sign-on");
    await user.click(row as HTMLElement);
    const warning = await screen.findByText(/overwritten when each person next signs in/);
    expect(warning).toBeTruthy();
    const member = (await screen.findByText("Sam Sso")).closest("div") as HTMLElement;
    expect(within(member).getByText("SSO")).toBeTruthy();
  });
});

test("browser commands expose sign-in options and SSO sign-in", async () => {
  mockApi({ "GET /api/auth/me": unauthorized, "GET /api/auth/options": ssoOff });
  renderApp("/login");
  await screen.findByRole("heading", { name: "Sign in to QuackUI" });
  await act(async () => {
    expect(await invoke("auth.options")).toEqual({
      ok: true,
      value: { ...ssoOff.body, passwordReset: false },
    });
    expect(await invoke("auth.signInWithSso")).toMatchObject({
      ok: false,
      error: { code: "sso_not_configured" },
    });
  });
});
