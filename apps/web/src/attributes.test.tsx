import { afterEach, describe, expect, test } from "bun:test";
import type { UserAttribute, UserAttributeValues } from "@quackui/shared";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { browserCommands } from "./browser/commands";
import { lineOf, readValues } from "./file/UserAttributes";
import { admin, healthReady, mockApi, renderApp, viewer } from "./test/utils";

afterEach(() => cleanup());
const { invoke, help } = browserCommands.facade;

const REGION = "00000000-2222-4222-8222-000000000001";
const COST = "00000000-2222-4222-8222-000000000002";
const attr = (over: Partial<UserAttribute> = {}): UserAttribute => ({
  id: REGION,
  name: "Region",
  kind: "text",
  claim: null,
  userCount: 2,
  models: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  ...over,
});
const cost = attr({ id: COST, name: "Cost centre", kind: "number", claim: "cost_centre" });
const preview = () => screen.getByRole("complementary", { name: "Preview" });
const api = (attributes: UserAttribute[], more: Parameters<typeof mockApi>[0] = {}) =>
  mockApi({
    "GET /api/auth/me": { body: { user: admin } },
    "GET /api/health": healthReady,
    "GET /api/users": { body: { users: [admin, viewer] } },
    "GET /api/attributes": { body: { attributes } },
    ...more,
  });

describe("File › Attributes", () => {
  test("lists attributes with their kind, source and use; one in use can't be deleted", async () => {
    api([attr({ models: [{ id: "44444444-4444-4444-8444-444444444444", name: "Retail" }] }), cost]);
    renderApp(`/admin/attributes?selected=${REGION}`);
    await screen.findByRole("row", { name: "Cost centre" });
    expect(screen.getByText("SSO: cost_centre")).toBeTruthy();
    expect(within(preview()).getByText("Retail")).toBeTruthy();
    const del = within(preview()).getByRole("button", { name: "Delete" });
    expect(del.getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(del);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("creates a mapped attribute", async () => {
    const calls = api([], { "POST /api/attributes": { status: 201, body: { attribute: cost } } });
    renderApp("/admin/attributes");
    await screen.findByText("No attributes yet.");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "New attribute" }));
    const d = await screen.findByRole("dialog");
    await user.type(within(d).getByLabelText("Name"), "Cost centre");
    await user.selectOptions(within(d).getByLabelText(/^Kind/), "number");
    await user.selectOptions(within(d).getByLabelText("Values come from"), "claim");
    const create = within(d).getByRole("button", { name: "Create attribute" });
    expect((create as HTMLButtonElement).disabled).toBe(true);
    await user.type(within(d).getByLabelText(/^Claim/), "cost_centre");
    await user.click(create);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({
      name: "Cost centre",
      kind: "number",
      claim: "cost_centre",
    });
  });

  test("changing the claim warns that values go; renaming doesn't send it", async () => {
    const calls = api([cost], {
      [`PATCH /api/attributes/${COST}`]: { body: { attribute: cost } },
    });
    renderApp(`/admin/attributes?selected=${COST}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    let d = await screen.findByRole("dialog");
    expect(within(d).queryByLabelText(/^Kind/)).toBeNull();
    await user.type(within(d).getByLabelText("Name"), "s");
    expect(within(d).queryByText("This removes every user’s values")).toBeNull();
    await user.click(within(d).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ name: "Cost centres" });

    await user.click(screen.getByRole("button", { name: "Edit" }));
    d = await screen.findByRole("dialog");
    await user.selectOptions(within(d).getByLabelText("Values come from"), "manual");
    expect(within(d).getByText("This removes every user’s values")).toBeTruthy();
    await user.click(within(d).getByRole("button", { name: "Save and remove values" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.filter((c) => c.method === "PATCH").at(-1)?.body).toEqual({
      name: "Cost centre",
      claim: null,
    });
  });
});

test("text values survive the editor exactly", () => {
  const values = ["UK", " UK ", "a\nb", '"quoted"', "Paris, TX", "   ", "a\r"];
  expect(readValues("text", values.map(lineOf).join("\n"))).toEqual(values);
  expect(readValues("text", " UK \n\nFR")).toEqual(["UK", "FR"]);
  expect(readValues("text", '"open')).toContain("isn’t a quoted text");
  expect(readValues("text", " ")).toEqual([]);
});

describe("File › Users attributes", () => {
  const value = (a: UserAttribute, values: UserAttributeValues["values"]): UserAttributeValues => ({
    attributeId: a.id,
    name: a.name,
    kind: a.kind,
    claim: a.claim,
    values,
  });

  test("admins set manual values; ones from SSO can only be removed", async () => {
    const number = attr({
      id: "00000000-2222-4222-8222-000000000003",
      name: "Level",
      kind: "number",
    });
    const before = [value(attr(), ["UK"]), value(cost, [42]), value(number, [])];
    const calls = api([attr(), cost, number], {
      [`GET /api/users/${viewer.id}/attributes`]: { body: { attributes: before } },
      [`PUT /api/users/${viewer.id}/attributes/${REGION}`]: {
        body: { attributes: [value(attr(), ["France", "UK"]), value(cost, [42])] },
      },
      [`PUT /api/users/${viewer.id}/attributes/${COST}`]: {
        body: { attributes: [value(attr(), ["France", "UK"]), value(cost, [])] },
      },
    });
    renderApp(`/admin/users?selected=${viewer.id}`);
    const user = userEvent.setup();
    // A number that can't be compared exactly is caught before saving.
    await user.click(await screen.findByRole("button", { name: "Edit Level" }));
    let d = await screen.findByRole("dialog");
    await user.type(within(d).getByLabelText(/^Values/), "1.5");
    await user.click(within(d).getByRole("button", { name: "Save values" }));
    await within(d).findByText(/isn’t a whole number/);
    await user.click(within(d).getByRole("button", { name: "Cancel" }));
    expect(calls.some((c) => c.method === "PUT")).toBe(false);

    await user.click(screen.getByRole("button", { name: "Edit Region" }));
    d = await screen.findByRole("dialog");
    await user.type(within(d).getByLabelText(/^Values/), "{Enter}France");
    await user.click(within(d).getByRole("button", { name: "Save values" }));
    expect(await within(preview()).findByText("France, UK")).toBeTruthy();
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ values: ["UK", "France"] });

    expect(screen.queryByRole("button", { name: "Edit Cost centre" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Remove Cost centre" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Remove Cost centre" })).toBeNull(),
    );
    expect(calls.filter((c) => c.method === "PUT").at(-1)?.body).toEqual({ values: [] });
  });
});

describe("attribute commands", () => {
  test("changing the claim waits for a decision; renaming doesn't", async () => {
    const calls = api([cost], {
      [`PATCH /api/attributes/${COST}`]: { body: { attribute: cost } },
    });
    renderApp("/admin/attributes");
    await screen.findByRole("row", { name: "Cost centre" });
    const patches = () => calls.filter((c) => c.method === "PATCH").map((c) => c.body);
    const rename = { attributeId: COST, name: "Cost", claim: "cost_centre" };
    expect(await invoke("attributes.update", rename)).toMatchObject({
      ok: true,
      value: { saved: true },
    });
    expect(patches()).toHaveLength(1);
    const decide = async (button: string) => {
      const r = await invoke("attributes.update", { attributeId: COST, claim: null });
      expect(r).toMatchObject({ ok: true, value: { state: "pending" } });
      const d = await screen.findByRole("dialog");
      await userEvent.click(within(d).getByRole("button", { name: button }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    };
    await decide("Cancel");
    expect(patches()).toHaveLength(1);
    await decide("Change and remove values");
    await waitFor(() => expect(patches()[1]).toEqual({ claim: null }));
  });

  test("a viewer can't use them", async () => {
    mockApi({ "GET /api/auth/me": { body: { user: viewer } }, "GET /api/health": healthReady });
    renderApp("/home");
    await waitFor(() => expect(help("tokens.list")).toMatchObject({ available: true }));
    for (const id of [
      "attributes.list",
      "attributes.create",
      "attributes.update",
      "attributes.delete",
      "users.attributes",
      "users.setAttribute",
    ])
      expect(help(id)).toMatchObject({ available: false });
  });
});
