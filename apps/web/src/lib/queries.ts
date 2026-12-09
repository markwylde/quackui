import type { QueryRecord } from "@quackui/shared";
import type { Prompt } from "@/browser/decisions";

/** Labels of query statuses and origins on File › Queries (admin-slow-queries). */
export const QUERY_STATUS_LABEL: Record<QueryRecord["status"], string> = {
  waiting: "Waiting",
  running: "Running",
  ok: "OK",
  failed: "Failed",
  timeout: "Timed out",
  cancelled: "Cancelled",
  admin_cancelled: "Cancelled by an admin",
  lost: "Lost",
};
export const QUERY_ORIGIN_LABEL: Record<QueryRecord["origin"], string> = {
  app: "App",
  api: "API token",
  run: "Report run",
  export: "Export",
  share: "Share link",
  embed: "Embed",
};

/** What a query is for, in words: its model and report. */
export const queryTarget = (q: Pick<QueryRecord, "modelName" | "reportName">) =>
  q.reportName ? `${q.reportName} (${q.modelName})` : q.modelName;

/** Milliseconds as a short duration. */
export function duration(ms: number | null): string {
  if (ms === null) return "—";
  if (ms < 1000) return `${ms} ms`;
  if (ms < 9950) return `${(ms / 1000).toFixed(1)} s`;
  // Whole seconds first, so rounding carries into the minutes.
  const total = Math.round(ms / 1000);
  if (total < 60) return `${total} s`;
  const m = Math.floor(total / 60);
  const rest = total - m * 60;
  return rest ? `${m} min ${rest} s` : `${m} min`;
}

/**
 * Asks before cancelling a query: "cancel" keeps it running, "stop" cancels it. The page and the
 * `queries.cancel` command ask the same.
 */
export function askToCancelQuery(
  prompt: Prompt,
  q: Pick<QueryRecord, "id" | "reportName"> & { modelName: string | null },
  perform?: () => Promise<unknown>,
) {
  return prompt({
    target: `query:${q.id}`,
    // Unnamed when it isn't in the active list (the list is capped).
    title: q.modelName
      ? `Cancel this query of ${queryTarget({ ...q, modelName: q.modelName })}?`
      : `Cancel query ${q.id}?`,
    detail:
      "It stops within a few seconds and whoever is waiting for it sees that an admin cancelled it.",
    perform,
    choices: [
      { id: "cancel", label: "Keep running" },
      { id: "stop", label: "Cancel query", danger: true },
    ],
  });
}
