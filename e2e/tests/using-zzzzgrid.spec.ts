import { expect, type Page, test } from "@playwright/test";
import { command, EDITOR, openFile, shot, signIn } from "./helpers";

// Runs after using-reports.spec.ts: the Retail model and the editor account exist.

const tree = (page: Page, name: string) =>
  page.getByRole("list", { name: "Fields" }).getByRole("button", { name, exact: true }).first();

/** Puts the theme on and waits for colour transitions to finish. */
const dark = (page: Page, on: boolean) =>
  page.evaluate(async (d) => {
    document.documentElement.classList.toggle("dark", d);
    await new Promise(requestAnimationFrame);
    await Promise.allSettled(document.getAnimations().map((a) => a.finished));
  }, on);

test("grid column guides are quiet in light and dark", async ({ page }) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  await openFile(page, "New");
  await page.getByLabel("Name", { exact: true }).fill("Grid guides");
  await page.getByRole("button", { name: "Create report" }).click();
  const canvas = page.getByTestId("report-page");
  await tree(page, "Category").dragTo(canvas, { targetPosition: { x: 40, y: 40 } });
  await expect(page.locator("[data-block-id]").getByRole("cell").first()).toBeVisible();
  await command(page, "Layout", "Grid");

  await expect(canvas).toHaveCSS(
    "background-image",
    /^repeating-linear-gradient.*rgb\(250, 250, 249\)/,
  );
  await shot(page, "85-grid-guides-light");
  await dark(page, true);
  await expect(canvas).toHaveCSS(
    "background-image",
    /^repeating-linear-gradient.*rgb\(38, 36, 33\)/,
  );
  await shot(page, "85-grid-guides-dark");
  await dark(page, false);
});
