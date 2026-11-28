import { expect, type Page, test } from "@playwright/test";
import {
  ADMIN,
  ADMIN_NEW_PASSWORD,
  command,
  EDITOR,
  openFile,
  openRow,
  shot,
  signIn,
  VIEWER,
} from "./helpers";

// Runs after sources-models.spec.ts and before using-reports.spec.ts: the Retail model exists,
// and later specs build reports in the Team folder this file shares with Everyone.
test.describe.configure({ mode: "serial" });

const folders = (page: Page) => page.getByRole("navigation", { name: "Folders" });
const selectFolder = (page: Page, name: string) =>
  folders(page).getByRole("button", { name, exact: true }).click();
const dialog = (page: Page) => page.getByRole("dialog");

async function reportId(page: Page, name: string): Promise<string | undefined> {
  const { reports } = await (await page.request.get("/api/reports")).json();
  return reports.find((r: { name: string }) => r.name === name)?.id;
}

test("an admin creates a Readers group with the viewer and the Team and Board folders", async ({
  page,
}) => {
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);

  // A group.
  await openFile(page, "Groups");
  await page.getByRole("button", { name: "New group" }).click();
  await dialog(page).getByLabel("Name").fill("Readers");
  await dialog(page).getByRole("button", { name: "Create group" }).click();
  await page
    .getByRole("table", { name: "Groups" })
    .getByRole("row", { name: /^Readers/ })
    .click();
  await page.getByLabel("Add a member").selectOption({ label: `${VIEWER.name} (${VIEWER.email})` });
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("button", { name: `Remove ${VIEWER.name}` })).toBeVisible();
  await shot(page, "access-groups");

  // Team: a top-level folder Everyone can edit.
  await openFile(page, "Reports");
  await page.getByRole("button", { name: "New top-level folder" }).click();
  await dialog(page).getByLabel("Name").fill("Team");
  await dialog(page).getByRole("button", { name: "Create folder" }).click();
  await selectFolder(page, "Team");
  await page.getByRole("button", { name: "Permissions for Team" }).click();
  await dialog(page).getByLabel("Group").selectOption({ label: "Everyone" });
  await dialog(page).getByLabel("Access").selectOption("edit");
  await dialog(page).getByRole("button", { name: "Add", exact: true }).click();
  await dialog(page).getByRole("button", { name: "Save permissions" }).click();
  await expect(dialog(page)).toHaveCount(0);

  // Board: only Readers may view it; a subfolder shows the grant as inherited.
  await selectFolder(page, "All reports");
  await page.getByRole("button", { name: "New top-level folder" }).click();
  await dialog(page).getByLabel("Name").fill("Board");
  await dialog(page).getByRole("button", { name: "Create folder" }).click();
  await selectFolder(page, "Board");
  await page.getByRole("button", { name: "Permissions for Board" }).click();
  await dialog(page).getByLabel("Group").selectOption({ label: "Readers" });
  await dialog(page).getByRole("button", { name: "Add", exact: true }).click();
  await dialog(page).getByRole("button", { name: "Save permissions" }).click();
  await expect(dialog(page)).toHaveCount(0);
  await page.getByRole("button", { name: "New folder in Board" }).click();
  await dialog(page).getByLabel("Name").fill("Minutes");
  await dialog(page).getByRole("button", { name: "Create folder" }).click();
  await selectFolder(page, "Minutes");
  await page.getByRole("button", { name: "Permissions for Minutes" }).click();
  await expect(dialog(page).getByRole("region", { name: "Inherited" })).toContainText("from Board");
  await shot(page, "access-folder-permissions");
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await shot(page, "access-folder-permissions-dark");
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  await page.keyboard.press("Escape");
});

test("an editor's new report is private until it's moved to a shared folder", async ({
  page,
  browser,
}) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  await openFile(page, "New");
  await page.getByLabel("Name", { exact: true }).fill("Private draft");
  await expect(page.getByLabel("Folder", { exact: true })).toContainText("My reports");
  await page.getByRole("button", { name: "Create report" }).click();
  await expect(page).toHaveURL(/\/reports\/[0-9a-f-]+\/edit$/);
  const id = page.url().match(/reports\/([0-9a-f-]+)/)?.[1];

  const viewerCtx = await browser.newContext();
  const viewer = await viewerCtx.newPage();
  await signIn(viewer, VIEWER.email, VIEWER.password);
  expect((await viewer.request.get(`/api/reports/${id}`)).status()).toBe(404);

  // Publish: Move to Team.
  await openFile(page, "Reports");
  await openRow(page, "Reports", /^Private draft/);
  await command(page, "Home", "Move");
  await dialog(page).getByLabel("Move to").selectOption({ label: "Team" });
  await shot(page, "access-move");
  await dialog(page).getByRole("button", { name: "Move report" }).click();
  await expect(dialog(page)).toHaveCount(0);

  await openFile(viewer, "Reports");
  await selectFolder(viewer, "Team");
  await expect(viewer.getByRole("table", { name: "Reports" })).toContainText("Private draft");
  await shot(viewer, "access-viewer-folders");
  await viewer.evaluate(() => document.documentElement.classList.add("dark"));
  await shot(viewer, "access-viewer-folders-dark");
  await viewerCtx.close();
});

test("revoking a grant hides the report from the viewer", async ({ page, browser }) => {
  // The admin puts a report in Board, which only Readers can view.
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  const id = await reportId(page, "Private draft");
  const { folders: list } = await (await page.request.get("/api/folders")).json();
  const board = list.find((f: { name: string }) => f.name === "Board");
  const moved = await page.request.post(`/api/reports/${id}/move`, {
    headers: { origin: new URL(page.url()).origin },
    data: { folderId: board.id },
  });
  expect(moved.status()).toBe(200);

  const viewerCtx = await browser.newContext();
  const viewer = await viewerCtx.newPage();
  await signIn(viewer, VIEWER.email, VIEWER.password);
  expect((await viewer.request.get(`/api/reports/${id}`)).status()).toBe(200);

  // Remove Readers from Board.
  await openFile(page, "Reports");
  await selectFolder(page, "Board");
  await page.getByRole("button", { name: "Permissions for Board" }).click();
  await dialog(page).getByRole("button", { name: "Remove Readers" }).click();
  await dialog(page).getByRole("button", { name: "Save permissions" }).click();
  await expect(dialog(page)).toHaveCount(0);

  expect((await viewer.request.get(`/api/reports/${id}`)).status()).toBe(404);
  await viewer.goto(`/reports/${id}`);
  await expect(
    viewer.getByText(/not found|can’t be found|isn't available|no longer/i).first(),
  ).toBeVisible();
  await viewerCtx.close();

  // Clean up so later specs see the same report list as before.
  const del = await page.request.delete(`/api/reports/${id}`, {
    headers: { origin: new URL(page.url()).origin },
  });
  expect(del.status()).toBe(204);
});
