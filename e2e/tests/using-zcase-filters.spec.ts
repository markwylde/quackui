import { expect, type Page, test } from "@playwright/test";
import { EDITOR, openFile, pick, qat, shot, signIn, statusBar } from "./helpers";

// Runs after using-reports.spec.ts: the Retail model and the editor account exist.

const tree = (page: Page, name: string) =>
  page.getByRole("list", { name: "Fields" }).getByRole("button", { name, exact: true }).first();

test("a text filter ignores case unless Match case is ticked", async ({ page }) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  await openFile(page, "New");
  await page.getByLabel("Name", { exact: true }).fill("Category search");
  await page.getByRole("button", { name: "Create report" }).click();
  const canvas = page.getByTestId("report-page");
  await tree(page, "Category").dragTo(canvas, { targetPosition: { x: 40, y: 40 } });
  const block = page.locator("[data-block-id]").last();
  await expect(block).toContainText("Toys");
  await expect(block).toContainText("Electronics");

  // A new "contains" starts ignoring case: TOY finds Toys.
  const filters = page.getByRole("region", { name: "Report filters" });
  await pick(page, filters, "Add filter to Report filters", "category", /^Category\s*dim_product/);
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Condition").selectOption("contains");
  const matchCase = dialog.getByLabel("Match case");
  await expect(matchCase).not.toBeChecked();
  await dialog.getByLabel("Category value").fill("TOY");
  await shot(page, "97-filter-match-case");
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  // Colours fade between themes.
  await page.waitForTimeout(400);
  await shot(page, "98-filter-match-case-dark");
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  await page.waitForTimeout(400);
  await dialog.getByRole("button", { name: "Save filter" }).click();
  const chip = filters.getByRole("button", { name: /^Category contains TOY/ });
  await expect(chip).toHaveText("Category contains TOY (any case)");
  await expect(block).toContainText("Toys");
  await expect(block).not.toContainText("Electronics");
  await shot(page, "99-filter-any-case");

  // Ticking Match case makes it exact again: no category holds "TOY".
  await chip.click();
  await matchCase.check();
  await dialog.getByRole("button", { name: "Save filter" }).click();
  await expect(chip).toHaveText("Category contains TOY");
  await expect(block).not.toContainText("Toys");

  // Back to ignoring case, saved and reopened.
  await chip.click();
  await matchCase.uncheck();
  await dialog.getByRole("button", { name: "Save filter" }).click();
  await expect(block).toContainText("Toys");
  await qat(page).getByRole("button", { name: "Save" }).click();
  await expect(statusBar(page)).toContainText("Saved");
  await page.reload();
  await expect(page.getByRole("region", { name: "Report filters" })).toContainText(
    "Category contains TOY (any case)",
  );
  await expect(page.locator("[data-block-id]").last()).toContainText("Toys");
});
