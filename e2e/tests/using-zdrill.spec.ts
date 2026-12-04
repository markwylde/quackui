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

const tree = (page: Page, name: string) =>
  page.getByRole("list", { name: "Fields" }).getByRole("button", { name, exact: true }).first();
const properties = (page: Page) => page.getByRole("region", { name: "Properties", exact: true });
const dark = (page: Page, on: boolean) =>
  page.evaluate(async (d) => {
    document.documentElement.classList.toggle("dark", d);
    await new Promise(requestAnimationFrame);
    await Promise.allSettled(document.getAnimations().map((a) => a.finished));
  }, on);

/** A new report with a Category × Net amount table; the table stays selected. */
async function tableReport(page: Page, name: string) {
  await openFile(page, "New");
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("Folder", { exact: true }).selectOption({ label: "Team" });
  await page.getByRole("button", { name: "Create report" }).click();
  // Earlier reports stay open in hidden tabs: work in the one on screen.
  const canvas = page.getByTestId("report-page").filter({ visible: true });
  await tree(page, "Category").dragTo(canvas, { targetPosition: { x: 40, y: 40 } });
  const table = canvas.locator("[data-block-id]").last();
  const category = table.getByRole("columnheader", { name: "Category", exact: true });
  const box = await category.boundingBox();
  if (!box) throw new Error("no Category header");
  await tree(page, "Net amount Sum").dragTo(category, {
    targetPosition: { x: box.width - 4, y: box.height / 2 },
  });
  await expect(table.getByRole("columnheader", { name: "Net amount" })).toBeVisible();
}

async function drillSetting(page: Page) {
  const props = properties(page);
  const mode = props.getByLabel("When a value is clicked");
  if (!(await mode.isVisible()))
    await props
      .getByRole("navigation", { name: "Selection" })
      .getByRole("button", { name: "Category, Net amount" })
      .click();
  return mode;
}

async function save(page: Page) {
  await qat(page).getByRole("button", { name: "Save" }).click();
  await expect(statusBar(page)).toContainText("Saved");
}

test("an editor turns on Show rows for a table", async ({ page }) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  await tableReport(page, "Drill target");
  await save(page);

  await tableReport(page, "Drill source");
  const mode = await drillSetting(page);
  await mode.selectOption("rows");
  const props = properties(page);
  await expect(props.getByRole("list", { name: "Row columns" })).toContainText("Category");
  await expect(props.getByText(/rows of the table behind its measure/)).toBeVisible();
  await shot(page, "80-drill-through-properties");
  await save(page);
});

test("a viewer opens the rows behind a cell", async ({ page }) => {
  await signIn(page, VIEWER.email, VIEWER.password);
  await openFile(page, "Reports");
  await openRow(page, "Reports", "Drill source");
  const cell = page.locator("button[data-through]").first();
  await expect(cell).toBeVisible();
  await cell.click();
  const dialog = page.getByRole("dialog", { name: /: rows$/ });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(/^Rows of /)).toBeVisible();
  await expect(dialog.getByRole("list", { name: "Context" })).toContainText("Category:");
  await expect(dialog.getByRole("columnheader", { name: "Net amount" })).toBeVisible();
  await expect(dialog.getByRole("status")).toHaveText(/\d+ rows?|Showing the first/);
  await shot(page, "81-drill-through-rows");
  await dark(page, true);
  await shot(page, "81-drill-through-rows-dark");
  await dark(page, false);
});

test("an editor points the table at another report", async ({ page }) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  await openFile(page, "Reports");
  await openRow(page, "Reports", "Drill source");
  await command(page, "Home", "Edit");
  await expect(page).toHaveURL(/\/edit$/);
  await page
    .getByTestId("report-page")
    .filter({ visible: true })
    .locator("[data-block-id]")
    .last()
    .getByRole("columnheader", { name: "Category" })
    .click();
  const mode = await drillSetting(page);
  await mode.selectOption("report");
  await properties(page)
    .getByLabel("Report", { exact: true })
    .selectOption({ label: "Drill target (Team)" });
  await save(page);
});

test("a viewer lands on the target filtered to the clicked value, then clears it", async ({
  page,
}) => {
  await signIn(page, VIEWER.email, VIEWER.password);
  await openFile(page, "Reports");
  await openRow(page, "Reports", "Drill source");
  const cell = page.locator("button[data-through]").first();
  await expect(cell).toHaveAttribute("title", /^Open Drill target: /);
  await cell.click();
  await expect(page).toHaveURL(/\?through=/);
  const banner = page.locator("[data-through-banner]");
  await expect(banner).toContainText("Filtered by drill-through:");
  await expect(banner).toContainText("Category:");
  const table = page
    .locator("section")
    .filter({ has: page.getByRole("columnheader", { name: "Category" }) });
  await expect(table.locator("tbody tr")).toHaveCount(1);
  await shot(page, "82-drill-through-target");
  await dark(page, true);
  await shot(page, "82-drill-through-target-dark");
  await dark(page, false);
  await banner.getByRole("button", { name: "Clear" }).click();
  await expect(page).not.toHaveURL(/through=/);
  await expect(banner).toHaveCount(0);
  await expect.poll(() => table.locator("tbody tr").count()).toBeGreaterThan(1);
});
