import { ALERT_OP_TEXT, alertMeasures, type FieldIndex } from "@quackui/report";
import {
  ALERT_OPS,
  type AlertOp,
  isDataBlock,
  MAX_DELIVERIES,
  type ReportDefinition,
} from "@quackui/shared";
import { Plus, Trash2 } from "lucide-react";
import { useId } from "react";
import { blockTitle } from "@/components/report/BlockView";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import {
  blockChoices,
  Check,
  DeliveryFields,
  DestinationsNotice,
  RestrictedNotice,
  useDestinations,
} from "./DeliveryFields";
import {
  type AlertDraft,
  type DeliveryDraft,
  emptyDelivery,
  TYPE_LABEL,
  takesTwo,
} from "./delivery";

const heading = "text-xs font-semibold text-fg-2";

/** A schedule's deliveries: where each run's results go. */
export function DeliveriesSection({
  deliveries,
  onChange,
  def,
  label,
  conditional,
  restricted,
}: {
  deliveries: DeliveryDraft[];
  onChange: (d: DeliveryDraft[]) => void;
  def: ReportDefinition;
  label: (id: string) => string;
  conditional: boolean;
  restricted: boolean;
}) {
  const query = useDestinations();
  const destinations = query.data?.destinations ?? [];
  const first = destinations.find((d) => d.enabled);
  const blocks = blockChoices(def.blocks, (b) => blockTitle(b, label));
  return (
    <section aria-label="Deliveries" className="flex flex-col gap-2.5">
      <h3 className={heading}>Deliver the results</h3>
      <DestinationsNotice query={query} />
      {deliveries.map((d, i) => {
        const to = destinations.find((x) => x.id === d.destinationId);
        const name = `Delivery ${i + 1}`;
        return (
          <fieldset
            key={d.key}
            aria-label={name}
            className="flex flex-col gap-3 border border-line-soft bg-canvas p-3"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium">
                {name}
                {to && <span className="font-normal text-fg-3"> · {TYPE_LABEL[to.type]}</span>}
              </span>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label={`Remove delivery ${i + 1}`}
                onClick={() => onChange(deliveries.filter((x) => x.key !== d.key))}
              >
                <Trash2 />
              </Button>
            </div>
            {destinations.length > 0 && (
              <DeliveryFields
                draft={d}
                onChange={(next) => onChange(deliveries.map((x) => (x.key === d.key ? next : x)))}
                destinations={destinations}
                blocks={blocks}
              />
            )}
            <Check
              checked={d.failureNotices}
              onChange={(failureNotices) =>
                onChange(deliveries.map((x) => (x.key === d.key ? { ...x, failureNotices } : x)))
              }
            >
              Tell them when a run fails or its alert can’t be checked
            </Check>
          </fieldset>
        );
      })}
      {first && deliveries.length < MAX_DELIVERIES && (
        <div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onChange([...deliveries, emptyDelivery(first.id)])}
          >
            <Plus /> Add delivery
          </Button>
        </div>
      )}
      {restricted && deliveries.length > 0 && <RestrictedNotice conditional={conditional} />}
    </section>
  );
}

/** A schedule's alert: send only when a value meets a condition. */
export function AlertSection({
  alert,
  onChange,
  def,
  fields,
  label,
  problem,
  hasDeliveries,
}: {
  alert: AlertDraft | null;
  onChange: (a: AlertDraft | null) => void;
  def: ReportDefinition;
  fields: FieldIndex;
  label: (id: string) => string;
  problem: string | null;
  hasDeliveries: boolean;
}) {
  const ids = useId();
  const options = def.blocks
    .filter(isDataBlock)
    .map((block) => ({ block, measures: alertMeasures(block, fields) }))
    .filter((o) => o.measures.length);
  const measuresOf = (id: string) => options.find((o) => o.block.id === id)?.measures ?? [];
  const start = (blockId: string): AlertDraft => ({
    blockId,
    measure: measuresOf(blockId)[0] ?? "",
    op: "gt",
    values: ["", ""],
    mode: "on_change",
  });
  const first = options[0]?.block.id;
  const set = (patch: Partial<AlertDraft>) => alert && onChange({ ...alert, ...patch });
  const value = (i: 0 | 1, text: string) => {
    if (!alert) return;
    const values: [string, string] = [...alert.values];
    values[i] = text;
    set({ values });
  };
  return (
    <section aria-label="Alert" className="flex flex-col gap-2.5">
      <h3 className={heading}>Alert</h3>
      <Check
        checked={!!alert}
        disabled={!alert && !first}
        onChange={(on) => onChange(on && first ? start(first) : null)}
      >
        Send only when a value meets a condition
      </Check>
      {!first && !alert && (
        <p className="text-xs text-fg-3">No block of this report shows a number to watch.</p>
      )}
      {alert && (
        <div className="flex flex-col gap-3 border border-line-soft bg-canvas p-3">
          {problem && <Alert tone="warning">{problem}</Alert>}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Block" id={`${ids}-block`}>
              <Select
                id={`${ids}-block`}
                value={alert.blockId}
                onChange={(e) =>
                  set({ blockId: e.target.value, measure: measuresOf(e.target.value)[0] ?? "" })
                }
              >
                {!options.some((o) => o.block.id === alert.blockId) && (
                  <option value={alert.blockId}>No longer available</option>
                )}
                {options.map((o) => (
                  <option key={o.block.id} value={o.block.id}>
                    {blockTitle(o.block, label)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Measure" id={`${ids}-measure`}>
              <Select
                id={`${ids}-measure`}
                value={alert.measure}
                onChange={(e) => set({ measure: e.target.value })}
              >
                {!measuresOf(alert.blockId).includes(alert.measure) && (
                  <option value={alert.measure}>No longer available</option>
                )}
                {measuresOf(alert.blockId).map((m) => (
                  <option key={m} value={m}>
                    {label(m)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Condition" id={`${ids}-op`}>
              <Select
                id={`${ids}-op`}
                value={alert.op}
                onChange={(e) => set({ op: e.target.value as AlertOp })}
              >
                {ALERT_OPS.map((op) => (
                  <option key={op} value={op}>
                    Is {ALERT_OP_TEXT[op]}
                  </option>
                ))}
              </Select>
            </Field>
            <div className="grid auto-cols-fr grid-flow-col gap-2">
              <Field label={takesTwo(alert.op) ? "From" : "Value"} id={`${ids}-a`}>
                <Input
                  id={`${ids}-a`}
                  inputMode="decimal"
                  value={alert.values[0]}
                  onChange={(e) => value(0, e.target.value)}
                />
              </Field>
              {takesTwo(alert.op) && (
                <Field label="To" id={`${ids}-b`}>
                  <Input
                    id={`${ids}-b`}
                    inputMode="decimal"
                    value={alert.values[1]}
                    onChange={(e) => value(1, e.target.value)}
                  />
                </Field>
              )}
            </div>
          </div>
          <Field
            label="Send"
            id={`${ids}-mode`}
            hint={
              alert.mode === "on_change"
                ? "Saving the report or this schedule’s alert or answers starts afresh, so a condition that is still met sends again."
                : undefined
            }
          >
            <Select
              id={`${ids}-mode`}
              value={alert.mode}
              onChange={(e) => set({ mode: e.target.value as AlertDraft["mode"] })}
            >
              <option value="on_change">When it becomes met</option>
              <option value="every_time">Every time it is met</option>
            </Select>
          </Field>
          {!hasDeliveries && (
            <p className="text-xs text-warn-fg">Add a delivery for the alert to send to.</p>
          )}
        </div>
      )}
    </section>
  );
}
