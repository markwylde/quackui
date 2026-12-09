import { expect, type Page, test } from "@playwright/test";
import {
  ADMIN,
  ADMIN_NEW_PASSWORD,
  docTab,
  fileList,
  openFile,
  shot,
  signIn,
  statusBar,
} from "./helpers";

// Runs after app.spec.ts (files run in name order on one worker): the admin password is changed.
// The stack's `shopdb` service is a seeded Postgres with a read-only `reporting` role.
test.describe.configure({ mode: "serial" });

const sourceRow = (page: Page, name: string) =>
  fileList(page, "Sources").getByRole("row", { name: new RegExp(`^${name}`) });

async function theme(page: Page, dark: boolean) {
  await page.evaluate(async (d) => {
    document.documentElement.classList.toggle("dark", d);
    await new Promise(requestAnimationFrame);
  }, dark);
}

test("an admin adds a Postgres database, tests it, and drafts a model from it", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  await openFile(page, "Sources");
  await page.getByRole("button", { name: "Add Postgres…" }).click();
  const dialog = page.getByRole("dialog", { name: "New Postgres source" });
  await dialog.getByLabel("Name", { exact: true }).fill("Shop");
  await dialog.getByLabel("Host", { exact: true }).fill("shopdb");
  await dialog.getByLabel("Database", { exact: true }).fill("shop");
  await dialog.getByLabel("TLS", { exact: true }).selectOption("disable");
  await dialog.getByLabel("Username", { exact: true }).fill("reporting");

  // A wrong password is named as such, never echoed.
  await dialog.getByLabel("Password", { exact: true }).fill("not-it");
  await dialog.getByRole("button", { name: "Test connection" }).click();
  await expect(dialog.getByRole("alert")).toContainText("password", { timeout: 30_000 });
  await expect(dialog).not.toContainText("not-it");

  await dialog.getByLabel("Password", { exact: true }).fill("read-only-pass");
  await dialog.getByRole("button", { name: "Test connection" }).click();
  await expect(dialog.getByText(/can read 3 tables and views/)).toBeVisible({ timeout: 30_000 });
  await shot(page, "postgres-dialog");
  await theme(page, true);
  await shot(page, "postgres-dialog-dark");
  await theme(page, false);

  await dialog.getByRole("button", { name: "Add source" }).click();
  await expect(dialog).toBeHidden({ timeout: 30_000 });
  await expect(sourceRow(page, "Shop")).toHaveAccessibleName("Shop, Ready", { timeout: 60_000 });
  await expect(fileList(page, "Sources").getByRole("row", { name: /^postgres\// })).toBeVisible();

  // The preview shows the connection, never the password.
  await sourceRow(page, "Shop").click();
  const preview = page.getByRole("complementary", { name: "Preview" });
  await expect(preview).toContainText("reporting@shopdb:5432/shop");
  await expect(preview).toContainText("Set");
  await expect(preview).not.toContainText("read-only-pass");

  // The document lists its tables and keys, read from the database.
  await preview.getByRole("button", { name: "Open" }).click();
  await expect(docTab(page, /Shop/)).toBeVisible();
  await page.getByRole("button", { name: /^public\.sales \d/ }).click();
  await expect(page.getByText("sales.product_id → products.id")).toBeVisible();
  await expect(page.getByText("reporting@shopdb:5432/shop")).toBeVisible();
  await shot(page, "postgres-source-doc");
  await theme(page, true);
  await shot(page, "postgres-source-doc-dark");
  await theme(page, false);

  // A model drafts from it like any source.
  await openFile(page, "Sources");
  await sourceRow(page, "Shop").click();
  await preview.getByRole("button", { name: "New model from this source" }).click();
  await expect(page).toHaveURL(/\/models\/new\/[0-9a-f-]+$/, { timeout: 60_000 });
  await expect(statusBar(page)).toContainText("Not saved yet");
});
