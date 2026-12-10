import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { ADMIN, ADMIN_NEW_PASSWORD, openFile, shot, signIn } from "./helpers";

// Runs after using-reports.spec.ts: there are shared reports to export (models-reports-as-code).
test.describe.configure({ mode: "serial" });

async function shots(page: Page, name: string) {
  await shot(page, name);
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  // Colours fade between themes.
  await page.waitForTimeout(400);
  await shot(page, `${name}-dark`);
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

type Folder = { id: string; name: string; parentId: string | null; kind: string };
type Report = { id: string; name: string; folder: { id: string } };

test("an admin exports a report and imports a copy into a new folder", async ({ page }) => {
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  const folders: Folder[] = (await (await page.request.get("/api/folders")).json()).folders;
  const reports: Report[] = (await (await page.request.get("/api/reports")).json()).reports;
  const byId = new Map(folders.map((f) => [f.id, f]));
  const pathOf = (id: string): string[] | null => {
    const f = byId.get(id);
    if (f?.kind !== "shared") return null;
    const parent = f.parentId ? pathOf(f.parentId) : [];
    return parent ? [...parent, f.name] : null;
  };
  const report = reports.find((r) => pathOf(r.folder.id));
  expect(report).toBeTruthy();
  const target = report as Report;
  const path = pathOf(target.folder.id) as string[];
  const from = `/${path.join("/")}`;
  const to = `/${path.join("/")} (copy)`;

  await openFile(page, "Definitions");
  const picker = page.getByRole("group", { name: "Shared reports" });
  await picker
    .getByRole("checkbox", { name: new RegExp(`^${escapeRe(target.name)}`) })
    .first()
    .check();
  await shots(page, "70-definitions-export");

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("quackui-definitions.json");
  const saved = await file.path();
  const text = readFileSync(saved, "utf8");
  const bundle = JSON.parse(text);
  expect(bundle.format).toBe("quackui.definitions/v1");
  expect(bundle.reports.map((r: { name: string }) => r.name)).toContain(target.name);
  // Names, not ids.
  expect(text).not.toContain(target.id);

  await page.getByLabel("Definitions file").setInputFiles(saved);
  await page.getByRole("button", { name: "Add folder mapping" }).click();
  await page.getByLabel("From folder 1").fill(from);
  await page.getByLabel("To folder 1").fill(to);
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByText("Ready to import")).toBeVisible();
  const items = page.getByRole("region", { name: "Items" });
  await expect(items.getByText(target.name, { exact: true })).toBeVisible();
  await expect(items.getByText("Create").first()).toBeVisible();
  await expect(page.getByText(`New folders: ${to}`)).toBeVisible();
  await page.getByRole("button", { name: "Import" }).scrollIntoViewIfNeeded();
  await shots(page, "71-definitions-preview");

  await page.getByRole("button", { name: "Import" }).click();
  await expect(page.getByText(/created, \d+ updated/)).toBeVisible();

  // The copy is in the new folder; the original is where it was.
  const after: Report[] = (await (await page.request.get("/api/reports")).json()).reports;
  const allFolders: Folder[] = (await (await page.request.get("/api/folders")).json()).folders;
  const copyFolder = allFolders.find(
    (f) => f.name === `${path.at(-1)} (copy)` && f.kind === "shared",
  );
  expect(copyFolder).toBeTruthy();
  expect(after.some((r) => r.name === target.name && r.folder.id === copyFolder?.id)).toBe(true);
  expect(after.some((r) => r.id === target.id && r.folder.id === target.folder.id)).toBe(true);
});
