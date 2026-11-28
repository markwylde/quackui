import type { ReportSummary } from "@quackui/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileBarChart2 } from "lucide-react";
import { useMemo, useState } from "react";
import { hasRole } from "@/auth";
import { askToDelete, useDecisions } from "@/browser/decisions";
import { useFileListCommands } from "@/browser/file-list";
import { describeCron } from "@/components/runs/cron";
import { RunStatusBadge } from "@/components/runs/RunBits";
import { plural, when } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ApiError, api } from "@/lib/api";
import { timeAgo } from "@/lib/format";
import { REPORTS_KEY, RUNS_KEY, reportKey, schedulesKey } from "@/lib/keys";
import { useShell } from "@/shell/context";
import {
  Cell,
  type Column,
  DataGrid,
  FilePage,
  FilterInput,
  FilterSelect,
  PreviewActions,
  PreviewEmpty,
  PreviewHeader,
  PreviewRow,
  PreviewSection,
  useSelected,
} from "@/shell/ListPreview";
import { matches } from "@/shell/Palette";

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
const TYPE_LABEL = { table: "Table", chart: "Chart", crosstab: "Crosstab" } as const;

export function ReportsPage() {
  const shell = useShell();
  const canEdit = hasRole(shell.user, "editor");
  const list = useQuery({ queryKey: REPORTS_KEY, queryFn: api.listReports });
  const [q, setQ] = useState("");
  const [model, setModel] = useState("");
  const models = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of list.data ?? []) m.set(r.model.id, r.model.name);
    return [...m].sort((a, b) => a[1].localeCompare(b[1]));
  }, [list.data]);
  const rows = (list.data ?? []).filter(
    (r) => (!model || r.model.id === model) && matches(q, r.name),
  );
  const [selected, select] = useSelected(rows.map((r) => r.id));
  useFileListCommands({
    ids: rows.map((row) => row.id),
    selected,
    select,
    filters: { query: q, modelId: model },
    setFilters(input) {
      if (input.query !== undefined) setQ(input.query);
      if (input.modelId !== undefined) setModel(input.modelId);
    },
  });
  const current = rows.find((r) => r.id === selected) ?? null;
  const open = (r: ReportSummary) => shell.openDoc({ kind: "report", ref: r.id }, "read");

  const columns: Column<ReportSummary>[] = [
    {
      key: "name",
      label: "Report",
      width: "minmax(0,1.6fr)",
      render: (r) => <Cell strong main={r.name} sub={r.description} />,
    },
    {
      key: "model",
      label: "Model",
      width: "minmax(0,1fr)",
      render: (r) => <Cell main={r.model.name} />,
    },
    {
      key: "saved",
      label: "Last saved",
      width: "minmax(0,1.2fr)",
      render: (r) => <Cell main={timeAgo(r.updatedAt)} sub={r.updatedBy?.displayName ?? "—"} />,
    },
    {
      key: "blocks",
      label: "Blocks",
      width: "72px",
      align: "right",
      render: (r) => <Cell main={r.blockCount} />,
    },
  ];

  const filtered = !!(q || model);
  return (
    <FilePage
      title="Reports"
      sub="Every report you can open. Select one to preview it; double-click or Open to work on it."
      actions={
        canEdit && <Button onClick={() => shell.openFile("new", "?kind=report")}>New report</Button>
      }
      filters={
        <>
          <FilterInput label="Filter reports" value={q} onChange={setQ} />
          <FilterSelect label="Model" value={model} onChange={setModel}>
            <option value="">All models</option>
            {models.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </FilterSelect>
        </>
      }
      preview={
        current ? (
          <ReportPreview report={current} />
        ) : (
          <PreviewEmpty>
            Select a report to see its blocks, prompts, schedules and runs.
          </PreviewEmpty>
        )
      }
    >
      {list.error && <Alert>{message(list.error, "Couldn’t load reports")}</Alert>}
      <DataGrid
        label="Reports"
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        rowLabel={(r) => r.name}
        selected={selected}
        onSelect={select}
        onOpen={open}
        loading={list.isPending}
        empty={
          filtered ? (
            "No reports match these filters."
          ) : (
            <>
              <FileBarChart2 aria-hidden className="size-6 text-fg-faint" strokeWidth={1.5} />
              <span>
                No reports yet.
                {canEdit
                  ? " Create one from New and drag fields onto it."
                  : " An editor can create one."}
              </span>
            </>
          )
        }
      />
    </FilePage>
  );
}

function ReportPreview({ report }: { report: ReportSummary }) {
  const shell = useShell();
  const qc = useQueryClient();
  const canEdit = hasRole(shell.user, "editor");
  const detail = useQuery({
    queryKey: reportKey(report.id),
    queryFn: () => api.getReport(report.id),
  });
  const schedules = useQuery({
    queryKey: schedulesKey(report.id),
    queryFn: () => api.listSchedules(report.id),
  });
  const runs = useQuery({
    queryKey: [...RUNS_KEY, { reportId: report.id, limit: 3 }],
    queryFn: () => api.listRuns({ reportId: report.id, limit: 3 }),
  });
  const decisions = useDecisions();
  const run = useMutation({
    mutationFn: () => api.startRun(report.id, {}),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: RUNS_KEY });
      shell.openDoc({ kind: "run", ref: r.id }, "read");
    },
  });
  const duplicate = useMutation({
    mutationFn: () => api.duplicateReport(report.id),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: REPORTS_KEY });
      shell.openDoc({ kind: "report", ref: r.id }, "edit");
    },
  });
  const del = useMutation({
    mutationFn: () => api.deleteReport(report.id),
    onSuccess: async () => {
      shell.dropDoc({ kind: "report", ref: report.id });
      await qc.invalidateQueries({ queryKey: REPORTS_KEY });
    },
  });
  const def = detail.data?.definition;
  const prompts = def?.filters.filter((f) => f.prompt) ?? [];
  const error = run.error ?? duplicate.error;

  const askDelete = () => {
    del.reset();
    void askToDelete(
      decisions.ask,
      `report:${report.id}`,
      `Delete ${report.name}?`,
      "The report, its schedules and its run history are removed for everyone. This can’t be undone.",
      "Delete report",
      () => del.mutateAsync(),
    ).catch(() => {});
  };
  return (
    <>
      <PreviewHeader
        title={report.name}
        badge={{ label: plural(report.blockCount, "block"), tone: "neutral" }}
        meta={`${report.model.name} · revision ${report.revision} · saved ${timeAgo(report.updatedAt)}${report.updatedBy ? ` by ${report.updatedBy.displayName}` : ""}`}
      />
      {report.description && <p className="text-fg-2">{report.description}</p>}
      <PreviewActions>
        <Button size="sm" onClick={() => shell.openDoc({ kind: "report", ref: report.id }, "read")}>
          Open
        </Button>
        {canEdit && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => shell.openDoc({ kind: "report", ref: report.id }, "edit")}
          >
            Edit
          </Button>
        )}
        <Button size="sm" variant="outline" disabled={run.isPending} onClick={() => run.mutate()}>
          {run.isPending ? "Starting…" : "Run now"}
        </Button>
        {canEdit && (
          <Button
            size="sm"
            variant="outline"
            disabled={duplicate.isPending}
            onClick={() => duplicate.mutate()}
          >
            Duplicate
          </Button>
        )}
        {canEdit && (
          <Button size="sm" variant="outline" className="text-bad" onClick={askDelete}>
            Delete
          </Button>
        )}
      </PreviewActions>
      {error && <Alert>{message(error, "That didn’t work")}</Alert>}
      <PreviewSection title="Blocks" empty={detail.isPending ? "Loading…" : "No blocks yet."}>
        {def?.blocks.length
          ? def.blocks.map((b) => (
              <PreviewRow
                key={b.id}
                k={b.title || `Untitled ${TYPE_LABEL[b.type].toLowerCase()}`}
                v={TYPE_LABEL[b.type]}
              />
            ))
          : undefined}
      </PreviewSection>
      <PreviewSection title="Prompts" empty={detail.isPending ? "Loading…" : "No prompts."}>
        {prompts.length
          ? prompts.map((f) => (
              <PreviewRow
                key={f.id}
                k={f.prompt?.label}
                v={
                  f.values?.length
                    ? `default ${f.values.map(String).join(", ")}`
                    : f.prompt?.required
                      ? "required"
                      : "optional"
                }
              />
            ))
          : undefined}
      </PreviewSection>
      <PreviewSection title="Schedules" empty={schedules.isPending ? "Loading…" : "Not scheduled."}>
        {schedules.data?.length
          ? schedules.data.map((s) => (
              <PreviewRow key={s.id} k={s.name} v={s.enabled ? describeCron(s.cron) : "Off"} />
            ))
          : undefined}
      </PreviewSection>
      <PreviewSection title="Recent runs" empty={runs.isPending ? "Loading…" : "Never run."}>
        {runs.data?.runs.length
          ? runs.data.runs.map((r) => (
              <PreviewRow
                key={r.id}
                k={<RunStatusBadge status={r.status} />}
                v={when(r.queuedAt)}
                onClick={() => shell.openDoc({ kind: "run", ref: r.id }, "read")}
              />
            ))
          : undefined}
      </PreviewSection>
      {del.error && <Alert>{message(del.error, "Couldn’t delete the report")}</Alert>}
    </>
  );
}
