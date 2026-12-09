import { expect, type Page, test } from "@playwright/test";
import {
  ADMIN,
  ADMIN_NEW_PASSWORD,
  command,
  docTab,
  EDITOR,
  openFile,
  openRow,
  pick,
  qat,
  ribbon,
  shot,
  signIn,
  statusBar,
  VIEWER,
} from "./helpers";

// Runs after sources-models.spec.ts (files run in name order on one worker): the Retail model
// exists and so do the editor and viewer accounts.
test.describe.configure({ mode: "serial" });

const tree = (page: Page, name: string) =>
  page.getByRole("list", { name: "Fields" }).getByRole("button", { name, exact: true }).first();
const mode = (page: Page, name: "Reading" | "Editing") =>
  page.getByRole("group", { name: "Mode", exact: true }).getByRole("button", { name });

async function openReport(page: Page, name = "Sales overview") {
  await openFile(page, "Reports");
  await openRow(page, "Reports", name);
  await expect(page).toHaveURL(/\/reports\/[0-9a-f-]+$/);
}

test("an editor creates Sales overview from File › New and builds it in Editing", async ({
  page,
}) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  await openFile(page, "New");
  await page.getByLabel("Name", { exact: true }).fill("Sales overview");
  await expect(page.getByLabel("Model", { exact: true })).toHaveValue(/.+/);
  // Team (shared with Everyone by using-access.spec.ts) so the viewer can read it later.
  await page.getByLabel("Folder", { exact: true }).selectOption({ label: "Team" });
  await page.getByRole("button", { name: "Create report" }).click();

  // The new report opens as a tab in Editing.
  await expect(page).toHaveURL(/\/reports\/[0-9a-f-]+\/edit$/);
  await expect(docTab(page, /^Sales overview/)).toBeVisible();
  await expect(mode(page, "Editing")).toHaveAttribute("aria-pressed", "true");
  await expect(qat(page).getByRole("button", { name: "Save" })).toBeVisible();

  const fieldsTab = page.getByRole("tab", { name: /^Fields/ });
  const properties = page.getByRole("tab", { name: "Properties", exact: true });
  const left = page.locator(".dv-groupview").filter({ has: fieldsTab });
  await properties.dragTo(fieldsTab);
  await expect(left.getByRole("tab", { name: "Properties" })).toBeVisible();
  await fieldsTab.click();
  await expect(tree(page, "Category")).toBeVisible();
  await page.reload();
  await left.getByRole("tab", { name: "Properties" }).click();
  const workspace = page.getByTestId("dock-workspace");
  const bounds = await workspace.boundingBox();
  if (!bounds) throw new Error("Workspace is hidden");
  await properties.dragTo(workspace, {
    targetPosition: { x: bounds.width - 3, y: bounds.height / 2 },
  });
  await expect(left.getByRole("tab", { name: "Properties" })).toHaveCount(0);
  await expect
    .poll(async () => (await properties.boundingBox())?.x ?? 0)
    .toBeGreaterThan(bounds.width / 2);
  await expect(page.getByRole("region", { name: "Properties", exact: true })).toBeVisible();

  await fieldsTab.click();

  // Panes keep an exact width: hiding one doesn't hand its space to the other.
  const leftWidth = async () => Math.round((await left.boundingBox())?.width ?? 0);
  await expect.poll(leftWidth).toBeLessThan(300);
  const pinned = await leftWidth();
  await command(page, "View", "Properties pane");
  await expect(properties).toHaveCount(0);
  await expect.poll(async () => Math.abs((await leftWidth()) - pinned)).toBeLessThanOrEqual(1);
  await command(page, "View", "Properties pane");
  await expect(properties).toBeVisible();
  await expect.poll(async () => Math.abs((await leftWidth()) - pinned)).toBeLessThanOrEqual(1);

  // A table: drag a category onto the page, then fields onto the table itself.
  const canvas = page.getByTestId("report-page");
  await expect(canvas).toHaveCSS("background-image", /rgb\(214, 211, 209\)/);
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await expect(canvas).toHaveCSS("background-image", /rgb\(61, 58, 54\)/);
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  await tree(page, "Category").dragTo(canvas, { targetPosition: { x: 40, y: 40 } });
  const table = page.locator("[data-block-id]").last();
  const header = (name: string) => table.getByRole("columnheader", { name, exact: true });
  const headers = () => table.getByRole("columnheader");
  await expect(table.getByRole("cell").first()).toBeVisible();
  // No field strip: the block is its title row and its data.
  await expect(table.getByRole("list")).toHaveCount(0);
  // The right edge of a column inserts after it.
  const edge = async (name: string, side: "left" | "right") => {
    const box = await header(name).boundingBox();
    if (!box) throw new Error(`no ${name} header`);
    return { x: side === "left" ? 4 : box.width - 4, y: box.height / 2 };
  };
  await tree(page, "Quantity Sum").dragTo(header("Category"), {
    targetPosition: await edge("Category", "right"),
  });
  await expect(headers()).toHaveText(["Category", "Quantity"]);
  await tree(page, "Brand").dragTo(header("Quantity"), {
    targetPosition: await edge("Quantity", "left"),
  });
  await expect(headers()).toHaveText(["Category", "Brand", "Quantity"]);
  // The middle of a column replaces it.
  await tree(page, "Subcategory").dragTo(header("Brand"));
  await expect(headers()).toHaveText(["Category", "Subcategory", "Quantity"]);
  // Selecting a block shows its contextual tools tab.
  await expect(ribbon(page).getByRole("tab", { name: "Table tools" })).toHaveAttribute(
    "aria-selected",
    "true",
  );

  // Headers drag to reorder, and off the table to remove.
  const drag = async (name: string, to: { x: number; y: number }) => {
    const box = await header(name).boundingBox();
    if (!box) throw new Error(`no ${name} header`);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 10, box.y + box.height / 2, { steps: 2 });
    await page.mouse.move(to.x, to.y, { steps: 5 });
    await page.mouse.up();
  };
  const cat = await header("Category").boundingBox();
  if (!cat) throw new Error("no Category header");
  await drag("Subcategory", { x: cat.x + 4, y: cat.y + cat.height / 2 });
  await expect(headers()).toHaveText(["Subcategory", "Category", "Quantity"]);
  // Just below the table, on the page: off the table.
  const frame = await table.boundingBox();
  if (!frame) throw new Error("no table");
  await drag("Subcategory", { x: frame.x + 40, y: frame.y + frame.height + 40 });
  await expect(headers()).toHaveText(["Category", "Quantity"]);

  // A column's edge resizes it.
  const before = (await header("Category").boundingBox())?.width ?? 0;
  const handle = table.locator(
    '[data-resize="' + (await header("Category").getAttribute("data-field")) + '"]',
  );
  const hb = await handle.boundingBox();
  if (!hb) throw new Error("no resize handle");
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(hb.x + 80, hb.y + hb.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect
    .poll(async () => (await header("Category").boundingBox())?.width ?? 0)
    .toBeGreaterThan(before + 40);

  // Clicking a column selects it; Properties sets its header text.
  await header("Quantity").click();
  const props = page.getByRole("region", { name: "Properties" });
  await expect(props.getByRole("navigation", { name: "Selection" })).toContainText("Quantity");
  await props.getByLabel("Header text").fill("Units");
  await props.getByLabel("Header text").press("Enter");
  await expect(headers()).toHaveText(["Category", "Units"]);

  // A crosstab from Insert, filled from Properties: the keyboard path.
  await ribbon(page).getByRole("tab", { name: "Insert", exact: true }).click();
  const insertBand = page.getByRole("tabpanel", { name: "Insert", exact: true });
  await expect(insertBand).toHaveCSS("height", "40px");
  await expect(insertBand.getByText("1 of 20 blocks")).toBeVisible();
  await expect(
    page.getByRole("banner").getByRole("button", { name: "Editing", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await shot(page, "07-compact-insert-ribbon");
  await insertBand.getByRole("button", { name: "Crosstab", exact: true }).click();
  const xtab = page.locator("[data-block-id]").last();
  await pick(page, props, "Add a field to Rows", "category", /^Category\s*dim_product/);
  await pick(page, props, "Add a field to Columns", "calendar", /^Date calendar/);
  await pick(page, props, "Add a field to Values", "quantity", /^Quantity\s*sum/);
  await expect(xtab.getByRole("columnheader", { name: "Total" })).toBeVisible();
  await expect(ribbon(page).getByRole("tabpanel", { name: "Insert" })).toHaveCount(0);

  // The crosstab has the table's row options: Max rows cuts it, with totals still over all rows.
  const maxRows = props.getByLabel("Max rows (Top N)");
  await maxRows.fill("2");
  await maxRows.press("Enter");
  await expect(xtab.locator("tbody tr")).toHaveCount(3); // 2 rows + the total row
  await expect(xtab).toContainText(/Showing the first 2 of \d+ rows; totals cover all rows/);
  // Rows per page 10 would page the full crosstab only if it had more rows; Off never pages.
  await props.getByLabel("Rows per page").selectOption("Off");
  await expect(xtab.getByRole("navigation", { name: "Table pages" })).toHaveCount(0);
  await props.getByRole("button", { name: "All", exact: true }).click();
  await expect(xtab).not.toContainText("Showing the first");
  await props.getByLabel("Rows per page").selectOption("100");

  // Refresh uses both unsaved blocks and recalculates the crosstab totals in one request.
  await expect(statusBar(page)).toContainText("Not refreshed yet");
  const editingRefresh = page.waitForResponse((response) =>
    response.url().endsWith("/query/batch"),
  );
  await command(page, "Home", "Refresh Data");
  const editingBatch = await editingRefresh;
  expect(editingBatch.ok()).toBeTruthy();
  expect((await editingBatch.json()).outcomes).toHaveLength(5);
  await expect(statusBar(page).getByText(/^Last refresh /)).toHaveCount(1);
  await expect(statusBar(page)).toContainText("Unsaved changes");
  await expect(xtab.getByRole("columnheader", { name: "Total" })).toBeVisible();
  await expect(canvas.getByText(/^Computed /)).toHaveCount(0);
  await expect(page.getByText("Never run.", { exact: false })).toBeVisible();

  // A required Year prompt for the whole report.
  const filters = page.getByRole("region", { name: "Report filters" });
  await pick(page, filters, "Add filter to Report filters", "year", /^Year\s*dim_date/);
  await page.getByLabel("Ask the viewer (prompt)").check();
  await page.getByLabel("An answer is required").check();
  await page.getByRole("button", { name: "Save filter" }).click();
  await expect(filters).toContainText("Year?");

  await expect(docTab(page, /unsaved changes/)).toBeVisible();
  await qat(page).getByRole("button", { name: "Save" }).click();
  await expect(statusBar(page)).toContainText("Saved");
  await expect(docTab(page, /unsaved changes/)).toHaveCount(0);
  await shot(page, "07-report-editing");
});

test("tabs open, switch and close; leaving Editing asks to Save, Don't save or Cancel", async ({
  page,
}) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  await openReport(page);
  const reportUrl = page.url();

  // A second document from the ribbon opens as another tab; tabs switch the address.
  await command(page, "Home", "Open model");
  await expect(page).toHaveURL(/\/models\/[0-9a-f-]+$/);
  await expect(docTab(page)).toHaveCount(2);
  await docTab(page, /^Sales overview/).click();
  await expect(page).toHaveURL(reportUrl);
  await page.getByRole("button", { name: "Close Retail" }).click();
  await expect(docTab(page)).toHaveCount(1);

  // Unsaved edits: Cancel keeps them.
  await mode(page, "Editing").click();
  const description = page.getByLabel("Description", { exact: true });
  await description.fill("Units by category and year");
  await expect(docTab(page, /unsaved changes/)).toBeVisible();
  await page.getByRole("button", { name: "Close Sales overview" }).click();
  const guard = page.getByRole("dialog", { name: "Save changes to Sales overview?" });
  await expect(guard).toBeVisible();
  await shot(page, "08-save-guard");
  await guard.getByRole("button", { name: "Cancel" }).click();
  await expect(guard).toHaveCount(0);
  await expect(description).toHaveValue("Units by category and year");

  // Don't save drops them on the way to Reading.
  await mode(page, "Reading").click();
  await guard.getByRole("button", { name: "Don't save" }).click();
  await expect(mode(page, "Reading")).toHaveAttribute("aria-pressed", "true");
  await mode(page, "Editing").click();
  await expect(description).toHaveValue("");

  // Save keeps them and closes the tab.
  await description.fill("Units by category and year");
  await page.getByRole("button", { name: "Close Sales overview" }).click();
  await guard.getByRole("button", { name: "Save", exact: true }).click();
  await expect(docTab(page)).toHaveCount(0);
  await openFile(page, "Reports");
  await page
    .getByRole("table", { name: "Reports" })
    .getByRole("row", { name: "Sales overview" })
    .click();
  await expect(page.getByRole("complementary", { name: "Preview" })).toContainText(
    "Units by category and year",
  );
});

test("a viewer reads the report: view only, answers the prompt and drills", async ({ page }) => {
  await signIn(page, VIEWER.email, VIEWER.password);
  await openReport(page);
  await expect(page.getByText("Reading · view only")).toBeVisible();
  await expect(
    page.getByRole("group", { name: "Mode", exact: true }).filter({ visible: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("tabpanel", { name: "Home" }).getByRole("button", { name: "Edit", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText("Answer “Year” to see this block.")).toHaveCount(2);

  await page.getByLabel("Year values").fill("2024");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(/p\./);
  await expect(page.getByRole("columnheader", { name: "Total" })).toBeVisible();
  // The table keeps the header text set in Editing.
  await expect(page.getByRole("columnheader", { name: "Units", exact: true })).toBeVisible();
  const readingRefresh = page.waitForResponse((response) =>
    response.url().endsWith("/query/batch"),
  );
  await command(page, "Home", "Refresh Data");
  const readingBatch = await readingRefresh;
  expect(readingBatch.ok()).toBeTruthy();
  expect((await readingBatch.json()).outcomes).toHaveLength(5);
  await expect(statusBar(page).getByText(/^Last refresh /)).toHaveCount(1);
  await expect(page.getByRole("columnheader", { name: "Total" })).toBeVisible();
  await expect(page.getByText(/^Computed /)).toHaveCount(0);
  await expect(page.getByText("Never run.", { exact: false })).toBeVisible();
  await shot(page, "09-report-reading");

  // Drill down the product categories from the table.
  await page.getByRole("button", { name: "Apparel", exact: true }).first().click();
  const path = page.getByRole("navigation", { name: "Drill path" }).first();
  await expect(path).toContainText("Apparel");
  await path.getByRole("button", { name: "All" }).click();
  await expect(page.getByRole("navigation", { name: "Drill path" })).toHaveCount(0);

  // Viewers can't reach Editing by address either.
  await page.goto(`${new URL(page.url()).pathname}/edit`);
  await expect(page.getByText("You're not authorised to view this page")).toBeVisible();
});

test("under 768px one document shows at a time and panes are drawers", async ({ page }) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  await openReport(page);
  await page.setViewportSize({ width: 390, height: 800 });
  await mode(page, "Editing").click();
  const fields = page.getByRole("list", { name: "Fields" });
  await expect(fields).toBeHidden();

  // Turning the Fields pane on opens it over the page; tapping outside closes it.
  await ribbon(page).getByRole("tab", { name: "View" }).click();
  const toggle = page
    .getByRole("tabpanel", { name: "View" })
    .getByRole("button", { name: "Fields pane" });
  if ((await toggle.getAttribute("aria-pressed")) === "true") await toggle.click();
  await toggle.click();
  await expect(fields).toBeVisible();
  const close = page.getByRole("button", { name: "Close pane" });
  await expect(close).toBeVisible();
  await shot(page, "10-narrow-drawer");
  await close.click({ position: { x: 370, y: 400 } });
  await expect(fields).toBeHidden();
  await expect(close).toHaveCount(0);
  await mode(page, "Reading").click();
});

test("a model in use by a report can't be deleted", async ({ page, baseURL }) => {
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  const list = await (await page.request.get("/api/models")).json();
  const retail = (list.models ?? list).find((m: { name: string }) => m.name === "Retail");
  const r = await page.request.delete(`/api/models/${retail.id}`, {
    headers: { origin: baseURL ?? "" },
  });
  expect(r.status()).toBe(409);
  const body = await r.json();
  expect(body.error.code).toBe("model_in_use");
  expect(body.error.details.reports).toBe(1);

  // File › Models says why Delete is off.
  await openFile(page, "Models");
  await page
    .getByRole("table", { name: "Models" })
    .getByRole("row", { name: /^Retail/ })
    .click();
  await expect(page.getByRole("complementary", { name: "Preview" })).toContainText(
    "Can’t delete while 1 report uses it.",
  );
});

test("changing Email to Count distinct keeps the joined Brand groups", async ({ page }) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  await openFile(page, "New");
  await page.getByLabel("Name", { exact: true }).fill("Brand email counts");
  await page.getByRole("button", { name: "Create report" }).click();
  const canvas = page.getByTestId("report-page");
  await tree(page, "Brand").dragTo(canvas, { targetPosition: { x: 40, y: 40 } });

  const table = page.locator("[data-block-id]").last();
  const brand = table.getByRole("columnheader", { name: "Brand", exact: true });
  await expect(brand).toBeVisible();
  const box = await brand.boundingBox();
  if (!box) throw new Error("Brand column is hidden");
  await tree(page, "Email").dragTo(brand, {
    targetPosition: { x: box.width - 4, y: box.height / 2 },
  });

  const email = table.getByRole("columnheader", { name: "Email", exact: true });
  await expect(email).toBeVisible();
  await expect(table.getByRole("cell").nth(1)).toContainText("@example.com");
  await email.click();
  const properties = page.getByRole("region", { name: "Properties", exact: true });
  await properties
    .getByLabel("Aggregation of Email", { exact: true })
    .selectOption("count_distinct");
  await expect(table.getByRole("columnheader", { name: "Email (Count distinct)" })).toBeVisible();
  await expect(table.getByRole("cell").nth(1)).toHaveText(/^[\d,]+$/);
});

test("a legacy chart renders query results and supports role drops and drill", async ({ page }) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  await openFile(page, "New");
  await page.getByLabel("Name", { exact: true }).fill("Chart renderer");
  await page.getByRole("button", { name: "Create report" }).click();
  await ribbon(page).getByRole("tab", { name: "Insert", exact: true }).click();
  await page
    .getByRole("tabpanel", { name: "Insert" })
    .getByRole("button", { name: "Chart", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "Insert chart" })
    .getByRole("button", { name: "Insert chart", exact: true })
    .click();
  const block = page.locator("[data-block-id]").last();
  await tree(page, "Category").dragTo(block.getByRole("button", { name: "Category", exact: true }));
  await tree(page, "Quantity Sum").dragTo(
    block.getByRole("button", { name: "Values", exact: true }),
  );
  const properties = page.getByRole("region", { name: "Properties", exact: true });
  const selection = properties.getByRole("navigation", { name: "Selection" });
  await selection.getByRole("button", { name: "Quantity, Category" }).click();
  await properties.getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(properties.getByLabel("Preset")).toHaveValue("automatic");
  await properties.getByLabel("Preset").selectOption("legacy");
  const canvas = block.locator('[data-chart-renderer="canvas"] canvas');
  await expect(canvas).toBeVisible();
  // Find a real painted mark by the first Legacy palette colour (below the roles, which are over the
  // top of the plot), then click in viewport coordinates.
  const mark = await canvas.evaluate((node: HTMLCanvasElement) => {
    const pixels = node.getContext("2d")?.getImageData(0, 0, node.width, node.height).data;
    if (!pixels) throw new Error("Cannot read the rendered chart");
    const isMark = (x: number, y: number) => {
      const offset = (y * node.width + x) * 4;
      return (
        pixels[offset] === 230 &&
        pixels[offset + 1] === 159 &&
        pixels[offset + 2] === 0 &&
        pixels[offset + 3] === 255
      );
    };
    for (let y = Math.ceil(node.height / 4); y < node.height - 5; y++) {
      for (let x = 5; x < node.width - 5; x++) {
        if (!isMark(x, y) || !isMark(x - 4, y - 4) || !isMark(x + 4, y + 4)) continue;
        const rect = node.getBoundingClientRect();
        return {
          x: rect.left + (rect.width * x) / node.width,
          y: rect.top + (rect.height * y) / node.height,
        };
      }
    }
    throw new Error("No Legacy palette mark was rendered");
  });
  await page.mouse.click(mark.x, mark.y);
  await expect(selection.locator('[aria-current="location"]')).toHaveText("Value: Quantity");
  await qat(page).getByRole("button", { name: "Save" }).click();
  await expect(statusBar(page)).toContainText("Saved");

  await mode(page, "Reading").click();
  const chart = page.getByRole("figure", { name: "Quantity, Category" });
  await expect(chart.locator('[data-chart-renderer="canvas"] canvas')).toBeVisible();
  await chart.getByRole("button", { name: "Show chart data" }).click();
  const drill = chart.getByRole("button", { name: "Drill into Apparel" });
  await expect(drill).toBeVisible();
  await drill.focus();
  await page.keyboard.press("Enter");
  const path = page.getByRole("navigation", { name: "Drill path" });
  await expect(path).toContainText("Apparel");
  await path.getByRole("button", { name: "All" }).click();
  await expect(path).toHaveCount(0);
});

test("a top-N chart folds the rest into Other instead of cutting data", async ({ page }) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  await openFile(page, "New");
  await page.getByLabel("Name", { exact: true }).fill("Top brands");
  await page.getByRole("button", { name: "Create report" }).click();
  await ribbon(page).getByRole("tab", { name: "Insert", exact: true }).click();
  await page
    .getByRole("tabpanel", { name: "Insert" })
    .getByRole("button", { name: "Chart", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "Insert chart" })
    .getByRole("button", { name: "Insert chart", exact: true })
    .click();
  const block = page.locator("[data-block-id]").last();
  await tree(page, "Brand").dragTo(block.getByRole("button", { name: "Category", exact: true }));
  await tree(page, "Quantity Sum").dragTo(
    block.getByRole("button", { name: "Values", exact: true }),
  );
  const properties = page.getByRole("region", { name: "Properties", exact: true });
  await properties
    .getByRole("navigation", { name: "Selection" })
    .getByRole("button", { name: "Quantity, Brand" })
    .click();
  const max = properties.getByLabel("Max categories");
  await max.fill("5");
  await max.press("Enter");
  await expect(block.locator('[data-chart-renderer="canvas"] canvas')).toBeVisible();
  await expect(block).toContainText(/Other combines \d+ more categor/);
  await expect(page.getByText("Data incomplete")).toHaveCount(0);
  await qat(page).getByRole("button", { name: "Save" }).click();
  await expect(statusBar(page)).toContainText("Saved");

  await mode(page, "Reading").click();
  const chart = page.getByRole("figure", { name: "Quantity, Brand" });
  await expect(chart.locator('[data-chart-renderer="canvas"] canvas')).toBeVisible();
  await expect(page.getByText("Data incomplete")).toHaveCount(0);
  await shot(page, "charts-other-bar");
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await shot(page, "charts-other-bar-dark");
  await page.evaluate(() => document.documentElement.classList.remove("dark"));

  // The data view lists 5 brands and one Other row that names how many brands it combines.
  await chart.getByRole("button", { name: "Show chart data" }).click();
  await expect(chart.getByRole("rowheader", { name: /^Other \(\d+ categories\)$/ })).toBeVisible();
  await expect(chart.getByRole("rowheader")).toHaveCount(6);
  await expect(chart.getByRole("button", { name: /^Drill into Other/ })).toHaveCount(0);
  await shot(page, "charts-other-data-view");
});
