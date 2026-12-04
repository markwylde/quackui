import {
  isActiveRun,
  isDataBlock,
  RUN_STATUSES,
  type RunDetail,
  type RunStatus,
  type RunSummary,
} from "@quackui/shared";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { History } from "lucide-react";
import { useSearchParams } from "react-router";
import { useFileListCommands } from "@/browser/file-list";
import { RunDataWithheld } from "@/components/rows/notices";
import {
  dateTime,
  formatDuration,
  RUN_STATUS_LABEL,
  RunStatusBadge,
  triggerText,
} from "@/components/runs/RunBits";
import { when } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ApiError, api } from "@/lib/api";
import { REPORTS_KEY, RUNS_KEY } from "@/lib/keys";
import { useShell } from "@/shell/context";
import {
  Cell,
  type Column,
  DataGrid,
  FilePage,
  FilterSelect,
  PreviewActions,
  PreviewEmpty,
  PreviewHeader,
  PreviewRow,
  PreviewSection,
  useSelected,
} from "@/shell/ListPreview";

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
const TYPE_LABEL = { table: "table", chart: "chart", crosstab: "crosstab", kpi: "KPI" } as const;

export function RunsPage() {
  const shell = useShell();
  const [params, setParams] = useSearchParams();
  const reportId = params.get("report") ?? "";
  const status = (params.get("status") ?? "") as RunStatus | "";
  const reports = useQuery({ queryKey: REPORTS_KEY, queryFn: api.listReports });
  const runs = useInfiniteQuery({
    queryKey: [...RUNS_KEY, { reportId, status }],
    queryFn: ({ pageParam }) =>
      api.listRuns({
        reportId: reportId || undefined,
        status: status || undefined,
        before: pageParam ?? undefined,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    refetchInterval: (q) =>
      q.state.data?.pages.some((p) => p.runs.some((r) => isActiveRun(r.status))) ? 2000 : false,
  });
  const rows = runs.data?.pages.flatMap((p) => p.runs) ?? [];
  const [selected, select] = useSelected(rows.map((r) => r.id));
  useFileListCommands({
    ids: rows.map((row) => row.id),
    selected,
    select,
    filters: { reportId, status },
    more: runs.hasNextPage ? () => runs.fetchNextPage() : undefined,
    setFilters(input) {
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          for (const [key, value] of [
            ["report", input.reportId],
            ["status", input.status],
          ] as const) {
            if (value === undefined) continue;
            if (value) next.set(key, value);
            else next.delete(key);
          }
          next.delete("selected");
          return next;
        },
        { replace: true },
      );
    },
  });
  const current = rows.find((r) => r.id === selected) ?? null;
  const set = (key: string, value: string) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (value) n.set(key, value);
        else n.delete(key);
        n.delete("selected");
        return n;
      },
      { replace: true },
    );
  const filtered = !!(reportId || status);

  const columns: Column<RunSummary>[] = [
    {
      key: "report",
      label: "Report",
      width: "minmax(0,1.3fr)",
      render: (r) => <Cell strong main={r.report.name} />,
    },
    {
      key: "status",
      label: "Status",
      width: "minmax(0,1fr)",
      render: (r) => (
        <span>
          <RunStatusBadge status={r.status} />
        </span>
      ),
    },
    {
      key: "by",
      label: "Started by",
      width: "minmax(0,1.5fr)",
      render: (r) => <Cell main={triggerText(r)} />,
    },
    {
      key: "queued",
      label: "Queued",
      width: "minmax(0,1fr)",
      render: (r) => (
        <span className="truncate" title={dateTime(r.queuedAt)}>
          {when(r.queuedAt)}
        </span>
      ),
    },
    {
      key: "took",
      label: "Took",
      width: "72px",
      align: "right",
      render: (r) => <Cell main={formatDuration(r.durationMs)} />,
    },
  ];

  return (
    <FilePage
      title="Runs"
      sub="Every run of every report, started by hand or by a schedule, with its results, SQL and log."
      filters={
        <>
          <FilterSelect label="Report" value={reportId} onChange={(v) => set("report", v)}>
            <option value="">All reports</option>
            {reports.data?.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </FilterSelect>
          <FilterSelect label="Status" value={status} onChange={(v) => set("status", v)}>
            <option value="">Any status</option>
            {RUN_STATUSES.map((s) => (
              <option key={s} value={s}>
                {RUN_STATUS_LABEL[s]}
              </option>
            ))}
          </FilterSelect>
        </>
      }
      preview={
        current ? (
          <RunPreview run={current} />
        ) : (
          <PreviewEmpty>Select a run to see its answers and how each block went.</PreviewEmpty>
        )
      }
    >
      {runs.error && <Alert>{message(runs.error, "Couldn’t load runs")}</Alert>}
      <DataGrid
        label="Runs"
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        rowLabel={(r) =>
          `Run of ${r.report.name}, ${RUN_STATUS_LABEL[r.status].toLowerCase()}, queued ${dateTime(r.queuedAt)}`
        }
        selected={selected}
        onSelect={select}
        onOpen={(r) => shell.openDoc({ kind: "run", ref: r.id }, "read")}
        loading={runs.isPending}
        empty={
          filtered ? (
            "No runs match these filters."
          ) : (
            <>
              <History aria-hidden className="size-6 text-fg-faint" strokeWidth={1.5} />
              <span>No runs yet. Open a report and choose Run now, or give it a schedule.</span>
            </>
          )
        }
        footer={
          runs.hasNextPage && (
            <div className="flex justify-center border-t border-line-soft py-2.5">
              <Button
                variant="outline"
                size="sm"
                onClick={() => void runs.fetchNextPage()}
                disabled={runs.isFetchingNextPage}
              >
                {runs.isFetchingNextPage ? "Loading…" : "Load more"}
              </Button>
            </div>
          )
        }
      />
    </FilePage>
  );
}

/** Each block's outcome in a run, from its queries. */
export function blockOutcomes(run: RunDetail) {
  return run.definition.blocks.filter(isDataBlock).map((b) => {
    const qs = run.queries.filter((q) => q.blockId === b.id);
    const failed = qs.find((q) => q.status === "error");
    const status: RunStatus = failed
      ? "failed"
      : qs.some((q) => q.status === "running")
        ? "running"
        : qs.some((q) => q.status === "cancelled")
          ? "cancelled"
          : qs.length
            ? "succeeded"
            : isActiveRun(run.status)
              ? "queued"
              : "skipped";
    return {
      id: b.id,
      title: b.title || `Untitled ${TYPE_LABEL[b.type]}`,
      status,
      error: failed?.error ?? null,
    };
  });
}

/** Prompt answers in words: "Year: 2024". */
export function answerRows(run: RunDetail) {
  return run.definition.filters
    .filter((f) => f.prompt)
    .map((f) => {
      const a = run.answers[f.id];
      const values = a === undefined ? (f.values ?? []) : (a ?? []);
      return {
        id: f.id,
        label: run.labels?.prompts[f.id] ?? f.prompt?.label ?? f.id,
        value: values.length ? values.map(String).join(", ") : "Any",
      };
    });
}

function RunPreview({ run }: { run: RunSummary }) {
  const shell = useShell();
  const qc = useQueryClient();
  const detail = useQuery({
    queryKey: ["run", run.id],
    queryFn: () => api.getRun(run.id),
    refetchInterval: (q) => (q.state.data && isActiveRun(q.state.data.status) ? 2000 : false),
  });
  const again = useMutation({
    mutationFn: () => api.startRun(run.report.id, detail.data?.answers ?? {}),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: RUNS_KEY });
      shell.openDoc({ kind: "run", ref: r.id }, "read");
    },
  });
  const d = detail.data;
  const blocks = d ? blockOutcomes(d) : [];
  const failed = blocks.filter((b) => b.error);
  const answers = d ? answerRows(d) : [];

  return (
    <>
      <PreviewHeader
        title={run.report.name}
        badge={<RunStatusBadge status={run.status} />}
        meta={[
          triggerText(run),
          when(run.queuedAt),
          run.durationMs !== null ? `took ${formatDuration(run.durationMs)}` : null,
          d ? `revision ${d.reportRevision}` : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      />
      {failed.map((b) => (
        <Alert key={b.id} tone={run.status === "partial" ? "warning" : "error"} title={b.title}>
          {b.error}
        </Alert>
      ))}
      {run.error && failed.length === 0 && run.status !== "succeeded" && <Alert>{run.error}</Alert>}
      {(run.dataWithheld || d?.dataWithheld) && (
        <RunDataWithheld onRunNow={!d || again.isPending ? undefined : () => again.mutate()} />
      )}
      <PreviewActions>
        <Button size="sm" onClick={() => shell.openDoc({ kind: "run", ref: run.id }, "read")}>
          Open run
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => shell.openDoc({ kind: "report", ref: run.report.id }, "read")}
        >
          Open report
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!d || again.isPending}
          onClick={() => again.mutate()}
        >
          Run again
        </Button>
      </PreviewActions>
      {again.error && <Alert>{message(again.error, "Couldn’t start the run")}</Alert>}
      <PreviewSection title="Prompt answers" empty={detail.isPending ? "Loading…" : "No prompts."}>
        {answers.length
          ? answers.map((a) => <PreviewRow key={a.id} k={a.label} v={a.value} />)
          : undefined}
      </PreviewSection>
      <PreviewSection
        title="Blocks"
        empty={
          detail.isPending
            ? "Loading…"
            : d?.dataWithheld
              ? "Block outcomes are hidden."
              : "No blocks."
        }
      >
        {blocks.length && !d?.dataWithheld
          ? blocks.map((b) => (
              <PreviewRow key={b.id} k={b.title} v={<RunStatusBadge status={b.status} />} />
            ))
          : undefined}
      </PreviewSection>
    </>
  );
}
