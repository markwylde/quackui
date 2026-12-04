import { createHmac } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";
import { ADMIN, ADMIN_NEW_PASSWORD, openFile, shot, signIn } from "./helpers";

// Runs after using-reports.spec.ts (the Retail model exists) and before row security is turned on.

const D = (table: string, column: string) => `d:retail.main.${table}.${column}`;
const QTY = "m:retail.main.sales.quantity.sum";
/** The host application: another origin than QuackUI's `localhost`, served by the test itself. */
const HOST = "http://127.0.0.1:18099";

const origin = (page: Page) => ({ Origin: new URL(page.url()).origin });

async function shots(page: Page, name: string) {
  for (const theme of ["light", "dark"]) {
    await page.evaluate(
      (t) => document.documentElement.classList.toggle("dark", t === "dark"),
      theme,
    );
    await page.waitForTimeout(400);
    await shot(page, `${name}-${theme}`);
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}

const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
function token(secret: string, claims: object): string {
  const input = `${b64({ alg: "HS256", typ: "JWT" })}.${b64(claims)}`;
  return `${input}.${createHmac("sha256", secret).update(input).digest("base64url")}`;
}

/** A report in a folder only the new group can view, over a model it may use. */
async function setUp(page: Page): Promise<{ report: string; group: string }> {
  const g = await page.request.post("/api/groups", {
    headers: origin(page),
    data: { name: "Portal customers" },
  });
  expect(g.status(), await g.text()).toBe(201);
  const group = (await g.json()).group.id as string;
  const { models } = await (await page.request.get("/api/models")).json();
  const modelId = models.find((m: { name: string }) => m.name === "Retail").id as string;
  const { grants } = await (await page.request.get(`/api/models/${modelId}/grants`)).json();
  await page.request.put(`/api/models/${modelId}/grants`, {
    headers: origin(page),
    data: { groupIds: [...grants.map((x: { groupId: string }) => x.groupId), group] },
  });
  const f = await page.request.post("/api/folders", {
    headers: origin(page),
    data: { name: "Portal", parentId: null },
  });
  const folderId = (await f.json()).folder.id as string;
  await page.request.put(`/api/folders/${folderId}/grants`, {
    headers: origin(page),
    data: { grants: [{ groupId: group, level: "view" }] },
  });
  const made = await page.request.post("/api/reports", {
    headers: origin(page),
    data: {
      name: "Orders by category",
      modelId,
      folderId,
      writeFeatures: ["reportContent"],
      definition: {
        tabs: [{ id: "p", name: "Page 1" }],
        blocks: [
          {
            id: "t",
            tabId: "p",
            type: "table",
            title: "Categories",
            columns: [{ field: D("dim_product", "category") }, { field: QTY }],
            layout: { x: 0, y: 0, w: 420, h: 300 },
          },
          {
            id: "c",
            tabId: "p",
            type: "chart",
            chart: "column",
            title: "Chart",
            category: D("dim_product", "category"),
            measures: [QTY],
            layout: { x: 440, y: 0, w: 460, h: 300 },
          },
        ],
      },
    },
  });
  expect(made.status(), await made.text()).toBe(201);
  return { report: (await made.json()).report.id, group };
}

/** The host's page: the report in an iframe, as its server would render it. */
const hostPage = (src: string) => `<!doctype html>
<html><head><title>Customer portal</title><style>
body{margin:0;font:14px system-ui;background:#eef1f5;color:#1d2433}
header{padding:14px 24px;background:#1d2433;color:#fff;font-weight:600}
main{padding:24px}
iframe{width:100%;height:520px;border:1px solid #cfd6e0;border-radius:8px;background:#fff}
</style></head><body><header>Customer portal</header><main>
<h2>Your orders</h2><iframe title="Report" src="${src}"></iframe></main></body></html>`;

test("an app embeds a report in another site with a signed token", async ({ page, browser }) => {
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  const { report, group } = await setUp(page);

  await openFile(page, "Embedding");
  await page.getByRole("button", { name: "New app" }).click();
  const form = page.getByRole("dialog", { name: "New embedding app" });
  await form.getByLabel("Name").fill("Customer portal");
  await form.getByLabel("Allowed origins").fill(HOST);
  await form.getByLabel("Portal customers").check();
  await shots(page, "96-embed-create");
  await form.getByRole("button", { name: "Create app" }).click();
  const made = page.getByRole("dialog", { name: "Signing secret for Customer portal" });
  const secret = await made.getByLabel("Secret").inputValue();
  await made.getByLabel("Secret").evaluate((el) => {
    (el as HTMLInputElement).value = "example-secret-shown-once";
  });
  await shots(page, "97-embed-secret");
  await made.getByRole("button", { name: "Done" }).click();
  const { apps } = await (await page.request.get("/api/embed/apps")).json();
  const app = apps.find((a: { name: string }) => a.name === "Customer portal").id as string;

  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: app, report, group, sub: "customer-42", iat: now, exp: now + 300 };
  const quackui = new URL(page.url()).origin;
  // The host page is served by the test, so Chromium counts it as public and asks before it may
  // frame QuackUI on localhost; a real host and QuackUI are both public.
  const guest = await browser.newContext({
    viewport: { width: 1100, height: 680 },
    permissions: ["local-network-access"],
  });
  const host = await guest.newPage();
  const requests: string[] = [];
  host.on("request", (r) => requests.push(r.url()));
  const views: Record<string, string> = {};
  await host.route(`${HOST}/**`, (route) => {
    const theme = new URL(route.request().url()).searchParams.get("theme") ?? "light";
    const src = `${quackui}/embed/${app}?theme=${theme}#${views[theme]}`;
    return route.fulfill({ contentType: "text/html", body: hostPage(src) });
  });

  for (const theme of ["light", "dark"]) {
    views[theme] = token(secret, claims);
    await host.goto(`${HOST}/portal?theme=${theme}`);
    const frame = host.frameLocator('iframe[title="Report"]');
    await expect(frame.getByRole("heading", { name: "Orders by category" })).toBeVisible();
    await expect(
      frame.getByRole("region", { name: "Categories" }).getByRole("row").nth(1),
    ).toBeVisible();
    await host.waitForTimeout(800);
    await shot(host, `98-embed-host-${theme}`);
  }
  const embed = host.frames().find((f) => f.url().includes("/embed/"));
  expect(embed?.url()).not.toContain("#");
  const tokens = Object.values(views);
  expect(requests.filter((u) => tokens.some((t) => u.includes(t)))).toEqual([]);
  expect(
    requests.filter((u) => u.startsWith(`${quackui}/api/`) && !u.endsWith("/api/embed/view")),
  ).toEqual([]);

  // Another site can't frame it: the browser refuses to show the page.
  const other = await guest.newPage();
  await other.route("http://127.0.0.1:18098/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: hostPage(`${quackui}/embed/${app}#${token(secret, claims)}`),
    }),
  );
  const refused = other.waitForEvent("console", (m) => /frame-ancestors/i.test(m.text()));
  await other.goto("http://127.0.0.1:18098/portal");
  await refused;

  // A wrong signature shows nothing of the report.
  views.light = `${token(secret, claims).slice(0, -4)}AAAA`;
  await host.goto(`${HOST}/portal?theme=light`);
  const frame = host.frameLocator('iframe[title="Report"]');
  await expect(frame.getByRole("alert")).toContainText("isn’t available");
  await shot(host, "99-embed-invalid-light");
  await guest.close();

  // The admin sees the app was used; deleting it stops it.
  await page.reload();
  await page.getByRole("row", { name: /Customer portal/ }).click();
  await expect(page.getByRole("button", { name: "Rotate secret" })).toBeVisible();
  await shots(page, "99-embed-admin");
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("button", { name: "Delete app" }).click();
  await expect(page.getByText(/No apps\./)).toBeVisible();
});
