import { SHARE_PATH, type ShareGroup, type ShareLink, type ShareStopped } from "@quackui/shared";

export const isSharePath = (path: string) => path.replace(/\/+$/, "") === SHARE_PATH;

/** A link's address. The secret is in the fragment, which browsers don't send. */
export const shareAddress = (secret: string) => `${window.location.origin}${SHARE_PATH}#${secret}`;

export const STOPPED_TEXT: Record<ShareStopped, string> = {
  disabled: "Share links are turned off.",
  creator: "Whoever created it can’t edit the report any more.",
  group: "Whoever created it isn’t in its group any more.",
  model: "Its group can’t use the report’s model any more.",
  answers: "The report’s prompts changed, so its answers no longer fit.",
};

export const isExpired = (l: ShareLink) => new Date(l.expiresAt).getTime() <= Date.now();

/** A link's state in a word. */
export function linkState(l: ShareLink): { label: string; tone: "green" | "red" | "neutral" } {
  if (isExpired(l)) return { label: "Expired", tone: "red" };
  return l.working ? { label: "Working", tone: "green" } : { label: "Stopped", tone: "red" };
}

export const groupName = (l: ShareLink) => l.group?.name ?? "A group you aren’t in";

/** What a group's viewers would not see, or null when they see everything. */
export function groupLimits(g: ShareGroup): string | null {
  if (g.rowScope === "none")
    return "Row security gives this group no rows, so the link would show no data.";
  const limits = [
    g.rowScope === "limited" && "only some rows",
    g.columnsLimited && "not all columns",
  ].filter(Boolean);
  return limits.length ? `The link will show ${limits.join(" and ")}.` : null;
}

export const REVOKE_DETAIL = "Anyone using this link loses access at once. This can’t be undone.";

/** What turning the setting on or off means, asked before it is saved. */
export const SETTING_CONFIRM = {
  on: {
    title: "Turn on share links?",
    detail:
      "People who can edit a report will be able to show its data to anyone with a link, without an account. Links that still qualify work again.",
    label: "Turn on",
  },
  off: {
    title: "Turn off share links?",
    detail:
      "Every link stops working at once and none can be created. Links are kept, and work again if you turn this on before they expire.",
    label: "Turn off",
  },
} as const;
