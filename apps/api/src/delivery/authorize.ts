/**
 * The one authorization gate (design D3), run right before every attempt that sends anything.
 * It fails closed: anything that throws here stops the attempt.
 */
import type { DeliveryTrigger } from "@quackui/shared";
import type { SQL } from "bun";
import { dataRestricted } from "../access/columns.ts";
import { canEditSchedules, loadActor } from "../access/index.ts";
import { canViewRunData, type RunAccessRow } from "../access/rows.ts";
import { parseJson } from "../sources/repo.ts";
import { type DestinationRow, domainAllowed, emailConfigOf } from "./destinations.ts";

export type DeliveryRow = {
  id: string;
  run_id: string;
  trigger: DeliveryTrigger;
  schedule_delivery_id: string | null;
  schedule_delivery_revision: number | null;
  schedule_name: string | null;
  destination_id: string | null;
  destination_revision: number;
  destination_name: string;
  destination_type: "email" | "slack" | "webhook";
  target: string | null;
  content: unknown;
  note: string;
  sender_id: string | null;
  sender_name: string | null;
  status: string;
  tries: number;
  job_id: string | null;
};

export type Decision =
  | { kind: "data" }
  | { kind: "link_only"; reason: string }
  | { kind: "cancel"; reason: string };

const cancel = (reason: string): Decision => ({ kind: "cancel", reason });
const linkOnly = (reason: string): Decision => ({ kind: "link_only", reason });

/** The user a delivery acts as: the sender, or the run's owner. */
export const actorOf = (d: DeliveryRow, run: { run_as: string | null }) =>
  d.trigger === "manual" ? d.sender_id : run.run_as;

/** An address that is a QuackUI account's, and whether that account may get the run's data. */
async function recipientAccount(
  sql: SQL,
  issuer: string | null,
  address: string,
  run: RunAccessRow,
): Promise<"none" | "eligible" | "not_eligible"> {
  const [u]: { id: string }[] = await sql`SELECT id FROM users WHERE email = ${address}`;
  if (!u) return "none";
  const actor = await loadActor(sql, u.id);
  if (!actor?.active) return "not_eligible";
  // A linked account's address must also be the one its provider last verified. With no link to
  // the current provider (it changed, or single sign-on is off), the earlier links still count.
  const links: { current: boolean; matches: boolean | null }[] = await sql`
    SELECT issuer IS NOT DISTINCT FROM ${issuer}::text AS current,
      verified_email = ${address}::citext AS matches
    FROM user_identities WHERE user_id = ${u.id}`;
  const current = links.filter((l) => l.current);
  if ((current.length ? current : links).some((l) => l.matches !== true)) return "not_eligible";
  return (await canViewRunData(sql, actor, run)) ? "eligible" : "not_eligible";
}

export async function authorizeAttempt(
  sql: SQL,
  issuer: string | null,
  d: DeliveryRow,
  destination: DestinationRow | null,
): Promise<Decision> {
  // 1. What was asked for still stands.
  if (!destination) return cancel("destination_removed");
  if (!destination.enabled) return cancel("destination_disabled");
  if (destination.revision !== d.destination_revision) return cancel("destination_changed");
  if (d.schedule_delivery_id) {
    const [s]: { revision: number; recipients: unknown; channel: string | null }[] = await sql`
      SELECT revision, recipients, channel FROM schedule_deliveries
      WHERE id = ${d.schedule_delivery_id}`;
    if (!s) return cancel("delivery_removed");
    if (s.revision !== d.schedule_delivery_revision) return cancel("delivery_changed");
    const recipients = (parseJson<string[]>(s.recipients) ?? []) as string[];
    const recorded =
      destination.type === "email"
        ? recipients.includes(d.target ?? "")
        : destination.type === "slack"
          ? s.channel === d.target
          : d.target === null;
    if (!recorded) return cancel("target_removed");
  } else if (d.trigger !== "manual") return cancel("delivery_removed");
  if (destination.type === "email" && !domainAllowed(emailConfigOf(destination), d.target ?? ""))
    return cancel("domain_not_allowed");

  // 2. The actor may still send it. Failure notices hold no run data and need no actor.
  const [run]: (RunAccessRow & { run_as: string | null })[] = await sql`
    SELECT id, report_id, model_id, access_key, run_as FROM report_runs WHERE id = ${d.run_id}`;
  if (!run) return cancel("run_unavailable");
  if (d.trigger === "failure") return linkOnly("failure_notice");
  const actor = await loadActor(sql, actorOf(d, run));
  const allowed =
    !!actor &&
    (await canEditSchedules(sql, actor.id, run.report_id)) &&
    (await canViewRunData(sql, actor, run));
  if (!allowed) return cancel(d.trigger === "manual" ? "sender_not_allowed" : "owner_not_allowed");

  // 3. What this target may be told.
  const account =
    destination.type === "email"
      ? await recipientAccount(sql, issuer, d.target ?? "", run)
      : "none";
  const restricted = await dataRestricted(sql, run.model_id);
  const eligible = account === "eligible";
  const conditional = d.trigger === "alert" || d.trigger === "alert_notice";
  // On a secured model the arrival of an alert alone would disclose its outcome.
  if (restricted && conditional && !eligible) return cancel("recipient_not_eligible");
  if (d.trigger === "alert_notice") return linkOnly("attention_notice");
  if (eligible) return { kind: "data" };
  if (restricted) return linkOnly("recipient_not_eligible");
  if (account === "not_eligible") return linkOnly("recipient_not_allowed");
  return { kind: "data" };
}
