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

// Runs after using-reports.spec.ts: "Sales overview" (a table and a crosstab, with a required Year
// prompt) and the accounts exist. compose.e2e.yml adds a mail server that keeps what it is sent.
test.describe.configure({ mode: "serial" });

const MAIL = process.env.MAIL_URL ?? "http://localhost:18082";
const RECIPIENT = "ann@corp.example";
const dialog = (page: Page) => page.getByRole("dialog");

async function shots(page: Page, name: string) {
  await shot(page, name);
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  // Colours fade between themes.
  await page.waitForTimeout(400);
  await shot(page, `${name}-dark`);
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}

type Mail = {
  ID: string;
  Subject: string;
  To: { Address: string }[];
  Attachments: number;
};
async function mailTo(page: Page, address: string): Promise<Mail[]> {
  const { messages } = await (await page.request.get(`${MAIL}/api/v1/messages`)).json();
  return messages.filter((m: Mail) => m.To.some((t) => t.Address === address));
}

test("an admin adds an email destination and tests it", async ({ page }) => {
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  await openFile(page, "Destinations");
  await page.getByRole("button", { name: "New destination" }).first().click();
  const d = dialog(page);
  await d.getByLabel("Name", { exact: true }).fill("Company mail");
  await d.getByLabel("Mail server").fill("mail");
  await d.getByLabel("Port").fill("1025");
  await d.getByLabel("Security").selectOption("none");
  await d.getByLabel("From address").fill("reports@corp.example");
  await d.getByLabel(/^From name/).fill("QuackUI reports");
  await shots(page, "50-destination-dialog");
  await d.getByRole("button", { name: "Add destination" }).click();
  await expect(d).toBeHidden();
  await expect(page.getByRole("row", { name: /^Company mail/ })).toBeVisible();

  const preview = page.getByRole("complementary", { name: "Preview" });
  await preview.getByRole("button", { name: "Test" }).click();
  await d.getByLabel("Send to").fill("admin-test@corp.example");
  await d.getByRole("button", { name: "Send test" }).click();
  await expect(d.getByText("Test message sent")).toBeVisible({ timeout: 30_000 });
  await d.getByRole("button", { name: "Close" }).last().click();
  await shots(page, "51-destinations");
  expect(await mailTo(page, "admin-test@corp.example")).toHaveLength(1);
});

test("an editor schedules a delivery with an alert; it arrives and is in the history", async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, EDITOR.email, EDITOR.password);
  await openFile(page, "Reports");
  await openRow(page, "Reports", "Sales overview");
  await command(page, "Home", "Schedules");
  await page.getByRole("button", { name: /Add schedule/ }).click();

  const d = dialog(page);
  await d.getByLabel("Name", { exact: true }).fill("Alert mail");
  await d.getByLabel("Runs", { exact: true }).selectOption("custom");
  await d.getByLabel("Year values").fill("2024");
  await d.getByRole("button", { name: "Add delivery" }).click();
  const delivery = d.getByRole("group", { name: "Delivery 1" });
  await delivery.getByLabel("Recipients").fill(RECIPIENT);
  await delivery.getByLabel("PDF").check();
  await delivery.getByLabel("Excel workbook").check();
  await delivery.getByLabel(/^Note/).fill("Weekly numbers");
  await d.getByLabel("Send only when a value meets a condition").check();
  const alert = d.getByRole("region", { name: "Alert" });
  await alert.getByLabel("Condition", { exact: true }).selectOption("gt");
  await alert.getByLabel("Value", { exact: true }).fill("0");
  await alert.scrollIntoViewIfNeeded();
  await shots(page, "52-schedule-alert");
  // Two minutes from now: far enough off for the schedule to be registered first.
  const minute = (new Date().getUTCMinutes() + 2) % 60;
  await d.getByLabel("Cron expression").fill(`${minute} * * * *`);
  await d.getByRole("button", { name: "Add schedule" }).click();
  await expect(d).toBeHidden();
  await expect(page.getByText(/^Alert: /).first()).toBeVisible();

  // It runs at that minute, and the alert's message carries the files.
  await expect
    .poll(async () => (await mailTo(page, RECIPIENT)).length, { timeout: 180_000 })
    .toBe(1);
  const [mail] = await mailTo(page, RECIPIENT);
  expect(mail?.Subject).toContain("Sales overview");
  expect(mail?.Attachments).toBe(2);
  const full = await (await page.request.get(`${MAIL}/api/v1/message/${mail?.ID}`)).json();
  expect(full.Text).toContain("Weekly numbers");
  expect(full.Text).toContain("Alert:");
  expect(full.Text).toContain("/runs/");
  const run = /\/runs\/([0-9a-f-]{36})/.exec(full.Text)?.[1];

  await page.reload();
  await command(page, "Home", "Schedules");
  await expect(page.getByText("Condition met").first()).toBeVisible();
  await shots(page, "53-schedules-alert");
  await page.getByRole("button", { name: "Turn off Alert mail" }).click();
  await expect(page.getByRole("button", { name: "Turn on Alert mail" })).toBeVisible();

  // The run says so too, and its history shows the delivery.
  await page.goto(`/runs/${run}`);
  await expect(page.getByText("Alert condition met")).toBeVisible();
  await page.getByRole("tab", { name: /^Deliveries/ }).click();
  const item = page.getByRole("listitem", { name: `Delivery to ${RECIPIENT}` });
  await expect(item.getByText("Delivered", { exact: true }).first()).toBeVisible();
  await expect(item).toContainText("Schedule “Alert mail”, alert");
  await shots(page, "54-run-deliveries");

  // It can be sent by hand as well.
  await command(page, "Home", "Send");
  await d.getByLabel("Recipients").fill("bob@corp.example");
  await shots(page, "55-send-dialog");
  await d.getByRole("button", { name: "Send", exact: true }).click();
  await expect(d).toBeHidden();
  const sent = page.getByRole("listitem", { name: "Delivery to bob@corp.example" });
  await expect(sent.getByText("Delivered", { exact: true }).first()).toBeVisible({
    timeout: 30_000,
  });
  expect(await mailTo(page, "bob@corp.example")).toHaveLength(1);
});

test("a viewer can't send a run or see where it went", async ({ page }) => {
  await signIn(page, VIEWER.email, VIEWER.password);
  const { runs } = await (await page.request.get("/api/runs")).json();
  const run = runs.find((r: { schedule?: { name: string } }) => r.schedule?.name === "Alert mail");
  await page.goto(`/runs/${run.id}`);
  await expect(page.getByText("Alert condition met")).toBeVisible();
  await expect(page.getByRole("tab", { name: /^Deliveries/ })).toHaveCount(0);
  await expect(
    page
      .getByRole("tabpanel", { name: "Home", exact: true })
      .getByRole("button", { name: "Send", exact: true }),
  ).toBeDisabled();
  expect((await page.request.get(`/api/runs/${run.id}/deliveries`)).status()).toBe(403);
});
