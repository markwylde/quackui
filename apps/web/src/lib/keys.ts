import type { SourceListResponse } from "@quackui/shared";

/** TanStack Query keys shared by File pages and documents. */
export { REPORTS_KEY, reportKey } from "@/components/report/hooks";
export const MODELS_KEY = ["models"] as const;
export const SOURCES_KEY = ["sources"] as const;
export const RUNS_KEY = ["runs"] as const;
export const USERS_KEY = ["users"] as const;
export const schedulesKey = (reportId: string) => ["schedules", reportId] as const;

export const POLL_MS = 2000;

/** Poll while a scan runs or anything is waiting to be read; stop once everything settles. */
export function sourcesPollInterval(data: SourceListResponse | undefined): number | false {
  if (!data) return false;
  return data.scanning || data.sources.some((s) => s.status === "pending") ? POLL_MS : false;
}
