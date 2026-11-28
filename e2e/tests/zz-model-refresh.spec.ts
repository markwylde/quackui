import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { expect, type Page, test } from "@playwright/test";
import {
  ADMIN,
  ADMIN_NEW_PASSWORD,
  command,
  docTab,
  openFile,
  qat,
  signIn,
  statusBar,
} from "./helpers";

const sourceRow = (page: Page, name: string) =>
  page.getByRole("table", { name: "Sources" }).getByRole("row", { name: new RegExp(`^${name}`) });

const queryHeaders = (page: Page) => ({ origin: new URL(page.url()).origin });
const modelIdFromUrl = (page: Page) => page.url().match(/\/models\/([0-9a-f-]+)/)?.[1] ?? "";
const workspaceItem = (page: Page, name: string) => page.getByRole("row", { name, exact: true });
const itemsTab = (page: Page, name: string) =>
  page
    .getByRole("tablist", { name: "Show items" })
    .getByRole("tab", { name: new RegExp(`^${name}`) });

async function writeSource(name: string, statements: string[]) {
  const db = await DuckDBInstance.create(join("../.e2e-data", name));
  const con = await db.connect();
  try {
    for (const statement of statements) await con.run(statement);
    await con.run("CHECKPOINT");
  } finally {
    con.closeSync();
    db.closeSync();
  }
}

type ScannedSource = { id: string; name: string; status: string; fingerprint: string };

async function rescan(page: Page, name: string, previous?: string): Promise<ScannedSource> {
  const response = await page.request.post("/api/sources/scan", { headers: queryHeaders(page) });
  expect(response.status()).toBe(202);
  let current: ScannedSource | undefined;
  await expect
    .poll(
      async () => {
        const { sources } = await (await page.request.get("/api/sources")).json();
        current = sources.find((source: ScannedSource) => source.name === name);
        return current?.status === "ready" && current.fingerprint !== previous;
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  if (!current) throw new Error(`Missing source ${name}`);
  return current;
}

async function checkModelItems(page: Page) {
  const toCheck = statusBar(page).getByRole("button", { name: /\d+ to check/ });
  const looksRight = page.getByRole("group", { name: "Review" }).getByRole("button", {
    name: "Looks right",
    exact: true,
  });
  for (let i = 0; i < 20 && (await toCheck.count()) > 0; i++) {
    await toCheck.click();
    await looksRight.click();
  }
  await expect(statusBar(page)).toContainText("Everything checked");
}

test("a registered upload with a lost registration response survives reload", async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  await openFile(page, "Sources");
  let registered = (_id: string) => {};
  const registration = new Promise<string>((resolve) => {
    registered = resolve;
  });
  await page.route("**/api/sources/upload?*", async (route) => {
    const response = await route.fetch();
    const { source } = await response.json();
    registered(source.id);
  });
  await page.getByLabel("DuckDB file to upload").setInputFiles({
    name: "lost-response.duckdb",
    mimeType: "application/octet-stream",
    buffer: readFileSync("../.e2e-data/samples/web_analytics.duckdb"),
  });
  const sourceId = await registration;
  await page.reload();
  const row = sourceRow(page, "lost-response.duckdb");
  await expect(row).toHaveAccessibleName("lost-response.duckdb, Ready", { timeout: 60_000 });
  await expect(docTab(page, /lost-response/)).toHaveCount(0);
  await row.click();
  const draftRequest = page.waitForRequest((request) =>
    request.url().endsWith("/api/models/draft"),
  );
  await page.getByRole("button", { name: "New model from this source" }).click();
  expect((await draftRequest).postDataJSON().sources).toMatchObject([{ sourceId }]);
  await expect(page).toHaveURL(/\/models\/new\/[0-9a-f-]+$/);
  await expect(docTab(page, /lost-response/)).toHaveCount(1);
});

test("schema refresh preserves report results and field identity, including conflict recovery and replacement", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const originalName = "refresh_sales.duckdb";
  const replacementName = "refresh_replacement.duckdb";
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  await writeSource(originalName, [
    "CREATE TABLE sales_flat (customer_segment VARCHAR, net_amount DOUBLE, discard_me VARCHAR)",
    "INSERT INTO sales_flat VALUES ('Retail', 12, 'a'), ('Retail', 25, 'b'), ('Partner', 10, 'a')",
  ]);
  let source = await rescan(page, originalName);
  await openFile(page, "Sources");
  await sourceRow(page, originalName).click();
  await page.getByRole("button", { name: "New model from this source" }).click();
  await expect(page).toHaveURL(/\/models\/new\//);
  await itemsTab(page, "Measures").click();
  await workspaceItem(page, "Net amount, measure").click();
  await page.getByLabel("Label", { exact: true }).fill("Recognized revenue");
  await itemsTab(page, "Dimensions").click();
  await workspaceItem(page, "Discard me, dimension").click();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await checkModelItems(page);

  // Make the initial stamp stale while leaving the edited draft structurally valid.
  await writeSource(originalName, ["ALTER TABLE sales_flat ADD COLUMN intake_note VARCHAR"]);
  source = await rescan(page, originalName, source.fingerprint);
  const firstSave = page.waitForResponse(
    (r) => r.url().endsWith("/api/models") && r.request().method() === "POST",
  );
  await qat(page).getByRole("button", { name: "Save model" }).click();
  expect((await firstSave).status()).toBe(409);
  await expect(page.getByText("Review source changes", { exact: true })).toBeVisible();
  await command(page, "Home", "Re-infer changes");
  await expect(page.getByText(/Re-inference added/)).toBeVisible();
  await itemsTab(page, "All").click();
  await expect(workspaceItem(page, "Recognized revenue, measure")).toBeVisible();
  await expect(workspaceItem(page, "Intake note, dimension")).toBeVisible();
  await expect(workspaceItem(page, "Discard me, dimension")).toHaveCount(0);
  await qat(page).getByRole("button", { name: "Save model" }).click();
  await expect(page).toHaveURL(/\/models\/[0-9a-f-]+$/);
  const model = modelIdFromUrl(page);
  const modelUrl = `/models/${model}`;
  const readModel = async () => (await page.request.get(`/api${modelUrl}`)).json();
  const initial = (await readModel()).version;
  expect(initial.version).toBe(1);
  expect(initial.review.dismissed).toEqual([expect.stringContaining("discard_me")]);
  const amount = "m:refresh_sales.main.sales_flat.net_amount.sum";
  const segment = "d:refresh_sales.main.sales_flat.customer_segment";
  expect(initial.definition.measures).toContainEqual(
    expect.objectContaining({ id: amount, label: "Recognized revenue" }),
  );
  const reportResponse = await page.request.post("/api/reports", {
    headers: queryHeaders(page),
    data: {
      name: "Refresh validation report",
      modelId: model,
      definition: {
        blocks: [
          {
            id: "refresh-table",
            type: "table",
            title: "Revenue by segment",
            columns: [segment, amount],
            sort: [{ field: segment, dir: "asc" }],
            layout: { x: 0, y: 0, w: 500, h: 300 },
          },
        ],
      },
    },
  });
  expect(reportResponse.status()).toBe(201);
  const report = (await reportResponse.json()).report.id as string;
  const openReport = async () => {
    await page.goto(`/reports/${report}`);
    return page.locator('[data-block-id="refresh-table"]');
  };
  const reportCells = async () => {
    const block = await openReport();
    const cells = block.getByRole("cell");
    await expect(cells).toHaveText(["Partner", "10", "Retail", "37"]);
    return cells.allTextContents();
  };
  const before = await reportCells();
  const editModel = async (label: string) => {
    await page.goto(modelUrl);
    await command(page, "Home", label);
    await expect(page).toHaveURL(/\/edit$/);
  };

  await writeSource(originalName, [
    "ALTER TABLE sales_flat ADD COLUMN sales_channel VARCHAR DEFAULT 'Web'",
  ]);
  source = await rescan(page, originalName, source.fingerprint);
  await editModel("Review changes");
  await command(page, "Home", "Re-infer changes");
  await expect(page.getByText(/Re-inference added/)).toBeVisible();
  await itemsTab(page, "Dimensions").click();
  await expect(workspaceItem(page, "Sales channel, dimension")).toBeVisible();
  await qat(page).getByRole("button", { name: "Save version" }).click();
  await expect(page).toHaveURL(/\/models\/[0-9a-f-]+$/);
  const additive = (await readModel()).version;
  expect(additive.version).toBe(2);
  expect(additive.definition.measures.find(({ id }: { id: string }) => id === amount)).toEqual(
    initial.definition.measures.find(({ id }: { id: string }) => id === amount),
  );
  expect(additive.definition.dimensions.find(({ id }: { id: string }) => id === segment)).toEqual(
    initial.definition.dimensions.find(({ id }: { id: string }) => id === segment),
  );
  expect(await reportCells()).toEqual(before);

  await writeSource(originalName, [
    "ALTER TABLE sales_flat RENAME COLUMN net_amount TO billed_amount",
  ]);
  source = await rescan(page, originalName, source.fingerprint);
  await editModel("Review changes");
  await command(page, "Home", "Re-infer changes");
  await expect(page.getByText(/Re-inference added/)).toBeVisible();
  await itemsTab(page, "Measures").click();
  await workspaceItem(page, "Recognized revenue, measure").click();
  await page.getByLabel("Replacement column").selectOption("billed_amount");
  await expect(workspaceItem(page, "Billed amount, measure")).toHaveCount(0);
  await qat(page).getByRole("button", { name: "Save version" }).click();
  await expect(page).toHaveURL(/\/models\/[0-9a-f-]+$/);
  const repaired = (await readModel()).version;
  expect(repaired.version).toBe(3);
  expect(repaired.definition.measures).toContainEqual(
    expect.objectContaining({
      id: amount,
      label: "Recognized revenue",
      column: "billed_amount",
    }),
  );
  expect(await reportCells()).toEqual(before);
  await command(page, "Home", "Run now");
  await expect(page).toHaveURL(/\/runs\/[0-9a-f-]+$/);
  await expect(page.getByText("Succeeded", { exact: true }).first()).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByRole("region", { name: "Results" }).getByRole("cell")).toHaveText(before);

  await writeSource(replacementName, [
    "CREATE TABLE sales_flat (customer_segment VARCHAR, billed_amount DOUBLE, discard_me VARCHAR, intake_note VARCHAR, sales_channel VARCHAR)",
    "INSERT INTO sales_flat VALUES ('Retail', 9000, 'z', 'unrelated source', 'Other')",
  ]);
  const replacement = await rescan(page, replacementName);
  await editModel("Edit model");
  await page.getByRole("tab", { name: "Model", exact: true }).click();
  await page.getByLabel("Replace source refresh_sales").selectOption(replacement.id);
  await command(page, "Home", "Re-infer changes");
  await expect(page.getByText(/Re-inference added/)).toBeVisible();
  await checkModelItems(page);
  await qat(page).getByRole("button", { name: "Save version" }).click();
  await expect(page).toHaveURL(/\/models\/[0-9a-f-]+$/);
  const replaced = (await readModel()).version;
  expect(replaced.version).toBe(4);
  expect(replaced.sources).toMatchObject([{ alias: "refresh_sales", sourceId: replacement.id }]);
  expect(replaced.definition.measures).toContainEqual(
    expect.objectContaining({ column: "billed_amount" }),
  );
  expect(replaced.definition.measures).not.toContainEqual(expect.objectContaining({ id: amount }));
  expect(replaced.definition.dimensions).not.toContainEqual(
    expect.objectContaining({ id: segment }),
  );
  const block = await openReport();
  for (const field of [amount, segment])
    await expect(block.getByRole("listitem").filter({ hasText: field })).toBeVisible();
  await expect(block.getByRole("cell", { name: "9,000" })).toHaveCount(0);
});
