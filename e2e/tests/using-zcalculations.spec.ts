import { expect, type Page, test } from "@playwright/test";
import {
  command,
  EDITOR,
  openFile,
  openRow,
  qat,
  shot,
  signIn,
  statusBar,
  VIEWER,
} from "./helpers";

// Runs after using-reports.spec.ts: the Retail model and the editor and viewer accounts exist.
test.describe.configure({ mode: "serial" });

const fields = (page: Page) => page.getByRole("list", { name: "Fields" });
const tree = (page: Page, name: string | RegExp) =>
  fields(page)
    .getByRole("button", { name, exact: typeof name === "string" })
    .first();

test("an editor adds Margin %, uses it in a table and saves", async ({ page }) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  await openFile(page, "New");
  await page.getByLabel("Name", { exact: true }).fill("Unit economics");
  await page.getByLabel("Folder", { exact: true }).selectOption({ label: "Team" });
  await page.getByRole("button", { name: "Create report" }).click();
  const canvas = page.getByTestId("report-page");
  await tree(page, "Category").dragTo(canvas, { targetPosition: { x: 40, y: 40 } });
  const table = page.locator("[data-block-id]").last();
  await expect(table.getByRole("cell").first()).toBeVisible();

  await tree(page, /New calculation/).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Margin %");
  const formula = dialog.getByLabel("Formula");
  await formula.fill("[Net amount] / [Nope]");
  await expect(dialog.getByRole("status")).toContainText("Nope");
  await expect(dialog.getByRole("button", { name: "Add calculation" })).toBeDisabled();
  await formula.fill("[Net amount] / [Quantity] * 100");
  await expect(dialog.getByRole("status")).toHaveText("Measure · Number");
  await shot(page, "30-calculation-editor");
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await shot(page, "30-calculation-editor-dark");
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  await formula.press("Control+Enter");
  await expect(dialog).toBeHidden();

  const margin = tree(page, /Margin %/);
  await expect(margin).toContainText("Report measure");
  const header = table.getByRole("columnheader", { name: "Category", exact: true });
  const box = await header.boundingBox();
  if (!box) throw new Error("no Category header");
  await margin.dragTo(header, { targetPosition: { x: box.width - 4, y: box.height / 2 } });
  await expect(table.getByRole("columnheader")).toHaveText(["Category", "Margin %"]);
  await expect(table.getByRole("row").nth(1).getByRole("cell").nth(1)).toHaveText(/\d/);

  // Deleting it while the table uses it is refused, and says where it's used.
  await margin.click();
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(dialog.getByRole("alert")).toContainText("is used by");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await shot(page, "31-calculation-in-table");

  await qat(page).getByRole("button", { name: "Save" }).click();
  await expect(statusBar(page)).toContainText("Saved");
});

test("a viewer reads Margin % and a run keeps it", async ({ page }) => {
  await signIn(page, VIEWER.email, VIEWER.password);
  await openFile(page, "Reports");
  await openRow(page, "Reports", "Unit economics");
  await expect(page).toHaveURL(/\/reports\/[0-9a-f-]+$/);
  const table = page.locator("[data-block-id]").last();
  await expect(table.getByRole("columnheader")).toHaveText(["Category", "Margin %"]);
  await expect(table.getByRole("row").nth(1).getByRole("cell").nth(1)).toHaveText(/\d/);
  await shot(page, "32-calculation-reading");

  await command(page, "Home", "Run now");
  await expect(page).toHaveURL(/\/runs\/[0-9a-f-]+/);
  await expect(page.getByText("Succeeded").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("columnheader", { name: "Margin %" }).first()).toBeVisible();
});
