import { copyFileSync, mkdirSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { ADMIN, ADMIN_NEW_PASSWORD, fileList, openFile, qat, signIn, statusBar } from "./helpers";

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

test("the report editor's fields sit under their sources' folders", async ({ page }) => {
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  await openFile(page, "New");
  await page.locator("#new-model-name").fill("Lake");
  await page.getByLabel("retail.duckdb", { exact: true }).check();
  await page.getByLabel("be_web.duckdb", { exact: true }).check();
  await page.getByRole("button", { name: "Draft model" }).click();
  await expect(page).toHaveURL(/\/models\/new\/[0-9a-f-]+$/);
  const save = qat(page).getByRole("button", { name: "Save model" });
  const toCheck = statusBar(page).getByRole("button", { name: /\d+ to check/ });
  const looksRight = page
    .getByRole("group", { name: "Review" })
    .getByRole("button", { name: "Looks right", exact: true });
  await expect(toCheck.or(statusBar(page).getByText("Everything checked"))).toBeVisible();
  for (let i = 0; i < 200 && (await toCheck.count()) > 0; i++) {
    await page.keyboard.press("F8");
    await expect(page.getByRole("row", { selected: true })).toBeVisible();
    await looksRight.click();
  }
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page).toHaveURL(/\/models\/[0-9a-f-]+$/);

  // The model's own Fields pane nests tables under their files' directories.
  const modelFields = page.getByRole("list", { name: "Fields" });
  for (const dir of ["lake/", "silver/", "country=BE/", "samples/"])
    await expect(modelFields.getByRole("button", { name: dir, exact: true })).toBeVisible();

  // So does the report editor's.
  await openFile(page, "New");
  const report = page.getByRole("region", { name: "Report" });
  await report.getByLabel("Model", { exact: true }).selectOption({ label: "Lake (v1)" });
  await report.getByLabel("Name", { exact: true }).fill("Lake fields");
  await report.getByRole("button", { name: "Create report" }).click();
  await expect(page).toHaveURL(/\/reports\/[0-9a-f-]+\/edit$/);
  const fields = page.getByRole("list", { name: "Fields" });
  for (const dir of ["lake/", "silver/", "country=BE/", "samples/"])
    await expect(fields.getByRole("button", { name: dir, exact: true })).toBeVisible();
  await shots(page, "report-editor-field-folders");
});
