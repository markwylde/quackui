import { expect, type Page, test } from "@playwright/test";
import { EDITOR, openFile, signIn } from "./helpers";

const panel = (page: Page) => page.getByRole("region", { name: "API tokens" });

/** A screenshot in each theme, of what is open now. */
async function shots(page: Page, name: string) {
  for (const theme of ["light", "dark"]) {
    await page.evaluate(
      (t) => document.documentElement.classList.toggle("dark", t === "dark"),
      theme,
    );
    await page.screenshot({ path: `screenshots/${name}-${theme}.png` });
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}

test("a token made in Account calls the API until it is revoked", async ({
  page,
  playwright,
  baseURL,
}) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  await openFile(page, "Account");
  await panel(page).getByRole("button", { name: "Create token" }).click();
  const form = page.getByRole("dialog", { name: "Create API token" });
  await form.getByLabel("Name").fill("Nightly export");
  await form.getByRole("radio", { name: "Only what I choose" }).check();
  await form.getByRole("checkbox", { name: /reports:write/ }).check();
  await form.getByRole("checkbox", { name: /data:read/ }).check();
  await expect(form.getByRole("checkbox", { name: /reports:read/ })).toBeChecked();
  await shots(page, "46-token-create");
  await form.getByRole("button", { name: "Create token" }).click();
  const shown = page.getByRole("dialog", { name: "Copy your API token" });
  const secret = await shown.getByLabel("Token for Nightly export").inputValue();
  expect(secret).toMatch(/^quackui_pat_/);
  await shown.getByLabel("Token for Nightly export").evaluate((el) => {
    (el as HTMLInputElement).value = "quackui_pat_example";
  });
  await shots(page, "47-token-created");
  await shown.getByRole("button", { name: "Done" }).click();
  await expect(panel(page).getByRole("listitem")).toContainText("reports:write, data:read");

  // A script: no cookies and no Origin, through the public web service.
  const script = await playwright.request.newContext({
    baseURL,
    extraHTTPHeaders: { authorization: `Bearer ${secret}` },
  });
  expect((await (await script.get("/api/auth/me")).json()).user.email).toBe(EDITOR.email);
  expect((await script.get("/api/reports")).status()).toBe(200);
  expect((await script.get("/api/runs")).status()).toBe(403);
  expect(
    (await script.post("/api/tokens", { data: { name: "x", expiresInDays: 1 } })).status(),
  ).toBe(403);
  const made = await script.post("/api/folders", { data: { name: "From a script" } });
  // Where an editor may put a folder is the access rules' business; the origin check isn't in the way.
  expect((await made.json()).error?.message ?? "").not.toContain("Cross-origin");

  await page.reload();
  await expect(panel(page).getByRole("listitem")).toContainText("last used");
  await shots(page, "48-token-list");
  await panel(page).getByRole("button", { name: "Revoke Nightly export" }).click();
  await page.getByRole("button", { name: "Revoke token" }).click();
  await expect(panel(page).getByText("You have no API tokens.")).toBeVisible();
  expect((await script.get("/api/reports")).status()).toBe(401);
  await script.dispose();
});
