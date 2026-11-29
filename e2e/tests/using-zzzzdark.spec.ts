import { expect, type Page, test } from "@playwright/test";
import { command, EDITOR, openFile, openRow, shot, signIn } from "./helpers";

// Runs after using-reports.spec.ts: the Retail model and the editor account exist.

const REPORT = "Dark charts";
const D = (table: string, column: string) => `d:retail.main.${table}.${column}`;
const quantity = "m:retail.main.sales.quantity.sum";
const category = D("dim_product", "category");
const country = D("dim_customer", "country");
const slot = (field: string, id = field.slice(-8).replace(/\W/g, "x")) => [{ id, field }];
const TEXT = "rgb(198, 192, 182)";

/** Puts the theme on and waits for every chart to be drawn in it. */
async function dark(page: Page, on: boolean) {
  await page.evaluate(async (d) => {
    document.documentElement.classList.toggle("dark", d);
    await new Promise(requestAnimationFrame);
    await Promise.allSettled(document.getAnimations().map((a) => a.finished));
  }, on);
  await expect(page.locator("[data-chart-state='drawing']:visible")).toHaveCount(0);
}

const chart = (page: Page, name: string) => page.getByRole("figure", { name });
const legend = (page: Page, name: string, text: string) =>
  chart(page, name).locator("svg text").filter({ hasText: text }).first();

test("charts of every preset are legible in dark", async ({ page }) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  const { models } = await (await page.request.get("/api/models")).json();
  const modelId = models.find((m: { name: string }) => m.name === "Retail").id;
  const block = (
    id: string,
    kind: string,
    preset: string,
    bindings: object,
    at: [number, number],
    overrides?: object,
  ) => ({
    id,
    type: "chart",
    chart: kind,
    title: `${preset} ${kind}`,
    ...bindings,
    chartConfig: { version: 1, templateRevision: 1, preset, renderer: "svg", overrides },
    layout: { x: at[0] * 375, y: at[1] * 330, w: 360, h: 310 },
  });
  const slices = { bindings: { category: slot(category), values: slot(quantity) } };
  const created = await page.request.post("/api/reports", {
    headers: { Origin: new URL(page.url()).origin },
    data: {
      name: REPORT,
      modelId,
      chartWriteVersion: 1,
      definition: {
        blocks: [
          block("a", "funnel", "legacy", slices, [0, 0], { legend: { id: "legend", bottom: 4 } }),
          block(
            "b",
            "column",
            "legacy",
            { category: country, series: category, measures: [quantity] },
            [1, 0],
          ),
          block("c", "pie", "legacy", { category, measures: [quantity] }, [2, 0]),
          block(
            "d",
            "stackedColumn",
            "harbour",
            {
              bindings: {
                category: slot(country),
                split: slot(category),
                values: slot(quantity),
              },
            },
            [0, 1],
            { dataZoom: [{ id: "zoom", type: "slider" }] },
          ),
          block(
            "e",
            "treemap",
            "orchid",
            { bindings: { path: slot(category), weight: slot(quantity) } },
            [1, 1],
          ),
          block(
            "f",
            "heatmap",
            "terracotta",
            { bindings: { x: slot(country), y: slot(category), values: slot(quantity) } },
            [2, 1],
          ),
        ],
      },
    },
  });
  expect(created.status(), await created.text()).toBe(201);

  await openFile(page, "Reports");
  await openRow(page, "Reports", REPORT);
  await expect(chart(page, "legacy funnel").locator("svg")).toBeVisible();
  await expect(page.locator("[data-chart-state='drawn']:visible")).toHaveCount(6);
  await page.setViewportSize({ width: 1360, height: 1160 });
  await page
    .getByRole("button", { name: /^(Hide|Minimi[sz]e|Collapse).*/ })
    .first()
    .click();
  await dark(page, false);
  await shot(page, "92-charts-light");
  const item = (await chart(page, "legacy funnel").locator("svg text").first().textContent()) ?? "";
  const light = await legend(page, "legacy funnel", item).getAttribute("fill");

  await dark(page, true);
  await expect(legend(page, "legacy funnel", item)).toHaveCSS("fill", TEXT);
  for (const mark of await chart(page, "legacy funnel").locator("svg path").all()) {
    expect((await mark.getAttribute("stroke")) ?? "").not.toMatch(/^(#fff(fff)?|white)$/i);
  }
  // The chart's ground is the block's.
  await expect(chart(page, "harbour stackedColumn")).toHaveCSS(
    "background-color",
    "rgb(31, 29, 26)",
  );
  await shot(page, "92-charts-dark");

  // Legend and zoom state survive a theme switch.
  const stacked = chart(page, "harbour stackedColumn");
  await stacked.getByText("Legend controls").click();
  const toggle = stacked.getByRole("navigation").getByRole("listitem").getByRole("button").first();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await stacked.getByRole("button", { name: "Zoom in" }).click();
  const zoomOut = stacked.getByRole("button", { name: "Zoom out" });
  await expect(zoomOut).toBeEnabled();
  await dark(page, false);
  await expect(legend(page, "legacy funnel", item)).toHaveAttribute("fill", light ?? "");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(zoomOut).toBeEnabled();
});

test("a report printed from dark draws light charts", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("quackui.theme", "dark");
    // Keep the print layout up long enough to look at it.
    window.print = () => {
      const root = document.querySelector(".quackui-print-root");
      const ours = root?.querySelector('figure[aria-label="legacy funnel"]');
      (window as unknown as { fills: (string | null)[] }).fills = Array.from(
        ours?.querySelectorAll("svg text") ?? [],
        (t) => t.getAttribute("fill"),
      );
    };
  });
  await signIn(page, EDITOR.email, EDITOR.password);
  await openFile(page, "Reports");
  await openRow(page, "Reports", REPORT);
  await expect(page.locator("[data-chart-state='drawn']:visible")).toHaveCount(6);
  await page
    .getByRole("tabpanel", { name: "Home", exact: true })
    .getByRole("button", { name: "Print", exact: true })
    .click();
  const fills = () => page.evaluate(() => (window as unknown as { fills?: string[] }).fills ?? []);
  await expect.poll(async () => (await fills()).length, { timeout: 30_000 }).toBeGreaterThan(0);
  expect(await fills()).not.toContain("#c6c0b6");
});
