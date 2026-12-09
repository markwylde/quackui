import { expect, type Page, test } from "@playwright/test";
import { ADMIN, ADMIN_NEW_PASSWORD, fileList, openFile, shot, signIn } from "./helpers";

// Runs after using-reports.spec.ts: there are reports to count.
test.describe.configure({ mode: "serial" });

async function shots(page: Page, name: string) {
  await shot(page, name);
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  // Colours fade between themes.
  await page.waitForTimeout(400);
  await shot(page, `${name}-dark`);
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}

type Row = { id: string; name: string; views: number };
const usage = async (page: Page): Promise<Row[]> =>
  (await (await page.request.get("/api/usage/reports?days=30")).json()).reports;

test("an admin sees which reports are used and opening one counts a view", async ({ page }) => {
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  const before = await usage(page);
  expect(before.length).toBeGreaterThan(0);

  await openFile(page, "Usage");
  const grid = fileList(page, "Report usage");
  await expect(grid.getByRole("row")).toHaveCount(before.length + 1);

  // Opening a report from the list counts one view.
  const target = before[0] as Row;
  const row = grid.getByRole("row", { name: new RegExp(`^${target.name}`) }).first();
  await row.dblclick();
  await expect(page).toHaveURL(new RegExp(`/reports/${target.id}`));
  await expect
    .poll(async () => (await usage(page)).find((r) => r.id === target.id)?.views)
    .toBe(target.views + 1);

  await openFile(page, "Usage");
  await page.getByRole("button", { name: "Views" }).click();
  await expect(page.getByRole("columnheader", { name: "Views" })).toHaveAttribute(
    "aria-sort",
    "descending",
  );
  await shots(page, "64-usage-reports");

  // Unused only keeps just the reports nobody used, and stays in the address.
  // The box follows the address, which updates a moment after the click.
  const unused = page.getByRole("checkbox", { name: /Unused only/ });
  await unused.click();
  await expect(unused).toBeChecked();
  await expect(page).toHaveURL(/unused=1/);
  await expect(grid.getByRole("row", { name: new RegExp(`^${target.name}`) })).toHaveCount(0);

  await page.getByRole("button", { name: "Models", exact: true }).click();
  await unused.click();
  await expect(unused).not.toBeChecked();
  await page.getByLabel("Window").selectOption("90");
  await expect(page).toHaveURL(/list=models/);
  await expect(page).toHaveURL(/days=90/);
  await expect(fileList(page, "Model usage").getByRole("row").nth(1)).toBeVisible();
  await shots(page, "65-usage-models");
});
