import { expect, test } from "@playwright/test";

test.use({ hasTouch: true });

for (const renderer of ["canvas", "svg"]) {
  test(`${renderer} touch navigation and keyboard drill keep separate hierarchy actions`, async ({
    page,
  }) => {
    await page.goto(`/test/fixtures/chart-interactions/?renderer=${renderer}`);
    const chart = page.getByRole("figure", { name: "Sales hierarchy" });
    const surface = chart.locator("[data-chart-renderer]");
    await expect(surface.locator(renderer)).toBeVisible();
    const watch = page.getByRole("button", { name: "Watch native navigation" });
    await watch.click();
    await expect(watch).toBeDisabled();
    const hitBranch = async () => {
      const box = await surface.boundingBox();
      if (!box) throw new Error("No hierarchy plot");
      await page.touchscreen.tap(box.x + box.width * 0.56, box.y + box.height / 2);
    };
    await hitBranch();
    await expect(page.locator("#native-events")).toHaveText("Native navigations 1");
    await expect(page.locator("#app-drill")).toHaveText("No application drill");

    await chart.getByRole("button", { name: "Show chart data" }).click();
    const year = chart.getByRole("button", { name: "2024", exact: true }).first();
    await year.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#app-drill")).toHaveText(
      '{"field":"year","value":2024,"row":{"year":2024,"city":"Oak Hill","sales":4}}',
    );

    await chart.getByRole("button", { name: "Hide chart data" }).click();
    await page.getByRole("checkbox", { name: "Editing" }).check();
    await hitBranch();
    await expect(page.locator("#native-events")).toHaveText("Native navigations 1");
  });
}

test("a transformed supplemental mark still drills to the original typed model row", async ({
  page,
}) => {
  await page.goto("/test/fixtures/chart-interactions/?renderer=svg&transform=1");
  const chart = page.getByRole("figure", { name: "Transformed points" });
  await expect(chart.locator("[data-chart-renderer=svg] svg")).toBeVisible();
  await page.getByRole("button", { name: "Read transformed point" }).click();
  const location = page.locator("#mark-position");
  await expect(location).toHaveText(/^\{/);
  const point = JSON.parse((await location.textContent()) ?? "{}") as { x: number; y: number };
  await page.mouse.click(point.x, point.y);
  await expect(page.locator("#app-drill")).toHaveText(
    '{"field":"year","value":2030,"row":{"x":5,"y":3,"year":2030}}',
  );
  await chart.getByRole("button", { name: "Show chart data" }).click();
  await expect(chart.getByText(/Supplemental inline data/)).toHaveCount(0);
});
