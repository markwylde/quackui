import type { Role, User } from "@quackui/shared";
import { hasRole } from "@/auth";
import type { DocKind, DocMode, DocRef } from "./workspace";

/**
 * Every File page and document has its own address, so links, reloads, the sign-in redirect and
 * browser back and forward all work. Old addresses redirect to their new home.
 */

export type FilePage =
  | "home"
  | "new"
  | "reports"
  | "models"
  | "sources"
  | "runs"
  | "users"
  | "groups"
  | "attributes"
  | "destinations"
  | "shareLinks"
  | "embedding"
  | "audit"
  | "usage"
  | "queries"
  | "definitions"
  | "account";

export type Route =
  | { type: "file"; page: FilePage; minRole?: Role }
  | { type: "doc"; doc: DocRef; mode: DocMode; minRole?: Role }
  | { type: "redirect"; to: string }
  | { type: "notFound" };

export const FILE_PATH: Record<FilePage, string> = {
  home: "/home",
  new: "/new",
  reports: "/reports",
  models: "/models",
  sources: "/sources",
  runs: "/runs",
  users: "/admin/users",
  groups: "/admin/groups",
  attributes: "/admin/attributes",
  destinations: "/admin/destinations",
  shareLinks: "/admin/share-links",
  embedding: "/admin/embedding",
  audit: "/admin/audit",
  usage: "/admin/usage",
  queries: "/admin/queries",
  definitions: "/admin/definitions",
  account: "/account",
};

const FILE_MIN_ROLE: Partial<Record<FilePage, Role>> = {
  new: "editor",
  users: "admin",
  groups: "admin",
  attributes: "admin",
  destinations: "admin",
  shareLinks: "admin",
  embedding: "admin",
  audit: "admin",
  usage: "admin",
  queries: "admin",
  definitions: "admin",
};

/** Who may switch a document of this kind to Editing. */
export const EDIT_ROLE: Partial<Record<DocKind, Role>> = {
  report: "editor",
  model: "admin",
  modelDraft: "admin",
};

export function canEdit(kind: DocKind, user: User): boolean {
  const role = EDIT_ROLE[kind];
  return !!role && hasRole(user, role);
}

export function docUrl(doc: DocRef, mode: DocMode = "read"): string {
  switch (doc.kind) {
    case "report":
      return `/reports/${doc.ref}${mode === "edit" ? "/edit" : ""}`;
    case "model":
      return `/models/${doc.ref}${mode === "edit" ? "/edit" : ""}`;
    case "modelDraft":
      return `/models/new/${doc.ref}`;
    case "run":
      return `/runs/${doc.ref}`;
    case "source":
      return `/sources/${doc.ref}`;
  }
}

const ID = "[^/]+";

export function parseRoute(pathname: string, search = ""): Route {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/") return { type: "redirect", to: "/home" };
  if (path === "/admin") return { type: "redirect", to: "/admin/users" };
  if (path === "/account/password") return { type: "redirect", to: "/account" };
  if (path === "/models/new") return { type: "redirect", to: "/new?kind=model" };

  for (const [page, p] of Object.entries(FILE_PATH) as [FilePage, string][])
    if (path === p) return { type: "file", page, minRole: FILE_MIN_ROLE[page] };

  let m = path.match(new RegExp(`^/reports/(${ID})/schedules$`));
  if (m) {
    const q = new URLSearchParams(search);
    q.set("pane", "schedules");
    return { type: "redirect", to: `/reports/${m[1]}?${q}` };
  }
  m = path.match(new RegExp(`^/reports/(${ID})(/edit)?$`));
  if (m)
    return {
      type: "doc",
      doc: { kind: "report", ref: m[1] as string },
      mode: m[2] ? "edit" : "read",
      ...(m[2] ? { minRole: "editor" as const } : {}),
    };
  m = path.match(new RegExp(`^/models/new/(${ID})$`));
  if (m)
    return {
      type: "doc",
      doc: { kind: "modelDraft", ref: m[1] as string },
      mode: "edit",
      minRole: "admin",
    };
  m = path.match(new RegExp(`^/models/(${ID})(/edit)?$`));
  if (m)
    return {
      type: "doc",
      doc: { kind: "model", ref: m[1] as string },
      mode: m[2] ? "edit" : "read",
      ...(m[2] ? { minRole: "admin" as const } : {}),
    };
  m = path.match(new RegExp(`^/runs/(${ID})$`));
  if (m) return { type: "doc", doc: { kind: "run", ref: m[1] as string }, mode: "read" };
  m = path.match(new RegExp(`^/sources/(${ID})$`));
  if (m) return { type: "doc", doc: { kind: "source", ref: m[1] as string }, mode: "read" };
  return { type: "notFound" };
}
