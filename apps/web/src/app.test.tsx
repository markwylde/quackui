import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { UNAUTHORIZED_EVENT } from "./lib/api";
import { admin, healthReady, mockApi, renderApp, viewer } from "./test/utils";

afterEach(() => cleanup());

const unauthorized = {
  status: 401,
  body: { error: { code: "unauthorized", message: "Not signed in" } },
};

describe("sign-in gate", () => {
  test("anonymous visit shows login, then returns to the requested page", async () => {
    let signedIn = false;
    mockApi({
      "GET /api/auth/me": () => (signedIn ? { body: { user: admin } } : unauthorized),
      "POST /api/auth/login": () => {
        signedIn = true;
        return { body: { user: admin } };
      },
      "GET /api/health": healthReady,
    });
    renderApp("/runs");
    expect(await screen.findByRole("heading", { name: "Sign in to QuackUI" })).toBeTruthy();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Email"), admin.email);
    await user.type(screen.getByLabelText("Password"), "quackui-admin");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("heading", { name: "Runs" })).toBeTruthy();
  });

  test("off-site next parameters are ignored; sign-in lands on Home", async () => {
    mockApi({ "GET /api/auth/me": { body: { user: admin } }, "GET /api/health": healthReady });
    renderApp("/login?next=//evil.example/x");
    expect(await screen.findByRole("heading", { level: 1, name: /Administrator/ })).toBeTruthy();
  });

  test("failed login shows the server message", async () => {
    mockApi({
      "GET /api/auth/me": unauthorized,
      "POST /api/auth/login": {
        status: 401,
        body: { error: { code: "unauthorized", message: "Invalid email or password" } },
      },
    });
    renderApp("/");
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Email"), "a@b.io");
    await user.type(screen.getByLabelText("Password"), "nope-nope");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Invalid email or password");
  });

  test("a 401 during use sends the user to the login page", async () => {
    mockApi({ "GET /api/auth/me": { body: { user: admin } }, "GET /api/health": healthReady });
    renderApp("/reports");
    expect(await screen.findByRole("heading", { name: "Reports", level: 1 })).toBeTruthy();
    act(() => {
      window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    });
    expect(await screen.findByRole("heading", { name: "Sign in to QuackUI" })).toBeTruthy();
  });
});

describe("navigation", () => {
  const fileLinks = () =>
    Array.from(
      screen.getByRole("navigation", { name: "File" }).querySelectorAll("a"),
      (a) => a.textContent,
    );

  test("admins see New, Users, Groups and Destinations in the File menu", async () => {
    mockApi({ "GET /api/auth/me": { body: { user: admin } }, "GET /api/health": healthReady });
    renderApp("/reports");
    await screen.findByRole("heading", { name: "Reports", level: 1 });
    expect(fileLinks()).toEqual([
      "Home",
      "New",
      "Reports",
      "Models",
      "Sources",
      "Runs",
      "Users",
      "Groups",
      "Destinations",
      "Account",
    ]);
  });

  test("viewers see neither New nor Users, and get not-authorised on /admin", async () => {
    mockApi({ "GET /api/auth/me": { body: { user: viewer } }, "GET /api/health": healthReady });
    renderApp("/admin");
    expect(await screen.findByText("You're not authorised to view this page")).toBeTruthy();
    expect(fileLinks()).toEqual(["Home", "Reports", "Models", "Sources", "Runs", "Account"]);
  });

  test("editors don't see Groups, and get not-authorised on its address", async () => {
    mockApi({
      "GET /api/auth/me": { body: { user: { ...viewer, role: "editor" } } },
      "GET /api/health": healthReady,
    });
    renderApp("/admin/groups");
    expect(await screen.findByText("You're not authorised to view this page")).toBeTruthy();
    expect(fileLinks()).not.toContain("Groups");
    expect(fileLinks()).not.toContain("Destinations");
    expect(fileLinks()).toContain("New");
  });

  test("viewers get not-authorised on File › New", async () => {
    mockApi({ "GET /api/auth/me": { body: { user: viewer } }, "GET /api/health": healthReady });
    renderApp("/new");
    expect(await screen.findByText("You're not authorised to view this page")).toBeTruthy();
  });

  test("an unknown address says so", async () => {
    mockApi({ "GET /api/auth/me": { body: { user: viewer } }, "GET /api/health": healthReady });
    renderApp("/nowhere");
    await screen.findByRole("heading", { name: "Page not found" });
  });

  test("the title bar shows the signed-in user and role", async () => {
    mockApi({ "GET /api/auth/me": { body: { user: viewer } }, "GET /api/health": healthReady });
    renderApp("/reports");
    await screen.findByRole("heading", { name: "Reports", level: 1 });
    expect(screen.getAllByText("Vera Viewer").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Viewer").length).toBeGreaterThan(0);
  });

  test("the theme is chosen in File › Account and remembered on this device", async () => {
    localStorage.removeItem("quackui.theme");
    document.documentElement.classList.remove("dark");
    mockApi({ "GET /api/auth/me": { body: { user: viewer } }, "GET /api/health": healthReady });
    renderApp("/account");
    await screen.findByRole("heading", { name: "Account", level: 1 });
    const theme = screen.getByRole("radiogroup", { name: "Theme" });
    const pick = (name: string) => within(theme).getByRole("radio", { name }) as HTMLInputElement;
    await userEvent.click(pick("Dark"));
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(localStorage.getItem("quackui.theme")).toBe("dark");
    expect(pick("Dark").checked).toBe(true);
    await userEvent.click(pick("Light"));
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(localStorage.getItem("quackui.theme")).toBe("light");
    await userEvent.click(pick("System"));
    expect(localStorage.getItem("quackui.theme")).toBeNull();
  });

  test("Sign out ends the session and shows login", async () => {
    let signedIn = true;
    const calls = mockApi({
      "GET /api/auth/me": () => (signedIn ? { body: { user: viewer } } : unauthorized),
      "POST /api/auth/logout": () => {
        signedIn = false;
        return { status: 204 };
      },
      "GET /api/health": healthReady,
    });
    renderApp("/reports");
    await screen.findByRole("heading", { name: "Reports", level: 1 });
    const user = userEvent.setup();
    await user.click(
      within(screen.getByRole("navigation", { name: "File" })).getByRole("button", {
        name: /Sign out/,
      }),
    );
    expect(await screen.findByRole("heading", { name: "Sign in to QuackUI" })).toBeTruthy();
    expect(calls.some((c) => c.method === "POST" && c.path === "/api/auth/logout")).toBe(true);
  });
});

describe("banners and status", () => {
  test("default-password banner", async () => {
    mockApi({
      "GET /api/auth/me": { body: { user: { ...admin, mustChangePassword: true } } },
      "GET /api/health": healthReady,
    });
    renderApp("/reports");
    expect(await screen.findByText(/default admin password/)).toBeTruthy();
    // The link goes to File › Account; the bar stays until the password is changed.
    await userEvent.click(screen.getByRole("link", { name: "Change password" }));
    await screen.findByRole("heading", { name: "Account", level: 1 });
    expect(screen.getByText(/default admin password/)).toBeTruthy();
  });

  test("sample data indicator while generating", async () => {
    mockApi({
      "GET /api/auth/me": { body: { user: viewer } },
      "GET /api/health": { body: { ...healthReady.body, samples: { status: "generating" } } },
    });
    renderApp("/reports");
    expect(await screen.findByText("Preparing sample data")).toBeTruthy();
  });

  test("no indicator once ready", async () => {
    mockApi({ "GET /api/auth/me": { body: { user: viewer } }, "GET /api/health": healthReady });
    renderApp("/reports");
    await screen.findByRole("heading", { name: "Reports", level: 1 });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("Preparing sample data")).toBeNull();
  });
});

describe("change password", () => {
  test("wrong current password shows an inline error", async () => {
    mockApi({
      "GET /api/auth/me": { body: { user: viewer } },
      "GET /api/health": healthReady,
      "POST /api/auth/password": {
        status: 400,
        body: { error: { code: "bad_request", message: "Current password is incorrect" } },
      },
    });
    renderApp("/account/password");
    await screen.findByRole("heading", { name: "Account", level: 1 });
    fireEvent.change(screen.getByLabelText("Current password"), { target: { value: "wrong-one" } });
    fireEvent.change(screen.getByLabelText("New password"), {
      target: { value: "new-password-1" },
    });
    fireEvent.change(screen.getByLabelText("Confirm new password"), {
      target: { value: "new-password-1" },
    });
    fireEvent.submit(
      screen.getByRole("button", { name: "Change password" }).closest("form") as HTMLFormElement,
    );
    expect(await screen.findByText("Current password is incorrect")).toBeTruthy();
  });
});
