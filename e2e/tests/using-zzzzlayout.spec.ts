import { expect, type Locator, type Page, test } from "@playwright/test";
import { EDITOR, openFile, qat, ribbon, shot, signIn, statusBar } from "./helpers";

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

async function insertChart(page: Page, type: string) {
  await ribbon(page).getByRole("tab", { name: "Insert", exact: true }).click();
  await page
    .getByRole("tabpanel", { name: "Insert" })
    .getByRole("button", { name: "Chart", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Insert chart" });
  await dialog.getByLabel("Search charts").fill(type);
  await dialog
    .getByRole("list", { name: "Chart types" })
    .getByRole("button", { name: type, exact: true })
    .click();
  await dialog.getByRole("button", { name: "Insert chart", exact: true }).click();
}

const plot = (block: Locator) => block.locator("[data-chart-renderer]");
const role = (block: Locator, name: string) => block.getByRole("button", { name, exact: true });
/** A click on the page beside the chart. */
const deselect = (page: Page) =>
  page.getByTestId("report-page").click({ position: { x: 640, y: 60 } });
/** Where things are in the block, on the unscaled page, and how far its content is scrolled. */
const shape = (block: Locator) =>
  block.evaluate((el) => {
    const frame = el.getBoundingClientRect();
    const scale = frame.width / (el as HTMLElement).offsetWidth;
    const round = (n: number) => Math.round((n / scale) * 10) / 10;
    const at = (selector: string) => {
      const r = el.querySelector(selector)?.getBoundingClientRect();
      return r && [r.x - frame.x, r.y - frame.y, r.width, r.height].map(round);
    };
    const scrolled = Array.from(el.querySelectorAll("*")).reduce((n, e) => n + e.scrollTop, 0);
    return { plot: at("[data-chart-renderer]"), table: at("table"), scrolled };
  });
/** Drags a field over the chart's Category, where `check` runs, and lets go off the canvas. */
async function dragOver(page: Page, block: Locator, check: () => Promise<void>) {
  const field = tree(page, "Brand");
  await field.scrollIntoViewIfNeeded();
  const source = await field.boundingBox();
  const target = await block.boundingBox();
  if (!source || !target) throw new Error("The chart or the field is hidden");
  await page.mouse.move(source.x + 20, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + 100, target.y + 100, { steps: 5 });
  await page.mouse.move(target.x + 110, target.y + 110);
  const box = await role(block, "Category").boundingBox();
  if (!box) throw new Error("The role is hidden");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 3 });
  // A drag needs a move within the target to be told where it is.
  await page.mouse.move(box.x + box.width / 2 + 3, box.y + box.height / 2);
  await expect(block.getByTestId("role-marker")).toContainText("Replace Category");
  const marker = await block.getByTestId("role-marker").boundingBox();
  expect(Math.abs((marker?.x ?? 0) - box.x)).toBeLessThan(1);
  expect(Math.abs((marker?.y ?? 0) - box.y)).toBeLessThan(1);
  await check();
  await page.mouse.move(source.x + 20, source.y + source.height / 2, { steps: 3 });
  await page.mouse.up();
  await expect(role(block, "Category")).toHaveCount(0);
}
/** Drags a block's right or bottom edge inwards. */
async function shrink(page: Page, block: Locator, edge: "e" | "s", by: number) {
  const handle = block.locator(`[data-handle="${edge}"]`);
  await handle.scrollIntoViewIfNeeded();
  const box = await handle.boundingBox();
  if (!box) throw new Error("No resize handle");
  await page.mouse.move(box.x + 4, box.y + 4);
  await page.mouse.down();
  await page.mouse.move(box.x + 4 - (edge === "e" ? by : 0), box.y + 4 - (edge === "s" ? by : 0), {
    steps: 5,
  });
  await page.mouse.up();
}
/** The role buttons are in one row inside the block. */
async function expectOneRow(block: Locator) {
  const frame = await block.boundingBox();
  const boxes = await Promise.all(
    (await block.locator("[data-chart-role], button[data-drop-zone]").all()).map((b) =>
      b.boundingBox(),
    ),
  );
  expect(boxes.length).toBeGreaterThan(1);
  expect(new Set(boxes.map((b) => Math.round(b?.y ?? 0))).size).toBe(1);
  for (const b of boxes) {
    expect(b?.width ?? 0).toBeGreaterThan(0);
    expect((b?.x ?? 0) + (b?.width ?? 0)).toBeLessThanOrEqual(
      (frame?.x ?? 0) + (frame?.width ?? 0),
    );
  }
}

for (const { type, value, label } of [
  { type: "Column", value: "Values", label: "column" },
  { type: "Doughnut", value: "Value", label: "doughnut" },
]) {
  test(`a ${label} chart keeps its shape when selected and under a field drag`, async ({
    page,
  }) => {
    await signIn(page, EDITOR.email, EDITOR.password);
    await openFile(page, "New");
    await page.getByLabel("Name", { exact: true }).fill(`Layout ${label}`);
    await page.getByRole("button", { name: "Create report" }).click();
    await insertChart(page, type);
    const block = page.locator("[data-block-id]").last();
    await tree(page, "Category").dragTo(role(block, "Category"));
    await tree(page, "Quantity Sum").dragTo(role(block, value));
    await expect(plot(block).locator("canvas")).toBeVisible();

    await deselect(page);
    await expect(role(block, "Category")).toHaveCount(0);
    const before = await shape(block);
    await shot(page, `90-${label}-unselected-light`);
    await block.click({ position: { x: 100, y: 10 } });
    await expect(role(block, "Category")).toBeVisible();
    expect(await shape(block)).toEqual(before);
    await expectOneRow(block);
    await shot(page, `90-${label}-selected-light`);
    await dark(page, true);
    await shot(page, `90-${label}-selected-dark`);
    await dark(page, false);

    // A pressed role is opaque: the plot doesn't show through it.
    await role(block, "Category").click();
    await expect(role(block, "Category")).toHaveAttribute("aria-pressed", "true");
    const background = () =>
      role(block, "Category").evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(await background()).not.toMatch(/\/|transparent|rgba\(/);

    // A drag shows the roles over an unselected chart; letting go elsewhere leaves it as it was.
    await deselect(page);
    await dragOver(page, block, async () => {
      expect(await shape(block)).toEqual(before);
      await shot(page, `90-${label}-drag-light`);
    });
    expect(await shape(block)).toEqual(before);

    // With its data shown and scrolled, nothing moves either, and the roles stay at the top.
    await block.click({ position: { x: 100, y: 10 } });
    const top = async () => {
      const [b, f] = [await role(block, "Category").boundingBox(), await block.boundingBox()];
      return Math.round((b?.y ?? 0) - (f?.y ?? 0));
    };
    const at = await top();
    await block.getByRole("button", { name: "Show chart data" }).click();
    await expect(block.getByRole("table")).toBeVisible();
    await shrink(page, block, "s", 80);
    await block.getByRole("columnheader").first().hover();
    await page.mouse.wheel(0, 40);
    await expect.poll(async () => (await shape(block)).scrolled).toBeGreaterThan(0);
    const scrolled = await shape(block);
    expect(await top()).toBe(at);
    await deselect(page);
    expect(await shape(block)).toEqual(scrolled);
    await dragOver(page, block, async () => expect(await shape(block)).toEqual(scrolled));
    expect(await shape(block)).toEqual(scrolled);
    await block.evaluate((el) => {
      for (const e of Array.from(el.querySelectorAll("*"))) e.scrollTop = 0;
    });
    await block.getByRole("button", { name: "Hide chart data" }).click();
    await qat(page).getByRole("button", { name: "Undo" }).click();
    await expect.poll(() => shape(block)).toEqual(before);

    // Narrow: still one row, and still no change to the plot.
    await block.click({ position: { x: 60, y: 10 } });
    await shrink(page, block, "e", 200);
    await expectOneRow(block);
    const thin = await shape(block);
    await deselect(page);
    expect(await shape(block)).toEqual(thin);
    await qat(page).getByRole("button", { name: "Undo" }).click();
    await expect.poll(() => shape(block)).toEqual(before);

    if (type === "Column") {
      // The plot below the roles still takes a drop: a second value.
      await tree(page, "Net amount Sum").dragTo(plot(block), {
        targetPosition: { x: 150, y: 150 },
      });
      await expect(block).toHaveAttribute("aria-label", /Net amount/);
    }
    await qat(page).getByRole("button", { name: "Save" }).click();
    await expect(statusBar(page)).toContainText("Saved");
    await page
      .getByRole("group", { name: "Mode", exact: true })
      .getByRole("button", { name: "Reading" })
      .click();
    await expect(page.locator("[data-chart-renderer] canvas")).toBeVisible();
    await expect(page.locator("[data-chart-role], [data-drop-zone]")).toHaveCount(0);
  });
}

test("a minimum-width chart still shows every role", async ({ page }) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  await openFile(page, "New");
  await page.getByLabel("Name", { exact: true }).fill("Layout boxplot");
  await page.getByRole("button", { name: "Create report" }).click();
  await insertChart(page, "Boxplot");
  const block = page.locator("[data-block-id]").last();
  // What it needs is said below the roles, and stays there when they go.
  const note = block.getByText(/^Drag fields here/);
  const roles = await block.locator("[data-chart-role]").first().boundingBox();
  const said = await note.boundingBox();
  expect(said?.y ?? 0).toBeGreaterThanOrEqual((roles?.y ?? 0) + (roles?.height ?? 0));
  await shot(page, "90-empty-light");
  await deselect(page);
  expect(await note.boundingBox()).toEqual(said);
  await block.click({ position: { x: 100, y: 10 } });
  await shrink(page, block, "e", 600);
  await expect(block.locator("[data-chart-role]")).toHaveCount(7);
  await expectOneRow(block);
});
