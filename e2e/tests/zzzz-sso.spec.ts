import { expect, type Page, test } from "@playwright/test";
import { ADMIN, ADMIN_NEW_PASSWORD, openFile, shot, signIn } from "./helpers";

/** Sign in through the stand-in identity provider (e2e/oidc/provider.ts). */
async function providerSignIn(
  page: Page,
  person: { email: string; name: string; groups?: string },
) {
  await expect(page.getByRole("heading", { name: "Test identity provider" })).toBeVisible();
  await page.getByLabel("Email").fill(person.email);
  await page.getByLabel("Name").fill(person.name);
  await page.getByLabel("Groups (comma separated)").fill(person.groups ?? "");
  await page.getByRole("button", { name: "Continue" }).click();
}

const SSO_PERSON = { email: "sasha@example.com", name: "Sasha Single", groups: "finance" };

test("single sign-on creates a viewer and returns to the requested page", async ({ page }) => {
  // The admin creates the group the provider's "finance" claim maps to.
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  await openFile(page, "Groups");
  await page.getByRole("button", { name: "New group" }).click();
  await page.getByLabel("Name").fill("SSO Finance");
  await page.getByRole("button", { name: "Create group" }).click();
  await expect(page.getByRole("row", { name: /SSO Finance/ })).toBeVisible();

  await page.context().clearCookies();
  await page.goto("/runs");
  await expect(page).toHaveURL(/\/login\?next=%2Fruns/);
  const button = page.getByRole("link", { name: "Sign in with Test IdP" });
  await expect(button).toBeVisible();
  await shot(page, "sso-login");
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await shot(page, "sso-login-dark");
  await page.evaluate(() => document.documentElement.classList.remove("dark"));

  await button.click();
  await providerSignIn(page, SSO_PERSON);
  await expect(page).toHaveURL(/\/runs$/);
  await expect(page.getByRole("heading", { level: 1, name: "Runs" })).toBeVisible();
  await expect(page.getByText("Sasha Single")).toBeVisible();

  await openFile(page, "Account");
  await expect(page.getByText(/this account has no password/)).toBeVisible();
  await expect(
    page.getByText(/Linked\. You can sign in with “Sign in with Test IdP”/),
  ).toBeVisible();
  await shot(page, "sso-account-viewer");
});

test("an existing admin is refused by email and links SSO from Account", async ({ page }) => {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByRole("link", { name: "Sign in with Test IdP" }).click();
  await providerSignIn(page, { email: ADMIN.email, name: "Administrator" });
  await expect(page).toHaveURL(/\/login\?error=refused/);
  await expect(page.getByRole("alert")).toContainText("link single sign-on from Account");
  await shot(page, "sso-login-refused");

  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  await openFile(page, "Account");
  const panel = page.getByRole("heading", { name: "Link single sign-on" });
  await expect(panel).toBeVisible();
  await shot(page, "sso-account-link");
  await page.locator("#link-password").fill(ADMIN_NEW_PASSWORD);
  await page.getByRole("button", { name: "Link single sign-on" }).click();
  await providerSignIn(page, { email: "it-admin@corp.example", name: "IT Admin" });
  await expect(page).toHaveURL(/\/account\?sso=linked/);
  await expect(
    page.getByText("Single sign-on is linked. You can now sign in with it."),
  ).toBeVisible();
  await shot(page, "sso-account-linked");

  // Signing in with that identity now enters the admin account.
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByRole("link", { name: "Sign in with Test IdP" }).click();
  await providerSignIn(page, { email: "it-admin@corp.example", name: "IT Admin" });
  await expect(page.getByRole("button", { name: /^Search reports/ })).toBeVisible();

  await openFile(page, "Users");
  const row = page.getByRole("row", { name: /Sasha Single/ });
  await expect(row).toContainText("SSO only");
  await expect(page.getByRole("row", { name: /Administrator/ })).toContainText("Password, SSO");
  await shot(page, "sso-users");

  await openFile(page, "Groups");
  await page.getByRole("row", { name: /SSO Finance/ }).click();
  await expect(page.getByText(/overwritten when each person next signs in/)).toBeVisible();
  await expect(page.getByText("Sasha Single")).toBeVisible();
  await shot(page, "sso-group-managed");
});
