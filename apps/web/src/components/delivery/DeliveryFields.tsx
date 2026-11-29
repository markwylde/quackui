import {
  type Block,
  type DestinationSummary,
  isDataBlock,
  MAX_DELIVERY_BLOCKS,
  MAX_DELIVERY_NOTE,
} from "@quackui/shared";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useId } from "react";
import { Alert } from "@/components/ui/alert";
import { Field, fieldClass, Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { api } from "@/lib/api";
import { DESTINATIONS_KEY } from "@/lib/keys";
import { cn } from "@/lib/utils";
import { type DeliveryDraft, TYPE_LABEL } from "./delivery";

export const useDestinations = () =>
  useQuery({ queryKey: DESTINATIONS_KEY, queryFn: api.listDestinations });

export function Check({
  checked,
  onChange,
  disabled,
  children,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <label className="flex items-center gap-2">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="size-3.5 shrink-0 accent-[var(--color-ink)]"
      />
      <span className="min-w-0">{children}</span>
    </label>
  );
}

export type BlockChoice = { id: string; title: string };
export const blockChoices = (blocks: Block[], title: (b: Block) => string): BlockChoice[] =>
  blocks.filter(isDataBlock).map((b) => ({ id: b.id, title: title(b) }));

function BlockList({
  legend,
  blocks,
  chosen,
  onChange,
}: {
  legend: string;
  blocks: BlockChoice[];
  chosen: string[];
  onChange: (ids: string[]) => void;
}) {
  // A chosen block that has since left the report can still be unticked.
  const gone = chosen
    .filter((id) => !blocks.some((b) => b.id === id))
    .map((id) => ({ id, title: "A block no longer in the report" }));
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="pb-1 text-xs text-fg-3">{legend}</legend>
      {[...blocks, ...gone].map((b) => {
        const on = chosen.includes(b.id);
        return (
          <Check
            key={b.id}
            checked={on}
            disabled={!on && chosen.length >= MAX_DELIVERY_BLOCKS}
            onChange={(v) => onChange(v ? [...chosen, b.id] : chosen.filter((id) => id !== b.id))}
          >
            {b.title}
          </Check>
        );
      })}
    </fieldset>
  );
}

/** Where a delivery goes, what it carries and its note. */
export function DeliveryFields({
  draft,
  onChange,
  destinations,
  blocks,
}: {
  draft: DeliveryDraft;
  onChange: (d: DeliveryDraft) => void;
  destinations: DestinationSummary[];
  blocks: BlockChoice[];
}) {
  const ids = useId();
  const set = (patch: Partial<DeliveryDraft>) => onChange({ ...draft, ...patch });
  const content = (patch: Partial<DeliveryDraft["content"]>) =>
    set({ content: { ...draft.content, ...patch } });
  const type = destinations.find((d) => d.id === draft.destinationId)?.type;
  return (
    <div className="flex flex-col gap-3">
      <Field label="Destination" id={`${ids}-dest`}>
        <Select
          id={`${ids}-dest`}
          value={draft.destinationId}
          onChange={(e) => set({ destinationId: e.target.value })}
        >
          {destinations
            .filter((d) => d.enabled || d.id === draft.destinationId)
            .map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} ({TYPE_LABEL[d.type]}
                {d.enabled ? "" : ", disabled"})
              </option>
            ))}
        </Select>
      </Field>
      {type === "email" && (
        <Field
          label="Recipients"
          id={`${ids}-to`}
          hint="One address to a line, or apart by commas. Each gets their own message."
        >
          <textarea
            id={`${ids}-to`}
            rows={2}
            value={draft.recipients}
            onChange={(e) => set({ recipients: e.target.value })}
            className={cn(fieldClass, "h-auto py-1.5")}
          />
        </Field>
      )}
      {type === "slack" && (
        <Field
          label="Channel"
          id={`${ids}-channel`}
          hint="The QuackUI bot must be a member of the channel."
        >
          <Input
            id={`${ids}-channel`}
            value={draft.channel}
            placeholder="#sales"
            onChange={(e) => set({ channel: e.target.value })}
          />
        </Field>
      )}
      {(type === "email" || type === "slack") && (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-fg-2">Attach</span>
          <div className="flex flex-wrap gap-x-5 gap-y-1.5">
            <Check checked={draft.content.pdf} onChange={(pdf) => content({ pdf })}>
              PDF
            </Check>
            <Check checked={draft.content.xlsx} onChange={(xlsx) => content({ xlsx })}>
              Excel workbook
            </Check>
          </div>
          <BlockList
            legend="CSV of"
            blocks={blocks}
            chosen={draft.content.csv}
            onChange={(csv) => content({ csv })}
          />
        </div>
      )}
      {type === "webhook" && (
        <BlockList
          legend="Include the rows of"
          blocks={blocks}
          chosen={draft.content.data}
          onChange={(data) => content({ data })}
        />
      )}
      <Field label="Note (optional)" id={`${ids}-note`}>
        <textarea
          id={`${ids}-note`}
          rows={2}
          maxLength={MAX_DELIVERY_NOTE}
          value={draft.note}
          onChange={(e) => set({ note: e.target.value })}
          className={cn(fieldClass, "h-auto py-1.5")}
        />
      </Field>
    </div>
  );
}

/** Why nothing can be delivered yet: no destination, or a missing setting. */
export function DestinationsNotice({
  query,
}: {
  query: ReturnType<typeof useDestinations>;
}): ReactNode {
  if (query.isPending) return <p className="text-fg-3">Loading destinations…</p>;
  if (query.error) return <Alert>Couldn’t load the delivery destinations</Alert>;
  if (query.data.missingSettings.length)
    return (
      <Alert tone="warning" title="Delivery isn’t set up">
        This installation needs {query.data.missingSettings.join(" and ")}. Ask whoever runs it.
      </Alert>
    );
  if (!query.data.destinations.some((d) => d.enabled))
    return (
      <p className="text-fg-3">
        There are no destinations to send to. An admin can add one in File › Destinations.
      </p>
    );
  return null;
}

/** What row and column security mean for who gets data. */
export function RestrictedNotice({ conditional }: { conditional: boolean }) {
  return (
    <Alert tone="warning" title="This model’s data is restricted">
      {conditional
        ? "Only recipients who are QuackUI users with the same data access get alert messages. Slack, webhooks and everyone else get nothing."
        : "Only recipients who are QuackUI users with the same data access get files and data. Slack, webhooks and everyone else get a link only."}
    </Alert>
  );
}
