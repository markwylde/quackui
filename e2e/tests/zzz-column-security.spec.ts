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

// Runs near the end: protecting a column hides earlier runs' data from non-admins.
test.describe.configure({ mode: "serial" });

const REPORT = "Customer contacts";
const origin = (page: Page) => ({ origin: new URL(page.url()).origin });
const dialog = (page: Page) => page.getByRole("dialog");

async function dark(page: Page, name: string) {
  await shot(page, name);
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await shot(page, `${name}-dark`);
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}

test("an admin masks and hides columns, and a viewer's report follows", async ({
  page,
  browser,
}) => {
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  const { models } = await (await page.request.get("/api/models")).json();
  const modelId = models.find((m: { name: string }) => m.name === "Retail").id as string;
  const { version } = await (await page.request.get(`/api/models/${modelId}`)).json();
  type Field = {
    id: string;
    column: string | null;
    table: { table: string };
    aggregation?: string;
  };
  const field = (items: Field[], table: string, column: string) =>
    items.find((x) => x.table.table === table && x.column === column)?.id as string;
  const email = field(version.definition.dimensions, "dim_customer", "email");
  const last = field(version.definition.dimensions, "dim_customer", "last_name");
  const qty = field(version.definition.measures, "sales", "quantity");
  const sourceId = version.sources[0].sourceId as string;

  // A report over both columns, in a folder everyone can view.
  const { folders } = await (await page.request.get("/api/folders")).json();
  const { groups } = await (await page.request.get("/api/groups")).json();
  const everyone = groups.find((g: { builtin: boolean }) => g.builtin).id as string;
  const made = await page.request.post("/api/folders", {
    headers: origin(page),
    data: { name: "Contacts", parentId: null },
  });
  expect(made.status(), JSON.stringify(folders)).toBe(201);
  const folderId = (await made.json()).folder.id as string;
  await page.request.put(`/api/folders/${folderId}/grants`, {
    headers: origin(page),
    data: { grants: [{ groupId: everyone, level: "view" }] },
  });
  await page.request.put(`/api/models/${modelId}/grants`, {
    headers: origin(page),
    data: { groupIds: [everyone] },
  });
  const layout = (y: number) => ({ x: 0, y, w: 720, h: 240 });
  const rep = await page.request.post("/api/reports", {
    headers: origin(page),
    data: {
      name: REPORT,
      modelId,
      folderId,
      definition: {
        filters: [],
        blocks: [
          { id: "e", type: "table", title: "By email", columns: [email, qty], layout: layout(0) },
          { id: "l", type: "table", title: "By name", columns: [last, qty], layout: layout(260) },
        ],
      },
    },
  });
  expect(rep.status()).toBe(201);

  // Mask email for everyone, in the editor.
  await openFile(page, "Models");
  await openRow(page, "Models", /^Retail/);
  await command(page, "Home", "Column security");
  const d = dialog(page);
  await d.getByLabel("Search columns").fill("dim_customer");
  await d.getByRole("button", { name: "Protect dim_customer.email" }).click();
  const form = d.getByRole("form", { name: "Access to dim_customer.email" });
  await form.getByLabel("Access of Everyone").selectOption("masked");
  await dark(page, "column-security-grants");
  await form.getByRole("button", { name: "Protect column" }).click();
  await expect(d.getByRole("listitem").filter({ hasText: "dim_customer.email" })).toContainText(
    "Everyone: masked",
  );
  // Hide last names from everyone but admins.
  await d.getByRole("button", { name: "Protect dim_customer.last_name" }).click();
  await d
    .getByRole("form", { name: "Access to dim_customer.last_name" })
    .getByRole("button", { name: "Protect column" })
    .click();
  await expect(d.getByText("Hidden from everyone but admins")).toBeVisible();

  await d.getByLabel("User to preview").selectOption({ label: `${VIEWER.name} (${VIEWER.email})` });
  await expect(d.getByTestId("column-preview")).toContainText("dim_customer.last_name");
  await dark(page, "column-security-editor");
  await d.getByRole("button", { name: "Close" }).last().click();

  // The viewer: emails masked, the last name block says why, and the model names neither hidden.
  const ctx = await browser.newContext();
  const v = await ctx.newPage();
  await signIn(v, VIEWER.email, VIEWER.password);
  const { reports } = await (await v.request.get("/api/reports")).json();
  const id = reports.find((r: { name: string }) => r.name === REPORT).id;
  await v.goto(`/reports/${id}`);
  await expect(v.getByText("Some columns are limited")).toBeVisible();
  await expect(v.getByRole("cell", { name: "•••" }).first()).toBeVisible();
  await expect(
    v
      .getByText("This block can't be computed:")
      .or(v.getByText(/isn't in the model/))
      .first(),
  ).toBeVisible();
  await dark(v, "column-security-viewer");
  const seen = await (await v.request.get(`/api/models/${modelId}`)).text();
  expect(seen).not.toContain(last);
  expect(seen).toContain(email);
  const q = await v.request.post(`/api/models/${modelId}/query`, {
    headers: origin(v),
    data: { spec: { dimensions: [email] } },
  });
  expect((await q.json()).rows).toEqual([[null]]);
  await ctx.close();

  // Leave the source unprotected for later specs.
  for (const column of ["email", "last_name"])
    await page.request.put(`/api/sources/${sourceId}/column-security`, {
      headers: origin(page),
      data: { schema: "main", table: "dim_customer", column, grants: null },
    });
});
