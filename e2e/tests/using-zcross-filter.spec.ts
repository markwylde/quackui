import { expect, type Page, test } from "@playwright/test";
import { EDITOR, shot, signIn } from "./helpers";

// Runs after using-reports.spec.ts: the Retail model and the editor account exist.
test.describe.configure({ mode: "serial" });
test.use({ viewport: { width: 1360, height: 1200 } });

const D = (table: string, column: string) => `d:retail.main.${table}.${column}`;
const qty = "m:retail.main.sales.quantity.sum";
const category = D("dim_product", "category");
const year = D("dim_date", "year");
let reportId = "";

const block = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const bodyRows = (page: Page, name: string) => block(page, name).locator("tbody tr");

test("an editor saves a report whose category table filters the other blocks", async ({ page }) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  const { models } = await (await page.request.get("/api/models")).json();
  const modelId = models.find((m: { name: string }) => m.name === "Retail").id;
  const created = await page.request.post("/api/reports", {
    headers: { Origin: new URL(page.url()).origin },
    data: {
      name: "Cross-filtered sales",
      modelId,
      writeFeatures: ["crossFilters"],
      definition: {
        blocks: [
          {
            id: "cats",
            type: "table",
            title: "Units by category",
            columns: [{ field: category }, { field: qty }],
            sort: [{ field: qty, dir: "desc" }],
            crossFilter: true,
            layout: { x: 0, y: 0, w: 420, h: 340 },
          },
          {
            id: "chart",
            type: "chart",
            chart: "column",
            title: "Units by year",
            category: year,
            measures: [qty],
            layout: { x: 440, y: 0, w: 560, h: 340 },
          },
          {
            id: "years",
            type: "table",
            title: "Year detail",
            columns: [{ field: year }, { field: qty }],
            sort: [{ field: year, dir: "asc" }],
            layout: { x: 0, y: 360, w: 420, h: 280 },
          },
          {
            id: "all",
            type: "table",
            title: "All years",
            columns: [{ field: year }, { field: qty }],
            sort: [{ field: year, dir: "asc" }],
            ignoreCrossFilters: true,
            layout: { x: 440, y: 360, w: 560, h: 280 },
          },
        ],
      },
    },
  });
  expect(created.status()).toBe(201);
  reportId = (await created.json()).report.id;
});

test("a reader clicks a category, sees the other blocks follow, and clears it", async ({
  page,
}) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  await page.goto(`/reports/${reportId}`);
  const cats = block(page, "Units by category");
  const first = cats.locator("tbody tr").first().getByRole("button");
  await expect(first).toHaveAttribute("aria-pressed", "false");
  const picked = (await first.textContent())?.trim() ?? "";
  const detail = bodyRows(page, "Year detail");
  await expect(detail.first()).toBeVisible();
  const before = await detail.allTextContents();
  const untouched = await bodyRows(page, "All years").allTextContents();

  await first.click();
  await expect(first).toHaveAttribute("aria-pressed", "true");
  const bar = page.getByRole("region", { name: "Filtered by" });
  await expect(bar).toContainText(`Category: ${picked}`);
  await expect.poll(() => detail.allTextContents()).not.toEqual(before);
  expect(await bodyRows(page, "All years").allTextContents()).toEqual(untouched);
  // The source keeps every category.
  expect(await cats.locator("tbody tr").count()).toBeGreaterThan(1);
  await expect(block(page, "Units by year").locator("canvas")).toBeVisible();
  await expect(page.getByText(/Loading/)).toHaveCount(0);
  await page.mouse.move(5, 5);
  await shot(page, "75-cross-filter");

  await bar.getByRole("button", { name: "Clear all" }).click();
  await expect(bar).toHaveCount(0);
  await expect.poll(() => detail.allTextContents()).toEqual(before);
});

test("the setting is in the block's Properties", async ({ page }) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  await page.goto(`/reports/${reportId}/edit`);
  await page.locator('[data-block-id="cats"]').click();
  const props = page.getByRole("region", { name: "Properties", exact: true });
  await expect(props.getByRole("checkbox", { name: "Clicks filter other blocks" })).toBeChecked();
  const receives = props.getByRole("checkbox", { name: "Filtered by other blocks" });
  await expect(receives).toBeChecked();
  await receives.scrollIntoViewIfNeeded();
  await shot(page, "75-cross-filter-properties");
});
