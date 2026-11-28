import { expect, type Page, test } from "@playwright/test";
import {
  command,
  EDITOR,
  openFile,
  openRow,
  pick,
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

test("an editor adds a period prompt in the report's time zone", async ({ page }) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  await openFile(page, "New");
  await page.getByLabel("Name", { exact: true }).fill("Recent sales");
  // Team (shared with Everyone by using-access.spec.ts) so the viewer can read it.
  await page.getByLabel("Folder", { exact: true }).selectOption({ label: "Team" });
  await page.getByRole("button", { name: "Create report" }).click();
  const canvas = page.getByTestId("report-page");
  await tree(page, "Category").dragTo(canvas, { targetPosition: { x: 40, y: 40 } });
  await expect(page.locator("[data-block-id]").last()).toBeVisible();

  // Report time zone, from the report's own Properties.
  const properties = page.getByRole("region", { name: "Properties", exact: true });
  await properties.getByRole("button", { name: "Report", exact: true }).click();
  await properties.getByLabel("Report time zone").selectOption("Europe/London");

  const filters = page.getByRole("region", { name: "Report filters" });
  await pick(page, filters, "Add filter to Report filters", "full", /^Full date/);
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Condition").selectOption("in_period");
  await dialog.getByLabel("Full date period").selectOption("last");
  await dialog.getByLabel("Full date count").fill("30");
  await dialog.getByLabel("Full date unit").selectOption("day");
  await expect(dialog.getByText(/Today this means .* \(Europe\/London\)\./)).toBeVisible();
  await expect(dialog.getByText(/report’s time zone \(Europe\/London\)/)).toBeVisible();
  await dialog.getByLabel("Ask the viewer (prompt)").check();
  await dialog.getByLabel("Prompt label").fill("When");
  await shot(page, "20-period-filter");
  await dialog.getByRole("button", { name: "Save filter" }).click();
  await expect(filters).toContainText("When?");

  await qat(page).getByRole("button", { name: "Save" }).click();
  await expect(statusBar(page)).toContainText("Saved");
});

test("a viewer answers with a period, reads its dates, and a run records them", async ({
  page,
}) => {
  await signIn(page, VIEWER.email, VIEWER.password);
  await openFile(page, "Reports");
  await openRow(page, "Reports", "Recent sales");
  await expect(page).toHaveURL(/\/reports\/[0-9a-f-]+$/);

  const dates = page.getByRole("list", { name: "Period dates" });
  await expect(dates).toContainText("Full date: Last 30 days");
  await expect(dates).toContainText("(Europe/London)");

  const prompts = page.getByRole("form", { name: "Prompts" });
  await prompts.getByLabel("When period").selectOption("previous");
  await prompts.getByLabel("When unit").selectOption("year");
  await prompts.getByRole("button", { name: "Apply" }).click();
  // The answer stays relative in the address.
  await expect(page).toHaveURL(/p\.[^=]+=%5B%22previous%3Ayear%22%5D/);
  const lastYear = new Date().getUTCFullYear() - 1;
  await expect(dates).toContainText(
    `Full date: Previous year, ${lastYear}-01-01 to ${lastYear}-12-31 (Europe/London)`,
  );
  await shot(page, "21-period-reading");

  await command(page, "Home", "Run now");
  await expect(page).toHaveURL(/\/runs\/[0-9a-f-]+/);
  await expect(page.getByText("Succeeded").first()).toBeVisible({ timeout: 30_000 });
  const runDates = page.getByRole("list", { name: "Period dates" });
  await expect(runDates).toContainText(
    `Full date: Previous year, ${lastYear}-01-01 to ${lastYear}-12-31 (Europe/London)`,
  );
  await expect(page.getByLabel("Prompt answers")).toContainText("Previous year");
  await shot(page, "22-period-run");
});
