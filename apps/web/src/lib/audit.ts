import type { AuditAction, AuditEntry, AuditKind } from "@quackui/shared";

/** Words for audit entries. An action this version doesn't know is shown by its own name. */

export const KIND_LABEL: Record<AuditKind, string> = {
  sign_in: "Sign-ins",
  access: "Access",
  edit: "Edits",
  export: "Exports",
  delivery: "Deliveries",
};

export const ACTION_LABEL: Record<AuditAction, string> = {
  "auth.sign_in": "Signed in",
  "auth.sign_out": "Signed out",
  "auth.password_change": "Changed own password",
  "auth.password_reset_request": "Sent password reset email",
  "auth.password_reset": "Reset own password by email",
  "auth.sso_link": "Linked single sign-on",
  "user.create": "Created user",
  "user.update": "Changed user",
  "user.password_reset": "Reset password",
  "user.delete": "Deleted user",
  "token.create": "Created API token",
  "token.revoke": "Revoked API token",
  "group.create": "Created group",
  "group.rename": "Renamed group",
  "group.delete": "Deleted group",
  "group.member_add": "Added group member",
  "group.member_remove": "Removed group member",
  "folder.grants": "Changed folder access",
  "model.grants": "Changed model access",
  "model.row_security": "Changed row security",
  "model.row_rule_save": "Saved row rule",
  "model.row_rule_delete": "Deleted row rule",
  "source.column_security": "Changed column security",
  "attribute.create": "Created user attribute",
  "attribute.update": "Changed user attribute",
  "attribute.delete": "Deleted user attribute",
  "user.attributes": "Changed user’s attribute",
  "share.create": "Created share link",
  "share.revoke": "Revoked share link",
  "share.settings": "Changed share link setting",
  "embed.create": "Created embedding app",
  "embed.update": "Changed embedding app",
  "embed.rotate": "Rotated embedding secret",
  "embed.delete": "Deleted embedding app",
  "report.create": "Created report",
  "report.ask": "Asked a question",
  "definitions.import": "Imported definitions",
  "report.update": "Saved report",
  "report.restore": "Restored report revision",
  "report.duplicate": "Duplicated report",
  "report.move": "Moved report",
  "report.tags": "Changed report tags",
  "report.delete": "Deleted report",
  "folder.create": "Created folder",
  "folder.update": "Changed folder",
  "folder.delete": "Deleted folder",
  "model.create": "Created model",
  "model.update": "Saved model",
  "model.delete": "Deleted model",
  "aggregate.create": "Defined aggregate",
  "aggregate.update": "Changed aggregate",
  "aggregate.delete": "Deleted aggregate",
  "aggregate.refresh": "Refreshed aggregate",
  "source.upload": "Uploaded source",
  "source.delete": "Deleted source",
  "source.csv_settings": "Changed CSV read settings",
  "source.postgres.create": "Added Postgres source",
  "source.postgres.update": "Changed Postgres source",
  "source.postgres.test": "Tested Postgres connection",
  "schedule.create": "Created schedule",
  "schedule.update": "Changed schedule",
  "schedule.delete": "Deleted schedule",
  "destination.create": "Created destination",
  "destination.update": "Changed destination",
  "destination.delete": "Deleted destination",
  "audit.retention": "Changed audit retention",
  "query.cancel": "Cancelled a query",
  "report.export": "Exported report",
  "run.export": "Exported run",
  "audit.export": "Exported audit log",
  "share.view": "Viewed share link",
  "embed.view": "Viewed embedded report",
  "definitions.export": "Exported definitions",
  "delivery.send": "Sent run",
  "delivery.retry": "Retried delivery",
  "delivery.result": "Delivery",
  "destination.test": "Tested destination",
};

/** What was tried, for entries that failed. */
const FAILED_LABEL: Partial<Record<AuditAction, string>> = {
  "auth.sign_in": "Sign-in refused",
  "auth.password_reset_request": "Password reset email not sent",
  "auth.sso_link": "Single sign-on link refused",
  "share.view": "Share link password refused",
  "delivery.result": "Delivery failed",
  "destination.test": "Destination test failed",
  "source.postgres.test": "Postgres connection test failed",
  "report.ask": "Question not answered",
};

export function actionLabel(e: Pick<AuditEntry, "action" | "outcome">): string {
  const known = e.action as AuditAction;
  if (e.outcome === "failure" && FAILED_LABEL[known]) return FAILED_LABEL[known];
  if (known === "delivery.result") return "Delivered";
  return Object.hasOwn(ACTION_LABEL, known) ? ACTION_LABEL[known] : e.action;
}

export function actorLabel(e: AuditEntry): string {
  if (e.actor.kind === "anonymous") return "Not signed in";
  return e.actor.name ?? e.actor.email ?? (e.actor.kind === "system" ? "System" : "Someone");
}

const FIELD_LABEL: Record<string, string> = {
  accountEmail: "Sends account email",
  acknowledgedOverlaps: "Acknowledged overlaps",
  alertChanged: "Alert changed",
  answersChanged: "Answers changed",
  apiToken: "API token",
  attributeId: "Attribute id",
  blockId: "Block",
  columnGrants: "Column grants",
  contentChanged: "Content changed",
  deliveryId: "Delivery id",
  destinationType: "Destination type",
  detail: "Detail",
  descriptionChanged: "Description changed",
  failureNotices: "Failure notices",
  folderGrants: "Folder grants",
  fromId: "Copied from id",
  fromRevision: "Restored revision",
  foldersCreated: "Folders created",
  imported: "By importing definitions",
  modelGrants: "Model grants",
  modelId: "Model id",
  modelSaved: "By saving the model",
  notesChanged: "Notes changed",
  openTables: "Open tables",
  origin: "Started from",
  ranMs: "Ran for (ms)",
  reportId: "Report id",
  retentionDays: "Days kept",
  rowRules: "Row rules",
  secretsReplaced: "Secrets replaced",
  settingsChanged: "Settings changed",
  unsavedChanges: "Unsaved changes",
  userId: "User id",
  usersCleared: "Users whose values were removed",
  tokensRevoked: "API tokens revoked",
  truncated: "Shortened to fit",
  valueCount: "Number of values",
};

export const fieldLabel = (key: string) =>
  FIELD_LABEL[key] ??
  `${key.charAt(0).toUpperCase()}${key
    .slice(1)
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replaceAll("_", " ")
    .toLowerCase()}`;

/** A detail's value in words. */
export function detailText(v: unknown): string {
  if (v === null || v === undefined || v === "") return "None";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  // As stored: a rule's 2024 isn't 2,024.
  if (typeof v === "number" || typeof v === "string") return String(v);
  if (Array.isArray(v))
    return v.length ? v.map(detailText).join(typeof v[0] === "object" ? "; " : ", ") : "None";
  return Object.entries(v)
    .map(([k, x]) => `${fieldLabel(k)}: ${detailText(x)}`)
    .join(" · ");
}

/** An entry's changes and its other details, for the preview. */
export function entryDetails(details: Record<string, unknown>) {
  const { changes, ...rest } = details;
  const listed =
    changes && typeof changes === "object" && !Array.isArray(changes)
      ? Object.entries(changes).map(([field, c]) => {
          const { from, to, unchanged } = (c ?? {}) as {
            from?: unknown;
            to?: unknown;
            unchanged?: number;
          };
          const text = (v: unknown) =>
            field === "retentionDays" && v === null ? "Forever" : detailText(v);
          return {
            field,
            from: text(from),
            to: text(to),
            // A long list's change holds only what left and what came.
            ...(unchanged !== undefined && { unchanged: `${unchanged} others unchanged` }),
          };
        })
      : [];
  return {
    changes: listed,
    rest: Object.entries(rest)
      .filter(([, v]) => v !== undefined && v !== null)
      .map(([field, v]) => ({ field, value: detailText(v) })),
  };
}

const DAY = /^(\d{4})-(\d\d)-(\d\d)$/;

/** Whether a string is a calendar day, as a date input writes it. */
export function isDay(day: string): boolean {
  const m = DAY.exec(day);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return Number(m[1]) >= 1000 && d.toISOString().slice(0, 10) === day;
}

/** The instant a local day starts, `add` days on: a day after isn't always 24 hours later. */
export function dayStart(day: string, add = 0): string | undefined {
  const m = DAY.exec(day);
  if (!m || !isDay(day)) return undefined;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + add).toISOString();
}

export const retentionText = (days: number | null) =>
  days === null ? "forever" : `${days.toLocaleString()} days`;
