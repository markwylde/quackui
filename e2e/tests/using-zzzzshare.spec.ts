import { expect, type Page, test } from "@playwright/test";
import { ADMIN, ADMIN_NEW_PASSWORD, command, openFile, shot, signIn } from "./helpers";

// Runs after using-reports.spec.ts: the Retail model exists.

const D = (table: string, column: string) => `d:retail.main.${table}.${column}`;
const QTY = "m:retail.main.sales.quantity.sum";
const PASSWORD = "share-password";

async function shots(page: Page, name: string) {
  for (const theme of ["light", "dark"]) {
    await page.evaluate(
      (t) => document.documentElement.classList.toggle("dark", t === "dark"),
      theme,
    );
    // Colours fade between themes.
    await page.waitForTimeout(400);
    await shot(page, `${name}-${theme}`);
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}

async function createReport(page: Page): Promise<string> {
  const { models } = await (await page.request.get("/api/models")).json();
  const created = await page.request.post("/api/reports", {
    headers: { Origin: new URL(page.url()).origin },
    data: {
      name: "Quantity by category",
      modelId: models.find((m: { name: string }) => m.name === "Retail").id,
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
            layout: { x: 0, y: 0, w: 480, h: 320 },
          },
          {
            id: "c",
            tabId: "p",
            type: "chart",
            chart: "column",
            title: "Chart",
            category: D("dim_product", "category"),
            measures: [QTY],
            layout: { x: 500, y: 0, w: 560, h: 320 },
          },
        ],
      },
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  return (await created.json()).report.id;
}

test("a report is shared by link with someone signed out, until it is revoked", async ({
  page,
  browser,
}) => {
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  await openFile(page, "Share links");
  await page.getByRole("button", { name: "Turn on share links" }).click();
  const confirm = page.getByRole("dialog", { name: "Turn on share links?" });
  await confirm.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByRole("button", { name: "Turn off share links" })).toBeVisible();

  const report = await createReport(page);
  await page.goto(`/reports/${report}`);
  await expect(page.getByRole("region", { name: "Categories" })).toBeVisible();
  await command(page, "Home", "Share");
  const dialog = page.getByRole("dialog", { name: "Share Quantity by category" });
  await dialog.getByRole("button", { name: "New link" }).click();
  await dialog.getByLabel("Name").fill("Partner");
  await expect(dialog.getByRole("button", { name: "Create link" })).toBeDisabled();
  await dialog.getByLabel("Viewed as").selectOption({ label: "Everyone" });
  await dialog.getByLabel("Password (optional)").fill(PASSWORD);
  await shots(page, "90-share-create");
  await dialog.getByRole("button", { name: "Create link" }).click();
  const made = page.getByRole("dialog", { name: "Copy the link" });
  const address = await made.getByLabel("Address for Partner").inputValue();
  await made.getByLabel("Address for Partner").evaluate((el) => {
    (el as HTMLInputElement).value = "https://bi.example.com/share#example";
  });
  await shots(page, "91-share-created");
  await made.getByRole("button", { name: "Done" }).click();

  const guest = await browser.newContext({ viewport: { width: 1360, height: 860 } });
  const out = await guest.newPage();
  const requests: string[] = [];
  const violations: string[] = [];
  out.on("request", (r) => requests.push(r.url()));
  out.on("console", (m) => {
    if (/Content Security Policy/i.test(m.text())) violations.push(m.text());
  });
  await out.goto(address);
  await expect(out.getByRole("heading", { name: "This link needs a password" })).toBeVisible();
  await shots(out, "92-share-password");
  await out.getByLabel("Password").fill("not-the-password");
  await out.getByRole("button", { name: "Open report" }).click();
  await expect(out.getByText("That isn’t the password")).toBeVisible();
  await out.getByLabel("Password").fill(PASSWORD);
  await out.getByRole("button", { name: "Open report" }).click();
  await expect(out.getByRole("heading", { name: "Quantity by category" })).toBeVisible();
  await expect(
    out.getByRole("region", { name: "Categories" }).getByRole("row").nth(1),
  ).toBeVisible();
  await out.waitForTimeout(800);
  await shots(out, "93-share-page");
  const secret = new URL(address).hash.slice(1);
  expect(requests.filter((u) => u.includes(secret) && !u.includes("#"))).toEqual([]);
  expect(requests.filter((u) => u.includes("/api/") && !u.endsWith("/api/share/view"))).toEqual([]);
  expect(violations).toEqual([]);

  await openFile(page, "Share links");
  await page
    .getByRole("row", { name: /Quantity by category|Partner/ })
    .first()
    .click();
  await shots(page, "94-share-admin");
  await page.getByRole("button", { name: "Revoke", exact: true }).click();
  await page.getByRole("button", { name: "Revoke link" }).click();
  await expect(page.getByText("No share links.")).toBeVisible();

  await out.reload();
  await expect(out.getByRole("heading", { name: "This link doesn’t work" })).toBeVisible();
  await shots(out, "95-share-gone");
  await guest.close();
});
