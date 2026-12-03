import { compareRevisions, type RevisionChange } from "@quackui/report";
import type { ModelDefinition, ReportDetail, ReportRevisionSummary } from "@quackui/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { useContext, useRef, useState } from "react";
import { useDecisions } from "@/browser/decisions";
import { dateTime } from "@/components/runs/RunBits";
import { plural, when } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ApiError, api } from "@/lib/api";
import { revisionsKey } from "@/lib/keys";
import { PaneEmpty } from "@/shell/Pane";
import { WorkspaceContext } from "@/shell/workspace";
import { hasUnsavedEdits, restoreRevision, revisionFieldLabel, UNSAVED_RESTORE } from "./versions";

const KIND: Record<RevisionChange["kind"], string> = {
  added: "Added",
  removed: "Removed",
  changed: "Changed",
};
const AREA: Record<RevisionChange["area"], string> = {
  name: "Name",
  description: "Description",
  layout: "Layout",
  tab: "Tab",
  block: "Block",
  filter: "Filter",
  prompt: "Prompt",
  calculation: "Calculation",
  settings: "Setting",
};

/** A report's kept revisions: compare one with the current revision and restore it. */
export function VersionsList({
  report,
  model,
  dirty,
}: {
  report: ReportDetail;
  model: ModelDefinition;
  /** The builder has unsaved changes, so restoring would lose them. */
  dirty: boolean;
}) {
  const list = useQuery({
    queryKey: [...revisionsKey(report.id), report.revision],
    queryFn: () => api.reportRevisions(report.id),
  });
  const [picked, setPicked] = useState<number | null>(null);
  if (picked !== null)
    return (
      <RevisionDetail
        report={report}
        model={model}
        dirty={dirty}
        revision={picked}
        onBack={() => setPicked(null)}
      />
    );
  if (list.isPending) return <PaneEmpty>Loading…</PaneEmpty>;
  if (list.error)
    return (
      <Alert className="m-2">
        {list.error instanceof ApiError ? list.error.message : "Couldn’t load the history"}
      </Alert>
    );
  const { revisions, limit } = list.data;
  return (
    <div className="@container text-xs">
      <ul aria-label="Revisions">
        {revisions.map((r) => (
          <li key={r.revision}>
            <RevisionRow
              revision={r}
              currentName={report.name}
              onOpen={r.current ? undefined : () => setPicked(r.revision)}
            />
          </li>
        ))}
      </ul>
      <p className="border-t border-line-soft px-3 py-[9px] text-fg-4">
        {revisions.length < 2 ? "Earlier revisions appear here after the next save. " : ""}
        The last {plural(limit, "revision")} are kept.
      </p>
    </div>
  );
}

function RevisionRow({
  revision: r,
  currentName,
  onOpen,
}: {
  revision: ReportRevisionSummary;
  currentName: string;
  onOpen?: () => void;
}) {
  const body = (
    <>
      <span className="w-12 shrink-0 font-semibold">#{r.revision}</span>
      <span className="min-w-0 flex-1 truncate text-fg-2">
        {r.createdBy?.displayName ?? "Someone"}
        {r.name !== currentName ? ` · “${r.name}”` : ""}
      </span>
      <span className="shrink-0 text-fg-3" title={dateTime(r.createdAt)}>
        {when(r.createdAt)}
      </span>
      {r.current && (
        <Badge tone="blue" className="shrink-0">
          Current
        </Badge>
      )}
    </>
  );
  const cls = "flex w-full items-center gap-2 border-t border-line-soft px-3 py-[9px] text-left";
  return onOpen ? (
    <button
      type="button"
      className={`${cls} hover:bg-hover`}
      onClick={onOpen}
      aria-label={`Compare revision ${r.revision}`}
    >
      {body}
    </button>
  ) : (
    <div className={cls}>{body}</div>
  );
}

function RevisionDetail({
  report,
  model,
  dirty,
  revision,
  onBack,
}: {
  report: ReportDetail;
  model: ModelDefinition;
  dirty: boolean;
  revision: number;
  onBack: () => void;
}) {
  const qc = useQueryClient();
  const decisions = useDecisions();
  const past = useQuery({
    queryKey: [...revisionsKey(report.id), "revision", revision],
    queryFn: () => api.reportRevision(report.id, revision),
    staleTime: Number.POSITIVE_INFINITY,
  });
  const ws = useContext(WorkspaceContext);
  // Edits made while the confirmation was open count: checked again when restoring.
  const dirtyNow = useRef(dirty);
  dirtyNow.current = dirty;
  // The revision the user was told about when confirming: a save they never saw stays a conflict.
  const base = useRef(report.revision);
  const restore = useMutation({
    mutationFn: () => {
      if (dirtyNow.current || (ws && hasUnsavedEdits(ws, report.id)))
        throw new Error(UNSAVED_RESTORE);
      return restoreRevision(qc, report.id, revision, base.current);
    },
    onSuccess: onBack,
  });
  const ask = () => {
    restore.reset();
    base.current = report.revision;
    void decisions
      .ask({
        target: `report-revision:${report.id}`,
        title: `Restore revision ${revision}?`,
        detail: `It is saved as revision ${report.revision + 1}. Revision ${report.revision} stays in the history.`,
        choices: [
          { id: "cancel", label: "Cancel" },
          { id: "restore", label: "Restore" },
        ],
      })
      .then((choice) => choice === "restore" && restore.mutate())
      .catch(() => {});
  };
  const changes = past.data
    ? compareRevisions(
        {
          name: past.data.name,
          description: past.data.description,
          definition: past.data.definition,
        },
        { name: report.name, description: report.description, definition: report.definition },
        revisionFieldLabel(model, past.data.definition, report.definition),
      )
    : [];
  return (
    <div className="text-xs">
      <div className="flex items-center gap-2 border-b border-line-soft px-2 py-1.5">
        <Button variant="ghost" size="sm" onClick={onBack} aria-label="Back to revisions">
          <ArrowLeft className="size-3.5" />
        </Button>
        <span className="min-w-0 flex-1 truncate font-semibold">
          Revision {revision}
          {past.data && (
            <span className="font-normal text-fg-3">
              {" "}
              · {past.data.createdBy?.displayName ?? "Someone"} · {when(past.data.createdAt)}
            </span>
          )}
        </span>
        <Button
          size="sm"
          onClick={ask}
          disabled={dirty || !past.data || restore.isPending}
          title={dirty ? UNSAVED_RESTORE : undefined}
        >
          {restore.isPending ? "Restoring…" : "Restore"}
        </Button>
      </div>
      {dirty && <p className="px-3 pt-2 text-fg-3">{UNSAVED_RESTORE}.</p>}
      {restore.error && (
        <Alert className="m-2">
          {restore.error instanceof ApiError || restore.error.message === UNSAVED_RESTORE
            ? restore.error.message
            : "Couldn’t restore this revision"}
        </Alert>
      )}
      {past.isPending ? (
        <PaneEmpty>Loading…</PaneEmpty>
      ) : past.error ? (
        <Alert className="m-2">
          {past.error instanceof ApiError ? past.error.message : "Couldn’t load this revision"}
        </Alert>
      ) : !changes.length ? (
        <PaneEmpty>No differences from the current revision.</PaneEmpty>
      ) : (
        <>
          <p className="px-3 pt-2 pb-1 text-fg-3">
            Changes since revision {revision}, in the current one:
          </p>
          <ul aria-label={`Changes since revision ${revision}`}>
            {changes.map((c, i) => (
              <li
                // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list per comparison
                key={i}
                className="flex items-baseline gap-2 border-t border-line-soft px-3 py-[7px]"
              >
                <span className="w-16 shrink-0 text-fg-3">{KIND[c.kind]}</span>
                <span className="w-20 shrink-0 text-fg-3">{AREA[c.area]}</span>
                <span className="min-w-0 flex-1 truncate">
                  {c.label}
                  {c.detail && <span className="text-fg-3"> · {c.detail}</span>}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
