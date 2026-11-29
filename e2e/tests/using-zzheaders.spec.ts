import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, type Page, test } from "@playwright/test";
import { command, docTab, EDITOR, openFile, openRow, ribbon, shot, signIn } from "./helpers";

// Runs after using-zexport.spec.ts and using-ztabs.spec.ts, which make the reports it opens.

type Violation = { directive: string; blocked: string };

/** Collects policy violations from before the first navigation, across pages. */
async function violations(page: Page): Promise<Violation[]> {
  const found: Violation[] = [];
  await page.exposeFunction("cspViolation", (v: Violation) => void found.push(v));
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => {
      (window as unknown as { cspViolation: (v: object) => void }).cspViolation({
        directive: e.effectiveDirective,
        blocked: e.blockedURI,
      });
    });
  });
  return found;
}

async function openReport(page: Page, name: string) {
  await openFile(page, "Reports");
  await openRow(page, "Reports", name);
  await expect(docTab(page, new RegExp(name))).not.toHaveCount(0);
}

/** Serves one body on another origin (a real server: Chrome guards localhost from mocked pages). */
async function otherOrigin(type: string, body: string) {
  const server = createServer((_req, res) => {
    res.setHeader("content-type", type);
    res.end(body);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/`, close: () => server.close() };
}

async function print(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { printed: boolean };
    w.printed = false;
    window.print = () => {
      w.printed = true;
    };
  });
  await command(page, "Home", "Print");
  await expect
    .poll(() => page.evaluate(() => (window as { printed?: boolean }).printed), { timeout: 30_000 })
    .toBe(true);
}

async function exportAs(page: Page, item: RegExp) {
  await ribbon(page).getByRole("tab", { name: "Home", exact: true }).click();
  await page
    .getByRole("tabpanel", { name: "Home", exact: true })
    .getByRole("button", { name: "Export", exact: true })
    .click();
  const download = page.waitForEvent("download", { timeout: 60_000 });
  await page.getByRole("menuitem", { name: item }).click();
  await download;
}

test("the app works under the policy: dark theme, charts, images, print and downloads", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => localStorage.setItem("quackui.theme", "dark"));
  const found = await violations(page);
  await signIn(page, EDITOR.email, EDITOR.password);
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);

  await openReport(page, "Regional pack");
  await expect(page.getByRole("img", { name: "Sales banner" })).toBeVisible();
  await print(page);

  await openReport(page, "Daily units");
  const chart = page.locator("[data-chart-state='drawn']:visible").first();
  await expect(chart).toBeVisible();
  // Sweep up from the axis until the pointer is on a bar and ECharts draws its tooltip.
  const tooltip = chart.locator('div[style*="9999999"]').filter({ hasText: /\S/ });
  await expect(async () => {
    const box = await chart.boundingBox();
    if (!box) throw new Error("the chart has no box");
    for (let x = 0.1; x < 0.95; x += 0.04)
      for (const y of [0.8, 0.6]) {
        await page.mouse.move(box.x + box.width * x, box.y + box.height * y);
        if (await tooltip.first().isVisible()) return;
      }
    await expect(tooltip.first()).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 20_000 });
  await shot(page, "45-security-headers-chart");
  await print(page);
  await exportAs(page, /Excel workbook/);
  await exportAs(page, /PDF/);

  // Injected scripts don't run. Theirs are the only violations: any earlier one would come first.
  const other = await otherOrigin("text/javascript", "window.injected = true");
  try {
    await page.evaluate((src) => {
      const inline = document.createElement("script");
      inline.textContent = "window.injected = true";
      const foreign = document.createElement("script");
      foreign.src = src;
      document.body.append(inline, foreign);
    }, other.url);
    await expect
      .poll(() => found)
      .toEqual([
        { directive: "script-src-elem", blocked: "inline" },
        { directive: "script-src-elem", blocked: other.url },
      ]);
    expect(await page.evaluate(() => "injected" in window)).toBe(false);
  } finally {
    other.close();
  }
});

test("a saved dark theme applies without the app bundle", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("quackui.theme", "dark"));
  await page.route("**/assets/*.js", (route) => route.abort());
  await page.goto("/login");
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  const script = await page.request.get("/theme.js");
  expect(script.headers()["content-type"]).toContain("javascript");
});

for (const own of [true, false])
  test(`${own ? "its own origin" : "another origin"} can't frame the app`, async ({
    page,
    baseURL,
  }) => {
    const app = new URL(baseURL as string);
    const html = `<!doctype html><iframe src="${app.origin}/login"></iframe>`;
    const other = await otherOrigin("text/html", html);
    try {
      const framing = own ? `${app.origin}/framing-page` : other.url;
      if (own)
        await page.route(framing, (route) =>
          route.fulfill({ contentType: "text/html", body: html }),
        );
      const refused = page.waitForEvent("console", {
        predicate: (m) => m.text().includes("frame-ancestors"),
      });
      await page.goto(framing);
      await refused;
      await expect(page.frameLocator("iframe").locator("#root")).toHaveCount(0);
    } finally {
      other.close();
    }
  });
