import { expect, type Page, test } from "@playwright/test";
import {
  command,
  EDITOR,
  openFile,
  openRow,
  qat,
  shot,
  signIn,
  statusBar,
  VIEWER,
} from "./helpers";

// Runs after using-reports.spec.ts: the Retail model and the editor and viewer accounts exist.
test.describe.configure({ mode: "serial" });

const tree = (page: Page, name: string | RegExp) =>
  page
    .getByRole("list", { name: "Fields" })
    .getByRole("button", { name, exact: typeof name === "string" })
    .first();
const properties = (page: Page) => page.getByRole("region", { name: "Properties" });
const dark = (page: Page, on: boolean) =>
  page.evaluate(async (d) => {
    document.documentElement.classList.toggle("dark", d);
    // Screenshots and colours are of the theme, not of the transition to it.
    await new Promise(requestAnimationFrame);
    await Promise.allSettled(document.getAnimations().map((a) => a.finished));
  }, on);

test("an editor highlights values with a rule and a colour scale", async ({ page }) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  await openFile(page, "New");
  await page.getByLabel("Name", { exact: true }).fill("Highlights");
  await page.getByLabel("Folder", { exact: true }).selectOption({ label: "Team" });
  await page.getByRole("button", { name: "Create report" }).click();
  const canvas = page.getByTestId("report-page");
  await tree(page, "Category").dragTo(canvas, { targetPosition: { x: 40, y: 40 } });
  const table = page.locator("[data-block-id]").last();
  await expect(table.getByRole("cell").first()).toBeVisible();
  const category = table.getByRole("columnheader", { name: "Category", exact: true });
  const box = await category.boundingBox();
  if (!box) throw new Error("no Category header");
  await tree(page, "Quantity Sum").dragTo(category, {
    targetPosition: { x: box.width - 4, y: box.height / 2 },
  });
  await expect(table.getByRole("columnheader")).toHaveText(["Category", "Quantity"]);
  await expect(table.getByRole("row").nth(1).getByRole("cell").nth(1)).toHaveText(/\d/);

  let queries = 0;
  page.on("request", (r) => {
    if (/\/query(\/batch)?$/.test(r.url())) queries += 1;
  });
  const quantity = table.getByRole("columnheader", { name: "Quantity" });
  // The dropped column is selected already; its settings show in Properties.
  if (!(await properties(page).getByText("Conditional formatting").isVisible())) {
    await quantity.click();
    await quantity.click();
  }
  await properties(page).getByRole("button", { name: "Add rule" }).click();
  await properties(page).getByLabel("Rule 1 condition").selectOption("not_empty");
  await properties(page).getByLabel("Rule 1 tone").selectOption("positive");
  await properties(page).getByLabel("Rule 1 icon").selectOption("up");
  const note = properties(page).getByLabel("Rule 1 note");
  await note.fill("Sold");
  await note.press("Enter");
  const matched = table.locator('[data-tone="positive"]');
  await expect(matched.first()).toContainText("(Sold)");
  await expect(matched.first().locator('[data-icon="up"]')).toBeVisible();
  const light = await matched.first().evaluate((el) => getComputedStyle(el).backgroundColor);
  await dark(page, true);
  await expect
    .poll(() => matched.first().evaluate((el) => getComputedStyle(el).backgroundColor))
    .not.toBe(light);
  await dark(page, false);

  // Colour alone is refused.
  await properties(page).getByLabel("Rule 1 icon").selectOption("none");
  await expect(properties(page).getByRole("alert")).toContainText("icon or bold");

  // Only the largest values keep the rule; the rest take the scale.
  await properties(page).getByLabel("Rule 1 condition").selectOption("gt");
  const threshold = properties(page).getByLabel("Rule 1 value");
  const cells = await table.locator('td[data-field*="quantity"]').allTextContents();
  const numbers = cells.map((c) => Number((/[\d,.]+/.exec(c)?.[0] ?? "0").replaceAll(",", "")));
  const top = [...numbers].sort((a, b) => b - a)[1] ?? 0;
  await threshold.fill(String(Math.round(top)));
  await threshold.press("Enter");
  await expect(matched).toHaveCount(1);
  await properties(page).getByLabel("Colour scale").selectOption("blue");
  await expect(table.locator('[data-scale="blue"]').first()).toBeVisible();
  expect(queries).toBe(0);
  await shot(page, "33-formatting-editor");
  await dark(page, true);
  await shot(page, "33-formatting-editor-dark");
  await dark(page, false);

  await qat(page).getByRole("button", { name: "Undo" }).click();
  await expect(table.locator('[data-scale="blue"]')).toHaveCount(0);
  await qat(page).getByRole("button", { name: "Redo" }).click();
  await expect(table.locator('[data-scale="blue"]').first()).toBeVisible();
  await qat(page).getByRole("button", { name: "Save" }).click();
  await expect(statusBar(page)).toContainText("Saved");
});

test("a viewer reads the highlights, inspects them, and a run keeps them", async ({ page }) => {
  await signIn(page, VIEWER.email, VIEWER.password);
  await openFile(page, "Reports");
  await openRow(page, "Reports", "Highlights");
  await expect(page).toHaveURL(/\/reports\/[0-9a-f-]+$/);
  const table = page.locator("[data-block-id]").last();
  await expect(table.locator('[data-tone="positive"]')).toHaveCount(1);
  await expect(table.locator('[data-scale="blue"]').first()).toBeVisible();
  // Viewers get no formatting controls.
  await expect(page.getByRole("button", { name: "Add rule" })).toHaveCount(0);
  await shot(page, "34-formatting-reading");
  await dark(page, true);
  await shot(page, "34-formatting-reading-dark");
  await dark(page, false);

  const inspected = await page.evaluate(async () => {
    const quack = (
      window as unknown as {
        quack: { invoke: (id: string, input: object) => Promise<{ ok: boolean; value: unknown }> };
      }
    ).quack;
    const ws = (await quack.invoke("workspace.inspect", {})).value as { active: string };
    const blockId = document.querySelector<HTMLElement>("[data-block-id]")?.dataset.blockId;
    return quack.invoke("reports.inspectRendering", { docId: ws.active, blockId });
  });
  expect(inspected).toMatchObject({ ok: true, value: { state: "ready" } });
  const formatting = (inspected.value as { formatting: { tone?: string; ruleId?: string }[] })
    .formatting;
  expect(formatting.filter((c) => c.tone === "positive" && c.ruleId === "r1")).toHaveLength(1);

  // Without colour the icon still marks the cell.
  await page.emulateMedia({ forcedColors: "active" });
  await expect(table.locator('[data-tone="positive"] [data-icon="up"]')).toBeVisible();
  await page.emulateMedia({ forcedColors: "none" });

  await command(page, "Home", "Run now");
  await expect(page).toHaveURL(/\/runs\/[0-9a-f-]+/);
  await expect(page.getByText("Succeeded").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-tone="positive"]:visible')).toHaveCount(1);
});
