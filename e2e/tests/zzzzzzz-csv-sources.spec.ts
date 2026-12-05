import { expect, type Page, test } from "@playwright/test";
import { ADMIN, ADMIN_NEW_PASSWORD, docTab, fileList, openFile, openRow, signIn } from "./helpers";

// Runs after the source-folder tests, so its upload doesn't change what they see.
test.describe.configure({ mode: "serial" });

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

const STORES = [
  "store;region;revenue;note",
  "S1;North;120.5;ok",
  "S2;South;80.25;n/a",
  "S3;North;42;ok",
  "",
].join("\n");

test("an uploaded CSV is read with its detected format, and its settings re-read it", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  await openFile(page, "Sources");
  await page.getByLabel("Data file to upload").setInputFiles({
    name: "store revenue.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(STORES),
  });

  // Like any upload, it drafts a model over the file.
  await expect(page).toHaveURL(/\/models\/new\/[0-9a-f-]+$/, { timeout: 60_000 });
  await expect(docTab(page, "store revenue")).toHaveCount(1);
  await expect(page.getByText("revenue", { exact: true }).first()).toBeVisible();
  await shots(page, "csv-model-draft");

  // The preview names the format and the detected delimiter.
  await openFile(page, "Sources");
  await expect(row(page, "store revenue.csv")).toHaveAccessibleName("store revenue.csv, Ready", {
    timeout: 60_000,
  });
  await row(page, "store revenue.csv").click();
  const preview = page.getByRole("complementary", { name: "Preview" });
  await expect(preview).toContainText("CSV · delimiter ; · header");
  await expect(preview).toContainText("3 rows");
  await shots(page, "csv-sources");

  // The document shows what was detected; an admin sets null text and it is read again.
  await openRow(page, "Sources", /^store revenue\.csv/);
  await expect(page).toHaveURL(/\/sources\/[0-9a-f-]+$/);
  const panel = page.locator("section", { hasText: "CSV settings" });
  await expect(panel.getByLabel("Delimiter", { exact: true })).toHaveValue("");
  await expect(panel.getByRole("option", { name: "Detect (found ;)" })).toHaveCount(1);
  await expect(page.getByText("note", { exact: true }).first()).toBeVisible();
  await panel.getByLabel("Null text").fill("n/a");
  await shots(page, "csv-settings");
  await panel.getByRole("button", { name: "Save and re-read" }).click();
  await expect(panel.getByText("Saved. The file is being read again.")).toBeVisible();
  await expect(panel.getByLabel("Null text")).toHaveValue("n/a");

  await openFile(page, "Sources");
  await expect(row(page, "store revenue.csv")).toHaveAccessibleName("store revenue.csv, Ready", {
    timeout: 60_000,
  });
  await page.reload();
  await openRow(page, "Sources", /^store revenue\.csv/);
  await expect(
    page.locator("section", { hasText: "CSV settings" }).getByLabel("Null text"),
  ).toHaveValue("n/a");
  await shots(page, "csv-settings-saved");
});
