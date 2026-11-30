/**
 * What a delivery says (design D3, D9). A link-only message is built without the run's data in
 * reach: `data` is null, and everything else is names, a time, the note and a link.
 */
import type { AlertResult, DeliveryTrigger, ResolvedPeriodInfo } from "@quackui/shared";

export type DeliveryFile = { bytes: Uint8Array; fileName: string; mediaType: string };

export type WebhookBlock = {
  id: string;
  title: string;
  columns: { id: string; label: string; kind: string; masked?: true }[];
  rows: unknown[][];
  incomplete: boolean;
};

/** Only in messages allowed to carry result data. */
export type MessageData = {
  status: "succeeded" | "partial";
  /** Titles of the blocks that failed. */
  missing: string[];
  /** Fields already in words. */
  periods: ResolvedPeriodInfo[];
  alert: AlertResult | null;
  notices: string[];
  files: DeliveryFile[];
  blocks: WebhookBlock[];
};

export type Message = {
  deliveryId: string;
  trigger: DeliveryTrigger | "test";
  report: { id: string; name: string } | null;
  schedule: { id: string | null; name: string } | null;
  run: { id: string; finishedAt: string | null } | null;
  link: string | null;
  note: string;
  /** The run was partly failed. */
  incomplete: boolean;
  /** Files or blocks left out, with why. */
  omitted: string[];
  data: MessageData | null;
};

/** One line of text: no line breaks, control or direction characters. */
export const oneLine = (s: string, max = 200) => {
  const t = s
    .replace(/[\p{Cc}\p{Zl}\p{Zp}‎‏‪-‮⁦-⁩]+/gu, " ")
    .replace(/ {2,}/g, " ")
    .trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

const multiLine = (s: string) =>
  s
    .replace(/\r\n?/g, "\n")
    // Control characters other than the line break.
    .replace(/[\p{Cc}‎‏‪-‮⁦-⁩]/gu, (c) => (c === "\n" ? c : " "));

export function messageTitle(m: Message): string {
  if (m.trigger === "test") return "QuackUI test message";
  const name = oneLine(m.report?.name ?? "Report", 150);
  if (m.trigger === "failure") return `${name}: scheduled run failed`;
  if (m.trigger === "alert_notice") return `${name}: schedule needs attention`;
  // An alert message without data reads like any other.
  if (m.data?.alert) return `Alert: ${name}`;
  return name;
}

export type MessagePart = { kind: "line" | "note"; text: string };

const time = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

const isoDay = (s: string) => s.slice(0, 10);

/** The message in plain text, a line or paragraph at a time. */
export function messageParts(m: Message): MessagePart[] {
  const out: MessagePart[] = [];
  const line = (text: string) => out.push({ kind: "line", text: oneLine(text, 1000) });
  if (m.trigger === "test") {
    line("This is a test message from QuackUI. It holds no report data.");
    return out;
  }
  const report = m.report?.name ?? "Report";
  if (m.trigger === "failure") line(`The scheduled run of "${report}" failed.`);
  else if (m.trigger === "alert_notice") line(`A schedule of "${report}" needs attention.`);
  else line(`Report: ${report}`);
  if (m.schedule) line(`Schedule: ${m.schedule.name}`);
  if (m.run?.finishedAt) line(`Run finished: ${time(m.run.finishedAt)}`);
  if (m.incomplete) line("The run is incomplete.");
  const d = m.data;
  if (d) {
    for (const title of d.missing) line(`Missing block: ${title}`);
    for (const p of d.periods)
      line(`${p.field}: ${isoDay(p.start)} to ${isoDay(p.end)} (${p.timeZone})`);
    if (d.alert) {
      line(`Alert: ${d.alert.condition}`);
      line(`${d.alert.matchCount} ${d.alert.matchCount === 1 ? "value meets" : "values meet"} it`);
      for (const match of d.alert.matches) {
        const where = match.labels.map((l) => `${l.label}: ${l.value}`).join(", ");
        line(where ? `• ${where}: ${match.value}` : `• ${match.value}`);
      }
      const more = d.alert.matchCount - d.alert.matches.length;
      if (more > 0) line(`…and ${more} more`);
    }
    for (const n of d.notices) line(n);
  }
  for (const o of m.omitted) line(o);
  if (m.note) out.push({ kind: "note", text: multiLine(m.note) });
  return out;
}

export const escapeHtml = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

export const LINK_TEXT = "Open in QuackUI (sign-in needed)";

export function messageText(m: Message): string {
  const body = messageParts(m).map((p) => (p.kind === "note" ? `\n${p.text}\n` : p.text));
  return [...body, ...(m.link ? ["", `${LINK_TEXT}: ${m.link}`] : [])].join("\n");
}

export function messageHtml(m: Message): string {
  const body = messageParts(m).map((p) =>
    p.kind === "note"
      ? `<p style="white-space:pre-wrap;border-left:3px solid #ccc;padding-left:8px">${escapeHtml(p.text)}</p>`
      : `<p>${escapeHtml(p.text)}</p>`,
  );
  const link = m.link ? `<p><a href="${escapeHtml(m.link)}">${escapeHtml(LINK_TEXT)}</a></p>` : "";
  return `<!doctype html><html><body><h2>${escapeHtml(messageTitle(m))}</h2>${body.join("")}${link}</body></html>`;
}
