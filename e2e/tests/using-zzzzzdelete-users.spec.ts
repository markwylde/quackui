import { expect, type Page, test } from "@playwright/test";
import { ADMIN, ADMIN_NEW_PASSWORD, EDITOR, openFile, signIn } from "./helpers";

// Deletes a throwaway account, so later specs keep the shared editor and viewer.
const LEAVER = {
  name: "Dee Leaver",
  email: "dee@example.com",
  initialPassword: "dee-initial",
  password: "dee-password",
};

/** A screenshot in each theme, of what is open now. */
async function shots(page: Page, name: string) {
  for (const theme of ["light", "dark"]) {
    await page.evaluate(
      (t) => document.documentElement.classList.toggle("dark", t === "dark"),
      theme,
    );
    await page.screenshot({ path: `screenshots/${name}-${theme}.png` });
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}

test("an admin deletes a user and hands their reports to an editor", async ({ page, baseURL }) => {
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  const origin = { origin: baseURL ?? "" };
  const made = await page.request.post("/api/users", {
    headers: origin,
    data: {
      email: LEAVER.email,
      displayName: LEAVER.name,
      role: "editor",
      password: LEAVER.initialPassword,
    },
  });
  expect(made.status()).toBe(201);
  const leaverId = (await made.json()).user.id as string;

  // Dee signs in once, chooses a password and keeps a folder in My reports.
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(LEAVER.email);
  await page.getByLabel("Password").fill(LEAVER.initialPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByLabel("Current password").fill(LEAVER.initialPassword);
  await page.getByLabel("New password", { exact: true }).fill(LEAVER.password);
  await page.getByLabel("Confirm new password").fill(LEAVER.password);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByRole("button", { name: /^Search reports/ })).toBeVisible();
  const { folders } = await (await page.request.get("/api/folders")).json();
  const mine = folders.find((f: { kind: string }) => f.kind === "private");
  const folder = await page.request.post("/api/folders", {
    headers: origin,
    data: { name: "Quarter close", parentId: mine.id },
  });
  expect(folder.status()).toBe(201);

  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  await openFile(page, "Users");
  await page
    .getByRole("table", { name: "Users" })
    .getByRole("row", { name: new RegExp(`^${LEAVER.name}`) })
    .click();
  const preview = page.getByRole("complementary", { name: "Preview" });
  await preview.getByRole("button", { name: "Delete user" }).click();
  const dialog = page.getByRole("dialog", { name: `Delete ${LEAVER.name}?` });
  await expect(dialog.getByText(/1 folder in their My reports/)).toBeVisible();
  await dialog
    .getByLabel("Transfer to", { exact: true })
    .selectOption({ label: `${EDITOR.name} (${EDITOR.email})` });
  await expect(dialog).toContainText(`go to ${EDITOR.name}`);
  await shots(page, "100-user-delete");
  await dialog.getByRole("button", { name: "Delete user" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("table", { name: "Users" }).getByRole("row", { name: new RegExp(LEAVER.name) }),
  ).toHaveCount(0);
  await shots(page, "101-user-deleted");

  // The folder now sits in Rita's My reports, and the account is gone.
  expect((await page.request.get(`/api/users/${leaverId}/deletion`)).status()).toBe(404);
  await signIn(page, EDITOR.email, EDITOR.password);
  const after = await (await page.request.get("/api/folders")).json();
  const names = after.folders.map((f: { name: string }) => f.name);
  expect(names).toContain("Transferred reports");
  expect(names).toContain("Quarter close");
});
