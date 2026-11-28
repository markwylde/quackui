import { expect, test } from "@playwright/test";

const fixture = "/test/fixtures/chart-options/";

test("timeline frame and responsive removal compose on the live chart", async ({ page }) => {
  await page.goto(fixture);
  const svg = page.locator("[data-chart-renderer] svg");
  await expect(svg.getByText("First frame title", { exact: true })).toBeVisible();
  await expect(svg.getByText("Wide layout only", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Choose second frame" }).click();
  await expect(svg.getByText("Second frame title", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Use compact layout" }).click();
  await expect(svg.getByText("Wide layout only", { exact: true })).toHaveCount(0);
  await expect(svg.getByText("Second frame title", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Use wide layout" }).click();
  await expect(svg.getByText("Wide layout only", { exact: true })).toBeVisible();
});

test("automatic pictorial repeats are bounded before resize and recover", async ({ page }) => {
  await page.goto(`${fixture}?mode=repeat`);
  const svg = page.locator("[data-chart-renderer] svg");
  await expect(svg).toBeVisible();
  await page.getByRole("button", { name: "Increase viewport height" }).click();
  await expect(page.getByRole("alert")).toContainText("symbolRepeat");
  await expect(page.getByRole("alert")).toContainText("2000 generated symbols");
  await page.getByRole("button", { name: "Restore small viewport" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(svg).toBeVisible();
});

test("model labels and toolbox data render as text while hostile inline map content is rejected", async ({
  page,
}) => {
  const unexpectedRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/unexpected-chart-resource") {
      unexpectedRequests.push(request.url());
    }
  });
  await page.goto(`${fixture}?mode=safety`);
  const host = page.locator("[data-chart-renderer]");
  const svg = host.locator("svg");
  await expect(svg).toBeVisible();
  await page.getByRole("button", { name: "Show hostile tooltip" }).click();
  await expect(
    host.locator("span").filter({ hasText: "/unexpected-chart-resource" }),
  ).toBeVisible();
  await expect(host.locator("img")).toHaveCount(0);
  const point = await page.evaluate(() => Reflect.get(window, "chartFixtureToolboxPoint")?.());
  expect(point).not.toBeNull();
  await page.mouse.click(point.x, point.y);
  await expect(host.locator("textarea")).toHaveValue(/\/unexpected-chart-resource/);
  await page.getByRole("button", { name: "Validate inline map" }).click();
  await expect(page.getByRole("alert")).toContainText("properties.name");
  await expect(page.getByRole("alert")).toContainText("Raw HTML");
  expect(unexpectedRequests).toEqual([]);
  expect(await page.evaluate(() => Reflect.get(window, "chartFixtureRan"))).toBeUndefined();
});
