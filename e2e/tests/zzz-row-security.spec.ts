import { expect, type Page, test } from "@playwright/test";
import {
  ADMIN,
  ADMIN_NEW_PASSWORD,
  command,
  openFile,
  openRow,
  shot,
  signIn,
  VIEWER,
} from "./helpers";

// Runs last: it turns row security on for Retail, which would change what later specs see.
test.describe.configure({ mode: "serial" });

const UK = "United Kingdom";
const origin = (page: Page) => ({ origin: new URL(page.url()).origin });
const dialog = (page: Page) => page.getByRole("dialog");

async function dark(page: Page, name: string) {
  await shot(page, name);
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await shot(page, `${name}-dark`);
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}

async function retail(page: Page) {
  const { models } = await (await page.request.get("/api/models")).json();
  return models.find((m: { name: string }) => m.name === "Retail") as { id: string };
}

test("an admin limits a group to UK rows and a member sees only those", async ({
  page,
  browser,
}) => {
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  const { id: modelId } = await retail(page);

  // A group for the viewer.
  const g = await page.request.post("/api/groups", {
    headers: origin(page),
    data: { name: "UK team" },
  });
  const groupId = (await g.json()).group.id;
  const me = await (await page.request.get("/api/users")).json();
  const viewer = me.users.find((u: { email: string }) => u.email === VIEWER.email);
  await page.request.post(`/api/groups/${groupId}/members`, {
    headers: origin(page),
    data: { userId: viewer.id },
  });

  await openFile(page, "Models");
  await openRow(page, "Models", /^Retail/);
  await command(page, "Home", "Row security");
  const d = dialog(page);
  await expect(d).toContainText("Everyone who can use this model sees all of its rows");

  // Turn it on, acknowledging any model that reads the same tables.
  await d.getByRole("button", { name: "Turn on…" }).click();
  await expect(d).toContainText("Users in no group with a rule will see no rows");
  await d.getByRole("button", { name: "Turn on", exact: true }).click();
  const ack = d.getByRole("button", { name: "Acknowledge and turn on" });
  await expect(d.getByText("On", { exact: true }).or(ack)).toBeVisible();
  if (await ack.isVisible()) await ack.click();
  await expect(d.getByText("On", { exact: true })).toBeVisible();

  // UK team: customers in the United Kingdom.
  await d.getByRole("button", { name: "Edit rule for UK team" }).click();
  const form = d.getByRole("form", { name: "Row rule for UK team" });
  await form.getByLabel("Allowed values", { exact: true }).check();
  const dim = form.getByLabel("Condition 1 dimension");
  const value = await dim
    .locator("option", { hasText: /country/i })
    .evaluateAll((os) =>
      (os as HTMLOptionElement[]).map((o) => o.value).find((v) => v.includes("customer")),
    );
  await dim.selectOption(value ?? "");
  await form.getByLabel("Condition 1 values").fill(UK);
  await form.getByRole("button", { name: "Save rule" }).click();
  await expect(d.getByRole("listitem").filter({ hasText: "UK team" })).toContainText(`is ${UK}`);

  // Preview as the viewer.
  await d.getByLabel("User to preview").selectOption({ label: `${VIEWER.name} (${VIEWER.email})` });
  await expect(d.getByTestId("row-preview")).toContainText("limited");
  await dark(page, "row-security-editor");
  await d.getByRole("button", { name: "Close" }).last().click();

  // The viewer sees the notice and only UK rows.
  const ctx = await browser.newContext();
  const v = await ctx.newPage();
  await signIn(v, VIEWER.email, VIEWER.password);
  await openFile(v, "Models");
  await openRow(v, "Models", /^Retail/);
  await expect(v.getByText("Data is limited")).toBeVisible();
  await dark(v, "row-security-viewer-limited");
  const model = await (await v.request.get(`/api/models/${modelId}`)).json();
  const country = model.version.definition.dimensions.find(
    (x: { id: string }) => x.id === value,
  ).id;
  const q = await v.request.post(`/api/models/${modelId}/query`, {
    headers: origin(v),
    data: { spec: { dimensions: [country] } },
  });
  expect((await q.json()).rows).toEqual([[UK]]);
  await ctx.close();

  // Leave Retail as later runs of this suite expect it.
  await page.request.put(`/api/models/${modelId}/row-security`, {
    headers: origin(page),
    data: { enabled: false },
  });
});
