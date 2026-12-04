import { expect, type Page, test } from "@playwright/test";
import { command, EDITOR, openFile, shot, signIn } from "./helpers";

// Runs after using-reports.spec.ts: the Retail model and the editor account exist.
test.describe.configure({ mode: "serial" });

const tree = (page: Page, name: string) =>
  page.getByRole("list", { name: "Fields" }).getByRole("button", { name, exact: true }).first();
/** The shown report's canvas; other open reports keep theirs, hidden. */
const canvas = (page: Page) => page.getByTestId("report-page").filter({ visible: true });
const blocks = (page: Page) => canvas(page).locator("[data-block-id]");
const theme = (page: Page, dark: boolean) =>
  page.evaluate((d) => document.documentElement.classList.toggle("dark", d), dark);

async function newReport(page: Page, name: string) {
  await openFile(page, "New");
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByRole("button", { name: "Create report" }).click();
  await expect(canvas(page)).toHaveCount(1);
  await expect(page.getByRole("textbox", { name: "Report name" })).toHaveValue(name);
}

test("an editor copies a table, pastes it, and pastes it into another report", async ({ page }) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  await newReport(page, "Copy source");
  await tree(page, "Category").dragTo(canvas(page), {
    targetPosition: { x: 40, y: 40 },
  });
  const table = blocks(page).first();
  await expect(table.getByRole("columnheader", { name: "Category" })).toBeVisible();

  // The block's menu offers Copy, Cut and Paste; Paste waits for a copy.
  await table.click({ button: "right", position: { x: 8, y: 8 } });
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: "Copy", exact: true })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /Paste/ })).toBeDisabled();
  await shot(page, "copy-paste-01-menu");
  await menu.getByRole("menuitem", { name: "Copy", exact: true }).click();
  await expect(page.getByText(/^Copied /)).toBeVisible();

  // Ctrl+V on the canvas: an offset copy, selected.
  await table.click({ position: { x: 8, y: 8 } });
  await page.keyboard.press("ControlOrMeta+v");
  await expect(blocks(page)).toHaveCount(2);
  await expect(blocks(page).nth(1).getByRole("columnheader", { name: "Category" })).toBeVisible();
  await shot(page, "copy-paste-02-pasted");
  await theme(page, true);
  await shot(page, "copy-paste-03-pasted-dark");
  await theme(page, false);

  // Ctrl+Z takes the paste back in one step.
  await page.keyboard.press("ControlOrMeta+z");
  await expect(blocks(page)).toHaveCount(1);

  // Another report on the same model takes it from the ribbon.
  await newReport(page, "Copy target");
  await expect(blocks(page)).toHaveCount(0);
  await command(page, "Home", "Paste");
  await expect(blocks(page)).toHaveCount(1);
  await expect(blocks(page).first().getByRole("columnheader", { name: "Category" })).toBeVisible();
  await shot(page, "copy-paste-04-other-report");
});
