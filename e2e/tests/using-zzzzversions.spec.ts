import { expect, type Page, test } from "@playwright/test";
import { ADMIN, ADMIN_NEW_PASSWORD, shot, signIn } from "./helpers";

// Runs after using-reports.spec.ts: the Retail model exists.

const D = (table: string, column: string) => `d:retail.main.${table}.${column}`;
const QTY = "m:retail.main.sales.quantity.sum";

async function shots(page: Page, name: string) {
  for (const theme of ["light", "dark"]) {
    await page.evaluate(
      (t) => document.documentElement.classList.toggle("dark", t === "dark"),
      theme,
    );
    // Colours fade between themes.
    await page.waitForTimeout(400);
    await shot(page, `${name}-${theme}`);
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}

const table = {
  id: "t",
  tabId: "p",
  type: "table",
  title: "Categories",
  columns: [{ field: D("dim_product", "category") }, { field: QTY }],
  layout: { x: 0, y: 0, w: 480, h: 320 },
};
const chart = {
  id: "c",
  tabId: "p",
  type: "chart",
  chart: "column",
  title: "Quantity chart",
  category: D("dim_product", "category"),
  measures: [QTY],
  layout: { x: 500, y: 0, w: 560, h: 320 },
};

test("an editor compares an earlier revision and restores it", async ({ page }) => {
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  const headers = { Origin: new URL(page.url()).origin };
  const { models } = await (await page.request.get("/api/models")).json();
  const created = await page.request.post("/api/reports", {
    headers,
    data: {
      name: "Versioned quantities",
      modelId: models.find((m: { name: string }) => m.name === "Retail").id,
      writeFeatures: ["reportContent"],
      definition: { tabs: [{ id: "p", name: "Page 1" }], blocks: [table, chart] },
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  const id = (await created.json()).report.id as string;
  // A second save drops the chart and renames the report.
  const saved = await page.request.put(`/api/reports/${id}`, {
    headers,
    data: {
      name: "Quantities",
      revision: 1,
      writeFeatures: ["reportContent"],
      definition: { tabs: [{ id: "p", name: "Page 1" }], blocks: [table] },
    },
  });
  expect(saved.status(), await saved.text()).toBe(200);

  await page.goto(`/reports/${id}?pane=versions`);
  await expect(page.getByRole("region", { name: "Categories" })).toBeVisible();
  const list = page.getByRole("list", { name: "Revisions" });
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await expect(list.getByRole("listitem").first()).toContainText("Current");
  await shots(page, "95-versions-list");

  await page.getByRole("button", { name: "Compare revision 1" }).click();
  const changes = page.getByRole("list", { name: "Changes since revision 1" });
  await expect(changes).toContainText("Quantities");
  await expect(changes).toContainText("Quantity chart");
  await shots(page, "96-versions-compare");

  await page.getByRole("button", { name: "Restore", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Restore revision 1?" });
  await confirm.getByRole("button", { name: "Restore" }).click();
  await expect(page.getByRole("heading", { name: "Versioned quantities", level: 1 })).toBeVisible();
  await expect(page.getByRole("region", { name: "Quantity chart" })).toBeVisible();
  await expect(list.getByRole("listitem")).toHaveCount(3);
  await expect(list.getByRole("listitem").first()).toContainText("#3");
  await shots(page, "97-versions-restored");
});
