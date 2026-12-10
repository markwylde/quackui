import { expect, test } from "@playwright/test";
import {
  ADMIN,
  ADMIN_NEW_PASSWORD,
  choosePassword,
  EDITOR,
  fileList,
  fileMenu,
  openFile,
  openRow,
  shot,
  signIn,
  VIEWER,
} from "./helpers";

// One fresh stack per run; tests share it and run in order.
test.describe.configure({ mode: "serial" });

test("anonymous visitors sign in and return to where they were going", async ({ page }) => {
  await page.goto("/runs");
  await expect(page.getByRole("heading", { name: "Sign in to QuackUI" })).toBeVisible();
  await shot(page, "01-login");

  await page.getByLabel("Email").fill(ADMIN.email);
  await page.getByLabel("Password").fill("not-the-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toContainText("Invalid email or password");

  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();

  // The default password must be changed before anything else shows or answers.
  const gate = page.getByRole("heading", { name: "Choose a new password" });
  await expect(gate).toBeVisible();
  await expect(fileMenu(page)).toHaveCount(0);
  expect((await page.request.get("/api/users")).status()).toBe(403);
  await page.goto("/admin/users");
  await expect(gate).toBeVisible();
  await page.goto("/runs");
  await expect(gate).toBeVisible();
  await shot(page, "01-change-password");
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await page.waitForTimeout(400); // let the colour transitions finish
  await shot(page, "01-change-password-dark");
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  await choosePassword(page, ADMIN.password, ADMIN.password);
  await expect(page.getByRole("alert")).toContainText("must be different");
  await choosePassword(page, ADMIN.password, ADMIN_NEW_PASSWORD);
  await expect(page).toHaveURL(/\/runs$/);
  await expect(page.getByRole("heading", { level: 1, name: "Runs" })).toBeVisible();
});

test("an admin lands on File › Home with every File page", async ({ page }) => {
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  await expect(page).toHaveURL(/\/home$/);
  await expect(fileMenu(page).getByRole("link")).toHaveText([
    "Home",
    "New",
    "Reports",
    "Models",
    "Sources",
    "Runs",
    "Users",
    "Groups",
    "Attributes",
    "Destinations",
    "Share links",
    "Embedding",
    "Audit log",
    "Usage",
    "Queries",
    "Definitions",
    "Account",
  ]);
  // Small-scale samples finish within seconds; the indicator goes once they are ready.
  await expect(page.getByText("Preparing sample data")).toHaveCount(0, { timeout: 60_000 });
  await shot(page, "02-home-admin");

  for (const name of ["New", "Reports", "Models", "Sources", "Runs", "Users", "Account"]) {
    await openFile(page, name);
    await expect(fileMenu(page).getByRole("link", { name })).toHaveAttribute(
      "aria-current",
      "page",
    );
  }
  // Old addresses still land somewhere sensible.
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/admin\/users$/);
  await page.goto("/account/password");
  await expect(page).toHaveURL(/\/account$/);
  await page.goto("/nowhere");
  await expect(page.getByText(/not found/i).first()).toBeVisible();
});

test("an admin adds users in File › Users; duplicates and the last admin are refused", async ({
  page,
}) => {
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  await openFile(page, "Users");

  for (const [u, role] of [
    [EDITOR, "editor"],
    [VIEWER, "viewer"],
  ] as const) {
    await page.getByRole("button", { name: "Add user" }).click();
    const dialog = page.getByRole("dialog", { name: "Add user" });
    await dialog.getByLabel("Name").fill(u.name);
    await dialog.getByLabel("Email").fill(u.email);
    await dialog.getByLabel("Role").selectOption(role);
    await dialog.getByLabel("Initial password").fill(u.initialPassword);
    await dialog.getByRole("button", { name: "Add user" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByRole("table", { name: "Users" }).getByRole("row", { name: new RegExp(u.name) }),
    ).toBeVisible();
  }
  await shot(page, "03-users");

  await page.getByRole("button", { name: "Add user" }).click();
  const dup = page.getByRole("dialog", { name: "Add user" });
  await dup.getByLabel("Name").fill("Copy");
  await dup.getByLabel("Email").fill(EDITOR.email.toUpperCase());
  await dup.getByLabel("Initial password").fill("password-123");
  await dup.getByRole("button", { name: "Add user" }).click();
  await expect(dup.getByRole("alert")).toContainText("already exists");
  await dup.getByRole("button", { name: "Cancel" }).click();

  // The only admin can't be disabled; the reason is on the button.
  await page
    .getByRole("table", { name: "Users" })
    .getByRole("row", { name: /Administrator/ })
    .click();
  const preview = page.getByRole("complementary", { name: "Preview" });
  await expect(preview.getByRole("button", { name: "Disable" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
});

test("a viewer gets the viewer's File menu, can't reach Users and reads models only", async ({
  page,
}) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill(VIEWER.email);
  await page.getByLabel("Password").fill(VIEWER.initialPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await choosePassword(page, VIEWER.initialPassword, VIEWER.password);
  await expect(fileMenu(page).getByRole("link")).toHaveText([
    "Home",
    "Reports",
    "Models",
    "Sources",
    "Runs",
    "Account",
  ]);
  await page.goto("/admin/users");
  await expect(page.getByText("You're not authorised to view this page")).toBeVisible();
  await page.goto("/new");
  await expect(page.getByText("You're not authorised to view this page")).toBeVisible();

  await openFile(page, "Sources");
  await expect(page.getByLabel("Data file to upload")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Rescan/ })).toHaveCount(0);
  // No model is shared with them yet, so no source is either.
  await expect(fileList(page, "Sources")).not.toContainText("retail.duckdb");
});

test("disabling a user signs them out and blocks sign-in", async ({ browser }) => {
  const editorCtx = await browser.newContext();
  const editor = await editorCtx.newPage();
  await editor.goto("/login");
  await editor.getByLabel("Email").fill(EDITOR.email);
  await editor.getByLabel("Password").fill(EDITOR.initialPassword);
  await editor.getByRole("button", { name: "Sign in" }).click();
  await choosePassword(editor, EDITOR.initialPassword, EDITOR.password);
  await expect(editor.getByRole("button", { name: /^Search reports/ })).toBeVisible();

  const adminCtx = await browser.newContext();
  const admin = await adminCtx.newPage();
  await signIn(admin, ADMIN.email, ADMIN_NEW_PASSWORD);
  await openFile(admin, "Users");
  await admin.getByRole("row", { name: new RegExp(EDITOR.name) }).click();
  await admin
    .getByRole("complementary", { name: "Preview" })
    .getByRole("button", { name: "Disable" })
    .click();
  await expect(admin.getByRole("row", { name: `${EDITOR.name}, Editor, disabled` })).toBeVisible();

  await editor.reload();
  await expect(editor.getByRole("heading", { name: "Sign in to QuackUI" })).toBeVisible();
  await editor.getByLabel("Email").fill(EDITOR.email);
  await editor.getByLabel("Password").fill(EDITOR.password);
  await editor.getByRole("button", { name: "Sign in" }).click();
  await expect(editor.getByRole("alert")).toContainText("Invalid email or password");

  // Enable again: later specs build reports as this editor.
  await admin
    .getByRole("complementary", { name: "Preview" })
    .getByRole("button", { name: "Enable" })
    .click();
  await expect(admin.getByRole("row", { name: `${EDITOR.name}, Editor` })).toBeVisible();
  await editorCtx.close();
  await adminCtx.close();
});

test("File › Account: change the password and switch to the dark theme", async ({ page }) => {
  // Later specs sign in with ADMIN_NEW_PASSWORD, so this ends back on it.
  const other = "another-admin-password";
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  await openFile(page, "Account");

  await page.getByLabel("Current password").fill("wrong-password");
  await page.getByLabel("New password", { exact: true }).fill(other);
  await page.getByLabel("Confirm new password").fill(other);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByRole("alert")).toContainText("Current password is incorrect");
  await page.getByLabel("Current password").fill(ADMIN_NEW_PASSWORD);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByText("Password changed.")).toBeVisible();
  await page.getByLabel("Current password").fill(other);
  await page.getByLabel("New password", { exact: true }).fill(ADMIN_NEW_PASSWORD);
  await page.getByLabel("Confirm new password").fill(ADMIN_NEW_PASSWORD);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByLabel("Current password")).toHaveValue("");
  await expect(page.getByText("Password changed.")).toBeVisible();

  const html = page.locator("html");
  await expect(html).not.toHaveClass(/\bdark\b/);
  await page.getByRole("radiogroup", { name: "Theme" }).getByLabel("Dark").check();
  await expect(html).toHaveClass(/\bdark\b/);
  await shot(page, "04-account-dark");
  // The choice is remembered.
  await page.reload();
  await expect(html).toHaveClass(/\bdark\b/);
  await page.getByRole("radiogroup", { name: "Theme" }).getByLabel("Light").check();
  await expect(html).not.toHaveClass(/\bdark\b/);

  await fileMenu(page).getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in to QuackUI" })).toBeVisible();
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  await expect(page).toHaveURL(/\/home$/);
});
