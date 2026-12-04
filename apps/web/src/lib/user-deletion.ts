import type { UserDeletionSummary } from "@quackui/shared";

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What deleting a user does to what they own, in words for the dialog and the command. */
export function deletionDetail(s: UserDeletionSummary, recipient: string | null): string {
  const content = `${count(s.reports, "report")} and ${count(s.folders, "folder")} in their My reports, and ${count(s.schedules, "schedule")} they own`;
  const fate = recipient
    ? `${content} go to ${recipient}, in a "Transferred reports" folder of their My reports.`
    : `${content} are deleted, with their runs and history.`;
  return `${fate} Their ${count(s.apiTokens, "API token")} and ${count(s.shareLinks, "share link")} stop working. Their name and email are removed from history. This can't be undone.`;
}
