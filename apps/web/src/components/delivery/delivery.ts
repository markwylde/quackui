import type {
  Alert,
  AlertNumber,
  AlertOp,
  DeliveryContent,
  DestinationSummary,
  DestinationType,
  ScheduleDelivery,
  SendRunRequest,
} from "@quackui/shared";
import { localId } from "@/lib/id";

export const TYPE_LABEL: Record<DestinationType, string> = {
  email: "Email",
  slack: "Slack",
  webhook: "Webhook",
};

/** A delivery as it is being edited. */
export type DeliveryDraft = {
  key: string;
  /** The stored delivery it edits. */
  id?: string;
  destinationId: string;
  /** Addresses as typed, apart by commas, spaces or lines. */
  recipients: string;
  channel: string;
  content: DeliveryContent;
  note: string;
  failureNotices: boolean;
};

export const emptyDelivery = (destinationId: string): DeliveryDraft => ({
  key: localId(),
  destinationId,
  recipients: "",
  channel: "",
  content: { pdf: false, xlsx: false, csv: [], data: [] },
  note: "",
  failureNotices: false,
});

export const draftOf = (d: ScheduleDelivery): DeliveryDraft => ({
  key: d.id,
  id: d.id,
  destinationId: d.destination.id,
  recipients: d.recipients.join("\n"),
  channel: d.channel ?? "",
  content: d.content,
  note: d.note,
  failureNotices: d.failureNotices,
});

const addresses = (text: string) => text.split(/[\s,;]+/).filter(Boolean);

/** What to send for a draft: only what its destination's type uses. */
export function deliveryRequest(d: DeliveryDraft, type: DestinationType): SendRunRequest {
  const files = type !== "webhook";
  return {
    destinationId: d.destinationId,
    recipients: type === "email" ? addresses(d.recipients) : [],
    channel: type === "slack" ? d.channel.trim() : null,
    content: {
      pdf: files && d.content.pdf,
      xlsx: files && d.content.xlsx,
      csv: files ? d.content.csv : [],
      data: files ? [] : d.content.data,
    },
    note: d.note,
  };
}

/** Why a draft can't be sent yet, or null. The server has the last word. */
export function deliveryProblem(
  d: DeliveryDraft,
  destination: DestinationSummary | undefined,
): string | null {
  if (!destination) return "Choose a destination";
  if (destination.type === "email" && !addresses(d.recipients).length)
    return "Enter at least one email address";
  if (destination.type === "slack" && !d.channel.trim()) return "Enter a Slack channel";
  return null;
}

/** An alert as it is being edited: its numbers as typed. */
export type AlertDraft = {
  blockId: string;
  measure: string;
  op: AlertOp;
  values: [string, string];
  mode: Alert["mode"];
};

export const alertDraftOf = (a: Alert): AlertDraft => ({
  blockId: a.blockId,
  measure: a.measure,
  op: a.op,
  values: [String(a.values[0] ?? ""), String(a.values[1] ?? "")],
  mode: a.mode,
});

export const takesTwo = (op: AlertOp) => op === "between" || op === "not_between";

/** A typed number: as a number when that is exact, else as its decimal text. */
function alertNumber(text: string): AlertNumber | null {
  const t = text.trim();
  if (!t || !Number.isFinite(Number(t))) return null;
  return String(Number(t)) === t ? Number(t) : t;
}

/** The alert to save, or null while it is incomplete. */
export function alertOf(d: AlertDraft): Alert | null {
  const values = d.values.slice(0, takesTwo(d.op) ? 2 : 1).map(alertNumber);
  if (!d.blockId || !d.measure || values.some((v) => v === null)) return null;
  return {
    blockId: d.blockId,
    measure: d.measure,
    op: d.op,
    values: values as AlertNumber[],
    mode: d.mode,
  };
}
