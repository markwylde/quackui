import { afterEach, describe, expect, test } from "bun:test";
import type { ColumnSecurityResponse, ModelDefinition, QueryResult } from "@quackui/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import {
  ColumnSecurityDialog,
  fieldsOf,
  joinPartners,
} from "./components/access/ColumnSecurityDialog";
import { BlockResultView } from "./components/report/BlockView";
import { describeError } from "./components/report/results";
import { ColumnScopeNotice } from "./components/rows/notices";
import { ApiError } from "./lib/api";
import { admin, mockApi, viewer } from "./test/utils";

afterEach(() => cleanup());

const SOURCE = "66666666-6666-4666-8666-666666666666";
const G_HR = "00000000-1111-4111-8111-000000000022";
const G_ALL = "00000000-1111-4111-8111-000000000021";
const ref = (table: string) => ({ alias: "hr", schema: "main", table });
const col = (table: string, column: string) => ({ schema: "main", table, column });
const def = {
  tables: [
    { id: "t1", ref: ref("pay"), label: "Pay", role: "fact" },
    { id: "t2", ref: ref("people"), label: "People", role: "dimension" },
    { id: "t3", ref: ref("junk"), label: "Junk", role: "ignored" },
  ],
  dimensions: [
    { id: "d:email", label: "Email", table: ref("people"), column: "email", kind: "text" },
  ],
  measures: [
    {
      id: "m:salary",
      label: "Salary",
      table: ref("pay"),
      column: "salary",
      aggregation: "sum",
      additivity: { kind: "additive" },
    },
  ],
  joins: [
    {
      id: "j",
      from: { table: ref("pay"), columns: ["person_id"] },
      to: { table: ref("people"), columns: ["id"] },
    },
  ],
  hierarchies: [],
} as unknown as ModelDefinition;
const version = { definition: def, sources: [{ alias: "hr", sourceId: SOURCE }] };

const column = (name: string) => ({
  name,
  type: "VARCHAR",
  nullable: true,
  comment: null,
  supported: true,
});
const table = (name: string, columns: string[]) => ({
  schema: "main",
  name,
  comment: null,
  columns: columns.map(column),
  primaryKey: null,
  uniqueKeys: [],
  foreignKeys: [],
  rowCount: 1,
});
const detail = {
  source: {
    id: SOURCE,
    name: "hr.duckdb",
    location: "data",
    format: "duckdb",
    relativePath: "hr.duckdb",
    sizeBytes: 1,
    status: "ready",
    error: null,
    fingerprint: "f",
    tableCount: 3,
    lastScannedAt: null,
    introspectedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
  },
  catalog: {
    tables: [
      table("pay", ["person_id", "salary"]),
      table("people", ["id", "email"]),
      table("junk", ["x"]),
    ],
  },
  stats: null,
};
const state = (protections: ColumnSecurityResponse["protections"] = []) => ({
  sourceId: SOURCE,
  sourceName: "hr.duckdb",
  policyRevision: protections.length,
  protections,
});
const protection = (
  table: string,
  column: string,
  over: Partial<ColumnSecurityResponse["protections"][number]> = {},
) => ({ ...col(table, column), grants: [], missing: false, models: ["HR"], ...over });
const group = (id: string, name: string, builtin = false) => ({
  id,
  name,
  builtin,
  memberCount: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
});
const base = (s: ColumnSecurityResponse) => ({
  [`GET /api/sources/${SOURCE}/column-security`]: { body: s },
  [`GET /api/sources/${SOURCE}`]: { body: detail },
  "GET /api/groups": {
    body: { groups: [group(G_ALL, "Everyone", true), group(G_HR, "HR")] },
  },
  "GET /api/users": { body: { users: [admin, viewer] } },
});
function wrap(ui: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}
const dialog = () =>
  wrap(<ColumnSecurityDialog model={{ name: "HR" }} version={version} onClose={() => {}} />);
const row = (name: string) => screen.getByText(name).closest("li") as HTMLElement;

describe("Column security editor", () => {
  test("helpers name the fields of a column and its unprotected join partners", () => {
    expect(fieldsOf(def, "hr", col("people", "email"))).toEqual(["Email"]);
    const none = () => false;
    expect(joinPartners(version, SOURCE, col("people", "id"), none)).toEqual(["pay.person_id"]);
    expect(joinPartners(version, SOURCE, col("people", "id"), () => true)).toEqual([]);
  });

  test("lists the columns of the model's tables with their fields", async () => {
    mockApi(base(state()));
    dialog();
    await screen.findByText("people.email");
    expect(within(row("people.email")).getByText("Email")).toBeTruthy();
    expect(within(row("pay.person_id")).getByText("No fields")).toBeTruthy();
    expect(screen.queryByText("junk.x")).toBeNull();
    expect(screen.getByText(/Views and copies of a column/)).toBeTruthy();
  });

  test("protects a column with grants, warning about earlier runs", async () => {
    const calls = mockApi({
      ...base(state()),
      [`PUT /api/sources/${SOURCE}/column-security`]: {
        body: state([
          protection("people", "email", {
            grants: [{ groupId: G_ALL, groupName: "Everyone", level: "masked" }],
            models: ["HR", "Payroll"],
          }),
        ]),
      },
    });
    dialog();
    await userEvent.click(await screen.findByRole("button", { name: "Protect people.email" }));
    expect(screen.getByText(/Saving hides the data of earlier runs/)).toBeTruthy();
    await userEvent.selectOptions(screen.getByLabelText("Access of Everyone"), "masked");
    await userEvent.click(screen.getByRole("button", { name: "Protect column" }));
    await screen.findByText("Everyone: masked");
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({
      ...col("people", "email"),
      grants: [{ groupId: G_ALL, level: "masked" }],
      expectedRevision: 0,
    });
    expect(screen.getByText("Also affects: Payroll")).toBeTruthy();
  });

  test("removes a protection", async () => {
    const calls = mockApi({
      ...base(state([protection("people", "email")])),
      [`PUT /api/sources/${SOURCE}/column-security`]: { body: state() },
    });
    dialog();
    await screen.findByText("Hidden from everyone but admins");
    await userEvent.click(screen.getByRole("button", { name: "Edit people.email" }));
    await userEvent.click(screen.getByRole("button", { name: "Remove protection" }));
    await waitFor(() => expect(screen.queryByText("Protected")).toBeNull());
    expect(calls.find((c) => c.method === "PUT")?.body).toMatchObject({ grants: null });
  });

  test("missing columns and join partners are called out", async () => {
    mockApi(
      base(state([protection("people", "id"), protection("people", "old", { missing: true })])),
    );
    dialog();
    await screen.findByText("Column missing");
    expect(within(row("people.old")).getByText(/models over it can’t be saved/)).toBeTruthy();
    expect(
      within(row("people.id")).getByText(/pay\.person_id is joined to it and holds the same/),
    ).toBeTruthy();
  });

  test("preview as user", async () => {
    mockApi({
      ...base(state([protection("people", "email")])),
      [`GET /api/sources/${SOURCE}/column-security/preview`]: {
        body: { userId: viewer.id, hidden: [col("pay", "salary")], masked: [] },
      },
    });
    dialog();
    await userEvent.selectOptions(await screen.findByLabelText("User to preview"), viewer.id);
    await waitFor(() =>
      expect(screen.getByTestId("column-preview").textContent).toBe("Hiddenpay.salaryMaskednone"),
    );
  });
});

describe("Masked data", () => {
  const result = (over: Partial<QueryResult> = {}) =>
    ({
      columns: [
        { id: "d:email", label: "Email", role: "dimension", kind: "text", type: "T", masked: true },
        { id: "d:team", label: "Team", role: "dimension", kind: "text", type: "T" },
        { id: "m:s", label: "Salary", role: "measure", kind: "number", type: "N", masked: true },
      ],
      rows: [[null, "Ops", null]],
      rowCount: 1,
      truncated: false,
      limit: 100,
      sql: "",
      params: [],
      durationMs: 1,
      cached: false,
      ranAt: "2026-01-01T00:00:00.000Z",
      modelVersion: 1,
      ...over,
    }) as unknown as QueryResult;
  const layout = { x: 0, y: 0, w: 6, h: 6 };

  test("a table shows dots, not blanks", () => {
    wrap(
      <BlockResultView
        block={
          {
            id: "b",
            type: "table",
            tabId: "t",
            layout,
            filters: [],
            columns: [{ field: "d:email" }, { field: "d:team" }, { field: "m:s" }],
          } as never
        }
        title="T"
        results={{ main: result() }}
        label={(x) => x}
        live
      />,
    );
    expect(screen.getAllByText("•••")).toHaveLength(2);
    expect(screen.getByText("Ops")).toBeTruthy();
  });

  test("a crosstab shows dots in headers and cells", () => {
    wrap(
      <BlockResultView
        block={
          {
            id: "b",
            type: "crosstab",
            tabId: "t",
            layout,
            filters: [],
            rows: ["d:email"],
            columns: ["d:team"],
            measures: ["m:s"],
            totals: {},
          } as never
        }
        title="T"
        results={{ main: result() }}
        label={(x) => x}
        live
      />,
    );
    expect(screen.getAllByText("•••")).toHaveLength(2);
  });

  test("refused filters and the notice", () => {
    const err = new ApiError(403, "column_masked", '"Salary" is masked for you, so no filter');
    expect(describeError(err, (x) => x)).toEqual({
      message: '"Salary" is masked for you, so no filter.',
    });
    const { container, rerender } = render(<ColumnScopeNotice limited={false} />);
    expect(container.textContent).toBe("");
    rerender(<ColumnScopeNotice limited />);
    expect(screen.getByText("Some columns are limited")).toBeTruthy();
  });
});
