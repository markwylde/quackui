import { expect, type Locator, type Page, test } from "@playwright/test";

const fixture = "/test/fixtures/chart-routing/";

async function plotPoint(plot: Locator, local: [number, number]) {
  const rect = await plot.boundingBox();
  if (!rect) throw new Error("Chart plot is missing");
  return { x: rect.x + (local[0] / 390) * rect.width, y: rect.y + (local[1] / 280) * rect.height };
}

async function dragField(
  page: Page,
  field: string,
  destination: () => Promise<{ x: number; y: number }>,
) {
  const source = await page.getByRole("button", { name: field, exact: true }).boundingBox();
  if (!source) throw new Error(`Missing field ${field}`);
  const x = source.x + source.width / 2;
  const y = source.y + source.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 24, { steps: 4 });
  await expect(page.locator("#targets")).toBeVisible();
  const point = await destination();
  await page.mouse.move(point.x - 4, point.y, { steps: 10 });
  await page.mouse.move(point.x, point.y);
  await page.mouse.up();
}

function plotDrop(page: Page, field: string) {
  return dragField(page, field, () => plotPoint(page.locator("#plot"), [15, 240]));
}

function namedDrop(page: Page, field: string, role: string) {
  return page
    .getByRole("button", { name: field, exact: true })
    .dragTo(page.getByRole("button", { name: role, exact: true }));
}

function value(page: Page, role: string) {
  return page.locator(`[data-binding="${role}"]`);
}

for (const renderer of ["canvas", "svg"]) {
  for (const [kind, axes] of [
    ["column", "shown"],
    ["bar", "multiple"],
    ["line", "hidden"],
    ["pie", "none"],
    ["map", "none"],
  ]) {
    for (const scale of ["0.65", "1"]) {
      test(`${renderer} ${kind} with ${axes} axes at scale ${scale}`, async ({ page }) => {
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.goto(`${fixture}?renderer=${renderer}&kind=${kind}&axes=${axes}&scale=${scale}`);
        const plot = page.locator("#plot");
        await expect(plot.locator(renderer)).toBeVisible();
        const category = page.getByRole("button", {
          name: kind === "map" ? "Region key" : "Category",
          exact: true,
        });
        const values = page.getByRole("button", { name: "Values", exact: true });
        const legend = page.getByRole("button", { name: "Legend", exact: true });
        await expect(category).toBeHidden();
        // Tab through the field bank to the chart, then select a named role and pick a field.
        const fields = page.getByRole("navigation", { name: "Fields" }).getByRole("button");
        await fields.last().focus();
        await page.keyboard.press("Tab");
        await expect(page.getByRole("button", { name: "Select chart" })).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(page.locator("#selection")).toHaveText("Chart block");
        await page.keyboard.press("Tab");
        await expect(category).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(category).toHaveAttribute("aria-pressed", "true");
        for (const role of kind === "map" || kind === "pie" ? [values] : [legend, values]) {
          await page.keyboard.press("Tab");
          await expect(role).toBeFocused();
        }
        await page.keyboard.press("Tab");
        await expect(page.getByRole("combobox", { name: "Add field" })).toBeFocused();
        await page.keyboard.press("b");
        await page.keyboard.press("Enter");
        await expect(value(page, "category")).toHaveText("Brand");
        const mark = await plot.getAttribute("data-mark");
        if (!mark) throw new Error("Chart has no mark location");
        const p = await plotPoint(plot, JSON.parse(mark));
        await page.mouse.click(p.x, p.y);
        await expect(page.locator("#native-mark")).toHaveText("North");
        await expect(page.locator("#selection")).toHaveText("Mark North");
        await page.reload();
        await expect(plot.locator(renderer)).toBeVisible();
        await page.mouse.click(p.x, p.y);
        await expect(page.locator("#native-mark")).toHaveText("North");
        await expect(page.locator("#selection")).toHaveText("Chart block");
        if (kind === "map") {
          await plotDrop(page, "Region");
          await expect(page.getByRole("status")).toHaveText("Choose a named map role");
          await page.reload();
          await expect(category).toBeHidden();
          await dragField(page, "Region", async () => {
            const rect = await category.boundingBox();
            if (!rect) throw new Error("Missing region target after drag start");
            return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
          });
          await expect(value(page, "category")).toHaveText("Region");
          await namedDrop(page, "Revenue", "Values");
          await expect(value(page, "measures")).toHaveText("Revenue");
        } else {
          await page.reload();
          await expect(category).toBeHidden();
          await expect(plot.locator(renderer)).toBeVisible();
          await plotDrop(page, "List price");
          await expect(value(page, "category")).toHaveText("List price");
          await expect(value(page, "measures")).toHaveText("Unbound");
          await namedDrop(page, "List price", "Values");
          await expect(value(page, "measures")).toHaveText("List price (Sum)");
          if (kind === "pie") {
            await plotDrop(page, "Brand");
            await expect(page.getByRole("status")).toHaveText("A pie can't have a series");
            await namedDrop(page, "Brand", "Values");
            await expect(page.getByRole("status")).toHaveText("A pie shows one measure");
            await expect(value(page, "measures")).toHaveText("List price (Sum)");
          } else {
            expect((await values.boundingBox())?.y).toBeGreaterThan(
              (await category.boundingBox())?.y ?? Infinity,
            );
            await expect(plot).toHaveAttribute("data-in-grid", "true");
            await namedDrop(page, "Brand", "Values");
            await expect(value(page, "measures")).toHaveText(
              "List price (Sum), Brand (Count distinct)",
            );
            await plotDrop(page, "Region");
            await expect(page.getByRole("status")).toContainText("remove the others first");
            await page.reload();
            await expect(plot.locator(renderer)).toBeVisible();
            await plotDrop(page, "List price");
            await plotDrop(page, "Brand");
            await expect(value(page, "series")).toHaveText("Brand");
            await plotDrop(page, "Revenue");
            await expect(value(page, "measures")).toHaveText("Revenue");
            await plotDrop(page, "Region");
            await expect(page.getByRole("status")).toContainText(
              "already has an axis and a legend",
            );
            await namedDrop(page, "Region", "Legend");
            await expect(value(page, "series")).toHaveText("Region");
            await namedDrop(page, "List price", "Values");
            await expect(page.getByRole("status")).toHaveText(
              "A chart with a series shows one measure",
            );
            await expect(value(page, "measures")).toHaveText("Revenue");
          }
          await namedDrop(page, "Revenue", "Category");
          await expect(page.getByRole("status")).toContainText("take dimensions");
          await expect(value(page, "category")).toHaveText("List price");
        }
        expect(errors).toEqual([]);
      });
    }
  }
}
