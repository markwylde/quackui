import { reportFieldIndex, validateAnswer } from "@quackui/report";
import type {
  FilterValue,
  ModelDefinition,
  ReportDefinition,
  RunAnswers,
  Schedule,
  ScheduleRequest,
} from "@quackui/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { useDestinations } from "@/components/delivery/DeliveryFields";
import {
  type AlertDraft,
  alertDraftOf,
  alertOf,
  type DeliveryDraft,
  deliveryProblem,
  deliveryRequest,
  draftOf,
} from "@/components/delivery/delivery";
import { AlertSection, DeliveriesSection } from "@/components/delivery/ScheduleDelivery";
import { ValuesInput } from "@/components/report/filters";
import { DAYS, type Frequency, fromCron, timeZones, toCron } from "@/components/runs/cron";
import { dateTime } from "@/components/runs/RunBits";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ApiError, api } from "@/lib/api";
import { schedulesKey } from "@/lib/keys";
import { useShell } from "@/shell/context";

const KINDS: { value: Frequency["kind"]; label: string }[] = [
  { value: "hourly", label: "Every hour" },
  { value: "daily", label: "Every day" },
  { value: "weekdays", label: "Weekdays (Mon–Fri)" },
  { value: "weekly", label: "Once a week" },
  { value: "custom", label: "Custom (cron)" },
];

function changeKind(f: Frequency, kind: Frequency["kind"]): Frequency {
  const time = "time" in f ? f.time : "07:00";
  switch (kind) {
    case "hourly":
      return { kind, minute: 0 };
    case "daily":
    case "weekdays":
      return { kind, time };
    case "weekly":
      return { kind, day: 1, time };
    case "custom":
      return { kind, cron: toCron(f) };
  }
}

/** What saving someone else's schedule does. */
export const ownershipNote = (s: Schedule) =>
  `Saving makes you its owner: it will run as you, with your access, instead of as ${s.owner?.displayName ?? "its previous owner"}. Its runs will use your data access, including your row security, so they may show different rows.${
    s.deliveries?.length || s.alert ? " So will its alert and what it delivers." : ""
  }`;

/** The next turns of a cron, asked of the server as the editor types. */
function useNextRuns(cron: string, timezone: string) {
  const [debounced, setDebounced] = useState({ cron, timezone });
  useEffect(() => {
    const t = setTimeout(() => setDebounced({ cron, timezone }), 300);
    return () => clearTimeout(t);
  }, [cron, timezone]);
  return useQuery({
    queryKey: ["schedule-preview", debounced.cron, debounced.timezone],
    queryFn: () => api.previewSchedule(debounced.cron, debounced.timezone),
    enabled: !!debounced.cron.trim(),
    retry: false,
  });
}

/** Add or edit a schedule: how often, with which prompt answers, and what it delivers. */
export function ScheduleDialog({
  reportId,
  modelId,
  def,
  model,
  editing,
  restricted,
  onClose,
}: {
  reportId: string;
  modelId: string;
  def: ReportDefinition;
  model: ModelDefinition;
  editing: Schedule | "new";
  /** Row security is on for the report's model. */
  restricted: boolean;
  onClose: () => void;
}) {
  const ids = useId();
  const { user } = useShell();
  const zones = timeZones();
  const start = editing === "new" ? null : editing;
  const takesOver = !!start && start.owner?.id !== user.id;
  const [name, setName] = useState(start?.name ?? "");
  const [freq, setFreq] = useState<Frequency>(
    start ? fromCron(start.cron) : { kind: "daily", time: "07:00" },
  );
  const [timezone, setTimezone] = useState(start?.timezone ?? zones.current);
  const [enabled, setEnabled] = useState(start?.enabled ?? true);
  const [answers, setAnswers] = useState<RunAnswers>(start?.answers ?? {});
  const [storedDeliveries] = useState<DeliveryDraft[]>(() =>
    (start?.deliveries ?? []).map(draftOf),
  );
  const [deliveries, setDeliveries] = useState(storedDeliveries);
  const [storedAlert] = useState<AlertDraft | null>(() =>
    start?.alert ? alertDraftOf(start.alert) : null,
  );
  const [alert, setAlert] = useState(storedAlert);
  const newDeliveries = deliveries !== storedDeliveries;
  const newAlert = alert !== storedAlert;
  const destinations = useDestinations().data?.destinations ?? [];
  const destinationOf = (d: DeliveryDraft) => destinations.find((x) => x.id === d.destinationId);
  const cron = toCron(freq);
  const next = useNextRuns(cron, timezone);
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: () => {
      const body: ScheduleRequest = { name, cron, timezone, enabled, answers };
      // What wasn't touched is left out, so the stored deliveries and alert stay as they are.
      if (newDeliveries)
        body.deliveries = deliveries.map((d) => ({
          ...(d.id ? { id: d.id } : {}),
          ...deliveryRequest(d, destinationOf(d)?.type ?? "webhook"),
          failureNotices: d.failureNotices,
        }));
      if (newAlert) body.alert = alert ? alertOf(alert) : null;
      return start ? api.updateSchedule(start.id, body) : api.createSchedule(reportId, body);
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: schedulesKey(reportId) });
      onClose();
    },
  });
  const fields = reportFieldIndex(model, def);
  const prompts = def.filters.filter((f) => f.prompt);
  const badAnswer = prompts.some((f) => {
    const v = answers[f.id];
    return Array.isArray(v) && v.length > 0 && !!validateAnswer(f, v, model, def);
  });

  const label = (id: string) => fields.get(id)?.label ?? id;
  const badDelivery =
    (newDeliveries && deliveries.some((d) => deliveryProblem(d, destinationOf(d)))) ||
    ((newAlert || newDeliveries) && !!alert && (!alertOf(alert) || !deliveries.length));

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={start ? `Edit “${start.name}”` : "New schedule"}
      description="Runs the report at these times with these answers. Each run is kept in Runs."
      wide
    >
      <form
        className="flex flex-col gap-3.5"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <div className="flex flex-col gap-1">
          <label htmlFor={`${ids}-name`} className="text-xs font-medium text-fg-2">
            Name
          </label>
          <Input
            id={`${ids}-name`}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={100}
            placeholder="Monday morning"
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label htmlFor={`${ids}-kind`} className="text-xs font-medium text-fg-2">
              Runs
            </label>
            <Select
              id={`${ids}-kind`}
              value={freq.kind}
              onChange={(e) => setFreq(changeKind(freq, e.target.value as Frequency["kind"]))}
            >
              {KINDS.map((k) => (
                <option key={k.value} value={k.value}>
                  {k.label}
                </option>
              ))}
            </Select>
          </div>
          {freq.kind === "weekly" && (
            <div className="flex flex-col gap-1">
              <label htmlFor={`${ids}-day`} className="text-xs font-medium text-fg-2">
                On
              </label>
              <Select
                id={`${ids}-day`}
                value={freq.day}
                onChange={(e) => setFreq({ ...freq, day: Number(e.target.value) })}
              >
                {DAYS.map((d, i) => (
                  <option key={d} value={i}>
                    {d}
                  </option>
                ))}
              </Select>
            </div>
          )}
          {"time" in freq && (
            <div className="flex flex-col gap-1">
              <label htmlFor={`${ids}-time`} className="text-xs font-medium text-fg-2">
                At
              </label>
              <Input
                id={`${ids}-time`}
                type="time"
                value={freq.time}
                onChange={(e) => setFreq({ ...freq, time: e.target.value || "00:00" })}
                required
              />
            </div>
          )}
          {freq.kind === "hourly" && (
            <div className="flex flex-col gap-1">
              <label htmlFor={`${ids}-minute`} className="text-xs font-medium text-fg-2">
                Minutes past the hour
              </label>
              <Input
                id={`${ids}-minute`}
                type="number"
                min={0}
                max={59}
                value={freq.minute}
                onChange={(e) =>
                  setFreq({
                    kind: "hourly",
                    minute: Math.max(0, Math.min(59, Number(e.target.value))),
                  })
                }
              />
            </div>
          )}
          {freq.kind === "custom" && (
            <div className="flex flex-col gap-1">
              <label htmlFor={`${ids}-cron`} className="text-xs font-medium text-fg-2">
                Cron expression
              </label>
              <Input
                id={`${ids}-cron`}
                value={freq.cron}
                onChange={(e) => setFreq({ kind: "custom", cron: e.target.value })}
                className="font-mono"
                placeholder="0 7 * * 1-5"
                required
              />
            </div>
          )}
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${ids}-tz`} className="text-xs font-medium text-fg-2">
            Time zone
          </label>
          <Select id={`${ids}-tz`} value={timezone} onChange={(e) => setTimezone(e.target.value)}>
            {(zones.all.includes(timezone) ? zones.all : [timezone, ...zones.all]).map((z) => (
              <option key={z} value={z}>
                {z.replaceAll("_", " ")}
              </option>
            ))}
          </Select>
          <p className="text-xs text-fg-3">
            This zone also decides period dates, such as “today” or “previous month”, in each run.
          </p>
        </div>

        <section aria-label="Next runs" className="border border-line-soft bg-canvas px-3 py-2">
          <p className="text-xs font-medium text-fg-2">
            Next runs <span className="font-mono font-normal text-fg-4">({cron})</span>
          </p>
          {next.error ? (
            <p role="alert" className="mt-1 text-bad">
              {next.error instanceof ApiError ? next.error.message : "This schedule isn't valid"}
            </p>
          ) : next.data ? (
            <ul className="mt-1 flex flex-col gap-0.5">
              {next.data.slice(0, 3).map((n) => (
                <li key={n}>{dateTime(n)}</li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-fg-3">Working out the next runs…</p>
          )}
        </section>

        {prompts.length > 0 && (
          <fieldset className="flex flex-col gap-2.5">
            <legend className="pb-1 text-xs font-medium text-fg-2">Prompt answers</legend>
            {prompts.map((f) => {
              const field = fields.get(f.field);
              if (!field) return null;
              const a = answers[f.id];
              const values: FilterValue[] = a === null ? [] : (a ?? f.values ?? []);
              const lbl = f.prompt?.label ?? field.label;
              return (
                <div key={f.id} className="flex flex-col gap-1">
                  <span className="text-xs text-fg-3">
                    {lbl}
                    {f.prompt?.required ? " (required)" : ""}
                    {!a && f.values?.length ? " · uses the default when left empty" : ""}
                  </span>
                  <ValuesInput
                    modelId={modelId}
                    field={{ ...field, label: lbl }}
                    op={f.op}
                    values={values}
                    timeZone={timezone}
                    onChange={(v) => {
                      const nextAnswers = { ...answers };
                      if (v.length) nextAnswers[f.id] = v;
                      else delete nextAnswers[f.id];
                      setAnswers(nextAnswers);
                    }}
                  />
                </div>
              );
            })}
          </fieldset>
        )}

        <DeliveriesSection
          deliveries={deliveries}
          onChange={setDeliveries}
          def={def}
          label={label}
          conditional={!!alert}
          restricted={restricted}
        />
        <AlertSection
          alert={alert}
          onChange={setAlert}
          def={def}
          fields={fields}
          label={label}
          problem={start?.alertProblem ?? null}
          hasDeliveries={deliveries.length > 0}
        />

        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            className="size-3.5 accent-[var(--color-ink)]"
          />
          Enabled
        </label>

        {takesOver && start && (
          <Alert tone="warning" title="Ownership will change">
            {ownershipNote(start)}
          </Alert>
        )}
        {save.error && (
          <Alert>
            {save.error instanceof ApiError ? save.error.message : "Could not save the schedule"}
          </Alert>
        )}
        <DialogActions>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={!name.trim() || badAnswer || badDelivery || save.isPending}
          >
            {start ? "Save schedule" : "Add schedule"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
