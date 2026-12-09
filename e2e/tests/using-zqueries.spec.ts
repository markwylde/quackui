import { expect, type Page, test } from "@playwright/test";
import { ADMIN, ADMIN_NEW_PASSWORD, fileList, openFile, shot, signIn } from "./helpers";

// Runs after using-reports.spec.ts: reports have run queries.
test.describe.configure({ mode: "serial" });

async function shots(page: Page, name: string) {
  await shot(page, name);
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  // Colours fade between themes.
  await page.waitForTimeout(400);
  await shot(page, `${name}-dark`);
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}

test("an admin sees query status, the slowest queries and query time by report", async ({
  page,
}) => {
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  const slowest = (await (await page.request.get("/api/queries/slowest?window=24h")).json())
    .queries as { id: string; reportName: string | null; modelName: string }[];
  expect(slowest.length).toBeGreaterThan(0);

  await openFile(page, "Queries");
  await expect(page.getByLabel("Query status")).toContainText("Slots on this instance");
  await expect(page.getByRole("button", { name: "Active", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await shots(page, "66-queries-active");

  // Slowest in the last 24 hours, the slowest first, with its SQL beside it.
  await page.getByRole("button", { name: "Slowest", exact: true }).click();
  await page.getByLabel("Window").selectOption("24h");
  await expect(page).toHaveURL(/list=slowest/);
  await expect(page).toHaveURL(/window=24h/);
  const grid = fileList(page, "Slowest queries");
  await expect(grid.getByRole("row")).toHaveCount(Math.min(slowest.length, 200) + 1);
  await grid.getByRole("row").nth(1).click();
  await expect(page.getByRole("heading", { name: "SQL" })).toBeVisible();
  await expect(page.getByText(/SELECT/).first()).toBeVisible();
  await shots(page, "67-queries-slowest");

  // Query time by report: a report row opens the report.
  await page.getByRole("button", { name: "Reports", exact: true }).click();
  const ranking = fileList(page, "Query time by report");
  const named = ranking.getByRole("row").nth(1);
  await expect(named).toBeVisible();
  await shots(page, "68-queries-reports");
  await named.dblclick();
  await expect(page).toHaveURL(/\/reports\/[0-9a-f-]{36}/);
});
