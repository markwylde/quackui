import { expect, type Page, test } from "@playwright/test";

const fixture = "/test/fixtures/chart-performance/";

async function stablePaint(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((complete) =>
        requestAnimationFrame(() => requestAnimationFrame(() => complete())),
      ),
  );
}

const median = (values: number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? Infinity;

test("the renderer, option index and map load independently from local assets", async ({
  page,
}) => {
  const requests = new Set<string>();
  page.on("request", (request) => requests.add(new URL(request.url()).pathname));
  const loaded = (name: string) => [...requests].some((url) => url.includes(name));
  await page.goto(fixture);
  await expect(page.getByRole("button", { name: "Open one chart" })).toBeVisible();
  expect(loaded("EChartsPlot.tsx")).toBe(false);
  expect(loaded("chart-option-index.generated")).toBe(false);
  expect(loaded("world-v1.json")).toBe(false);
  await page.getByRole("button", { name: "Open one chart" }).click();
  await expect(page.locator("[data-chart-renderer] canvas")).toHaveCount(1, { timeout: 15_000 });
  expect(loaded("EChartsPlot.tsx")).toBe(true);
  expect(loaded("chart-option-index.generated")).toBe(false);
  expect(loaded("world-v1.json")).toBe(false);
  await page.getByRole("button", { name: "Load options" }).click();
  await expect(page.getByRole("status")).toHaveText(/^\d+$/);
  expect(loaded("chart-option-index.generated")).toBe(true);
  expect(loaded("world-v1.json")).toBe(false);
  await page.getByRole("button", { name: "Load map" }).click();
  await expect(page.getByRole("status")).toHaveText("quackui-world-v1");
  expect(loaded("world-v1.json")).toBe(true);
});

test("twenty capped charts load within budget and disposed charts leave no canvas", async ({
  page,
}) => {
  await page.goto(fixture);
  const root = page.locator("[data-chart-renderer]");
  const single = page.getByRole("button", { name: "Open one chart" });
  const open = page.getByRole("button", { name: "Open twenty charts" });
  const close = page.getByRole("button", { name: "Close charts" });
  await single.click();
  await expect(root.locator("canvas")).toHaveCount(1);
  await stablePaint(page);
  const session = await page.context().newCDPSession(page);
  await session.send("Performance.enable");
  const measureHeap = async () => {
    await session.send("HeapProfiler.collectGarbage");
    const stats = await session.send("Performance.getMetrics");
    return stats.metrics.find(({ name }) => name === "JSHeapUsedSize")?.value ?? 0;
  };
  await close.click();
  const initialHeap = await measureHeap();
  const samples: number[] = [];
  for (let iteration = 0; iteration < 3; iteration++) {
    await close.click();
    await expect(root).toHaveCount(0);
    const start = performance.now();
    await open.click();
    await expect(root.locator("canvas")).toHaveCount(20);
    await stablePaint(page);
    samples.push(performance.now() - start);
  }
  expect(median(samples), `Twenty-chart timings (ms): ${samples}`).toBeLessThan(5_000);

  await close.click();
  await page.getByRole("button", { name: "Check chart disposal" }).click();
  await expect(page.getByRole("status")).toHaveText("0 chart instances remain");
  const finalHeap = await measureHeap();
  expect(finalHeap - initialHeap).toBeLessThan(16 * 1024 * 1024);
  await expect(root).toHaveCount(0);
  await single.click();
  await expect(root.locator("canvas")).toHaveCount(1);
  const styles: number[] = [];
  const button = page.getByRole("button", { name: "Change palette" });
  for (let iteration = 0; iteration < 10; iteration++) {
    const start = performance.now();
    await button.click();
    await stablePaint(page);
    styles.push(performance.now() - start);
  }
  expect(median(styles), `Style timings (ms): ${styles}`).toBeLessThan(250);
  expect(Math.max(...styles), `Style timings (ms): ${styles}`).toBeLessThan(500);
  await close.click();
  await page.getByRole("button", { name: "Check chart disposal" }).click();
  await expect(page.getByRole("status")).toHaveText("0 chart instances remain");
  await test.info().attach("chart-metrics.json", {
    body: JSON.stringify({
      loadMilliseconds: samples,
      styleMilliseconds: styles,
      heapGrowthBytes: finalHeap - initialHeap,
    }),
    contentType: "application/json",
  });
});

test("the SVG palette sample keeps non-colour cues and keyboard controls in both themes", async ({
  page,
}) => {
  await page.goto(`${fixture}?sample=1`);
  await page.getByLabel("Renderer").selectOption("svg");
  await page.getByRole("button", { name: "Open one chart" }).click();
  const chart = page.getByRole("figure", { name: "Chart 1" });
  const svg = chart.locator("[data-chart-renderer=svg] svg");
  await expect(svg).toBeVisible();
  await expect.poll(() => svg.locator("pattern").count()).toBeGreaterThanOrEqual(12);
  const width = await svg.getAttribute("width");
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("Missing browser viewport");
  await page.setViewportSize({ width: 720, height: 760 });
  await expect(svg).not.toHaveAttribute("width", width ?? "");
  await page.setViewportSize(viewport);
  await expect(svg).toHaveAttribute("width", width ?? "");
  await page.getByRole("button", { name: "Check animation" }).click();
  await expect(page.getByRole("status")).toHaveText("Animation on");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByRole("button", { name: "Check animation" }).click();
  await expect(page.getByRole("status")).toHaveText("Animation off");
  await page.getByRole("button", { name: "Emphasize axis labels" }).click();
  const firstAxisLabel = svg.locator("text").filter({ hasText: /^Category 1$/ });
  await expect(firstAxisLabel).toHaveCSS("font-size", "14px");
  const controls = chart.getByRole("navigation", { name: "Chart controls" });
  await controls.getByText("Legend controls", { exact: true }).focus();
  await page.keyboard.press("Enter");
  const series = controls.getByRole("button", { name: "Series 1", exact: true });
  await series.focus();
  await page.keyboard.press("Enter");
  await expect(series).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Enter");
  await expect(series).toHaveAttribute("aria-pressed", "true");
  const zoom = controls.getByRole("button", { name: "Zoom in", exact: true });
  await zoom.focus();
  await page.keyboard.press("Enter");
  await expect(controls.getByRole("button", { name: "Zoom out", exact: true })).toBeEnabled();
  await series.click();
  await page.getByLabel("Renderer").selectOption("canvas");
  await expect(chart.locator("[data-chart-renderer=canvas] canvas")).toBeVisible();
  await expect(series).toHaveAttribute("aria-pressed", "false");
  await expect(controls.getByRole("button", { name: "Zoom out", exact: true })).toBeEnabled();
  await page.getByLabel("Renderer").selectOption("svg");
  await expect(svg).toBeVisible();
  await expect(series).toHaveAttribute("aria-pressed", "false");
  await series.click();
  await controls.getByRole("button", { name: "Reset zoom" }).click();
  await expect(controls.getByRole("button", { name: "Zoom out", exact: true })).toBeDisabled();

  const session = await page.context().newCDPSession(page);
  for (const mode of ["none", "achromatopsia", "deuteranopia", "tritanopia"] as const) {
    await session.send("Emulation.setEmulatedVisionDeficiency", { type: mode });
    await stablePaint(page);
    await chart.screenshot({ path: `screenshots/renderer-palette/light-${mode}.png` });
  }
  await page.getByRole("button", { name: "Toggle dark theme" }).click();
  await expect(chart).toHaveCSS("background-color", "rgb(17, 24, 39)");
  for (const mode of ["none", "achromatopsia", "deuteranopia", "tritanopia"] as const) {
    await session.send("Emulation.setEmulatedVisionDeficiency", { type: mode });
    await stablePaint(page);
    await chart.screenshot({ path: `screenshots/renderer-palette/dark-${mode}.png` });
  }
});

test("a typed item override returns when a filtered category comes back", async ({ page }) => {
  await page.goto(`${fixture}?sample=1&itemStyle=1`);
  await page.getByLabel("Renderer").selectOption("svg");
  await page.getByRole("button", { name: "Open one chart" }).click();
  const svg = page
    .getByRole("figure", { name: "Chart 1" })
    .locator("[data-chart-renderer=svg] svg");
  const colored = svg.locator('path[fill="#bd2242"]');
  await expect(colored).toHaveCount(1);
  await page.getByRole("button", { name: "Filter the styled category" }).click();
  await expect(colored).toHaveCount(0);
  await page.getByRole("button", { name: "Clear category filter" }).click();
  await expect(colored).toHaveCount(1);
});

test("a chart recovers mark clicks after its first option application throws", async ({ page }) => {
  await page.goto(`${fixture}?sample=1&recovery=1`);
  await page.getByLabel("Renderer").selectOption("canvas");
  await page.getByRole("button", { name: "Fail first draw" }).click();
  const chart = page.getByRole("figure", { name: "Chart 1" });
  await expect(chart.getByRole("alert")).toContainText("Chart could not be drawn");
  await page.getByRole("button", { name: "Change palette" }).click();
  await expect(chart.getByRole("alert")).toHaveCount(0);
  await page.getByRole("button", { name: "Read first mark position" }).click();
  const status = page.getByRole("status");
  await expect(status).toHaveText(/^\{/);
  const point = JSON.parse((await status.textContent()) ?? "{}") as { x: number; y: number };
  await page.mouse.click(point.x, point.y);
  await expect(status).toHaveText("Drill 0");
});
