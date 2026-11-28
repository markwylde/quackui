import { readFile, writeFile } from "node:fs/promises";
import { type Download, expect, type Page, test } from "@playwright/test";
import { command, EDITOR, openFile, openRow, ribbon, shot, signIn, VIEWER } from "./helpers";

// Runs after using-reports.spec.ts and using-runs.spec.ts: "Sales overview" (a table and a
// crosstab, with a required Year prompt) exists and has finished runs.
test.describe.configure({ mode: "serial" });

async function openAnsweredReport(page: Page) {
  await openFile(page, "Reports");
  await openRow(page, "Reports", "Sales overview");
  await expect(page).toHaveURL(/\/reports\/[0-9a-f-]+$/);
  await page.getByLabel("Year values").fill("2024");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.locator("[data-report-table-viewport]").first()).toBeVisible();
}

async function bytesOf(download: Download) {
  const path = await download.path();
  return readFile(path);
}

/** Starts a download from `action` and returns it once the browser has the file. */
async function downloadFrom(page: Page, action: () => Promise<void>) {
  const pending = page.waitForEvent("download", { timeout: 60_000 });
  await action();
  return pending;
}

async function exportMenu(page: Page, item: RegExp) {
  await ribbon(page).getByRole("tab", { name: "Home", exact: true }).click();
  await page
    .getByRole("tabpanel", { name: "Home", exact: true })
    .getByRole("button", { name: "Export", exact: true })
    .click();
  await page.getByRole("menuitem", { name: item }).click();
}

async function blockMenu(page: Page, item: string, name?: string) {
  await page.locator("[data-report-table-viewport]").first().click({ button: "right" });
  if (name) await shot(page, name);
  await page.getByRole("menuitem", { name: item }).click();
}

test("a viewer downloads a block as CSV, and the report as Excel and PDF", async ({ page }) => {
  await signIn(page, VIEWER.email, VIEWER.password);
  await openAnsweredReport(page);

  const csv = await downloadFrom(page, () => blockMenu(page, "Export as CSV", "40-block-menu"));
  expect(csv.suggestedFilename()).toMatch(/^Sales overview - .+\.csv$/);
  const text = (await bytesOf(csv)).toString("utf8");
  expect(text.charCodeAt(0)).toBe(0xfeff);
  expect(text.split("\r\n").length).toBeGreaterThan(2);

  const xlsx = await downloadFrom(page, () => exportMenu(page, /Excel workbook/));
  expect(xlsx.suggestedFilename()).toBe("Sales overview.xlsx");
  expect((await bytesOf(xlsx)).subarray(0, 2).toString()).toBe("PK");

  await shot(page, "40-export-menu");
  const pdf = await downloadFrom(page, () => exportMenu(page, /PDF/));
  expect(pdf.suggestedFilename()).toBe("Sales overview.pdf");
  const pdfBytes = await bytesOf(pdf);
  expect(pdfBytes.subarray(0, 5).toString()).toBe("%PDF-");
  await expect(page.getByRole("status", { name: "Export progress" })).toHaveCount(0);
});

test("Print opens the browser print dialog from the results on screen", async ({ page }) => {
  await signIn(page, VIEWER.email, VIEWER.password);
  await openAnsweredReport(page);
  await page.evaluate(() => {
    window.print = () => {
      (window as unknown as { printed: boolean }).printed = true;
    };
  });
  await command(page, "Home", "Print");
  await expect
    .poll(() => page.evaluate(() => (window as { printed?: boolean }).printed))
    .toBe(true);
});

test("a finished run exports a block as CSV from its stored results", async ({ page }) => {
  await signIn(page, VIEWER.email, VIEWER.password);
  await openFile(page, "Runs");
  await openRow(page, "Runs", /^Run of Sales overview, succeeded/);
  await expect(page).toHaveURL(/\/runs\/[0-9a-f-]+$/);
  await expect(page.locator("[data-report-table-viewport]").first()).toBeVisible({
    timeout: 30_000,
  });
  const csv = await downloadFrom(page, () => blockMenu(page, "Export as CSV"));
  expect(csv.suggestedFilename()).toMatch(/\.csv$/);
  expect((await bytesOf(csv)).toString("utf8").split("\r\n").length).toBeGreaterThan(2);
  await shot(page, "41-run-export");
});

test("a chart above a 600-row table becomes a multi-page PDF", async ({ page }) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  const { models } = await (await page.request.get("/api/models")).json();
  const modelId = models.find((m: { name: string }) => m.name === "Retail").id;
  const D = (table: string, column: string) => `d:retail.main.${table}.${column}`;
  const qty = "m:retail.main.sales.quantity.sum";
  const day = D("dim_date", "full_date");
  const headers = { Origin: new URL(page.url()).origin };
  const created = await page.request.post("/api/reports", {
    headers,
    data: {
      name: "Daily units",
      modelId,
      definition: {
        blocks: [
          {
            id: "c",
            type: "chart",
            chart: "bar",
            title: "Units by category",
            category: D("dim_product", "category"),
            measures: [qty],
            layout: { x: 0, y: 0, w: 1000, h: 320 },
          },
          {
            id: "t",
            type: "table",
            title: "Units by day",
            columns: [{ field: day }, { field: qty }],
            sort: [{ field: day, dir: "asc" }],
            limit: 600,
            pageSize: 25,
            layout: { x: 0, y: 340, w: 1000, h: 320 },
          },
        ],
      },
    },
  });
  expect(created.status()).toBe(201);
  const { report } = await created.json();
  const spec = {
    dimensions: [day],
    measures: [qty],
    sort: [{ field: day, dir: "asc" }],
    limit: 600,
  };
  const queried = await page.request.post(`/api/models/${modelId}/query`, {
    headers,
    data: { spec },
  });
  const { rows } = await queried.json();
  expect(rows).toHaveLength(600);

  await page.goto(`/reports/${report.id}`);
  await expect(page.locator("[data-report-table-viewport]").first()).toBeVisible();
  await expect(page.locator("[data-chart-state='drawn']").first()).toBeVisible();
  await ribbon(page).getByRole("tab", { name: "Home", exact: true }).click();
  await page
    .getByRole("tabpanel", { name: "Home", exact: true })
    .getByRole("button", { name: "Export", exact: true })
    .click();
  await shot(page, "42-export-menu-open");
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await shot(page, "42-export-menu-open-dark");
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  const pdf = await downloadFrom(page, () => page.getByRole("menuitem", { name: /PDF/ }).click());
  const bytes = await bytesOf(pdf);
  expect(bytes.toString("latin1").match(/\/Type\s*\/Page\b(?!s)/g)?.length ?? 0).toBeGreaterThan(5);
  // Kept beside the screenshots so a person can look at the pages (and the last row) afterwards.
  await pdf.saveAs("screenshots/43-daily-units.pdf");
  await writeFile("screenshots/43-daily-units-last-row.json", JSON.stringify(rows[599]));
});
