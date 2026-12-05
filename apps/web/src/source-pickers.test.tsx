import { afterEach, describe, expect, test } from "bun:test";
import type { ModelDefinition, ModelSourceBinding, Source } from "@quackui/shared";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SourcesPanel } from "@/components/model/AddPanels";
import { admin, healthReady, mockApi, renderApp } from "./test/utils";

afterEach(cleanup);

const at = (id: number, relativePath: string, over: Partial<Source> = {}): Source => ({
  id: `55555555-5555-4555-8555-${String(id).padStart(12, "0")}`,
  name: relativePath.split("/").at(-1) as string,
  location: "data",
  format: "duckdb",
  relativePath,
  sizeBytes: 1024,
  status: "ready",
  error: null,
  fingerprint: "f",
  tableCount: 1,
  lastScannedAt: null,
  introspectedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  ...over,
});
const be = at(1, "silver/country=BE/companies.parquet");
const lu = at(2, "silver/country=LU/companies.parquet");
const top = at(3, "top.duckdb");
const mine = at(4, "abc/mine.duckdb", { location: "uploads" });
const sources = [mine, top, lu, be];

const empty: ModelDefinition = {
  tables: [],
  dimensions: [],
  measures: [],
  joins: [],
  hierarchies: [],
};

describe("New › Model source picker", () => {
  test("lists sources under the data folder's directories, uploads last", async () => {
    const calls = mockApi({
      "GET /api/auth/me": { body: { user: admin } },
      "GET /api/health": healthReady,
      "GET /api/sources": { body: { sources, scanning: false } },
      "POST /api/models/draft": { status: 500, body: { error: "stop here" } },
    });
    renderApp("/models/new");
    const group = (await screen.findByText("Sources and their aliases")).closest(
      "fieldset",
    ) as HTMLElement;
    await waitFor(() => expect(within(group).getAllByRole("checkbox")).toHaveLength(4));
    const order = [...group.querySelectorAll("h4, label")].map((el) => el.textContent);
    expect(order).toEqual([
      "silver/",
      "country=BE/",
      "companies.parquet",
      "country=LU/",
      "companies.parquet",
      "top.duckdb",
      "uploads/",
      "mine.duckdb",
    ]);
    const indent = (name: string) =>
      (within(group).getByRole("heading", { name }) as HTMLElement).style.paddingLeft;
    expect(indent("silver/")).toBe("0px");
    expect(indent("country=BE/")).toBe("16px");

    // The two same-named files are separate choices with distinct aliases.
    const user = userEvent.setup();
    await user.type(
      within(group.closest("form") as HTMLElement).getByLabelText("Name"),
      "Companies",
    );
    const [first, second] = within(group).getAllByRole("checkbox", { name: "companies.parquet" });
    await user.click(first as HTMLElement);
    await user.click(second as HTMLElement);
    await user.click(screen.getByRole("button", { name: "Draft model" }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === "/api/models/draft")?.body).toEqual({
        sources: [
          { sourceId: be.id, alias: "companies" },
          { sourceId: lu.id, alias: "companies_2" },
        ],
      }),
    );
  });
});

function Panel({ onChange }: { onChange: (b: ModelSourceBinding[]) => void }) {
  return (
    <SourcesPanel
      bindings={[{ alias: "top", sourceId: top.id }]}
      available={[...sources, at(5, "gold/pending.duckdb", { status: "pending" })]}
      definition={empty}
      locked={new Set()}
      onChange={(b) => onChange(b)}
    />
  );
}

describe("model editor source menus", () => {
  const groups = (select: HTMLElement) =>
    [...select.querySelectorAll("optgroup")].map((g) => [
      g.label,
      [...g.querySelectorAll("option")].map((o) => o.textContent),
    ]);

  test("group unattached ready sources by folder path, and still attach and replace", async () => {
    const changes: ModelSourceBinding[][] = [];
    render(<Panel onChange={(b) => changes.push(b)} />);
    const attach = screen.getByRole("combobox", { name: "Source to attach" });
    const expected = [
      ["data/silver/country=BE/", ["companies.parquet"]],
      ["data/silver/country=LU/", ["companies.parquet"]],
      ["uploads/", ["mine.duckdb"]],
    ];
    expect(groups(attach)).toEqual(expected);
    expect(groups(screen.getByRole("combobox", { name: "Replace source top" }))).toEqual(expected);

    const user = userEvent.setup();
    await user.selectOptions(attach, lu.id);
    await user.click(screen.getByRole("button", { name: "Attach" }));
    expect(changes.at(-1)).toEqual([
      { alias: "top", sourceId: top.id },
      { alias: "companies", sourceId: lu.id },
    ]);
    await user.selectOptions(screen.getByRole("combobox", { name: "Replace source top" }), be.id);
    expect(changes.at(-1)).toEqual([{ alias: "top", sourceId: be.id }]);
  });
});
