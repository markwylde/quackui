/** Shared by the Versions tab and browser commands (report-version-history). */
import type { ReportDetail } from "@quackui/shared";
import type { QueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { REPORTS_KEY, reportKey, restoredKey, revisionsKey } from "@/lib/keys";
import type { WorkspaceState } from "@/shell/workspace";

export const UNSAVED_RESTORE = "Save or discard your changes before restoring a revision";

/** Whether an open builder of the report has unsaved changes. */
export function hasUnsavedEdits(
  ws: { get: () => Pick<WorkspaceState, "docs" | "dirty"> },
  reportId: string,
): boolean {
  const { docs, dirty } = ws.get();
  return docs.some((d) => d.kind === "report" && d.ref === reportId && dirty[d.id]);
}

/**
 * Restores a kept revision and shows it everywhere: the report, its history, and an open
 * builder, which reloads with a fresh undo history.
 */
export async function restoreRevision(
  qc: QueryClient,
  reportId: string,
  revision: number,
  baseRevision: number,
): Promise<ReportDetail> {
  const report = await api.restoreReportRevision(reportId, revision, baseRevision);
  qc.setQueryData(reportKey(reportId), report);
  qc.setQueryData(restoredKey(reportId), (n: number | undefined) => (n ?? 0) + 1);
  await Promise.all([
    qc.invalidateQueries({ queryKey: revisionsKey(reportId) }),
    qc.invalidateQueries({ queryKey: REPORTS_KEY }),
  ]);
  return report;
}
