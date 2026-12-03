import { expect, type Page, test } from "@playwright/test";
import {
  ADMIN,
  ADMIN_NEW_PASSWORD,
  command,
  EDITOR,
  openFile,
  openRow,
  qat,
  shot,
  signIn,
  statusBar,
} from "./helpers";

// Runs after using-reports.spec.ts: the Retail model and the editor account exist.
test.describe.configure({ mode: "serial" });

const tree = (page: Page, name: string) =>
  page.getByRole("list", { name: "Fields" }).getByRole("button", { name, exact: true }).first();
const properties = (page: Page) => page.getByRole("region", { name: "Properties" });
const itemsTab = (page: Page, name: string) =>
  page
    .getByRole("tablist", { name: "Show items" })
    .getByRole("tab", { name: new RegExp(`^${name}`) });
const dark = (page: Page, on: boolean) =>
  page.evaluate(async (d) => {
    document.documentElement.classList.toggle("dark", d);
    await new Promise(requestAnimationFrame);
    await Promise.allSettled(document.getAnimations().map((a) => a.finished));
  }, on);

/** Sets Net amount's model default format, or clears it with "auto". */
async function setNetDefault(page: Page, kind: "currency" | "auto") {
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  await openFile(page, "Models");
  await openRow(page, "Models", /^Retail/);
  await command(page, "Home", "Edit model");
  await expect(page).toHaveURL(/\/edit$/);
  await itemsTab(page, "Measures").click();
  await page.getByRole("row", { name: "Net amount, measure", exact: true }).click();
  await page.getByLabel("Default format").selectOption(kind);
  if (kind === "currency") {
    await page.locator('select[id$="-format-currency"]').selectOption("GBP");
    await expect(page.getByLabel("Default format")).toHaveValue("currency");
    await shot(page, "60-model-default-format");
  }
  await qat(page).getByRole("button", { name: "Save version" }).click();
  await expect(page).toHaveURL(/\/models\/[0-9a-f-]+$/);
}

test("an admin gives Net amount a default currency", async ({ page }) => {
  await setNetDefault(page, "currency");
});

test("an editor sees the default in a table and overrides it in a crosstab", async ({ page }) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  await openFile(page, "New");
  await page.getByLabel("Name", { exact: true }).fill("Money");
  await page.getByLabel("Folder", { exact: true }).selectOption({ label: "Team" });
  await page.getByRole("button", { name: "Create report" }).click();
  const canvas = page.getByTestId("report-page");
  await tree(page, "Category").dragTo(canvas, { targetPosition: { x: 40, y: 40 } });
  const table = page.locator("[data-block-id]").last();
  await expect(table.getByRole("cell").first()).toBeVisible();
  const category = table.getByRole("columnheader", { name: "Category", exact: true });
  const box = await category.boundingBox();
  if (!box) throw new Error("no Category header");
  await tree(page, "Net amount Sum").dragTo(category, {
    targetPosition: { x: box.width - 4, y: box.height / 2 },
  });
  const net = table.locator("td[data-field]").filter({ hasText: /£/ });
  await expect(net.first()).toHaveText(/^-?£[\d,]+\.\d\d$/);

  // Properties names the default; Turn into keeps it in a crosstab.
  const header = table.getByRole("columnheader", { name: "Net amount" });
  if (!(await properties(page).getByLabel("Format").isVisible())) {
    await header.click();
    await header.click();
  }
  await expect(properties(page).getByLabel("Format")).toContainText("Automatic (Currency, GBP)");
  await properties(page)
    .getByRole("navigation", { name: "Selection" })
    .getByRole("button", { name: "Category, Net amount" })
    .click();
  await properties(page).getByLabel("Turn into").selectOption({ label: "Crosstab" });
  const xtab = page.locator("[data-block-id]").last();
  const cell = xtab.locator('td[data-part="value"]').first();
  await expect(cell).toHaveText(/^-?£[\d,]+\.\d\d$/);

  // A report override wins over the default, and saves.
  let queries = 0;
  page.on("request", (r) => {
    if (/\/query(\/batch)?$/.test(r.url())) queries += 1;
  });
  await cell.click();
  await cell.click();
  await properties(page).getByLabel("Format").selectOption("compact");
  await expect(cell).toHaveText(/^-?[\d.]+[KM]?$/);
  expect(queries).toBe(0);
  await shot(page, "61-value-formats");
  await dark(page, true);
  await shot(page, "61-value-formats-dark");
  await dark(page, false);
  await qat(page).getByRole("button", { name: "Save" }).click();
  await expect(statusBar(page)).toContainText("Saved");
});

test("clearing the default restores automatic numbers", async ({ page }) => {
  await setNetDefault(page, "auto");
});
