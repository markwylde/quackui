import { expect, type Page, test } from "@playwright/test";
import { docTab, EDITOR, signIn } from "./helpers";

// Runs after using-reports.spec.ts: the Retail model, the Team folder and the editor exist. The
// stack's AI provider is the stand-in in e2e/ai/provider.ts.
test.describe.configure({ mode: "serial" });

/** A screenshot in each theme, of what is open now. */
async function shots(page: Page, name: string) {
  for (const theme of ["light", "dark"]) {
    await page.evaluate(async (t) => {
      document.documentElement.classList.toggle("dark", t === "dark");
      await new Promise(requestAnimationFrame);
    }, theme);
    await page.screenshot({ path: `screenshots/${name}-${theme}.png` });
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}

const answer = (page: Page) => page.getByRole("region", { name: "Answer" });

async function ask(page: Page, question: string) {
  await page.getByLabel("Ask about").selectOption({ label: "Retail" });
  await page.getByLabel("Question").fill(question);
  await page.getByRole("button", { name: "Ask", exact: true }).click();
}

test("an editor asks a question, checks what was chosen and creates the report", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signIn(page, EDITOR.email, EDITOR.password);
  // From Home, the start card opens File › New with the question focused.
  await page.getByRole("link", { name: /Ask your data/ }).click();
  await expect(page.getByLabel("Question")).toBeFocused();

  // Not every question can be answered from a model.
  await ask(page, "Will it rain tomorrow? weather");
  await expect(page.getByRole("alert")).toContainText("nothing about the weather");
  await expect(page.getByLabel("Question")).toHaveValue("Will it rain tomorrow? weather");

  // The stand-in's first plan names a field Retail doesn't have; QuackUI sends it back and the
  // repaired plan is the answer.
  await ask(page, "Net amount by category");
  const found = answer(page);
  await expect(found.getByRole("heading", { name: "Net amount by category" })).toBeVisible();
  await expect(found.getByRole("list", { name: "Fields" })).toContainText("Category");
  await expect(found.getByRole("list", { name: "Filters" })).toContainText(/Net amount.*0/);
  const calcs = found.getByRole("list", { name: "Calculations" });
  await expect(calcs).toContainText("Net per unit");
  await expect(calcs).toContainText(/\[Net amount.*\] \/ \[Quantity.*\]/);
  // The preview runs as the editor.
  const preview = found.getByLabel("Preview");
  await expect(preview.getByRole("row").nth(1)).toBeVisible();
  await expect(preview).toContainText(/\d/);
  await page.mouse.click(5, 5);
  await shots(page, "105-ask-your-data");

  await found.getByLabel("Report name").fill("Category sales");
  await found.getByLabel("Folder").selectOption({ label: "Team" });
  await found.getByRole("button", { name: "Create report" }).click();

  // It opens in Editing as an ordinary report whose calculation can be changed.
  await expect(docTab(page, "Category sales")).toBeVisible();
  const block = page.locator("[data-block-id]").first();
  await expect(block).toContainText("Net per unit");
  await expect(
    page
      .getByRole("list", { name: "Fields" })
      .getByRole("button", { name: "Net per unit" })
      .first(),
  ).toBeVisible();
});
