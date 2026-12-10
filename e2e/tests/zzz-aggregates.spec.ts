import { expect, type Page, test } from "@playwright/test";
import { ADMIN, ADMIN_NEW_PASSWORD, command, openFile, openRow, shot, signIn } from "./helpers";

test.describe.configure({ mode: "serial" });

const LABEL = "Sales by year, country and category";
const origin = (page: Page) => ({ origin: new URL(page.url()).origin });

async function both(page: Page, name: string) {
  await shot(page, name);
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await shot(page, `${name}-dark`);
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}

test("an admin defines an aggregate and queries read it once it's built", async ({ page }) => {
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  const { models } = await (await page.request.get("/api/models")).json();
  const modelId = models.find((m: { name: string }) => m.name === "Retail").id as string;
  const { version } = await (await page.request.get(`/api/models/${modelId}`)).json();
  type Item = { id: string; label: string; column: string | null; table: { table: string } };
  const find = (items: Item[], table: string, column: string) =>
    items.find((x) => x.table.table === table && x.column === column) as Item;
  const tableLabel = (table: string) =>
    version.definition.tables.find((t: { ref: { table: string } }) => t.ref.table === table)
      .label as string;
  const year = find(version.definition.dimensions, "dim_date", "year");
  const country = find(version.definition.dimensions, "dim_store", "country");
  const category = find(version.definition.dimensions, "dim_product", "category");
  const qty = find(version.definition.measures, "sales", "quantity");
  const net = find(version.definition.measures, "sales", "net_amount");

  await openFile(page, "Models");
  await openRow(page, "Models", /^Retail/);
  await command(page, "Home", "Aggregates");
  const d = page.getByRole("dialog", { name: /^Aggregates/ });
  await expect(d.getByText("No aggregates yet.")).toBeVisible();

  await d.getByRole("button", { name: "New aggregate" }).click();
  const form = d.getByRole("form", { name: "New aggregate" });
  await form.getByLabel("Label").fill(LABEL);
  await form.getByLabel("Fact table").selectOption({ label: tableLabel("sales") });
  for (const [table, dim] of [
    ["dim_date", year],
    ["dim_store", country],
    ["dim_product", category],
  ] as const)
    await form
      .getByRole("group", { name: `${tableLabel(table)} dimensions` })
      .getByLabel(dim.label, { exact: true })
      .check();
  const measures = form.getByRole("group", { name: "Measures" });
  await measures.getByLabel(qty.label, { exact: true }).check();
  await measures.getByLabel(net.label, { exact: true }).check();
  await both(page, "aggregates-form");

  await form.getByRole("button", { name: "Add aggregate" }).click();
  const card = d.getByRole("listitem", { name: LABEL });
  await expect(card).toBeVisible();
  // The build runs as a job; the dialog polls while it does.
  await expect(card.getByText("Ready", { exact: true })).toBeVisible({ timeout: 120_000 });
  await expect(card.getByText(/ of [\d,]+ rows/)).toBeVisible();

  // A report query by year reads the aggregate.
  const res = await page.request.post(`/api/models/${modelId}/query`, {
    headers: origin(page),
    data: { spec: { dimensions: [year.id], measures: [qty.id, net.id] }, cache: "refresh" },
  });
  expect(res.status()).toBe(200);
  const result = await res.json();
  const { aggregates } = await (await page.request.get(`/api/models/${modelId}/aggregates`)).json();
  expect(result.aggregates).toEqual([aggregates[0].id]);
  expect(result.sql).toContain("_agg0");

  // Reopen to see its use counted.
  await d.getByRole("button", { name: "Close" }).first().click();
  await command(page, "Home", "Aggregates");
  await expect(card.getByText(/1 query/)).toBeVisible();
  await both(page, "aggregates-list");
});
