import {
  isActiveRun,
  type ModelDefinition,
  type ReportDefinition,
  type ReportDetail,
  type Schedule,
} from "@quackui/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { askToDelete, useDecisions } from "@/browser/decisions";
import { ScheduleAlert } from "@/components/delivery/AlertState";
import { VersionsList } from "@/components/report/VersionsList";
import { describeCron } from "@/components/runs/cron";
import { dateTime, formatDuration, RunStatusBadge, triggerText } from "@/components/runs/RunBits";
import { ownershipNote, ScheduleDialog } from "@/components/runs/ScheduleDialog";
import { plural, when } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ApiError, api } from "@/lib/api";
import { RUNS_KEY, schedulesKey } from "@/lib/keys";
import { cn } from "@/lib/utils";
import { useShell } from "@/shell/context";
import { PaneEmpty, PaneSlot } from "@/shell/Pane";
import { useDoc } from "@/shell/slots";

export type BottomTab = "history" | "schedules" | "versions";

const OWNER_CANT_RUN =
  "Its owner is disabled or can no longer edit this report’s schedules, so its runs fail. Saving it makes you the owner.";

/** A report's runs, schedules and versions, docked below the page in both Reading and Editing. */
export function ReportBottomPane({
  report,
  dirty,
  reportId,
  reportName,
  modelId,
  def,
  model,
  canEdit,
  tab,
  onTab,
}: {
  report: ReportDetail;
  /** The builder has unsaved changes. */
  dirty: boolean;
  reportId: string;
  reportName: string;
  modelId: string;
  def: ReportDefinition;
  model: ModelDefinition;
  canEdit: boolean;
  tab: BottomTab;
  onTab: (t: BottomTab) => void;
}) {
  const doc = useDoc();
  const runs = useQuery({
    queryKey: [...RUNS_KEY, { reportId, limit: 10 }],
    queryFn: () => api.listRuns({ reportId, limit: 10 }),
    refetchInterval: (q) =>
      doc.active && q.state.data?.runs.some((r) => isActiveRun(r.status)) ? 2000 : false,
  });
  const schedules = useQuery({
    queryKey: schedulesKey(reportId),
    queryFn: () => api.listSchedules(reportId),
  });
  const failed =
    runs.data?.runs.filter((r) => r.status === "failed" || r.status === "partial").length ?? 0;
  return (
    <PaneSlot
      side="bottom"
      tab={tab}
      onTab={(t) => onTab(t as BottomTab)}
      tabs={[
        {
          id: "history",
          label: "History",
          count: runs.data?.runs.length,
          alert: failed > 0,
          content: (
            <HistoryList reportId={reportId} runs={runs.data?.runs} loading={runs.isPending} />
          ),
        },
        {
          id: "schedules",
          label: "Schedules",
          count: schedules.data?.schedules.length,
          content: (
            <ScheduleList
              reportId={reportId}
              reportName={reportName}
              modelId={modelId}
              def={def}
              model={model}
              canEdit={canEdit}
              list={schedules.data?.schedules}
              restricted={schedules.data?.restricted ?? false}
              loading={schedules.isPending}
            />
          ),
        },
        ...(canEdit
          ? [
              {
                id: "versions",
                label: "Versions",
                content: <VersionsList report={report} model={model} dirty={dirty} />,
              },
            ]
          : []),
      ]}
    />
  );
}

const grid =
  "grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center gap-x-2 @min-[360px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_48px] @min-[540px]:grid-cols-[minmax(90px,1fr)_minmax(0,1.5fr)_minmax(90px,1fr)_48px]";

function HistoryList({
  reportId,
  runs,
  loading,
}: {
  reportId: string;
  runs: Awaited<ReturnType<typeof api.listRuns>>["runs"] | undefined;
  loading: boolean;
}) {
  const shell = useShell();
  if (loading) return <PaneEmpty>Loading…</PaneEmpty>;
  if (!runs?.length)
    return <PaneEmpty>Never run. Run now keeps a snapshot of the results here.</PaneEmpty>;
  return (
    <div className="@container text-xs">
      <div className={`${grid} sticky top-0 bg-chrome px-3 py-2 font-semibold text-fg-2`}>
        <span>Status</span>
        <span className="@max-[540px]:hidden">Started by</span>
        <span>Queued</span>
        <span className="text-right @max-[360px]:hidden">Took</span>
      </div>
      {runs.map((r) => (
        <button
          key={r.id}
          type="button"
          onClick={() => shell.openDoc({ kind: "run", ref: r.id }, "read")}
          aria-label={`Open run queued ${dateTime(r.queuedAt)}`}
          className={`${grid} w-full border-t border-line-soft px-3 py-[9px] text-left hover:bg-hover`}
        >
          <span>
            <RunStatusBadge status={r.status} />
          </span>
          <span className="truncate text-fg-2 @max-[540px]:hidden">{triggerText(r)}</span>
          <span className="truncate text-fg-2" title={dateTime(r.queuedAt)}>
            {when(r.queuedAt)}
          </span>
          <span className="text-right text-fg-3 @max-[360px]:hidden">
            {formatDuration(r.durationMs)}
          </span>
        </button>
      ))}
      <div className="border-t border-line-soft px-3 py-[9px]">
        <button
          type="button"
          className="text-accent-deep hover:underline"
          onClick={() => shell.openFile("runs", `?report=${reportId}`)}
        >
          All runs of this report →
        </button>
      </div>
    </div>
  );
}

function ScheduleList({
  reportId,
  reportName,
  modelId,
  def,
  model,
  canEdit,
  list,
  restricted,
  loading,
}: {
  reportId: string;
  reportName: string;
  modelId: string;
  def: ReportDefinition;
  model: ModelDefinition;
  canEdit: boolean;
  list: Schedule[] | undefined;
  restricted: boolean;
  loading: boolean;
}) {
  const shell = useShell();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<Schedule | "new" | null>(null);
  const decisions = useDecisions();
  const toggleNow = useMutation({
    mutationFn: (s: Schedule) =>
      api.updateSchedule(s.id, {
        name: s.name,
        cron: s.cron,
        timezone: s.timezone,
        answers: s.answers,
        enabled: !s.enabled,
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: schedulesKey(reportId) }),
  });
  // Turning a schedule on or off saves it, so someone else's schedule becomes yours: ask first.
  const toggle = {
    ...toggleNow,
    mutate: (s: Schedule) => {
      if (s.owner?.id === shell.user.id) return toggleNow.mutate(s);
      void decisions
        .ask({
          target: `schedule:${s.id}`,
          title: `${s.enabled ? "Turn off" : "Turn on"} “${s.name}”?`,
          detail: `${ownershipNote(s)}`,
          choices: [
            { id: "cancel", label: "Cancel" },
            { id: "save", label: s.enabled ? "Turn off" : "Turn on" },
          ],
        })
        .then((choice) => choice === "save" && toggleNow.mutate(s))
        .catch(() => {});
    },
  };
  const remove = useMutation({
    mutationFn: (s: Schedule) => api.deleteSchedule(s.id),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: schedulesKey(reportId) });
    },
  });
  const sgrid =
    "grid grid-cols-2 items-center gap-2 @min-[600px]:grid-cols-[minmax(0,1.2fr)_minmax(0,1.4fr)_minmax(0,1.2fr)_auto_auto]";

  const askDelete = (schedule: Schedule) => {
    remove.reset();
    void askToDelete(
      decisions.ask,
      `schedule:${schedule.id}`,
      `Delete “${schedule.name}”?`,
      "It stops running. Runs it already made stay in Runs.",
      "Delete schedule",
      () => remove.mutateAsync(schedule),
    ).catch(() => {});
  };
  return (
    <div className="@container text-xs">
      {toggle.error && (
        <Alert className="m-2">
          {toggle.error instanceof ApiError ? toggle.error.message : "Couldn’t change the schedule"}
        </Alert>
      )}
      {loading ? (
        <PaneEmpty>Loading…</PaneEmpty>
      ) : !list?.length ? (
        <PaneEmpty>
          {canEdit
            ? `${reportName} doesn’t run by itself yet. Add a schedule to run it every morning, every hour, or whenever suits.`
            : "This report has no schedules. Editors can add them."}
        </PaneEmpty>
      ) : (
        <>
          <div
            className={`${sgrid} @max-[600px]:hidden sticky top-0 bg-chrome px-3 py-2 font-semibold text-fg-2`}
          >
            <span>Schedule</span>
            <span>When</span>
            <span>Next run</span>
            <span>Last run</span>
            <span className="sr-only">Actions</span>
          </div>
          {list.map((s) => (
            <div key={s.id} className={`${sgrid} border-t border-line-soft px-3 py-[9px]`}>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate font-medium">{s.name}</span>
                  {!s.enabled && <Badge>Off</Badge>}
                  {!s.ownerCanRun && <Badge tone="amber">Owner can’t run it</Badge>}
                </span>
                <span
                  className={cn(
                    "truncate text-[11px]",
                    s.ownerCanRun ? "text-fg-3" : "text-warn-fg",
                  )}
                >
                  Runs as{" "}
                  {s.owner?.id === shell.user.id ? "you" : (s.owner?.displayName ?? "nobody")}
                  {!s.ownerCanRun && ` · ${OWNER_CANT_RUN}`}
                  {!!s.deliveries?.length &&
                    ` · ${plural(s.deliveries.length, "delivery", "deliveries")}`}
                </span>
                {s.alert && <ScheduleAlert schedule={s} />}
              </span>
              <span className="truncate text-fg-2" title={s.timezone.replaceAll("_", " ")}>
                {describeCron(s.cron)}
              </span>
              <span className="truncate text-fg-2">
                {s.enabled && s.next[0] ? `around ${when(s.next[0])}` : "—"}
              </span>
              <span>
                {s.lastRun ? (
                  <button
                    type="button"
                    aria-label={`Last run of ${s.name}`}
                    onClick={() =>
                      s.lastRun && shell.openDoc({ kind: "run", ref: s.lastRun.id }, "read")
                    }
                  >
                    <RunStatusBadge status={s.lastRun.status} />
                  </button>
                ) : (
                  <span className="text-fg-4">Not yet</span>
                )}
              </span>
              <span className="flex justify-end gap-0.5 @max-[600px]:col-span-2">
                {canEdit && (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => toggle.mutate(s)}
                      disabled={toggle.isPending}
                      aria-label={`${s.enabled ? "Turn off" : "Turn on"} ${s.name}`}
                    >
                      {s.enabled ? "Turn off" : "Turn on"}
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      onClick={() => setEditing(s)}
                      aria-label={`Edit ${s.name}`}
                    >
                      <Pencil />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      onClick={() => askDelete(s)}
                      aria-label={`Delete ${s.name}`}
                    >
                      <Trash2 />
                    </Button>
                  </>
                )}
              </span>
            </div>
          ))}
        </>
      )}
      {canEdit && (
        <div className="border-t border-line-soft px-3 py-[9px]">
          <Button size="sm" variant="outline" onClick={() => setEditing("new")}>
            <Plus /> Add schedule
          </Button>
        </div>
      )}
      {editing && (
        <ScheduleDialog
          reportId={reportId}
          modelId={modelId}
          def={def}
          model={model}
          editing={editing}
          restricted={restricted}
          onClose={() => setEditing(null)}
        />
      )}
      {remove.error && <Alert>Couldn’t delete the schedule</Alert>}
    </div>
  );
}
