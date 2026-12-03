import { copyFileSync, mkdirSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { ADMIN, ADMIN_NEW_PASSWORD, fileList, openFile, signIn } from "./helpers";

// Runs last: it adds a file in nested directories of the data folder.
const row = (page: Page, name: string) =>
  fileList(page, "Sources").getByRole("row", { name: new RegExp(`^${name}`) });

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

test("File › Sources shows the data folder's directories as folders", async ({ page }) => {
  mkdirSync("../.e2e-data/lake/silver/country=BE", { recursive: true });
  copyFileSync(
    "../.e2e-data/samples/web_analytics.duckdb",
    "../.e2e-data/lake/silver/country=BE/be_web.duckdb",
  );

  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  await openFile(page, "Sources");
  await page.getByRole("button", { name: "Rescan folder" }).click();
  await expect(row(page, "be_web.duckdb")).toHaveAccessibleName("be_web.duckdb, Ready", {
    timeout: 60_000,
  });

  const grid = page.getByRole("treegrid", { name: "Sources" });
  await expect(grid).toBeVisible();
  for (const [name, level] of [
    ["lake/", "1"],
    ["silver/", "2"],
    ["country=BE/", "3"],
    ["be_web.duckdb", "4"],
    ["samples/", "1"],
    ["retail.duckdb", "2"],
    ["uploads/", "1"],
  ] as const)
    await expect(row(page, name)).toHaveAttribute("aria-level", level);
  await expect(row(page, "country=BE/")).toHaveAccessibleName("country=BE/, 1 file");

  await row(page, "silver/").click();
  const preview = page.getByRole("complementary", { name: "Preview" });
  await expect(preview).toContainText("data/lake/silver/ · 1 file");
  await shots(page, "source-folders");

  // Collapsed folders survive a reload.
  await page.getByRole("button", { name: "Collapse samples" }).click();
  await expect(row(page, "retail.duckdb")).toHaveCount(0);
  await page.reload();
  await expect(row(page, "samples/")).toHaveAttribute("aria-expanded", "false");
  await expect(row(page, "retail.duckdb")).toHaveCount(0);

  // The filter shows matches with their folders.
  await page.getByLabel("Filter sources").fill("retail");
  await expect(row(page, "samples/")).toHaveAttribute("aria-expanded", "true");
  await expect(row(page, "retail.duckdb")).toBeVisible();
  await expect(row(page, "be_web.duckdb")).toHaveCount(0);
  await shots(page, "source-folders-filter");
});

test("New › Model lists its sources under folders", async ({ page }) => {
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  await openFile(page, "New");
  const picker = page.locator("fieldset", { hasText: "Sources and their aliases" });
  for (const name of ["lake/", "silver/", "country=BE/", "samples/", "uploads/"])
    await expect(picker.getByRole("heading", { name, exact: true })).toBeVisible();
  await expect(picker.getByRole("checkbox", { name: "be_web.duckdb" })).toBeVisible();
  await picker.scrollIntoViewIfNeeded();
  await shots(page, "source-picker-new-model");
});
