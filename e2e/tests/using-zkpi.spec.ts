import { readFile } from "node:fs/promises";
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

const tree = (page: Page, name: string) =>
  page.getByRole("list", { name: "Fields" }).getByRole("button", { name, exact: true }).first();
const properties = (page: Page) => page.getByRole("region", { name: "Properties", exact: true });
const dark = (page: Page, on: boolean) =>
  page.evaluate(async (d) => {
    document.documentElement.classList.toggle("dark", d);
    await new Promise(requestAnimationFrame);
    await Promise.allSettled(document.getAnimations().map((a) => a.finished));
  }, on);

test("an editor builds a KPI with a target and a year-on-year comparison", async ({ page }) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  await openFile(page, "New");
  await page.getByLabel("Name", { exact: true }).fill("Headline");
  await page.getByLabel("Folder", { exact: true }).selectOption({ label: "Team" });
  await page.getByRole("button", { name: "Create report" }).click();

  await command(page, "Insert", "KPI");
  const tile = page.locator("[data-block-id]").last();
  await expect(tile).toBeVisible();
  await tree(page, "Net amount Sum").dragTo(tile);
  const value = tile.locator("[data-kpi-value]");
  await expect(value).toHaveText(/\d/);

  const props = properties(page);
  if (!(await props.getByLabel("Target", { exact: true }).isVisible())) await tile.click();
  await props.getByLabel("Target", { exact: true }).selectOption("value");
  await props.getByLabel("Target value").fill("1000000");
  await props.getByLabel("Target value").press("Enter");
  await props.getByLabel("Compare with").selectOption("year");
  await props.getByLabel("Comparison date").selectOption({ label: "Full date" });
  await props.getByLabel("Own period").check();
  await props.getByLabel("Current period period").selectOption("range");
  await props.getByLabel("Current period from").fill("2025-01-01");
  await props.getByLabel("Current period to").fill("2025-03-31");

  await expect(tile.locator("[data-kpi-target]")).toContainText(/% of target/);
  const change = tile.locator("[data-kpi-change]");
  await expect(change).toContainText("vs same period last year");
  await expect(change).toContainText(/[+-][\d,.]+%/);
  await expect(change).toHaveAttribute("data-kpi-change", /positive|negative|neutral/);
  await page.mouse.click(5, 5);
  await shot(page, "70-kpi-tile");
  await dark(page, true);
  await shot(page, "70-kpi-tile-dark");
  await dark(page, false);

  await qat(page).getByRole("button", { name: "Save" }).click();
  await expect(statusBar(page)).toContainText("Saved");
});

test("a viewer reads the KPI and downloads it as CSV", async ({ page }) => {
  await signIn(page, VIEWER.email, VIEWER.password);
  await openFile(page, "Reports");
  await openRow(page, "Reports", "Headline");
  const tile = page.locator("[data-kpi]").first();
  await expect(tile.locator("[data-kpi-change]")).toContainText("vs same period last year");

  const pending = page.waitForEvent("download", { timeout: 60_000 });
  await tile.click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Export as CSV/ }).click();
  const csv = (await readFile(await (await pending).path())).toString("utf8");
  const [header, row] = csv.replace(/^﻿/, "").trim().split(/\r?\n/);
  expect(header).toBe("Net amount,Target,% of target,Previous,Change,Change %");
  expect(row?.split(",")).toHaveLength(6);
  expect(row?.split(",")[1]).toBe("1000000");
});
