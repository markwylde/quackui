import { expect, type Page, test } from "@playwright/test";
import { ADMIN, ADMIN_NEW_PASSWORD, command, openFile, openRow, shot, signIn } from "./helpers";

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

test("row rules use an attribute set by hand or mapped to a claim", async ({ page, browser }) => {
  const origin = () => ({ origin: new URL(page.url()).origin });
  const both = async (p: Page, name: string) => {
    await shot(p, name);
    await p.evaluate(() => document.documentElement.classList.add("dark"));
    await p.waitForTimeout(300); // colours fade
    await shot(p, `${name}-dark`);
    await p.evaluate(() => document.documentElement.classList.remove("dark"));
  };
  await page.context().clearCookies();
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);

  // An attribute admins set, then one mapped to the provider's region claim.
  await openFile(page, "Attributes");
  for (const [name, claim] of [
    ["Country", null],
    ["Region", "region"],
  ] as const) {
    await page.getByRole("button", { name: "New attribute" }).click();
    const d = page.getByRole("dialog");
    await d.getByLabel("Name").fill(name);
    if (claim) {
      await d.getByLabel("Values come from").selectOption("claim");
      await d.getByLabel("Claim", { exact: true }).fill(claim);
      await both(page, "attributes-new");
    }
    await d.getByRole("button", { name: "Create attribute" }).click();
    await expect(d).toHaveCount(0);
    await expect(page.getByRole("row", { name })).toBeVisible();
  }
  await both(page, "attributes-list");

  const { models } = await (await page.request.get("/api/models")).json();
  const model = models.find((m: { name: string }) => m.name === "Retail").id as string;
  const { groups } = await (await page.request.get("/api/groups")).json();
  const everyone = groups.find((g: { builtin: boolean }) => g.builtin).id as string;
  const detail = await (await page.request.get(`/api/models/${model}`)).json();
  const country = detail.version.definition.dimensions.find(
    (d: { table: { table: string }; column: string }) =>
      d.table.table.includes("customer") && d.column === "country",
  ).id as string;
  const { attributes } = await (await page.request.get("/api/attributes")).json();
  const idOf = (name: string) =>
    attributes.find((a: { name: string }) => a.name === name).id as string;
  const rule = (attribute: string) =>
    page.request.put(`/api/models/${model}/row-rules/${everyone}`, {
      headers: origin(),
      data: { conditions: [{ dimension: country, attribute }] },
    });
  const { rules } = await (await page.request.get(`/api/models/${model}/row-security`)).json();
  const put = (data: object) =>
    page.request.put(`/api/models/${model}/row-security`, { headers: origin(), data });
  const r = await put({ enabled: true });
  if (r.status() === 409) {
    const { error } = await r.json();
    await put({ enabled: true, acknowledgeOverlap: error.details.overlaps });
  }

  // Signs in at the provider, with a region, and reads the countries they see.
  const countries = async (region?: string) => {
    const ctx = await browser.newContext();
    const p = await ctx.newPage();
    await p.goto("/login");
    await p.getByRole("link", { name: "Sign in with Test IdP" }).click();
    if (region) await p.getByLabel("Region").fill(region);
    await providerSignIn(p, SSO_PERSON);
    await expect(p).toHaveURL(/\/home$/);
    const q = await p.request.post(`/api/models/${model}/query`, {
      headers: { origin: new URL(p.url()).origin },
      data: { spec: { dimensions: [country] } },
    });
    const { rows } = await q.json();
    await ctx.close();
    return rows;
  };

  try {
    // By hand: no rows until an admin sets the value.
    expect((await rule(idOf("Country"))).ok()).toBe(true);
    expect(await countries()).toEqual([]);
    await openFile(page, "Users");
    await page.getByRole("row", { name: /^Sasha Single/ }).click();
    await page.getByRole("button", { name: "Edit Country" }).click();
    await page.getByRole("dialog").getByLabel("Values (one per line)").fill("United Kingdom");
    await page.getByRole("dialog").getByRole("button", { name: "Save values" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await countries()).toEqual([["United Kingdom"]]);

    // Mapped: the claim decides at each sign-in, and can't be edited here.
    expect((await rule(idOf("Region"))).ok()).toBe(true);
    expect(await countries("United States")).toEqual([["United States"]]);
    await page.reload();
    await page.getByRole("row", { name: /^Sasha Single/ }).click();
    await expect(page.getByRole("button", { name: "Remove Region" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Edit Region" })).toHaveCount(0);
    await both(page, "attributes-user");

    // The rule editor and preview name the attribute.
    await openFile(page, "Models");
    await openRow(page, "Models", /^Retail/);
    await command(page, "Home", "Row security");
    const d = page.getByRole("dialog");
    await expect(d).toContainText("is the user’s Region");
    await d.getByRole("button", { name: "Edit rule for Everyone" }).click();
    await expect(d.getByLabel("Condition 1 attribute")).toHaveValue(idOf("Region"));
    await both(page, "attributes-rule");

    // Without the claim: nothing.
    expect(await countries()).toEqual([]);
  } finally {
    // Leave Retail as later runs of this suite expect it.
    await put({ enabled: false });
    if (!rules.some((x: { groupId: string }) => x.groupId === everyone))
      await page.request.delete(`/api/models/${model}/row-rules/${everyone}`, {
        headers: origin(),
      });
  }
});
