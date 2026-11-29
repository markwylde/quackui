import { expect, type Locator, type Page, test } from "@playwright/test";
import { EDITOR, qat, shot, signIn, statusBar } from "./helpers";

// Runs after using-reports.spec.ts: the Retail model and the editor account exist.

const D = (table: string, column: string) => `d:retail.main.${table}.${column}`;
const QTY = "m:retail.main.sales.quantity.sum";

/** A wide table and a crosstab overlapping it by one title bar, so it crosses the table's header. */
const overlapping = (tabId: string) => [
  {
    id: `${tabId}t`,
    tabId,
    type: "table",
    title: "Daily",
    columns: [{ field: D("dim_date", "full_date") }, { field: QTY }],
    layout: { x: 0, y: 40, w: 480, h: 240 },
  },
  {
    id: `${tabId}x`,
    tabId,
    type: "crosstab",
    title: "Cross",
    rows: [D("dim_date", "month")],
    columns: [D("dim_date", "year")],
    measures: [QTY],
    layout: { x: 200, y: 64, w: 480, h: 280 },
  },
];

async function createReport(page: Page, name: string): Promise<string> {
  const { models } = await (await page.request.get("/api/models")).json();
  const modelId = models.find((m: { name: string }) => m.name === "Retail").id;
  const created = await page.request.post("/api/reports", {
    headers: { Origin: new URL(page.url()).origin },
    data: {
      name: `${name} ${Date.now()}`,
      modelId,
      writeFeatures: ["reportContent"],
      definition: {
        tabs: [
          { id: "p", name: "Page 1" },
          { id: "s", name: "Sections", section: { field: D("dim_product", "category") } },
        ],
        blocks: [
          ...overlapping("p"),
          {
            id: "note",
            tabId: "p",
            type: "text",
            markdown: "A note",
            layout: { x: 0, y: 360, w: 240, h: 160 },
          },
          {
            id: "over",
            tabId: "p",
            type: "table",
            title: "Over",
            columns: [{ field: D("dim_product", "category") }, { field: QTY }],
            layout: { x: 104, y: 376, w: 480, h: 200 },
          },
          ...overlapping("s"),
        ],
      },
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  return (await created.json()).report.id;
}

/** What is drawn at the middle of an element: its block, and whether that is the element itself. */
const drawnAt = (el: Locator) =>
  el.evaluate((node) => {
    const b = node.getBoundingClientRect();
    const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
    return {
      block: hit?.closest<HTMLElement>("[data-block-id]")?.dataset.blockId,
      own: !!hit && (node === hit || node.contains(hit)),
    };
  });

const block = (scope: Page | Locator, id: string) => scope.locator(`[data-block-id="${id}"]`);

/** The middle of a header, checked to lie inside the other block, so a hit test there means something. */
async function contested(header: Locator, other: Locator) {
  await expect(header).toBeVisible();
  const h = await header.boundingBox();
  const o = await other.boundingBox();
  if (!h || !o) throw new Error("not drawn");
  const [x, y] = [h.x + h.width / 2, h.y + h.height / 2];
  expect(x > o.x && x < o.x + o.width && y > o.y && y < o.y + o.height).toBe(true);
}

async function expectInFront(scope: Page | Locator, front: string, back: string) {
  // The back block's header nearest the front block: a table's last, a crosstab's first.
  const headers = block(scope, back).getByRole("columnheader");
  const header = back.endsWith("t") ? headers.last() : headers.first();
  await header.scrollIntoViewIfNeeded();
  await contested(header, block(scope, front));
  await expect.poll(async () => (await drawnAt(header)).block).toBe(front);
}

/** Puts the theme on and waits for colour transitions to finish. */
const dark = (page: Page, on: boolean) =>
  page.evaluate(async (d) => {
    document.documentElement.classList.toggle("dark", d);
    await new Promise(requestAnimationFrame);
    await Promise.allSettled(document.getAnimations().map((a) => a.finished));
  }, on);

/** Uses a block's menu, from a part of its title bar that the other block never covers. */
const order = async (page: Page, id: string, item: string) => {
  const box = await block(page, id).boundingBox();
  if (!box) throw new Error("not drawn");
  // Fractions, as the page is scaled to fit.
  const x = box.width * (id.endsWith("t") ? 0.1 : 0.85);
  await block(page, id).click({ button: "right", position: { x, y: 8 } });
  await page.getByRole("menuitem", { name: item }).click();
  await page.keyboard.press("Escape");
};

test("overlapping blocks stack as whole objects", async ({ page }) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  const id = await createReport(page, "Layers");

  // Editing: the crosstab is in front of the whole table, header included.
  await page.goto(`/reports/${id}/edit`);
  await expectInFront(page, "px", "pt");
  await shot(page, "87-layers-editing-light");
  await dark(page, true);
  await shot(page, "87-layers-editing-dark");
  await dark(page, false);

  // A scrolled fixed header stays above its own rows, and still behind the crosstab.
  const viewport = block(page, "pt").locator("[data-report-table-viewport]");
  await viewport.evaluate((v) => {
    v.scrollTop = 150;
  });
  expect(await viewport.evaluate((v) => v.scrollTop)).toBeGreaterThan(0);
  const first = block(page, "pt").getByRole("columnheader").first();
  expect(await drawnAt(first)).toEqual({ block: "pt", own: true });
  await expectInFront(page, "px", "pt");

  // The whole object moves when the order changes.
  await order(page, "px", "Send to back");
  await expectInFront(page, "pt", "px");
  await shot(page, "87-layers-sent-to-back");
  await order(page, "px", "Bring to front");
  await expectInFront(page, "px", "pt");
  await order(page, "pt", "Bring to front");
  await expectInFront(page, "pt", "px");
  await qat(page).getByRole("button", { name: "Save" }).click();
  await expect(statusBar(page)).toContainText("Saved");

  // The editor's sections: the canvas, then read-only ones.
  await page.getByRole("tab", { name: "Sections", exact: true }).click();
  const sections = page.getByRole("region", { name: /^Category: / });
  for (const n of [0, 1]) await expectInFront(sections.nth(n), "sx", "st");

  // Reading, in the saved order, and its sections.
  await page.goto(`/reports/${id}`);
  await expectInFront(page, "pt", "px");
  await shot(page, "87-layers-reading-light");
  await dark(page, true);
  await shot(page, "87-layers-reading-dark");
  await dark(page, false);
  await page.getByRole("tab", { name: "Sections", exact: true }).click();
  for (const n of [0, 1]) await expectInFront(sections.nth(n), "sx", "st");
});

test("a drag message floats over the block in front", async ({ page }) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  const id = await createReport(page, "Layers drag");
  await page.goto(`/reports/${id}/edit`);
  await expect(block(page, "over").getByRole("columnheader").first()).toBeVisible();
  const note = block(page, "note");
  await note.scrollIntoViewIfNeeded();

  await page
    .getByRole("list", { name: "Fields" })
    .getByRole("button", { name: "Category", exact: true })
    .first()
    .hover();
  await page.mouse.down();
  const box = await note.boundingBox();
  if (!box) throw new Error("no note");
  // The strip of the note that the table in front leaves uncovered.
  await page.mouse.move(box.x + 60, box.y + 80, { steps: 5 });
  await page.mouse.move(box.x + 64, box.y + 100, { steps: 5 });
  const message = page.getByText("Text and image blocks don’t take fields");
  await expect(message).toBeVisible();
  await shot(page, "87-layers-drag-message");
  // Hit testing ignores it, so let it be hit for the check.
  const top = await message.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const [x, y] = [r.right - 6, r.y + r.height / 2];
    const over = document.querySelector("[data-block-id=over]")?.getBoundingClientRect();
    el.style.pointerEvents = "auto";
    const hit = document.elementFromPoint(x, y);
    el.style.pointerEvents = "";
    return {
      crosses: !!over && x > over.x && x < over.right && y > over.y && y < over.bottom,
      above: hit === el,
    };
  });
  expect(top).toEqual({ crosses: true, above: true });
  await page.mouse.up();
  await expect(message).toBeHidden();
});
