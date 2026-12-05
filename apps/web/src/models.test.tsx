import { afterEach, describe, expect, test } from "bun:test";
import type { Catalog, ModelDefinition, ModelDetailResponse } from "@quackui/shared";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { browserCommands } from "./browser/commands";
import { createWorkspace } from "./shell/workspace";
import { admin, clearWorkspaces, healthReady, mockApi, renderApp, viewer } from "./test/utils";

afterEach(() => cleanup());

const SRC = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const MODEL = "44444444-4444-4444-8444-444444444444";
const ref = (table: string) => ({ alias: "retail", schema: "main", table });
const col = (name: string, type = "INTEGER") => ({
  name,
  type,
  nullable: true,
  comment: null,
  supported: true,
});

const catalog: Catalog = {
  tables: [
    {
      schema: "main",
      name: "sales",
      comment: null,
      rowCount: 10,
      columns: [
        col("sales_line_id"),
        col("product_id"),
        col("quantity"),
        col("unit_price", "DECIMAL(12,2)"),
      ],
      primaryKey: ["sales_line_id"],
      uniqueKeys: [],
      foreignKeys: [
        {
          columns: ["product_id"],
          refSchema: "main",
          refTable: "dim_product",
          refColumns: ["product_id"],
        },
      ],
    },
    {
      schema: "main",
      name: "dim_product",
      comment: null,
      rowCount: 3,
      columns: [col("product_id"), col("category", "VARCHAR"), col("product_name", "VARCHAR")],
      primaryKey: ["product_id"],
      uniqueKeys: [],
      foreignKeys: [],
    },
  ],
};

const sure = { confidence: "sure" as const, reason: "declared", reviewed: false };
const definition: ModelDefinition = {
  tables: [
    { id: "t:sales", ref: ref("sales"), role: "fact", label: "Sales", inference: sure },
    {
      id: "t:product",
      ref: ref("dim_product"),
      role: "dimension",
      label: "Product",
      inference: sure,
    },
  ],
  dimensions: [
    {
      id: "d:cat",
      label: "Category",
      table: ref("dim_product"),
      column: "category",
      kind: "text",
      folder: "Product",
    },
    {
      id: "d:name",
      label: "Product name",
      table: ref("dim_product"),
      column: "product_name",
      kind: "text",
      folder: "Product",
    },
  ],
  measures: [
    {
      id: "m:qty",
      label: "Quantity",
      table: ref("sales"),
      column: "quantity",
      aggregation: "sum",
      additivity: { kind: "additive" },
      folder: "Sales",
    },
    {
      id: "m:price",
      label: "Average unit price",
      table: ref("sales"),
      column: "unit_price",
      aggregation: "avg",
      additivity: { kind: "non_additive" },
      folder: "Sales",
      inference: {
        confidence: "unsure",
        reason: "looks non-additive (a price or rate): averaged",
        reviewed: false,
      },
    },
  ],
  joins: [
    {
      id: "j:sp",
      from: { table: ref("sales"), columns: ["product_id"] },
      to: { table: ref("dim_product"), columns: ["product_id"] },
      inference: sure,
    },
  ],
  hierarchies: [{ id: "h:product", label: "Product", levels: ["d:cat", "d:name"] }],
};

const source = {
  id: SRC,
  name: "retail.duckdb",
  location: "data",
  format: "duckdb",
  relativePath: "samples/retail.duckdb",
  sizeBytes: 1,
  status: "ready",
  error: null,
  fingerprint: "fp",
  tableCount: 2,
  lastScannedAt: null,
  introspectedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
};
const binding = { alias: "retail", sourceId: SRC };
const stamps = [{ ...binding, fingerprint: source.fingerprint }];
const stats = { columns: {}, dependencies: [], sampled: false };
const emptyReview = { offered: [], dismissed: [], inventories: [] };
const otherSource = { ...source, id: OTHER, name: "Other.duckdb", fingerprint: "other" };
const accepted: ModelDefinition = {
  ...definition,
  measures: definition.measures.map((m) =>
    m.inference ? { ...m, inference: { ...m.inference, reviewed: true } } : m,
  ),
};

const detail = (
  status: "ok" | "needs_review",
  extra: Partial<ModelDetailResponse> = {},
): ModelDetailResponse => ({
  model: {
    id: MODEL,
    name: "Retail",
    description: null,
    currentVersion: 1,
    status,
    sources: [{ alias: "retail", sourceId: SRC, sourceName: "retail.duckdb", fingerprint: "fp" }],
    updatedAt: "2026-01-01T00:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z",
  },
  version: {
    version: 1,
    definition,
    sources: [{ alias: "retail", sourceId: SRC, sourceName: "retail.duckdb", fingerprint: "fp" }],
    createdBy: "Administrator",
    createdAt: "2026-01-01T00:00:00.000Z",
  },
  changes: [],
  problems: [],
  ...extra,
});

describe("Models", () => {
  test("the field tree groups measures and nests hierarchies", async () => {
    mockApi({
      "GET /api/auth/me": { body: { user: viewer } },
      "GET /api/health": healthReady,
      [`GET /api/models/${MODEL}`]: { body: detail("ok") },
      [`GET /api/models/${MODEL}/versions`]: { body: { versions: [] } },
    });
    renderApp(`/models/${MODEL}`);
    const tree = await screen.findByRole("list", { name: "Fields" });
    expect(within(tree).getByText("Quantity")).toBeTruthy();
    expect(within(tree).getByText("Average unit price")).toBeTruthy();
    expect(within(tree).getByText("Category")).toBeTruthy();
    expect(within(tree).getAllByText("Product").length).toBe(2); // folder + hierarchy
    // Viewers read models; the ribbon says so instead of offering Editing.
    expect(screen.getByText(/Reading · view only/)).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Mode" })).toBeNull();
  });

  test("a needs-review model explains what changed and what broke", async () => {
    mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      [`GET /api/models/${MODEL}`]: {
        body: detail("needs_review", {
          changes: [{ alias: "retail", sourceId: SRC, reason: "schema_changed" }],
          problems: [
            {
              code: "missing_column",
              message: "Column sales.quantity no longer exists",
              itemId: "m:qty",
            },
          ],
        }),
      },
      [`GET /api/models/${MODEL}/versions`]: { body: { versions: [] } },
    });
    renderApp(`/models/${MODEL}`);
    const alert = (await screen.findByText("This model needs review")).closest(
      "[role=status]",
    ) as HTMLElement;
    expect(alert.textContent).toContain("its tables changed");
    expect(alert.textContent).toContain("Column sales.quantity no longer exists");
    expect(screen.getByRole("button", { name: "Review changes" })).toBeTruthy();
  });

  const wizardApi = (
    draft: ModelDefinition = definition,
    handlers: Parameters<typeof mockApi>[0] = {},
  ) =>
    mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      "GET /api/sources": { body: { sources: [source], scanning: false } },
      [`GET /api/sources/${SRC}`]: {
        body: { source, catalog, stats: { columns: {}, dependencies: [], sampled: false } },
      },
      "POST /api/models/draft": {
        body: { sources: [binding], definition: draft, stamps, review: emptyReview },
      },
      "POST /api/models": { status: 201, body: detail("ok") },
      [`GET /api/models/${MODEL}`]: { body: detail("ok") },
      [`GET /api/models/${MODEL}/versions`]: { body: { versions: [] } },
      ...handlers,
    });

  const ribbon = (group: string) => within(screen.getByRole("group", { name: group }));
  const saveButton = () => ribbon("Model").getByRole("button", { name: "Save model" });
  const posted = (calls: ReturnType<typeof mockApi>) =>
    calls.find((c) => c.method === "POST" && c.path === "/api/models") as
      | { body: { name: string; definition: ModelDefinition } }
      | undefined;

  async function draftRetail() {
    const user = userEvent.setup();
    const out = renderApp("/models/new");
    const retail = await screen.findByRole("checkbox", { name: "retail.duckdb" });
    const form = retail.closest("form") as HTMLElement;
    await user.type(within(form).getByLabelText("Name"), "Retail");
    await user.click(retail);
    expect((screen.getByLabelText("Alias for retail.duckdb") as HTMLInputElement).value).toBe(
      "retail",
    );
    await user.click(screen.getByRole("button", { name: "Draft model" }));
    await screen.findByRole("table", { name: "Items to check" });
    return { ...out, user };
  }

  test("F8 moves to the next item to check, wrapping round", async () => {
    // Two unsure items: Quantity as well as Average unit price.
    const twoToCheck: ModelDefinition = {
      ...definition,
      measures: definition.measures.map((m) =>
        m.id === "m:qty"
          ? { ...m, inference: { confidence: "unsure", reason: "a guess", reviewed: false } }
          : m,
      ),
    };
    wizardApi(twoToCheck);
    const { user } = await draftRetail();
    const selected = () =>
      screen
        .getAllByRole("row")
        .filter((r) => r.getAttribute("aria-selected") === "true")
        .map((r) => r.getAttribute("aria-label"));
    await waitFor(() => expect(selected()).toHaveLength(1));
    // F8 listens once the draft is the active document (its Properties pane is showing).
    await screen.findByLabelText("Label");
    const first = selected()[0];
    await user.keyboard("{F8}");
    const second = selected()[0];
    expect(second).not.toBe(first);
    expect([first, second].sort()).toEqual(["Average unit price, measure", "Quantity, measure"]);
    // The properties follow the selection.
    expect((screen.getByLabelText("Label") as HTMLInputElement).value).toBe(
      String(second).replace(", measure", ""),
    );
    await user.keyboard("{F8}");
    expect(selected()[0]).toBe(first);
  });

  const unused = { ...detail("ok").model };
  const reportUsing = {
    id: "55555555-5555-4555-8555-555555555555",
    name: "Sales overview",
    description: null,
    model: { id: MODEL, name: "Retail" },
    folder: { id: "77777777-7777-4777-8777-777777777777", name: "Shared" },
    permission: "edit" as const,
    blockCount: 1,
    revision: 1,
    createdBy: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedBy: null,
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const listApi = (reports: unknown[]) =>
    mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      "GET /api/models": { body: { models: [unused] } },
      "GET /api/reports": { body: { reports } },
      [`GET /api/models/${MODEL}`]: { body: detail("ok") },
      [`GET /api/models/${MODEL}/versions`]: { body: { versions: [] } },
      [`DELETE /api/models/${MODEL}`]: { status: 204 },
    });
  const previewDelete = () =>
    within(screen.getByRole("complementary", { name: "Preview" })).getByRole("button", {
      name: "Delete model",
    });

  test("a model in use can't be deleted, and says why", async () => {
    const calls = listApi([reportUsing]);
    const user = userEvent.setup();
    renderApp(`/models?selected=${MODEL}`);
    await screen.findByText("Can’t delete while 1 report uses it.");
    expect(previewDelete().getAttribute("aria-disabled")).toBe("true");
    expect(previewDelete().getAttribute("title")).toContain("Used by 1 report");
    await user.click(previewDelete());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  test("deleting an unused model confirms, deletes it and closes its open tab", async () => {
    const calls = listApi([]);
    const user = userEvent.setup();
    const app = renderApp(`/models/${MODEL}`);
    await screen.findByRole("heading", { name: "Retail", level: 1 });
    const docTabs = () =>
      within(screen.getByRole("tablist", { name: "Documents" })).queryAllByRole("tab");
    expect(docTabs()).toHaveLength(1);
    await act(() => app.router.navigate(`/models?selected=${MODEL}`));
    await waitFor(() => expect(previewDelete().getAttribute("aria-disabled")).toBeNull());
    await user.click(previewDelete());
    const dialog = await screen.findByRole("dialog", { name: "Delete Retail?" });
    await user.click(within(dialog).getByRole("button", { name: "Delete model" }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "DELETE" && c.path === `/api/models/${MODEL}`)).toBe(
        true,
      ),
    );
    await waitFor(() => expect(docTabs()).toHaveLength(0));
  });

  test("saving is blocked until every unsure item is reviewed", async () => {
    const calls = wizardApi();
    const { user, router } = await draftRetail();
    // The draft opens as a document in Editing, on the first item to check.
    expect(router.state.location.pathname).toMatch(/^\/models\/new\/.+/);
    expect(screen.getByRole("row", { name: /^Average unit price/ })).toBeTruthy();
    await waitFor(() => expect(saveButton().getAttribute("title")).toContain("still to check"));
    expect(saveButton().getAttribute("aria-disabled")).toBe("true");
    await user.click(saveButton());
    expect(posted(calls)).toBeUndefined();

    await user.click(screen.getByRole("button", { name: "Looks right: Average unit price" }));
    expect(screen.getByText("Nothing left to check. Save when you’re ready.")).toBeTruthy();
    expect(saveButton().getAttribute("aria-disabled")).toBeNull();
    await user.click(saveButton());
    await waitFor(() => expect(posted(calls)).toBeTruthy());
    expect(posted(calls)?.body).toMatchObject({
      name: "Retail",
      sources: [{ alias: "retail", sourceId: SRC }],
    });
    expect(posted(calls)?.body.definition.measures[1]?.inference?.reviewed).toBe(true);
    // Saved: the draft tab becomes the model, in Reading.
    await waitFor(() => expect(router.state.location.pathname).toBe(`/models/${MODEL}`));
    const tabs = screen.getByRole("tablist", { name: "Documents" });
    expect(within(tabs).getAllByRole("tab")).toHaveLength(1);
  });

  test("unit price can be turned into a dimension", async () => {
    const calls = wizardApi();
    const { user } = await draftRetail();
    // The draft opens on its first item to check; its properties arrive once the tab is active.
    await user.click(await screen.findByRole("button", { name: "Make it a dimension" }));
    expect(screen.getByText("Everything checked")).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: /^Dimensions/ }));
    await user.click(screen.getByRole("row", { name: /^Unit price, dimension/ }));
    expect((screen.getByLabelText("Label") as HTMLInputElement).value).toBe("Unit price");
    await user.click(saveButton());
    await waitFor(() => expect(posted(calls)).toBeTruthy());
    const def = posted(calls)?.body.definition as ModelDefinition;
    expect(def.measures.map((m) => m.id)).toEqual(["m:qty"]);
    expect(def.dimensions.find((d) => d.column === "unit_price")?.kind).toBe("number");
  });

  test("default formats are set on measures and dimensions; a kind change clears a misfit", async () => {
    const calls = wizardApi();
    const { user } = await draftRetail();
    await user.click(await screen.findByRole("button", { name: "Make it a dimension" }));
    await user.click(screen.getByRole("tab", { name: /^Measures/ }));
    await user.click(screen.getByRole("row", { name: /^Quantity, measure/ }));
    await user.selectOptions(screen.getByLabelText("Default format"), "currency");
    await user.selectOptions(screen.getByLabelText("Currency"), "USD");
    await user.click(screen.getByRole("tab", { name: /^Dimensions/ }));
    await user.click(screen.getByRole("row", { name: /^Unit price, dimension/ }));
    const formats = within(screen.getByLabelText("Default format")).getAllByRole("option");
    expect(formats.map((o) => o.textContent)).toEqual([
      "Automatic",
      "Number",
      "Percent",
      "Currency",
      "Compact",
      "Custom",
    ]);
    // A kind change clears a default that no longer fits.
    await user.selectOptions(screen.getByLabelText("Default format"), "compact");
    await user.selectOptions(screen.getByLabelText("Kind"), "text");
    expect(screen.queryByLabelText("Default format")).toBeNull();
    await user.selectOptions(screen.getByLabelText("Kind"), "number");
    expect((screen.getByLabelText("Default format") as HTMLSelectElement).value).toBe("auto");
    await user.selectOptions(screen.getByLabelText("Default format"), "custom");
    const pattern = screen.getByLabelText("Pattern");
    await user.clear(pattern);
    await user.type(pattern, "0 x");
    expect(screen.getByRole("alert").textContent).toBe('Put text such as "x" in double quotes');
    await user.clear(pattern);
    await user.type(pattern, '0.0,"K"{Enter}');
    expect(screen.getByText(/^Preview:/).textContent).toBe("Preview: 1.2K · -1.2K");
    await user.click(saveButton());
    await waitFor(() => expect(posted(calls)).toBeTruthy());
    const def = posted(calls)?.body.definition as ModelDefinition;
    expect(def.measures.find((m) => m.id === "m:qty")?.format).toEqual({
      kind: "currency",
      currency: "USD",
      decimals: 2,
    });
    expect(def.dimensions.find((d) => d.column === "unit_price")?.format).toEqual({
      kind: "custom",
      pattern: '0.0,"K"',
    });
  });

  test("tables, measures and hierarchies can be removed and added by hand", async () => {
    const calls = wizardApi();
    const { user } = await draftRetail();
    // Removing the product table takes its dimensions, join and hierarchy with it.
    await user.click(screen.getByRole("tab", { name: /^Tables/ }));
    await user.click(screen.getByRole("row", { name: /^Product, table/ }));
    await user.click(ribbon("Review").getByRole("button", { name: "Remove item" }));
    await user.click(screen.getByRole("tab", { name: /^Joins/ }));
    expect(screen.getByText("Nothing here yet.")).toBeTruthy();
    // Add it back, as a dimension, with all its columns.
    await user.click(screen.getByRole("tab", { name: /^Tables/ }));
    await user.selectOptions(screen.getByLabelText("Table to add"), "retail.main.dim_product");
    await user.click(screen.getByRole("button", { name: "Add table" }));
    // Join it again.
    await user.click(screen.getByRole("tab", { name: /^Joins/ }));
    await user.selectOptions(screen.getByLabelText("Join from table"), "t:sales");
    await user.selectOptions(screen.getByLabelText("Join from column"), "product_id");
    await user.selectOptions(screen.getByLabelText("Join to table"), "t:retail.main.dim_product");
    await user.selectOptions(screen.getByLabelText("Join to column"), "product_id");
    await user.click(screen.getByRole("button", { name: "Add join" }));
    // A count measure and a hierarchy.
    await user.click(screen.getByRole("tab", { name: /^Measures/ }));
    await user.selectOptions(screen.getByLabelText("Measure table"), "t:sales");
    await user.selectOptions(screen.getByLabelText("Measure column"), "*");
    await user.click(screen.getByRole("button", { name: "Add measure" }));
    await user.click(screen.getByRole("tab", { name: /^Hierarchies/ }));
    await user.type(screen.getByLabelText("Hierarchy name"), "Products");
    await user.selectOptions(
      screen.getByLabelText("Next level"),
      "d:retail.main.dim_product.category",
    );
    await user.selectOptions(
      screen.getByLabelText("Next level"),
      "d:retail.main.dim_product.product_name",
    );
    await user.click(screen.getByRole("button", { name: "Add hierarchy" }));
    await user.click(screen.getByRole("tab", { name: /^To check/ }));
    await user.click(screen.getByRole("row", { name: /^Average unit price/ }));
    await user.click(screen.getByRole("button", { name: "Looks right: Average unit price" }));
    await user.click(saveButton());
    await waitFor(() => expect(posted(calls)).toBeTruthy());
    const def = posted(calls)?.body.definition as ModelDefinition;
    expect(def.tables.map((t) => t.ref.table)).toEqual(["sales", "dim_product"]);
    expect(def.dimensions.map((d) => d.column)).toEqual(["product_id", "category", "product_name"]);
    expect(def.joins).toHaveLength(1);
    expect(def.measures.map((m) => m.aggregation)).toEqual(["sum", "avg", "count"]);
    expect(def.hierarchies.map((h) => h.label)).toEqual(["Products"]);
  });

  test("server problems are shown against their items", async () => {
    mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      "GET /api/sources": { body: { sources: [source], scanning: false } },
      [`GET /api/sources/${SRC}`]: {
        body: { source, catalog, stats: { columns: {}, dependencies: [], sampled: false } },
      },
      "POST /api/models/draft": {
        body: {
          sources: [binding],
          definition: { ...definition, measures: [definition.measures[0]] },
          stamps,
          review: emptyReview,
        },
      },
      "POST /api/models": {
        status: 400,
        body: {
          error: {
            code: "invalid_model",
            message: "Some sources are not ready",
            details: {
              problems: [{ code: "x", message: "Quantity is broken server-side", itemId: "m:qty" }],
            },
          },
        },
      },
    });
    const user = userEvent.setup();
    renderApp("/models/new");
    const form = (await screen.findByRole("checkbox")).closest("form") as HTMLElement;
    await user.type(within(form).getByLabelText("Name"), "Retail");
    await user.click(within(form).getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Draft model" }));
    await screen.findByRole("table", { name: "All items" });
    await waitFor(() => expect(saveButton().getAttribute("aria-disabled")).toBeNull());
    await user.click(saveButton());
    // The server's problem is listed against its item, which now needs attention.
    await user.click(await screen.findByRole("tab", { name: /^To check/ }));
    const row = await screen.findByRole("row", { name: /^Quantity, measure/ });
    expect(within(row).getByText("Quantity is broken server-side")).toBeTruthy();
  });

  test.each(["manual edit", "browser edit", "binding change", "close Editing"] as const)(
    "a started re-inference cannot overwrite the draft after %s",
    async (action) => {
      const deferred = Promise.withResolvers<{ body: unknown }>();
      const calls = wizardApi(definition, {
        "GET /api/sources": { body: { sources: [source, otherSource], scanning: false } },
        [`GET /api/sources/${OTHER}`]: { body: { source: otherSource, catalog, stats } },
        "POST /api/models/refresh": () => deferred.promise,
      });
      const user = userEvent.setup();
      const app = renderApp(`/models/${MODEL}/edit`);
      await screen.findByRole("table", { name: "Items to check" });
      const button = ribbon("Model").getByRole("button", { name: "Re-infer changes" });
      await user.click(button);
      await waitFor(() =>
        expect(calls.some((call) => call.path === "/api/models/refresh")).toBe(true),
      );
      const invoke = (cmd: string, args: object = {}) =>
        browserCommands.facade.invoke(cmd, { docId: `model:${MODEL}`, ...args });
      if (action === "manual edit") {
        const label = await screen.findByLabelText("Label");
        await user.clear(label);
        await user.type(label, "My unit price");
      } else if (action === "browser edit") {
        await act(async () => {
          expect(await invoke("models.setMetadata", { name: "My browser name" })).toMatchObject({
            ok: true,
          });
        });
      } else if (action === "binding change") {
        await act(async () => {
          expect(
            await invoke("models.setSources", {
              sources: [binding, { alias: "other", sourceId: OTHER }],
            }),
          ).toMatchObject({ ok: true });
        });
      } else {
        await act(() => app.router.navigate(`/models/${MODEL}`));
        await screen.findByRole("list", { name: "Fields" });
      }
      await act(async () =>
        deferred.resolve({
          body: {
            sources: [binding],
            stamps,
            review: emptyReview,
            problems: [],
            suggestions: [],
            definition: {
              ...definition,
              measures: definition.measures.map((measure) => ({
                ...measure,
                label: "Late inference",
              })),
            },
          },
        }),
      );
      if (action === "close Editing") {
        expect(screen.queryByText("Late inference")).toBeNull();
        expect(createWorkspace(admin.id).find(`model:${MODEL}`)?.data).toBeUndefined();
      } else {
        await screen.findByText("The draft changed during review. Run the review again.");
        const expected =
          action === "manual edit"
            ? { definition: { measures: [definition.measures[0], { label: "My unit price" }] } }
            : action === "browser edit"
              ? { name: "My browser name" }
              : { sources: [binding, { alias: "other", sourceId: OTHER }] };
        expect(await invoke("models.inspectDraft")).toMatchObject({
          ok: true,
          value: { draft: expected },
        });
      }
    },
  );

  test("restoring a legacy draft requires explicit schema review before its first save", async () => {
    const calls = wizardApi(accepted);
    clearWorkspaces();
    createWorkspace(admin.id).open(
      { kind: "modelDraft", ref: "legacy" },
      {
        mode: "edit",
        data: { name: "Legacy edits", description: "", sources: [binding], definition: accepted },
      },
    );
    const user = userEvent.setup();
    renderApp("/models/new/legacy", { keepWorkspace: true });
    const review = await screen.findByRole("button", { name: "Review updated schema" });
    expect(saveButton().getAttribute("title")).toContain("Review the updated schema");
    await user.click(review);
    await screen.findByText(/Updated schema reviewed/);
    expect(saveButton().getAttribute("aria-disabled")).toBeNull();
    await user.click(saveButton());
    await waitFor(() =>
      expect(posted(calls)?.body).toMatchObject({ name: "Legacy edits", stamps }),
    );
  });

  test("restoring an edited draft and adding another binding preserves the original source stamp", async () => {
    let fingerprint = "fp";
    const calls = wizardApi(definition, {
      "GET /api/sources": { body: { sources: [source, otherSource], scanning: false } },
      [`GET /api/sources/${SRC}`]: () => ({
        body: { source: { ...source, fingerprint }, catalog, stats },
      }),
      [`GET /api/sources/${OTHER}`]: { body: { source: otherSource, catalog, stats } },
      [`PUT /api/models/${MODEL}`]: ({ body }) =>
        (body as { stamps: typeof stamps }).stamps.some(
          (s) => s.fingerprint !== "fp" && s.sourceId === SRC,
        )
          ? { body: detail("ok") }
          : {
              status: 409,
              body: {
                error: {
                  code: "source_conflict",
                  message: "Source changed",
                  details: {
                    changes: [{ ...binding, reason: "schema_changed" }],
                  },
                },
              },
            },
    });
    const user = userEvent.setup();
    const app = renderApp(`/models/${MODEL}/edit`);
    await user.click(
      await screen.findByRole("button", { name: "Looks right: Average unit price" }),
    );
    const input = await screen.findByLabelText("Label");
    await user.clear(input);
    await user.type(input, "Retained price");
    await act(() => app.qc.invalidateQueries({ queryKey: ["model", MODEL] }));
    expect((screen.getByLabelText("Label") as HTMLInputElement).value).toBe("Retained price");
    app.unmount();
    fingerprint = "fp2";
    renderApp(`/models/${MODEL}/edit`, { keepWorkspace: true });
    await screen.findByText("Review source changes");
    await act(async () => {
      expect(
        await browserCommands.facade.invoke("models.setSources", {
          docId: `model:${MODEL}`,
          sources: [binding, { alias: "other", sourceId: OTHER }],
        }),
      ).toMatchObject({ ok: true });
    });
    const saveVersion = () => ribbon("Model").getByRole("button", { name: "Save version" });
    await waitFor(() => expect(saveVersion().getAttribute("aria-disabled")).toBeNull());
    await user.click(saveVersion());
    await waitFor(() =>
      expect(saveVersion().getAttribute("title")).toContain("Review the updated schema"),
    );
    expect(calls.find((c) => c.method === "PUT")?.body).toMatchObject({
      stamps: [...stamps, { alias: "other", sourceId: OTHER, fingerprint: "other" }],
      definition: { measures: [definition.measures[0], { label: "Retained price" }] },
    });
    await user.click(screen.getByRole("button", { name: "Review updated schema" }));
    await screen.findByText(/Updated schema reviewed/);
    await user.click(saveVersion());
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "PUT").at(-1)?.body).toMatchObject({
        stamps: [
          { ...binding, fingerprint: "fp2" },
          { alias: "other", sourceId: OTHER, fingerprint: "other" },
        ],
      }),
    );
  });

  test("a first-save conflict can be resolved by re-inference and dismissal remains explicit", async () => {
    let currentFingerprint = "fp";
    const suggested = {
      kind: "dimensions",
      key: "product-id",
      item: {
        id: "d:product-id",
        label: "Product ID",
        column: "product_id",
        table: ref("sales"),
        kind: "number",
      },
    } as const;
    const calls = wizardApi(definition, {
      [`GET /api/sources/${SRC}`]: () => ({
        body: { source: { ...source, fingerprint: currentFingerprint }, catalog, stats },
      }),
      "POST /api/models/refresh": ({ body }) => {
        const draft = body as { definition: ModelDefinition; review: typeof emptyReview };
        return {
          body: {
            sources: [binding],
            stamps: [{ ...binding, fingerprint: currentFingerprint }],
            definition: draft.definition,
            problems: [],
            suggestions: [suggested],
            review: { ...draft.review, offered: [{ key: suggested.key }] },
          },
        };
      },
      "POST /api/models": ({ body }) =>
        (body as { stamps: typeof stamps }).stamps[0]?.fingerprint === currentFingerprint
          ? { status: 201, body: detail("ok") }
          : {
              status: 409,
              body: {
                error: {
                  code: "source_conflict",
                  message: "Source changed",
                  details: { changes: [{ ...binding, reason: "schema_changed" }] },
                },
              },
            },
    });
    const { user, router } = await draftRetail();
    await user.click(
      await screen.findByRole("button", { name: "Looks right: Average unit price" }),
    );
    await user.clear(screen.getByLabelText("Label"));
    await user.type(screen.getByLabelText("Label"), "Edited price");
    currentFingerprint = "fp2";
    await user.click(saveButton());
    await screen.findByText("Review source changes");
    const infer = () => ribbon("Model").getByRole("button", { name: "Re-infer changes" });
    await user.click(infer());
    const dismiss = await screen.findByRole("button", { name: "Dismiss Product ID" });
    expect(screen.queryByRole("row", { name: "Product ID, dimension" })).toBeNull();
    expect(saveButton().getAttribute("aria-disabled")).toBeNull();
    await user.click(dismiss);
    await user.click(infer());
    await waitFor(() =>
      expect(calls.filter((c) => c.path === "/api/models/refresh").at(-1)?.body).toMatchObject({
        review: { dismissed: ["product-id"] },
      }),
    );
    await waitFor(() => expect(saveButton().getAttribute("aria-disabled")).toBeNull());
    await user.click(saveButton());
    await waitFor(() => expect(router.state.location.pathname).toBe(`/models/${MODEL}`));
    expect(
      calls.filter((c) => c.method === "POST" && c.path === "/api/models").at(-1)?.body,
    ).toMatchObject({
      definition: {
        dimensions: definition.dimensions,
        measures: [definition.measures[0], { id: "m:price", label: "Edited price" }],
      },
      review: { dismissed: ["product-id"] },
      stamps: [{ ...binding, fingerprint: "fp2" }],
    });
  });

  test("compatible replacements keep field IDs, dependencies and settings and absorb inferred duplicates", async () => {
    const missingDate = {
      id: "d:date",
      label: "Sale date",
      table: ref("sales"),
      column: "old_day",
      kind: "date",
      folder: "Calendar",
    } as const;
    const duplicateDate = { ...missingDate, id: "d:sold_on", label: "Sold on", column: "sold_on" };
    const broken: ModelDefinition = {
      ...accepted,
      dimensions: [...accepted.dimensions, missingDate],
      measures: accepted.measures.map((measure) =>
        measure.id === "m:qty"
          ? {
              ...measure,
              additivity: { kind: "semi_additive", over: missingDate.id },
            }
          : measure,
      ),
    };
    const dateKey = "date-candidate";
    const quantityKey = "quantity-candidate";
    const repairedCatalog = {
      ...catalog,
      tables: catalog.tables.map((t) =>
        t.name === "sales"
          ? {
              ...t,
              columns: [
                ...t.columns.filter((c) => c.name !== "quantity"),
                col("units"),
                col("sold_on", "DATE"),
                col("notes", "VARCHAR"),
              ],
            }
          : t,
      ),
    };
    const quantitySuggestion = broken.measures.find((m) => m.id === "m:qty");
    if (!quantitySuggestion) throw new Error("Missing test measure");
    const calls = wizardApi(broken, {
      [`GET /api/models/${MODEL}`]: {
        body: detail("needs_review", {
          version: { ...detail("ok").version, definition: broken },
        }),
      },
      [`GET /api/sources/${SRC}`]: {
        body: { source: { ...source, fingerprint: "fp2" }, catalog: repairedCatalog, stats },
      },
      "POST /api/models/refresh": {
        body: {
          sources: [binding],
          stamps: [{ ...binding, fingerprint: "fp2" }],
          definition: { ...broken, dimensions: [...broken.dimensions, duplicateDate] },
          review: {
            ...emptyReview,
            offered: [{ key: dateKey, itemId: duplicateDate.id }, { key: quantityKey }],
          },
          problems: [],
          suggestions: [
            {
              kind: "measures",
              key: quantityKey,
              item: {
                ...quantitySuggestion,
                label: "Units",
                id: "m:units",
                column: "units",
              },
            },
          ],
        },
      },
      [`PUT /api/models/${MODEL}`]: { body: detail("ok") },
    });
    const user = userEvent.setup();
    renderApp(`/models/${MODEL}/edit`);
    await screen.findByText("Review source changes");
    await user.click(ribbon("Model").getByRole("button", { name: "Re-infer changes" }));
    await screen.findByText("Re-inference added 1 item to the draft.");
    await user.click(screen.getByRole("row", { name: "Quantity, measure" }));
    const measurePicker = await screen.findByLabelText("Replacement column");
    expect(within(measurePicker).queryByRole("option", { name: "notes" })).toBeNull();
    await user.selectOptions(measurePicker, "units");
    expect(screen.queryByRole("button", { name: "Add Units" })).toBeNull();
    const saveVersion = () => ribbon("Model").getByRole("button", { name: "Save version" });
    expect(saveVersion().getAttribute("title")).toContain("Fix 1 problem");
    await user.click(screen.getByRole("row", { name: "Sale date, dimension" }));
    const datePicker = await screen.findByLabelText("Replacement column");
    expect(within(datePicker).queryByRole("option", { name: "units" })).toBeNull();
    await user.selectOptions(datePicker, "sold_on");
    await user.click(saveVersion());
    await waitFor(() =>
      expect(calls.find((c) => c.method === "PUT")?.body).toMatchObject({
        definition: {
          dimensions: [...accepted.dimensions, { ...missingDate, column: "sold_on" }],
          measures: [{ ...quantitySuggestion, column: "units" }, accepted.measures[1]],
        },
        review: {
          offered: [
            { key: dateKey, itemId: missingDate.id },
            { key: quantityKey, itemId: quantitySuggestion.id },
          ],
        },
      }),
    );
  });

  test("models.setFormat sets and clears defaults, refusing one that doesn't fit", async () => {
    wizardApi();
    const { router } = await draftRetail();
    const id = router.state.location.pathname.split("/").at(-1);
    const invoke = async (command: string, input: object = {}) => {
      let out: unknown;
      await act(async () => {
        out = await browserCommands.facade.invoke(command, { docId: `modelDraft:${id}`, ...input });
      });
      return out;
    };
    const gbp = { kind: "currency", currency: "GBP", decimals: 2 } as const;
    expect(
      await invoke("models.setFormat", { kind: "measures", itemId: "m:qty", format: gbp }),
    ).toEqual({ ok: true, value: gbp });
    const draft = (await invoke("models.inspectDraft")) as {
      value: { draft: { definition: ModelDefinition } };
    };
    expect(draft.value.draft.definition.measures.find((m) => m.id === "m:qty")?.format).toEqual(
      gbp,
    );
    const text = draft.value.draft.definition.dimensions.find((d) => d.kind === "text");
    expect(
      await invoke("models.setFormat", { kind: "dimensions", itemId: text?.id, format: gbp }),
    ).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(
      await invoke("models.setFormat", { kind: "measures", itemId: "m:qty", format: null }),
    ).toEqual({ ok: true, value: null });
  });

  test("replacing an alias clears old fields whose table is missing from the draft", async () => {
    const broken = { ...definition, tables: [] };
    wizardApi(broken, {
      "GET /api/sources": { body: { sources: [source, otherSource], scanning: false } },
      [`GET /api/sources/${OTHER}`]: { body: { source: otherSource, catalog, stats } },
    });
    const { router } = await draftRetail();
    const id = router.state.location.pathname.split("/").at(-1);
    const invoke = (command: string, input: object = {}) =>
      browserCommands.facade.invoke(command, { docId: `modelDraft:${id}`, ...input });
    await act(async () => {
      expect(
        await invoke("models.setSources", {
          sources: [{ alias: "retail", sourceId: OTHER }],
        }),
      ).toMatchObject({ ok: true });
    });
    expect(await invoke("models.inspectDraft")).toMatchObject({
      ok: true,
      value: {
        draft: {
          definition: { tables: [], measures: [], dimensions: [], joins: [], hierarchies: [] },
        },
      },
    });
  });

  test.each(["rename", "discard"] as const)(
    "version recovery can %s a competing local alias",
    async (choice) => {
      const publishedSource = {
        ...otherSource,
        id: "33333333-3333-4333-8333-333333333333",
        name: "Published.duckdb",
      };
      const publishedBinding = { alias: "incoming", sourceId: publishedSource.id };
      const localBinding = { alias: "incoming", sourceId: OTHER };
      const version = (n: number): ModelDetailResponse => {
        const response = detail("ok");
        const extra = {
          ...publishedBinding,
          sourceName: publishedSource.name,
          fingerprint: publishedSource.fingerprint,
        };
        return {
          ...response,
          model: {
            ...response.model,
            currentVersion: n,
            description: n >= 3 ? "Latest description" : null,
          },
          version: {
            ...response.version,
            version: n,
            definition: accepted,
            sources: n >= 2 ? [...response.version.sources, extra] : response.version.sources,
          },
        };
      };
      let latest = 1;
      const put = Promise.withResolvers<{ status?: number; body: unknown }>();
      const conflict = {
        status: 409,
        body: {
          error: {
            code: "model_version_conflict",
            message: "A new version was saved",
          },
        },
      };
      const calls = wizardApi(accepted, {
        "GET /api/sources": {
          body: { sources: [source, otherSource, publishedSource], scanning: false },
        },
        [`GET /api/sources/${OTHER}`]: { body: { source: otherSource, catalog, stats } },
        [`GET /api/sources/${publishedSource.id}`]: {
          body: { source: publishedSource, catalog, stats },
        },
        [`GET /api/models/${MODEL}`]: () => ({ body: version(latest) }),
        [`PUT /api/models/${MODEL}`]: ({ body }) => {
          const { expectedVersion } = body as { expectedVersion: number };
          if (expectedVersion === 1) return conflict;
          if (expectedVersion === 2 && choice === "rename") return put.promise;
          return { body: version(expectedVersion + 1) };
        },
      });
      const user = userEvent.setup();
      renderApp(`/models/${MODEL}/edit`);
      await screen.findByRole("table", { name: "All items" });
      const browser = (cmd: string, args: object) =>
        browserCommands.facade.invoke(cmd, { docId: `model:${MODEL}`, ...args });
      await act(async () => {
        expect(await browser("models.setMetadata", { name: "My retail" })).toMatchObject({
          ok: true,
        });
        expect(
          await browser("models.setSources", {
            sources: [binding, localBinding],
            definition: {
              ...accepted,
              tables: [
                ...accepted.tables,
                {
                  id: "local",
                  label: "Local sales",
                  role: "fact",
                  ref: { ...ref("sales"), alias: "incoming" },
                },
              ],
            },
          }),
        ).toMatchObject({ ok: true });
      });
      const saveVersion = () => ribbon("Model").getByRole("button", { name: "Save version" });
      await waitFor(() => expect(saveVersion().getAttribute("aria-disabled")).toBeNull());
      latest = 2;
      await user.click(saveVersion());
      const startMerge = () =>
        screen.findByRole("button", { name: "Apply my edits to the latest version" });
      await user.click(await startMerge());
      const apply = () => screen.getByRole("button", { name: "Apply choices" });
      const alias = await screen.findByLabelText("New alias for my source");
      expect((apply() as HTMLButtonElement).disabled).toBe(true);
      if (choice === "rename") {
        const keep = screen.getByRole("button", { name: "Keep my source with new alias" });
        await user.type(alias, "incoming");
        expect((keep as HTMLButtonElement).disabled).toBe(true);
        await user.clear(alias);
        await user.type(alias, "local_incoming");
        await user.click(keep);
      } else {
        await user.click(screen.getByRole("button", { name: "Discard my source" }));
      }
      await user.click(apply());
      await waitFor(() => expect(saveVersion().getAttribute("aria-disabled")).toBeNull());
      await user.click(saveVersion());
      const savedBody = () => calls.filter((c) => c.method === "PUT").at(-1)?.body;
      const expectedSources =
        choice === "rename"
          ? [binding, publishedBinding, { alias: "local_incoming", sourceId: OTHER }]
          : [binding, publishedBinding];
      await waitFor(() =>
        expect(savedBody()).toMatchObject({
          expectedVersion: 2,
          name: "My retail",
          sources: expectedSources,
        }),
      );
      if (choice === "rename") {
        expect(savedBody()).toMatchObject({
          definition: {
            tables: [...accepted.tables, { id: "local", ref: { alias: "local_incoming" } }],
          },
        });
        latest = 3;
        await act(async () => put.resolve(conflict));
        await user.click(await startMerge());
        await user.click(await screen.findByRole("button", { name: "Apply choices" }));
        await waitFor(() => expect(saveVersion().getAttribute("aria-disabled")).toBeNull());
        await user.click(saveVersion());
        await waitFor(() =>
          expect(savedBody()).toMatchObject({
            expectedVersion: 3,
            name: "My retail",
            description: "Latest description",
            sources: expectedSources,
          }),
        );
      }
    },
  );
});
