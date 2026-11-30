import { expect, type Page, test } from "@playwright/test";
import { ADMIN, ADMIN_NEW_PASSWORD, openFile, shot, signIn, VIEWER } from "./helpers";

// Runs after using-zdelivery.spec.ts: the "Company mail" destination exists and the mail server
// keeps what it is sent.
test.describe.configure({ mode: "serial" });

const MAIL = process.env.MAIL_URL ?? "http://localhost:18082";
const NEW_PASSWORD = "victor-after-reset";

async function shots(page: Page, name: string) {
  await shot(page, name);
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  // Colours fade between themes.
  await page.waitForTimeout(400);
  await shot(page, `${name}-dark`);
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}

async function resetLinks(page: Page): Promise<string[]> {
  const { messages } = await (await page.request.get(`${MAIL}/api/v1/messages`)).json();
  const mine = messages.filter(
    (m: { Subject: string; To: { Address: string }[] }) =>
      m.Subject === "Reset your QuackUI password" && m.To.some((t) => t.Address === VIEWER.email),
  );
  return Promise.all(
    mine.map(async (m: { ID: string }) => {
      const { Text } = await (await page.request.get(`${MAIL}/api/v1/message/${m.ID}`)).json();
      return /https?:\S+#token=\S+/.exec(Text)?.[0] ?? "";
    }),
  );
}

test("an admin chooses the destination for password resets", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Forgot password?" })).toHaveCount(0);

  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  await openFile(page, "Destinations");
  await page.getByRole("row", { name: /^Company mail/ }).click();
  const preview = page.getByRole("complementary", { name: "Preview" });
  await preview.getByRole("button", { name: "Use for password resets" }).click();
  await expect(preview.getByRole("button", { name: "Stop using" })).toBeVisible();
  await shots(page, "90-password-reset-destination");
});

test("a user resets a forgotten password by email, once", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("link", { name: "Forgot password?" })).toBeVisible();
  await shots(page, "91-password-reset-login");
  await page.getByRole("link", { name: "Forgot password?" }).click();
  await shots(page, "92-password-reset-request");

  // An address without an account reads the same.
  const said: (string | null)[] = [];
  for (const email of ["nobody@example.com", VIEWER.email]) {
    await page.goto("/forgot-password");
    await page.getByLabel("Email").fill(email);
    await page.getByRole("button", { name: "Send link" }).click();
    said.push(await page.getByRole("status").textContent());
  }
  expect(said[0]).toBe(said[1]);
  await shots(page, "93-password-reset-sent");

  await expect.poll(async () => (await resetLinks(page)).length, { timeout: 30_000 }).toBe(1);
  const [link] = (await resetLinks(page)) as [string];
  await page.goto(link);
  await expect(page).toHaveURL(/\/reset-password$/);
  await shots(page, "94-password-reset-choose");
  await page.getByLabel("New password", { exact: true }).fill(NEW_PASSWORD);
  await page.getByLabel("Confirm new password").fill(NEW_PASSWORD);
  await page.getByRole("button", { name: "Set new password" }).click();
  await expect(page.getByText("Your password was changed")).toBeVisible();
  await shots(page, "95-password-reset-done");

  await signIn(page, VIEWER.email, NEW_PASSWORD);
  await page.context().clearCookies();
  await page.goto(link);
  await page.getByLabel("New password", { exact: true }).fill("another-password");
  await page.getByLabel("Confirm new password").fill("another-password");
  await page.getByRole("button", { name: "Set new password" }).click();
  await expect(page.getByText("This link doesn’t work")).toBeVisible();
  await expect(page.getByRole("link", { name: "Get a new link" })).toBeVisible();
  await shots(page, "96-password-reset-used");
});
