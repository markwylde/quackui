import { expect, type Locator, type Page } from "@playwright/test";

/** Accounts shared across the spec files, which run in name order on one worker. */
export const ADMIN = { email: "admin@quackui.local", password: "quackui-admin" };
export const ADMIN_NEW_PASSWORD = "a-better-password";
export const EDITOR = {
  name: "Rita Reporter",
  email: "rita@example.com",
  initialPassword: "rita-initial",
  password: "rita-password",
};
export const VIEWER = {
  name: "Victor Viewer",
  email: "victor@example.com",
  initialPassword: "victor-initial",
  password: "victor-password",
};

export const shot = (page: Page, name: string) =>
  page.screenshot({ path: `screenshots/${name}.png` });

/** Signs in from a clean session and waits for the desktop window. */
export async function signIn(page: Page, email: string, password: string) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: /^Search reports/ })).toBeVisible();
}

/** Fills the change-password page shown until a required change is made. */
export async function choosePassword(page: Page, current: string, next: string) {
  await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
  await page.getByLabel("Current password").fill(current);
  await page.getByLabel("New password", { exact: true }).fill(next);
  await page.getByLabel("Confirm new password").fill(next);
  await page.getByRole("button", { name: "Change password" }).click();
}

export const fileMenu = (page: Page) => page.getByRole("navigation", { name: "File" });

/** Opens a File page from the File menu, showing File first if a document is in front. */
export async function openFile(page: Page, name: string) {
  const nav = fileMenu(page);
  if (!(await nav.isVisible()))
    await page.getByRole("button", { name: "File", exact: true }).click();
  await nav.getByRole("link", { name, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name, exact: true })).toBeVisible();
}

/** Document tabs (dockview's or the narrow strip's): the tabs that have a Close button. */
export const docTab = (page: Page, name?: string | RegExp) => {
  const tabs = page.getByRole("tab").filter({ has: page.getByRole("button", { name: /^Close / }) });
  return name ? tabs.filter({ hasText: name }) : tabs;
};
export const ribbon = (page: Page) => page.getByRole("tablist", { name: "Ribbon" });
export const statusBar = (page: Page) => page.getByRole("region", { name: "Status bar" });
export const qat = (page: Page) => page.getByRole("toolbar", { name: "Quick access" });

/** Clicks a ribbon command, switching to its tab first. */
export async function command(page: Page, tab: string, name: string) {
  await ribbon(page).getByRole("tab", { name: tab, exact: true }).click();
  await page
    .getByRole("tabpanel", { name: tab, exact: true })
    .getByRole("button", { name, exact: true })
    .click();
}

/** Selects a row in a File page list, then opens it with Enter. */
/** A File list by its label: a table, or a tree grid where the list has folders (Sources). */
export const fileList = (page: Page, name: string) =>
  page.getByRole("table", { name }).or(page.getByRole("treegrid", { name }));

export async function openRow(page: Page, list: string, row: string | RegExp) {
  const r = fileList(page, list).getByRole("row", { name: row }).first();
  await r.click();
  await r.press("Enter");
}

/** Adds a field to a zone through its searchable picker. */
export async function pick(
  page: Page,
  scope: Locator,
  zone: string,
  search: string,
  option: RegExp,
) {
  await scope.getByRole("button", { name: zone, exact: true }).click();
  await page.getByLabel("Search fields").fill(search);
  await page
    .getByRole("list", { name: "Fields to add" })
    .getByRole("button", { name: option })
    .click();
}
