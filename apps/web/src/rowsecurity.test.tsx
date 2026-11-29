import { afterEach, describe, expect, test } from "bun:test";
import {
  type Group,
  type ModelDefinition,
  type Overlap,
  type RowSecurityResponse,
  type UserAttribute,
  WireCatalogSchema,
} from "@quackui/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import {
  describeFilter,
  parseValues,
  RowSecurityDialog,
  unreachableFacts,
} from "./components/access/RowSecurityDialog";
import { describeError } from "./components/report/results";
import { RowScopeNotice, RunDataWithheld } from "./components/rows/notices";
import { ApiError } from "./lib/api";
import { admin, mockApi, viewer } from "./test/utils";

afterEach(() => cleanup());

const MODEL = "44444444-4444-4444-8444-444444444444";
const G_UK = "00000000-1111-4111-8111-000000000022";
const G_ALL = "00000000-1111-4111-8111-000000000021";
const ref = (table: string) => ({ alias: "retail", schema: "main", table });
const COUNTRY = "d:retail.main.dim_store.country";
const def = {
  tables: [
    { id: "t1", ref: ref("fact_sales"), label: "Sales", role: "fact" },
    { id: "t2", ref: ref("dim_store"), label: "Stores", role: "dimension" },
    { id: "t3", ref: ref("fact_stock"), label: "Stock", role: "fact" },
  ],
  dimensions: [
    { id: COUNTRY, label: "Country", table: ref("dim_store"), column: "country", kind: "text" },
    {
      id: "d:retail.main.dim_store.size",
      label: "Size",
      table: ref("dim_store"),
      column: "size",
      kind: "number",
    },
  ],
  measures: [],
  joins: [
    {
      id: "j1",
      from: { table: ref("fact_sales"), columns: ["store_id"] },
      to: { table: ref("dim_store"), columns: ["id"] },
    },
  ],
  hierarchies: [],
} as unknown as ModelDefinition;

const group = (id: string, name: string, builtin = false): Group => ({
  id,
  name,
  builtin,
  memberCount: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
});
const overlap: Overlap = {
  securedModelId: MODEL,
  securedModelName: "Retail",
  otherModelId: "55555555-5555-4555-8555-555555555555",
  otherModelName: "Retail copy",
  sourceId: "66666666-6666-4666-8666-666666666666",
  sourceName: "retail.duckdb",
  schema: "main",
  table: "fact_sales",
  acknowledgedBy: null,
  acknowledgedAt: null,
};
const A_REGION = "00000000-2222-4222-8222-000000000001";
const A_SIZE = "00000000-2222-4222-8222-000000000002";
const attr = (id: string, name: string, kind: UserAttribute["kind"]): UserAttribute => ({
  id,
  name,
  kind,
  claim: null,
  userCount: 1,
  models: [],
  createdAt: "2026-01-01T00:00:00.000Z",
});
const state = (over: Partial<RowSecurityResponse> = {}): RowSecurityResponse => ({
  enabled: false,
  openTables: [],
  policyRevision: 0,
  rules: [],
  overlaps: { acknowledged: [], pending: [] },
  warnings: [],
  ...over,
});

function wrap(ui: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}
const dialog = () =>
  wrap(
    <RowSecurityDialog model={{ id: MODEL, name: "Retail" }} definition={def} onClose={() => {}} />,
  );
const base = (rs: RowSecurityResponse) => ({
  [`GET /api/models/${MODEL}/row-security`]: { body: rs },
  "GET /api/groups": {
    body: { groups: [group(G_ALL, "Everyone", true), group(G_UK, "UK Sales")] },
  },
  "GET /api/users": { body: { users: [admin, viewer] } },
  "GET /api/attributes": {
    body: { attributes: [attr(A_REGION, "Region", "text"), attr(A_SIZE, "Shop size", "number")] },
  },
});

describe("Row security helpers", () => {
  test("values are read as the dimension's kind, one per line; text keeps its commas", () => {
    expect(parseValues("text", "United Kingdom\n Paris, TX \n")).toEqual([
      "United Kingdom",
      "Paris, TX",
    ]);
    expect(parseValues("number", "1\n2.5")).toEqual([1, 2.5]);
    expect(parseValues("number", "1\nx")).toBe("“x” isn’t a number");
    expect(parseValues("boolean", "true")).toEqual([true]);
    expect(parseValues("date", "2024-1-1")).toContain("isn’t a date");
    expect(parseValues("text", " \n ")).toBe("Add at least one value");
  });

  test("facts that can't reach a rule's dimension are named", () => {
    expect(unreachableFacts(def, [COUNTRY])).toEqual([{ fact: "Stock", dimension: "Country" }]);
  });

  test("a filter reads in words", () => {
    expect(describeFilter(def, { kind: "unrestricted" })).toBe("All rows");
    expect(describeFilter(def, { kind: "none" })).toBe("No rows");
    const c = {
      dimension: COUNTRY,
      table: ref("dim_store"),
      column: "country",
      kind: "text" as const,
    };
    expect(
      describeFilter(def, {
        kind: "anyOf",
        rules: [[{ ...c, values: ["United Kingdom", "France"] }], [{ ...c, values: ["Spain"] }]],
        openTables: [],
      }),
    ).toBe("Country is United Kingdom or France; or Country is Spain");
  });
});

describe("Row security editor", () => {
  test("turning on asks first and warns about users without a rule and old runs", async () => {
    const calls = mockApi({
      ...base(state()),
      [`PUT /api/models/${MODEL}/row-security`]: {
        body: state({ enabled: true, policyRevision: 1 }),
      },
    });
    dialog();
    await userEvent.click(await screen.findByRole("button", { name: "Turn on…" }));
    expect(screen.getByText(/Users in no group with a rule will see no rows/)).toBeTruthy();
    expect(
      screen.getByText(/runs made before this change will be visible only to admins/),
    ).toBeTruthy();
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "Turn on" }));
    await screen.findByText("On");
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ enabled: true });
  });

  test("an overlap refusal lists the models and acknowledging sends them back", async () => {
    let n = 0;
    const calls = mockApi({
      ...base(state()),
      [`PUT /api/models/${MODEL}/row-security`]: () =>
        n++ === 0
          ? {
              status: 409,
              body: {
                error: {
                  code: "row_security_overlap",
                  message: "Another model reads the same tables",
                  details: { overlaps: [overlap] },
                },
              },
            }
          : { body: state({ enabled: true }) },
    });
    dialog();
    await userEvent.click(await screen.findByRole("button", { name: "Turn on…" }));
    await userEvent.click(screen.getByRole("button", { name: "Turn on" }));
    const list = await screen.findByRole("list", { name: "Overlapping models" });
    expect(within(list).getByText("Retail copy")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Acknowledge and turn on" }));
    await screen.findByText("On");
    expect(calls.filter((c) => c.method === "PUT").at(-1)?.body).toEqual({
      enabled: true,
      acknowledgeOverlap: [overlap],
    });
  });

  test("an admin gives a group allowed values, with a warning for facts it can't reach", async () => {
    const saved = state({
      enabled: true,
      rules: [
        {
          groupId: G_UK,
          groupName: "UK Sales",
          unrestricted: false,
          conditions: [
            {
              dimension: COUNTRY,
              table: ref("dim_store"),
              column: "country",
              kind: "text",
              values: ["United Kingdom"],
            },
          ],
          invalidDimensions: [],
        },
      ],
    });
    const calls = mockApi({
      ...base(state({ enabled: true })),
      [`PUT /api/models/${MODEL}/row-rules/${G_UK}`]: { body: saved },
    });
    dialog();
    await userEvent.click(await screen.findByRole("button", { name: "Edit rule for UK Sales" }));
    const form = screen.getByRole("form", { name: "Row rule for UK Sales" });
    await userEvent.click(within(form).getByLabelText("Allowed values"));
    await userEvent.type(within(form).getByLabelText("Condition 1 values"), "United Kingdom");
    expect(within(form).getByText(/Queries on Stock will be refused/)).toBeTruthy();
    await userEvent.click(within(form).getByRole("button", { name: "Save rule" }));
    await screen.findByText("Country is United Kingdom");
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({
      conditions: [{ dimension: COUNTRY, values: ["United Kingdom"] }],
    });
  });

  test("a value of the wrong kind is caught before saving", async () => {
    const calls = mockApi(base(state({ enabled: true })));
    dialog();
    await userEvent.click(await screen.findByRole("button", { name: "Edit rule for UK Sales" }));
    const form = screen.getByRole("form", { name: "Row rule for UK Sales" });
    await userEvent.click(within(form).getByLabelText("Allowed values"));
    await userEvent.selectOptions(within(form).getByLabelText("Condition 1 dimension"), "Size");
    await userEvent.type(within(form).getByLabelText("Condition 1 values"), "big");
    await userEvent.click(within(form).getByRole("button", { name: "Save rule" }));
    await within(form).findByText("Size: “big” isn’t a number");
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
  });

  test("a condition can take the user's attribute, of the dimension's kind", async () => {
    const saved = state({
      enabled: true,
      rules: [
        {
          groupId: G_UK,
          groupName: "UK Sales",
          unrestricted: false,
          conditions: [
            {
              dimension: COUNTRY,
              table: ref("dim_store"),
              column: "country",
              kind: "text",
              attribute: A_REGION,
            },
          ],
          invalidDimensions: [],
        },
      ],
    });
    const calls = mockApi({
      ...base(state({ enabled: true })),
      [`PUT /api/models/${MODEL}/row-rules/${G_UK}`]: { body: saved },
    });
    dialog();
    await userEvent.click(await screen.findByRole("button", { name: "Edit rule for UK Sales" }));
    const form = screen.getByRole("form", { name: "Row rule for UK Sales" });
    await userEvent.click(within(form).getByLabelText("Allowed values"));
    await userEvent.selectOptions(within(form).getByLabelText("Condition 1 source"), "attribute");
    const pick = () => within(form).getByLabelText("Condition 1 attribute") as HTMLSelectElement;
    const options = () => Array.from(pick().options, (o) => o.text);
    expect(options()).toEqual(["Pick an attribute…", "Region"]);
    expect(pick().value).toBe(A_REGION);
    // Another kind of dimension: the choice no longer fits and must be made again.
    const dim = within(form).getByLabelText("Condition 1 dimension");
    await userEvent.selectOptions(dim, "Size");
    expect(options()).toEqual(["Pick an attribute…", "Shop size"]);
    expect(pick().value).toBe("");
    await userEvent.click(within(form).getByRole("button", { name: "Save rule" }));
    await within(form).findByText("Size: pick a user attribute");
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
    await userEvent.selectOptions(dim, "Country");
    await userEvent.click(within(form).getByRole("button", { name: "Save rule" }));
    await screen.findByText("Country is the user’s Region");
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({
      conditions: [{ dimension: COUNTRY, attribute: A_REGION }],
    });
    // Opening it again shows the attribute.
    await userEvent.click(screen.getByRole("button", { name: "Edit rule for UK Sales" }));
    expect(
      ((await screen.findByLabelText("Condition 1 attribute")) as HTMLSelectElement).value,
    ).toBe(A_REGION);
  });

  test("open tables, pending overlaps and rules that no longer match show", async () => {
    mockApi(
      base(
        state({
          enabled: true,
          openTables: ["retail.main.dim_store"],
          overlaps: { acknowledged: [], pending: [overlap] },
          rules: [
            {
              groupId: G_UK,
              groupName: "UK Sales",
              unrestricted: true,
              conditions: [],
              invalidDimensions: [COUNTRY],
            },
          ],
        }),
      ),
    );
    dialog();
    expect(((await screen.findByLabelText("Stores")) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText("Not acknowledged")).toBeTruthy();
    expect(screen.getByText("No longer matches")).toBeTruthy();
    expect(screen.getByText("Unrestricted")).toBeTruthy();
  });

  test("saving open tables sends only the tables, never the switch", async () => {
    const calls = mockApi({
      ...base(state({ enabled: false })),
      [`PUT /api/models/${MODEL}/row-security`]: {
        body: state({ enabled: true, openTables: ["retail.main.dim_store"] }),
      },
    });
    dialog();
    await userEvent.click(await screen.findByLabelText("Stores"));
    await userEvent.click(screen.getByRole("button", { name: "Save open tables" }));
    await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({
      openTables: ["retail.main.dim_store"],
    });
  });

  test("turning off can need an overlap acknowledgement too", async () => {
    let n = 0;
    const calls = mockApi({
      ...base(state({ enabled: true })),
      [`PUT /api/models/${MODEL}/row-security`]: () =>
        n++ === 0
          ? {
              status: 409,
              body: {
                error: {
                  code: "row_security_overlap",
                  message: "Another model reads the same tables",
                  details: { overlaps: [overlap] },
                },
              },
            }
          : { body: state({ enabled: false }) },
    });
    dialog();
    await userEvent.click(await screen.findByRole("button", { name: "Turn off…" }));
    await userEvent.click(screen.getByRole("button", { name: "Turn off" }));
    await userEvent.click(await screen.findByRole("button", { name: "Acknowledge and turn off" }));
    await screen.findByText("Off");
    expect(calls.filter((c) => c.method === "PUT").at(-1)?.body).toEqual({
      enabled: false,
      acknowledgeOverlap: [overlap],
    });
  });

  test("preview as user shows that user's scope and filter", async () => {
    mockApi({
      ...base(state({ enabled: true })),
      [`GET /api/models/${MODEL}/row-security/preview`]: {
        body: {
          userId: viewer.id,
          scope: "none",
          filter: { kind: "none" },
          missingAttributes: [{ id: A_REGION, name: "Region" }],
        },
      },
    });
    dialog();
    await userEvent.selectOptions(await screen.findByLabelText("User to preview"), viewer.id);
    await waitFor(() =>
      expect(screen.getByTestId("row-preview").textContent).toBe(
        "none No rows · No value for Region, so rules using it don’t apply.",
      ),
    );
  });
});

describe("Row security states", () => {
  test("limited and no-data notices; nothing when unrestricted", () => {
    const { rerender, container } = render(<RowScopeNotice scope="limited" />);
    expect(screen.getByText("Data is limited")).toBeTruthy();
    rerender(<RowScopeNotice scope="none" />);
    expect(screen.getByText("No data is available to you")).toBeTruthy();
    rerender(<RowScopeNotice scope="unrestricted" />);
    expect(container.textContent).toBe("");
  });

  test("refused blocks explain why", () => {
    expect(
      describeError(new ApiError(403, "row_security_unreachable", "x"), (x) => x).message,
    ).toContain("can’t be applied to this block");
    expect(
      describeError(new ApiError(403, "row_security_invalid", "x"), (x) => x).message,
    ).toContain("no longer match this model");
  });

  test("a withheld run offers Run now", async () => {
    let ran = 0;
    render(<RunDataWithheld onRunNow={() => ran++} />);
    expect(screen.getByText("This run’s data isn’t shown to you")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Run now" }));
    expect(ran).toBe(1);
  });

  test("a source's tables may come without row counts", () => {
    const parsed = WireCatalogSchema.safeParse({
      tables: [
        {
          schema: "main",
          name: "fact_sales",
          comment: null,
          columns: [],
          primaryKey: null,
          uniqueKeys: [],
          foreignKeys: [],
        },
      ],
    });
    expect(parsed.error?.issues ?? []).toEqual([]);
  });
});
