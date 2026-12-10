import type { SourceListResponse } from "@quackui/shared";
import type { QueryClient } from "@tanstack/react-query";

/** TanStack Query keys shared by File pages and documents. */
export { REPORTS_KEY, reportKey } from "@/components/report/hooks";
export const MODELS_KEY = ["models"] as const;
export const SOURCES_KEY = ["sources"] as const;
/** Whether Ask your data is configured on the server. */
export const ASK_KEY = ["ask"] as const;
export const RUNS_KEY = ["runs"] as const;
export const USERS_KEY = ["users"] as const;
export const tokensKey = (userId: string) => ["tokens", userId] as const;
export const userTokensKey = (id: string) => ["users", id, "tokens"] as const;
export const FOLDERS_KEY = ["folders"] as const;
export const PRIVATE_FOLDERS_KEY = ["folders", "private"] as const;
export const folderGrantsKey = (id: string) => ["folders", id, "grants"] as const;
export const GROUPS_KEY = ["groups"] as const;
export const groupKey = (id: string) => ["groups", id] as const;
export const ATTRIBUTES_KEY = ["attributes"] as const;
export const userAttributesKey = (id: string) => ["users", id, "attributes"] as const;
export const modelGrantsKey = (id: string) => ["model", id, "grants"] as const;
export const rowSecurityKey = (id: string) => ["model", id, "row-security"] as const;
export const aggregatesKey = (id: string) => ["model", id, "aggregates"] as const;
/** Every open preview of a user's row access, which their attribute values decide. */
export const rowPreviews = {
  predicate: (q: { queryKey: readonly unknown[] }) =>
    q.queryKey[0] === "model" && q.queryKey[2] === "row-security" && q.queryKey[3] === "preview",
};
export const columnSecurityKey = (sourceId: string) => ["column-security", sourceId] as const;
export const DESTINATIONS_KEY = ["destinations"] as const;
export const AUDIT_KEY = ["audit"] as const;
export const AUDIT_SETTINGS_KEY = ["audit-settings"] as const;
export const usageKey = (list: "reports" | "models", days: number) =>
  ["usage", list, days] as const;
/** File › Queries (admin-slow-queries); the window is absent for status and active. */
export const QUERIES_KEY = ["queries"] as const;
export const queriesKey = (list: string, window?: string) =>
  window ? (["queries", list, window] as const) : (["queries", list] as const);
export const SHARE_LINKS_KEY = ["share-links"] as const;
export const ALL_SHARE_LINKS_KEY = ["share-links", "all"] as const;
export const shareLinksKey = (reportId: string) => ["share-links", reportId] as const;
export const SHARE_SETTINGS_KEY = ["share-settings"] as const;
export const EMBED_APPS_KEY = ["embed-apps"] as const;
export const revisionsKey = (reportId: string) => ["revisions", reportId] as const;
/** Counts restores of a report, so an open editor reloads the restored revision. */
export const restoredKey = (reportId: string) => ["restored", reportId] as const;
export const schedulesKey = (reportId: string) => ["schedules", reportId] as const;

export const POLL_MS = 2000;

/** Poll while a scan runs or anything is waiting to be read; stop once everything settles. */
export function sourcesPollInterval(data: SourceListResponse | undefined): number | false {
  if (!data) return false;
  return data.scanning || data.sources.some((s) => s.status === "pending") ? POLL_MS : false;
}

/** Refetch destinations, and whether the sign-in page offers password reset through one. */
export function destinationsChanged(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: ["auth-options"] });
  return qc.invalidateQueries({ queryKey: DESTINATIONS_KEY });
}
