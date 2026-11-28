import type { DeliveryReason } from "@quackui/shared";

/** Why a delivery wasn't sent, or carried no data. Stored as a code; shown in words. */
const TEXT: Record<string, string> = {
  destination_removed: "The destination was deleted",
  destination_disabled: "The destination is disabled",
  destination_changed: "The destination was changed after this was queued",
  delivery_removed: "The delivery was removed from the schedule",
  delivery_changed: "The schedule's delivery was changed after this was queued",
  schedule_removed: "The schedule was deleted",
  schedule_changed: "The schedule was changed while the run was in progress",
  target_removed: "The recipient or channel was removed",
  domain_not_allowed: "The recipient's domain isn't allowed by the destination",
  owner_not_allowed: "The schedule's owner can no longer send this run",
  sender_not_allowed: "The sender can no longer send this run",
  recipient_not_eligible:
    "Row security is on for the model, and the recipient isn't a user allowed to read this run",
  recipient_not_allowed: "The recipient's account isn't allowed to read this run",
  failure_notice: "Failure notices carry no data",
  attention_notice: "Attention notices carry no data",
  alert_false: "The alert's condition wasn't met",
  alert_already_true: "The alert's condition was already met",
  alert_not_evaluated: "The alert couldn't be evaluated",
  interrupted: "QuackUI restarted while sending",
  run_unavailable: "The run's results aren't available",
};

/** A stored reason: a known code, or `code: message` from a failed send. */
export function reasonOf(stored: string | null): DeliveryReason | null {
  if (!stored) return null;
  const i = stored.indexOf(": ");
  if (i > 0) return { code: stored.slice(0, i), message: stored.slice(i + 2) };
  return { code: stored, message: TEXT[stored] ?? stored };
}

export const storedError = (category: string, message: string) => `${category}: ${message}`;
