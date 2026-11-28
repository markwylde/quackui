import type { Delivery, DeliveryStatus, RunDetail } from "@quackui/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { RotateCw } from "lucide-react";
import { useState } from "react";
import { blockTitle } from "@/components/report/BlockView";
import { dateTime } from "@/components/runs/RunBits";
import { plural } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { ApiError, api } from "@/lib/api";
import { PaneEmpty } from "@/shell/Pane";
import {
  blockChoices,
  DeliveryFields,
  DestinationsNotice,
  RestrictedNotice,
  useDestinations,
} from "./DeliveryFields";
import {
  type DeliveryDraft,
  deliveryProblem,
  deliveryRequest,
  emptyDelivery,
  TYPE_LABEL,
} from "./delivery";

const STATUS: Record<DeliveryStatus, { label: string; tone: BadgeTone }> = {
  pending: { label: "Pending", tone: "blue" },
  delivered: { label: "Delivered", tone: "green" },
  failed: { label: "Failed", tone: "red" },
  cancelled: { label: "Cancelled", tone: "neutral" },
  not_sent: { label: "Not sent", tone: "neutral" },
};
const ATTEMPT: Record<Delivery["attempts"][number]["outcome"], string> = {
  sending: "Sending",
  delivered: "Delivered",
  retry: "Failed, will retry",
  failed: "Failed",
  cancelled: "Cancelled",
};

/** Why it was sent: "Schedule “Weekly”, alert" or "Sent by Ann". */
function origin(d: Delivery): string {
  if (d.trigger === "manual") return `Sent by ${d.sender?.displayName || "someone"}`;
  const what = {
    schedule: "",
    alert: ", alert",
    alert_notice: ", attention notice",
    failure: ", failure notice",
  }[d.trigger];
  return `Schedule “${d.schedule ?? "deleted"}”${what}`;
}

/** A run's delivery history, with Retry on what failed. */
export function DeliveryHistory({
  runId,
  historyKey,
  list,
  error,
}: {
  runId: string;
  historyKey: readonly unknown[];
  list: Delivery[] | undefined;
  error: unknown;
}) {
  const qc = useQueryClient();
  const retry = useMutation({
    mutationFn: (id: string) => api.retryDelivery(id),
    onSuccess: (deliveries) => qc.setQueryData(historyKey, deliveries),
  });
  if (error)
    return (
      <Alert className="m-2">
        {error instanceof ApiError ? error.message : "Couldn’t load the deliveries"}
      </Alert>
    );
  if (!list) return <PaneEmpty>Loading…</PaneEmpty>;
  if (!list.length) return <PaneEmpty>This run hasn’t been sent to anyone.</PaneEmpty>;
  return (
    <div className="text-xs">
      {retry.error && (
        <Alert className="m-2">
          {retry.error instanceof ApiError ? retry.error.message : "Couldn’t retry the delivery"}
        </Alert>
      )}
      <ul aria-label={`Deliveries of run ${runId}`} className="flex flex-col">
        {list.map((d) => {
          const target = d.target ?? d.destination.name;
          return (
            <li
              key={d.id}
              aria-label={`Delivery to ${target}`}
              className="flex items-start gap-3 border-b border-line-soft px-3 py-2"
            >
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="font-medium">{target}</span>
                  <Badge tone={STATUS[d.status].tone}>{STATUS[d.status].label}</Badge>
                  {d.mode === "link_only" && <Badge>Link only</Badge>}
                </span>
                <span className="text-fg-3">
                  {d.destination.name} ({TYPE_LABEL[d.destination.type]}) · {origin(d)} ·{" "}
                  {dateTime(d.createdAt)}
                </span>
                {d.reason && <span className="text-fg-2">{d.reason.message}</span>}
                {d.modeReason && <span className="text-fg-2">{d.modeReason.message}</span>}
                {d.omitted.map((o) => (
                  <span key={o} className="text-warn-fg">
                    {o}
                  </span>
                ))}
                {d.status === "pending" && d.nextAttemptAt && (
                  <span className="text-fg-3">Next try around {dateTime(d.nextAttemptAt)}</span>
                )}
                {d.attempts.length > 0 && (
                  <details className="text-fg-3">
                    <summary className="cursor-pointer">
                      {plural(d.attempts.length, "attempt")}
                    </summary>
                    <ol className="mt-1 flex flex-col gap-0.5 pl-4">
                      {d.attempts.map((a) => (
                        <li key={`${a.at}-${a.outcome}`}>
                          {dateTime(a.at)} · {ATTEMPT[a.outcome]}
                          {a.error && `: ${a.error.message}`}
                        </li>
                      ))}
                    </ol>
                  </details>
                )}
              </span>
              {d.status === "failed" && (
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={`Retry delivery to ${target}`}
                  disabled={retry.isPending}
                  onClick={() => retry.mutate(d.id)}
                >
                  <RotateCw /> Retry
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Sends a finished run to a destination now. */
export function SendDialog({
  run,
  label,
  onClose,
  onSent,
}: {
  run: RunDetail;
  label: (id: string) => string;
  onClose: () => void;
  onSent: (deliveries: Delivery[]) => void;
}) {
  const query = useDestinations();
  const destinations = query.data?.destinations.filter((d) => d.enabled) ?? [];
  const [edited, setDraft] = useState<DeliveryDraft | null>(null);
  const first = destinations[0];
  const draft = edited ?? (first ? emptyDelivery(first.id) : null);
  const destination = destinations.find((d) => d.id === draft?.destinationId);
  const problem = draft ? deliveryProblem(draft, destination) : "Choose a destination";
  const send = useMutation({
    mutationFn: () => {
      if (!draft || !destination) throw new Error("no destination");
      return api.sendRun(run.id, deliveryRequest(draft, destination.type));
    },
    onSuccess: (deliveries) => {
      onSent(deliveries);
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Send “${run.report.name}”`}
      description="Sends this run’s results as you see them, with a link that needs sign-in."
      wide
    >
      <form
        className="flex flex-col gap-3.5"
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate();
        }}
      >
        <DestinationsNotice query={query} />
        {draft && (
          <DeliveryFields
            draft={draft}
            onChange={setDraft}
            destinations={destinations}
            blocks={blockChoices(run.definition.blocks, (b) => blockTitle(b, label))}
          />
        )}
        {run.restricted && draft && <RestrictedNotice conditional={false} />}
        {send.error && (
          <Alert>
            {send.error instanceof ApiError ? send.error.message : "Couldn’t send the run"}
          </Alert>
        )}
        <DialogActions>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!!problem || send.isPending}>
            Send
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
