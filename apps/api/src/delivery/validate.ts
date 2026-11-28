import {
  type DeliveryContent,
  isDataBlock,
  type ReportDefinition,
  type ScheduleDeliveryRequestSchema,
  type SendRunRequestSchema,
} from "@quackui/shared";
import type { SQL } from "bun";
import type { z } from "zod";
import { HttpError } from "../http.ts";
import { type DestinationRow, domainAllowed, emailConfigOf } from "./destinations.ts";

const invalid = (message: string) => new HttpError(400, "invalid_delivery", message);

export type CheckedDelivery = {
  destinationId: string;
  recipients: string[];
  channel: string | null;
  content: DeliveryContent;
  note: string;
};

type Requested =
  | z.output<typeof SendRunRequestSchema>
  | z.output<typeof ScheduleDeliveryRequestSchema>;

/**
 * A delivery as it would be stored, or a refusal. `kept` is the stored delivery it edits: what
 * it already has (a destination since disabled, a recipient no longer allowed, a block since
 * removed) may stay: every attempt is checked again before it sends.
 */
export async function checkDelivery(
  tx: SQL,
  publicUrl: string | undefined,
  def: ReportDefinition,
  req: Requested,
  kept: CheckedDelivery | null,
): Promise<{ destination: DestinationRow; delivery: CheckedDelivery }> {
  if (!publicUrl && !kept)
    throw invalid("Deliveries need QUACKUI_PUBLIC_URL, so that messages can link to QuackUI");
  const [d]: DestinationRow[] = await tx`
    SELECT id, type, name::text AS name, enabled, config, secrets, revision, created_at, updated_at
    FROM delivery_destinations WHERE id = ${req.destinationId} FOR SHARE`;
  if (!d) throw invalid("The destination no longer exists");
  if (!d.enabled && kept?.destinationId !== d.id)
    throw invalid(`The destination "${d.name}" is disabled`);

  const recipients = [...new Set(req.recipients)];
  const { content } = req;
  if (d.type === "email") {
    if (!recipients.length) throw invalid("Enter at least one email address");
    const config = emailConfigOf(d);
    const known = kept?.destinationId === d.id ? kept.recipients : [];
    const refused = recipients.filter((r) => !known.includes(r) && !domainAllowed(config, r));
    if (refused.length) throw invalid(`"${d.name}" doesn't allow sending to ${refused.join(", ")}`);
  } else if (recipients.length) throw invalid("Only email deliveries have recipients");
  if (d.type === "slack" ? !req.channel : req.channel)
    throw invalid(
      d.type === "slack" ? "Enter a Slack channel" : "Only Slack deliveries have a channel",
    );
  if (d.type === "webhook" && (content.pdf || content.xlsx || content.csv.length))
    throw invalid("Webhooks can't carry files");
  if (d.type !== "webhook" && content.data.length)
    throw invalid("Only webhooks carry rows in the message");

  const csv = [...new Set(content.csv)];
  const data = [...new Set(content.data)];
  const had = new Set([...(kept?.content.csv ?? []), ...(kept?.content.data ?? [])]);
  for (const id of [...csv, ...data])
    if (!had.has(id) && !def.blocks.some((b) => b.id === id && isDataBlock(b)))
      throw invalid("A chosen block isn't in the report");
  return {
    destination: d,
    delivery: {
      destinationId: d.id,
      recipients,
      channel: req.channel,
      content: { pdf: content.pdf, xlsx: content.xlsx, csv, data },
      note: req.note,
    },
  };
}
