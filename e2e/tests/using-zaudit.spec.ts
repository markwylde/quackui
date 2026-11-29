import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { ADMIN, ADMIN_NEW_PASSWORD, openFile, shot, signIn, VIEWER } from "./helpers";

// Runs after using-access.spec.ts and using-reports.spec.ts: the accounts exist.
test.describe.configure({ mode: "serial" });

const preview = (page: Page) => page.getByRole("complementary", { name: "Preview" });
const rows = (page: Page) => page.getByRole("table", { name: "Audit log" }).getByRole("row");

async function shots(page: Page, name: string) {
  await shot(page, name);
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  // Colours fade between themes.
  await page.waitForTimeout(400);
  await shot(page, `${name}-dark`);
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}

async function setRole(page: Page, role: "viewer" | "editor") {
  const { users } = await (await page.request.get("/api/users")).json();
  const id = users.find((u: { email: string }) => u.email === VIEWER.email).id;
  const r = await page.request.patch(`/api/users/${id}`, {
    data: { role },
    headers: { origin: new URL(page.url()).origin },
  });
  expect(r.ok()).toBe(true);
}

test("an admin reads, filters and exports a role change", async ({ page }) => {
  await page.request.post("/api/auth/login", {
    data: { email: "mallory@example.com", password: "a-wrong-password" },
    headers: { origin: process.env.BASE_URL ?? "http://localhost:18080" },
  });
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  await setRole(page, "editor");
  await setRole(page, "viewer");

  await openFile(page, "Audit log");
  await expect(page.getByText("Entries are kept for 365 days.")).toBeVisible();
  await page
    .getByRole("row", { name: new RegExp(`^Changed user ${VIEWER.email}`) })
    .nth(1)
    .click();
  await expect(preview(page).getByText("viewer")).toContainText("editor");
  await expect(preview(page).getByText("IP address")).toBeVisible();
  await shots(page, "60-audit-log");

  // Filters combine and stay in the address; the search text doesn't.
  await page.getByLabel("Kind").selectOption("access");
  await page.getByLabel("Search the audit log").fill(VIEWER.email);
  await expect(page).toHaveURL(/kind=access/);
  await expect(page.getByRole("row", { name: /^Signed in/ })).toHaveCount(0);
  expect(page.url()).not.toContain("victor");

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export CSV" }).click();
  const csv = readFileSync(await (await download).path(), "utf8");
  expect(csv).toContain("user.update");
  expect(csv).toContain(VIEWER.email);
  expect(csv).not.toContain("auth.sign_in");
  await shots(page, "61-audit-filtered");

  await page.getByLabel("Search the audit log").fill("mallory@");
  await page.getByLabel("Kind").selectOption("sign_in");
  await page.getByLabel("Result").selectOption("failure");
  await expect(rows(page).filter({ hasText: "mallory@example.com" })).toHaveCount(1);
  await expect(preview(page).getByText("unknown_email")).toBeVisible();

  // The export is recorded itself.
  await page.getByLabel("Search the audit log").fill("");
  await page.getByLabel("Result").selectOption("");
  await page.getByLabel("Kind").selectOption("export");
  await expect(page.getByRole("row", { name: /^Exported audit log/ })).toHaveCount(1);
});

test("keeping entries for less asks first", async ({ page }) => {
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  await openFile(page, "Audit log");
  await page.getByRole("button", { name: "Retention…" }).click();
  const d = page.getByRole("dialog");
  await d.getByLabel("Days to keep entries").fill("90");
  await shots(page, "62-audit-retention");
  await d.getByRole("button", { name: "Save" }).click();
  await expect(d.getByText(/older than 90 days will be deleted for good/)).toBeVisible();
  await shots(page, "63-audit-retention-confirm");
  await d.getByRole("button", { name: "Delete older entries" }).click();
  await expect(page.getByText("Entries are kept for 90 days.")).toBeVisible();
});

test("viewers have no audit log", async ({ page }) => {
  await signIn(page, VIEWER.email, VIEWER.password);
  await page.goto("/admin/audit");
  await expect(page.getByText("You're not authorised to view this page")).toBeVisible();
  expect((await page.request.get("/api/audit")).status()).toBe(403);
});
