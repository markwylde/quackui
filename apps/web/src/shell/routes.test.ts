import { describe, expect, test } from "bun:test";
import type { Role, User } from "@quackui/shared";
import { canEdit, docUrl, FILE_PATH, parseRoute } from "./routes";
import type { DocKind, DocMode, DocRef } from "./workspace";

const user = (role: Role): User => ({
  id: "u",
  email: "u@example.com",
  displayName: "U",
  role,
  disabled: false,
  mustChangePassword: false,
  hasPassword: true,
  ssoLinked: false,
  createdAt: "2026-01-01T00:00:00.000Z",
});

describe("document addresses", () => {
  const cases: [DocRef, DocMode][] = [
    [{ kind: "report", ref: "r1" }, "read"],
    [{ kind: "report", ref: "r1" }, "edit"],
    [{ kind: "model", ref: "m1" }, "read"],
    [{ kind: "model", ref: "m1" }, "edit"],
    [{ kind: "modelDraft", ref: "d1" }, "edit"],
    [{ kind: "run", ref: "x1" }, "read"],
    [{ kind: "source", ref: "s1" }, "read"],
  ];
  test.each(cases)("%o in %s round-trips", (doc, mode) => {
    const route = parseRoute(docUrl(doc, mode));
    expect(route).toMatchObject({ type: "doc", doc, mode });
  });

  test("editing addresses need the editing role", () => {
    expect(parseRoute("/reports/r1/edit")).toMatchObject({ minRole: "editor" });
    expect(parseRoute("/models/m1/edit")).toMatchObject({ minRole: "admin" });
    expect(parseRoute("/models/new/d1")).toMatchObject({ minRole: "admin" });
    expect(parseRoute("/reports/r1")).not.toHaveProperty("minRole");
  });
});

describe("File pages and old addresses", () => {
  test("every File page parses back to itself", () => {
    for (const [page, path] of Object.entries(FILE_PATH))
      expect(parseRoute(path)).toMatchObject({ type: "file", page });
    expect(parseRoute("/admin/users")).toMatchObject({ minRole: "admin" });
    expect(parseRoute("/admin/groups")).toMatchObject({ page: "groups", minRole: "admin" });
    expect(parseRoute("/admin/attributes")).toMatchObject({
      page: "attributes",
      minRole: "admin",
    });
    expect(parseRoute("/admin/usage")).toMatchObject({ page: "usage", minRole: "admin" });
    expect(parseRoute("/admin/queries")).toMatchObject({ page: "queries", minRole: "admin" });
    expect(parseRoute("/admin/definitions")).toMatchObject({
      page: "definitions",
      minRole: "admin",
    });
    expect(parseRoute("/new")).toMatchObject({ minRole: "editor" });
  });

  test("old addresses redirect", () => {
    expect(parseRoute("/")).toEqual({ type: "redirect", to: "/home" });
    expect(parseRoute("/admin")).toEqual({ type: "redirect", to: "/admin/users" });
    expect(parseRoute("/account/password")).toEqual({ type: "redirect", to: "/account" });
    expect(parseRoute("/models/new")).toEqual({ type: "redirect", to: "/new?kind=model" });
    expect(parseRoute("/reports/r1/schedules", "?p.y=1")).toEqual({
      type: "redirect",
      to: "/reports/r1?p.y=1&pane=schedules",
    });
  });

  test("trailing slashes are ignored; anything else is not found", () => {
    expect(parseRoute("/reports/")).toMatchObject({ type: "file", page: "reports" });
    expect(parseRoute("/nowhere")).toEqual({ type: "notFound" });
    expect(parseRoute("/reports/r1/extra")).toEqual({ type: "notFound" });
  });
});

describe("who may edit", () => {
  const kinds: DocKind[] = ["report", "model", "modelDraft", "run", "source"];
  const table = (role: Role) => Object.fromEntries(kinds.map((k) => [k, canEdit(k, user(role))]));
  test("viewers edit nothing", () => {
    expect(table("viewer")).toEqual({
      report: false,
      model: false,
      modelDraft: false,
      run: false,
      source: false,
    });
  });
  test("editors edit reports, not models", () => {
    expect(table("editor")).toEqual({
      report: true,
      model: false,
      modelDraft: false,
      run: false,
      source: false,
    });
  });
  test("admins edit reports and models; runs and sources are never edited", () => {
    expect(table("admin")).toEqual({
      report: true,
      model: true,
      modelDraft: true,
      run: false,
      source: false,
    });
  });
});
