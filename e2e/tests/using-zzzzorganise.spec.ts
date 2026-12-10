import { expect, type Page, test } from "@playwright/test";
import { ADMIN, ADMIN_NEW_PASSWORD, fileList, fileMenu, openFile, shot, signIn } from "./helpers";

// Runs after using-reports.spec.ts: the Retail model exists.

async function shots(page: Page, name: string) {
  for (const theme of ["light", "dark"]) {
    await page.evaluate(
      (t) => document.documentElement.classList.toggle("dark", t === "dark"),
      theme,
    );
    // Colours fade between themes.
    await page.waitForTimeout(400);
    await shot(page, `${name}-${theme}`);
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}

test("star, tag and search reports, and see favourites on Home", async ({ page }) => {
  await signIn(page, ADMIN.email, ADMIN_NEW_PASSWORD);
  const headers = { Origin: new URL(page.url()).origin };
  const { models } = await (await page.request.get("/api/models")).json();
  const modelId = models.find((m: { name: string }) => m.name === "Retail").id;
  for (const [name, text] of [
    ["Margin review", "Quarterly **gross margin** by region, for the finance pack."],
    ["Stock levels", "Units on hand per warehouse."],
  ]) {
    const created = await page.request.post("/api/reports", {
      headers,
      data: {
        name,
        modelId,
        writeFeatures: ["reportContent"],
        definition: {
          tabs: [{ id: "p", name: "Page 1" }],
          blocks: [
            {
              id: "x",
              tabId: "p",
              type: "text",
              markdown: text,
              layout: { x: 0, y: 0, w: 480, h: 120 },
            },
          ],
        },
      },
    });
    expect(created.status(), await created.text()).toBe(201);
  }

  await openFile(page, "Reports");
  const list = fileList(page, "Reports");
  const row = list.getByRole("row", { name: /Margin review/ });

  // Star from the row: it stays on this page.
  await row.getByRole("button", { name: "Favourite Margin review" }).click();
  await expect(row.getByRole("button", { name: "Favourite Margin review" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByRole("heading", { level: 1, name: "Reports" })).toBeVisible();

  // Tag it from the preview.
  await row.click();
  const preview = page.getByRole("complementary", { name: "Preview" });
  await expect(preview.getByRole("heading", { name: "Margin review" })).toBeVisible();
  for (const tag of ["Finance", "Monthly"]) {
    await preview.getByRole("combobox", { name: "New tag" }).fill(tag);
    await preview.getByRole("button", { name: "Add", exact: true }).click();
    await expect(preview.getByText(tag, { exact: true })).toBeVisible();
  }
  await expect(row).toContainText("Finance");
  await shots(page, "102-reports-favourite-tags");

  // Filter by tag, then by favourites.
  await page.getByRole("combobox", { name: "Tag", exact: true }).selectOption("Finance");
  await expect(list.getByRole("row", { name: /Stock levels/ })).toHaveCount(0);
  await expect(row).toBeVisible();
  await page.getByRole("combobox", { name: "Tag", exact: true }).selectOption("");
  await page.getByRole("checkbox", { name: "Favourites" }).check();
  await expect(list.getByRole("row", { name: /Stock levels/ })).toHaveCount(0);
  await page.getByRole("checkbox", { name: "Favourites" }).uncheck();

  // Content search finds the words in the text block, as displayed.
  await page.getByRole("searchbox", { name: "Search reports" }).fill("gross margin");
  await expect(row).toContainText("Text:");
  await expect(row).toContainText("gross margin");
  await expect(list.getByRole("row", { name: /Stock levels/ })).toHaveCount(0);
  await shots(page, "103-reports-content-search");

  // Home lists the favourite and opens it.
  // Home's heading is a greeting, so wait for its Favourites panel instead.
  await fileMenu(page).getByRole("link", { name: "Home", exact: true }).click();
  const favourites = page.getByRole("region", { name: "Favourites" });
  await expect(favourites.getByRole("button", { name: /Margin review/ })).toBeVisible();
  await shots(page, "104-home-favourites");
});
