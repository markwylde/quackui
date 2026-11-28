import { deflateSync } from "node:zlib";
import { expect, type Page, test } from "@playwright/test";
import {
  command,
  docTab,
  EDITOR,
  openFile,
  openRow,
  qat,
  shot,
  signIn,
  statusBar,
  VIEWER,
} from "./helpers";

// Runs after using-reports.spec.ts: the Retail model and the editor and viewer accounts exist.
test.describe.configure({ mode: "serial" });

const properties = (page: Page) => page.getByRole("region", { name: "Properties" });
const tree = (page: Page, name: string) =>
  page.getByRole("list", { name: "Fields" }).getByRole("button", { name, exact: true }).first();
const tabBar = (page: Page) => page.getByRole("tablist", { name: "Report tabs" });

/** A real PNG: a diagonal gradient. */
function png(width: number, height: number): Buffer {
  const crc = (b: Buffer) => {
    let c = ~0;
    for (const x of b) {
      c ^= x;
      for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    }
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const t = (x + y) / (width + height);
      rows.set([250 - 60 * t, 190 - 70 * t, 40 + 60 * t], y * (1 + width * 3) + 1 + x * 3);
    }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test("an editor builds a cover tab and a sectioned tab", async ({ page }) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  await openFile(page, "New");
  await page.getByLabel("Name", { exact: true }).fill("Regional pack");
  await page.getByLabel("Folder", { exact: true }).selectOption({ label: "Team" });
  await page.getByRole("button", { name: "Create report" }).click();
  await expect(tabBar(page).getByRole("tab")).toHaveText(["Page 1"]);

  // Cover: text and an image.
  await command(page, "Insert", "Text");
  const markdown = properties(page).getByLabel("Markdown");
  await markdown.fill(
    "# Sales by category\n\nEach **category** has its own section on the next tab.\n\n- Quantity sold\n- <b>All</b> years",
  );
  await markdown.blur();
  await expect(page.getByRole("heading", { name: "Sales by category" })).toBeVisible();
  await expect(page.getByTestId("report-page").getByText("<b>All</b> years")).toBeVisible();
  await command(page, "Insert", "Image");
  await properties(page).getByRole("button", { name: "Upload image…" }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByLabel("Image file")
    .setInputFiles({ name: "x.png", mimeType: "image/png", buffer: Buffer.from("<svg/>") });
  await dialog.getByRole("button", { name: "Upload" }).click();
  await expect(dialog.getByText(/Only PNG, JPEG and WebP/)).toBeVisible();
  await dialog
    .getByLabel("Image file")
    .setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: png(640, 240) });
  await dialog.getByRole("button", { name: "Upload" }).click();
  await expect(dialog).toHaveCount(0);
  await properties(page).getByLabel("Alternative text").fill("Sales banner");
  await properties(page).getByLabel("Alternative text").blur();
  const picture = page.getByRole("img", { name: "Sales banner" });
  await expect(picture).toBeVisible();
  expect(await picture.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(640);
  await shot(page, "40-tabs-cover-editing");

  // A second tab, sectioned by category.
  await page.getByRole("button", { name: "Add tab" }).click();
  await tabBar(page).getByRole("tab").nth(1).dblclick();
  const name = tabBar(page).getByRole("textbox", { name: "Tab name" });
  await name.fill("By category");
  await name.press("Enter");
  await expect(tabBar(page).getByRole("tab")).toHaveText(["Page 1", "By category"]);
  const canvas = page.getByTestId("report-page");
  await tree(page, "Year").dragTo(canvas, { targetPosition: { x: 40, y: 40 } });
  const table = page.locator("[data-block-id]").last();
  const year = table.getByRole("columnheader", { name: "Year", exact: true });
  await expect(year).toBeVisible();
  const box = await year.boundingBox();
  if (!box) throw new Error("no Year header");
  await page
    .getByRole("list", { name: "Fields" })
    .getByRole("button", { name: "Quantity Sum", exact: true })
    .first()
    .dragTo(year, { targetPosition: { x: box.width - 4, y: box.height / 2 } });
  await expect(table.getByRole("columnheader")).toHaveText(["Year", "Quantity"]);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  if (!(await properties(page).getByLabel("Section by").isVisible()))
    await canvas.click({ position: { x: 600, y: 300 } });
  await properties(page).getByLabel("Section by").selectOption({ label: "Category" });
  await expect(page.getByRole("region", { name: /^Category: / }).first()).toBeVisible();
  expect(await page.getByRole("region", { name: /^Category: / }).count()).toBeGreaterThan(1);
  await shot(page, "41-tabs-sections-editing");

  await qat(page).getByRole("button", { name: "Save" }).click();
  await expect(statusBar(page)).toContainText("Saved");
});

test("a viewer reads each tab, shares its address, runs it and opens the run", async ({ page }) => {
  await signIn(page, VIEWER.email, VIEWER.password);
  await openFile(page, "Reports");
  await openRow(page, "Reports", "Regional pack");
  await expect(page.getByRole("heading", { name: "Sales by category" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Sales banner" })).toBeVisible();
  await shot(page, "42-tabs-cover-reading");
  await tabBar(page).getByRole("tab", { name: "By category" }).click();
  await expect(page).toHaveURL(/[?&]tab=/);
  const first = page.getByRole("region", { name: /^Category: / }).first();
  await expect(first.getByRole("cell").first()).toBeVisible();
  await expect(first.getByRole("columnheader")).toHaveText(["Year", "Quantity"]);
  await shot(page, "43-tabs-sections-reading");

  await page.goto(page.url());
  await expect(page.getByRole("region", { name: /^Category: / }).first()).toBeVisible();

  // The image isn't served to someone signed out.
  await tabBar(page).getByRole("tab", { name: "Page 1" }).click();
  const src = await page.getByRole("img", { name: "Sales banner" }).getAttribute("src");
  const open = await page.request.fetch(src as string);
  expect(open.headers()["content-security-policy"]).toContain("sandbox");
  expect((await page.request.fetch(src as string, { headers: { cookie: "" } })).status()).toBe(401);

  await command(page, "Home", "Run now");
  await expect(docTab(page, /Regional pack/)).not.toHaveCount(0);
  await expect(page).toHaveURL(/\/runs\//);
  await expect(page.getByRole("heading", { name: "Sales by category" })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByRole("img", { name: "Sales banner" })).toBeVisible();
  await tabBar(page).getByRole("tab", { name: "By category" }).click();
  await expect(
    page
      .getByRole("region", { name: /^Category: / })
      .first()
      .getByRole("cell")
      .first(),
  ).toBeVisible();
  await shot(page, "44-tabs-run");
});
