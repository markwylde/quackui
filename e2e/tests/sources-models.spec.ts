import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import {
  ADMIN,
  ADMIN_NEW_PASSWORD,
  docTab,
  EDITOR,
  fileList,
  openFile,
  openRow,
  qat,
  shot,
  signIn,
  statusBar,
  VIEWER,
} from "./helpers";

// Runs after app.spec.ts (files run in name order on one worker): by then the admin password has
// been changed and the editor and viewer accounts exist.
test.describe.configure({ mode: "serial" });

const sourceRow = (page: Page, name: string) =>
  fileList(page, "Sources").getByRole("row", { name: new RegExp(`^${name}`) });

test("File › Sources lists the samples; a source opens as a document", async ({ page }) => {
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  await openFile(page, "Sources");
  for (const name of ["retail.duckdb", "web_analytics.duckdb"])
    await expect(sourceRow(page, name)).toHaveAccessibleName(`${name}, Ready`, {
      timeout: 60_000,
    });

  // Selecting shows the preview; Enter opens the document.
  await sourceRow(page, "retail.duckdb").click();
  const preview = page.getByRole("complementary", { name: "Preview" });
  await expect(preview).toContainText("sales");
  await openRow(page, "Sources", /^retail\.duckdb/);
  await expect(page).toHaveURL(/\/sources\/[0-9a-f-]+$/);
  await expect(docTab(page, /retail\.duckdb/)).toBeVisible();
  await page
    .getByRole("button", { name: /^sales/ })
    .first()
    .click();
  await expect(page.getByText("unit_price", { exact: true })).toBeVisible();
  await expect(page.getByText("sales.product_id → dim_product.product_id")).toBeVisible();
  await shot(page, "05-source-doc");
});

test("an upload opens one unsaved draft, with its source recoverable from Sources", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  await openFile(page, "Sources");
  await page.getByLabel("Data file to upload").setInputFiles({
    name: "uploaded_web.duckdb",
    mimeType: "application/octet-stream",
    buffer: readFileSync("../.e2e-data/samples/web_analytics.duckdb"),
  });
  await expect(page).toHaveURL(/\/models\/new\/[0-9a-f-]+$/, { timeout: 60_000 });
  await expect(docTab(page, "uploaded web")).toHaveCount(1);
  await expect(statusBar(page)).toContainText("Not saved yet");
  await openFile(page, "Models");
  await expect(page.getByRole("row", { name: /uploaded web/ })).toHaveCount(0);
  await openFile(page, "Sources");
  await expect(sourceRow(page, "uploaded_web.duckdb")).toHaveAccessibleName(
    "uploaded_web.duckdb, Ready",
    { timeout: 60_000 },
  );
});

test("an uploaded Parquet file is a source with one table, and drafts a model", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  await openFile(page, "Sources");
  await page.getByLabel("Data file to upload").setInputFiles("fixtures/web orders.parquet");
  await expect(page).toHaveURL(/\/models\/new\/[0-9a-f-]+$/, { timeout: 60_000 });
  await expect(docTab(page, "web orders")).toHaveCount(1);
  await shot(page, "parquet-model-draft");

  await openFile(page, "Sources");
  await expect(sourceRow(page, "web orders.parquet")).toHaveAccessibleName(
    "web orders.parquet, Ready",
    { timeout: 60_000 },
  );
  await sourceRow(page, "web orders.parquet").click();
  const preview = page.getByRole("complementary", { name: "Preview" });
  await expect(preview).toContainText("1 table");
  await expect(preview).toContainText("web_orders");
  await expect(preview).toContainText("500 rows");
  await shot(page, "parquet-sources");
  await openRow(page, "Sources", /^web orders\.parquet/);
  await expect(page.getByText("order_total", { exact: true })).toBeVisible();
  await shot(page, "parquet-source-doc");

  await openFile(page, "Sources");
  await page.getByLabel("Data file to upload").setInputFiles({
    name: "not-really.parquet",
    mimeType: "application/octet-stream",
    buffer: Buffer.from("id,name\n1,a\n2,b\n"),
  });
  await expect(page.getByText("not a DuckDB database, Parquet file or CSV file")).toBeVisible();
  await shot(page, "parquet-upload-refused");
});

test("File › New › Model drafts a model; the admin reviews each item and saves", async ({
  page,
}) => {
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  await openFile(page, "New");
  await page.locator("#new-model-name").fill("Retail");
  await page.getByLabel("retail.duckdb", { exact: true }).check();
  await page.getByRole("button", { name: "Draft model" }).click();

  // The draft opens as a document in Editing, with the unsure items to check first.
  await expect(page).toHaveURL(/\/models\/new\/[0-9a-f-]+$/);
  await expect(docTab(page, /Retail/)).toBeVisible();
  const save = qat(page).getByRole("button", { name: "Save model" });
  const toCheck = statusBar(page).getByRole("button", { name: /\d+ to check/ });
  await expect(toCheck).toBeVisible();
  await expect(save).toBeDisabled();
  await shot(page, "06-model-draft");

  // F8 selects the next item; Looks right accepts it.
  const looksRight = page
    .getByRole("group", { name: "Review" })
    .getByRole("button", { name: "Looks right", exact: true });
  for (let i = 0; i < 50 && (await toCheck.count()) > 0; i++) {
    await page.keyboard.press("F8");
    await expect(page.getByRole("row", { selected: true })).toBeVisible();
    await looksRight.click();
  }
  await expect(statusBar(page)).toContainText("Everything checked");
  await expect(save).toBeEnabled();
  await save.click();

  // Saved, it becomes the model document.
  await expect(page).toHaveURL(/\/models\/[0-9a-f-]+$/);
  const tree = page.getByRole("list", { name: "Fields" });
  await expect(tree.getByText("Date calendar")).toBeVisible();
  await expect(tree.getByText("Product categories")).toBeVisible();
  await expect(tree.getByText("Net amount")).toBeVisible();
  await expect(docTab(page)).toHaveCount(1);

  await openFile(page, "Models");
  await page
    .getByRole("table", { name: "Models" })
    .getByRole("row", { name: /^Retail/ })
    .click();
  await expect(page.getByRole("complementary", { name: "Preview" })).toContainText("v1");

  // Only admins can use it until a group is granted use: share it with Everyone.
  await page.getByRole("button", { name: "Permissions", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Only admins can use this model");
  await dialog.getByLabel(/^Everyone/).check();
  await dialog.getByRole("button", { name: "Save permissions" }).click();
  await expect(dialog).toHaveCount(0);
});

test("editors and viewers read models but can't edit or draft them", async ({ page }) => {
  for (const u of [EDITOR, VIEWER]) {
    await signIn(page, u.email, u.password);
    await openFile(page, "Models");
    await openRow(page, "Models", /^Retail/);
    await expect(page.getByRole("list", { name: "Fields" })).toBeVisible();
    await expect(page.getByText("Reading · view only")).toBeVisible();
    await expect(
      page.getByRole("group", { name: "Mode", exact: true }).filter({ visible: true }),
    ).toHaveCount(0);
    await page.goto(`${new URL(page.url()).pathname}/edit`);
    await expect(page.getByText("You're not authorised to view this page")).toBeVisible();
  }
  // The viewer now sees the source behind Retail, read only.
  await openFile(page, "Sources");
  await openRow(page, "Sources", /^retail\.duckdb/);
  await expect(page).toHaveURL(/\/sources\/[0-9a-f-]+$/);
  await expect(page.getByRole("button", { name: "New model" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  // Editors may start reports but not models.
  await signIn(page, EDITOR.email, EDITOR.password);
  await openFile(page, "New");
  await expect(page.getByRole("heading", { name: "Report", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Draft model" })).toHaveCount(0);
});

test("a viewer runs a query on the retail model through the API", async ({ page, baseURL }) => {
  await signIn(page, VIEWER.email, VIEWER.password);
  const list = await (await page.request.get("/api/models")).json();
  const retail = (list.models ?? list).find((m: { name: string }) => m.name === "Retail");
  const r = await page.request.post(`/api/models/${retail.id}/query`, {
    headers: { origin: baseURL ?? "" },
    data: {
      spec: {
        dimensions: ["d:retail.main.dim_product.category"],
        measures: ["m:retail.main.sales.quantity.sum", "m:retail.main.returns.return_quantity.sum"],
        sort: [{ field: "m:retail.main.sales.quantity.sum", dir: "desc" }],
      },
    },
  });
  expect(r.status()).toBe(200);
  const body = await r.json();
  expect(body.columns.map((c: { role: string }) => c.role)).toEqual([
    "dimension",
    "measure",
    "measure",
  ]);
  expect(body.rows.length).toBeGreaterThan(3);
  expect(body.rows[0][1]).toBeGreaterThanOrEqual(body.rows[1][1]);
});
