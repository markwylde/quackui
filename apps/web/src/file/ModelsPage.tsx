import type { ModelSummary, SourceChange } from "@quackui/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Boxes } from "lucide-react";
import { useState } from "react";
import { hasRole } from "@/auth";
import { askToDelete, useDecisions } from "@/browser/decisions";
import { useFileListCommands } from "@/browser/file-list";
import { ModelPermissionsDialog } from "@/components/access/dialogs";
import { MODEL_STATUS, ModelStatusBadge, plural, shortDate } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ApiError, api } from "@/lib/api";
import { timeAgo } from "@/lib/format";
import { MODELS_KEY, REPORTS_KEY } from "@/lib/keys";
import { useShell } from "@/shell/context";
import {
  Cell,
  type Column,
  DataGrid,
  FilePage,
  FilterInput,
  PreviewActions,
  PreviewEmpty,
  PreviewHeader,
  PreviewRow,
  PreviewSection,
  useSelected,
} from "@/shell/ListPreview";
import { matches } from "@/shell/Palette";

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

export const CHANGE_REASON: Record<SourceChange["reason"], string> = {
  schema_changed: "its tables changed",
  missing: "it is missing",
  error: "it can’t be read",
  not_ready: "it is still being read",
};

/** The reports using each model, from the report list. */
export function useModelUsage() {
  const reports = useQuery({ queryKey: REPORTS_KEY, queryFn: api.listReports });
  const byModel = new Map<string, { id: string; name: string }[]>();
  for (const r of reports.data ?? [])
    byModel.set(r.model.id, [...(byModel.get(r.model.id) ?? []), { id: r.id, name: r.name }]);
  return { byModel, ready: reports.isSuccess };
}

export function ModelsPage() {
  const shell = useShell();
  const isAdmin = hasRole(shell.user, "admin");
  const list = useQuery({ queryKey: MODELS_KEY, queryFn: api.listModels });
  const usage = useModelUsage();
  const [q, setQ] = useState("");
  const rows = (list.data ?? []).filter((m) => matches(q, m.name));
  const [selected, select] = useSelected(rows.map((m) => m.id));
  useFileListCommands({
    ids: rows.map((row) => row.id),
    selected,
    select,
    filters: { query: q },
    setFilters(input) {
      if (input.query !== undefined) setQ(input.query);
    },
  });
  const current = rows.find((m) => m.id === selected) ?? null;
  const open = (m: ModelSummary) => shell.openDoc({ kind: "model", ref: m.id }, "read");

  const columns: Column<ModelSummary>[] = [
    {
      key: "name",
      label: "Model",
      width: "minmax(0,1.3fr)",
      render: (m) => <Cell strong main={m.name} sub={m.description} />,
    },
    {
      key: "sources",
      label: "Sources",
      width: "minmax(0,1.4fr)",
      render: (m) => <Cell mono main={m.sources.map((s) => s.sourceName).join(", ")} />,
    },
    {
      key: "status",
      label: "Status",
      width: "minmax(0,1fr)",
      render: (m) => (
        <span>
          <ModelStatusBadge status={m.status} />
        </span>
      ),
    },
    {
      key: "version",
      label: "Version",
      width: "minmax(0,0.8fr)",
      render: (m) => <Cell main={`v${m.currentVersion}`} sub={shortDate(m.updatedAt)} />,
    },
    {
      key: "used",
      label: "Used by",
      width: "minmax(0,0.8fr)",
      render: (m) => (
        <Cell main={usage.ready ? plural(usage.byModel.get(m.id)?.length ?? 0, "report") : "…"} />
      ),
    },
  ];

  return (
    <FilePage
      title="Models"
      sub="QuackUI drafts models from your sources. An admin checks anything it’s unsure of, then saves a version."
      actions={
        isAdmin && <Button onClick={() => shell.openFile("new", "?kind=model")}>New model</Button>
      }
      filters={<FilterInput label="Filter models" value={q} onChange={setQ} />}
      preview={
        current ? (
          <ModelPreview
            model={current}
            reports={usage.byModel.get(current.id) ?? []}
            usageReady={usage.ready}
          />
        ) : (
          <PreviewEmpty>
            Select a model to see what it contains and which reports use it.
          </PreviewEmpty>
        )
      }
    >
      {list.error && <Alert>{message(list.error, "Couldn’t load models")}</Alert>}
      <DataGrid
        label="Models"
        columns={columns}
        rows={rows}
        rowKey={(m) => m.id}
        rowLabel={(m) => `${m.name}, ${MODEL_STATUS[m.status].label}`}
        selected={selected}
        onSelect={select}
        onOpen={open}
        loading={list.isPending}
        empty={
          q ? (
            "No models match this filter."
          ) : (
            <>
              <Boxes aria-hidden className="size-6 text-fg-faint" strokeWidth={1.5} />
              <span>
                No models yet.
                {isAdmin ? " Start one from New and QuackUI drafts it from your sources." : ""}
              </span>
            </>
          )
        }
      />
      <p className="text-xs text-fg-4">
        Unsaved model drafts aren’t listed; they appear once saved.
      </p>
    </FilePage>
  );
}

/** A model no group has been granted use of. */
export function OnlyAdmins() {
  return (
    <Alert tone="info" title="Only admins can use this model">
      Editors and viewers don’t see it, or reports built on it, until a group is granted use in
      Permissions.
    </Alert>
  );
}

function ModelPreview({
  model,
  reports,
  usageReady,
}: {
  model: ModelSummary;
  reports: { id: string; name: string }[];
  usageReady: boolean;
}) {
  const shell = useShell();
  const qc = useQueryClient();
  const isAdmin = hasRole(shell.user, "admin");
  const [permissions, setPermissions] = useState(false);
  const detail = useQuery({ queryKey: ["model", model.id], queryFn: () => api.getModel(model.id) });
  const versions = useQuery({
    queryKey: ["model", model.id, "versions"],
    queryFn: () => api.modelVersions(model.id),
  });
  const decisions = useDecisions();
  const del = useMutation({
    mutationFn: () => api.deleteModel(model.id),
    onSuccess: async () => {
      shell.dropDoc({ kind: "model", ref: model.id });
      await qc.invalidateQueries({ queryKey: MODELS_KEY });
    },
  });
  const changes = detail.data?.changes ?? [];
  const problems = detail.data?.problems ?? [];
  const def = detail.data?.version.definition;
  const inUse = reports.length > 0;
  const review = model.status === "needs_review";

  const askDelete = () => {
    del.reset();
    void askToDelete(
      decisions.ask,
      `model:${model.id}`,
      `Delete ${model.name}?`,
      "The model and all its versions are removed. No report uses it. This can’t be undone.",
      "Delete model",
      () => del.mutateAsync(),
    ).catch(() => {});
  };
  return (
    <>
      <PreviewHeader
        title={model.name}
        badge={MODEL_STATUS[model.status]}
        meta={`${model.sources.map((s) => s.sourceName).join(", ")} · v${model.currentVersion} · saved ${timeAgo(model.updatedAt)}`}
      />
      {review && changes.length > 0 && (
        <Alert tone="warning" title={`${changes.map((c) => c.alias).join(", ")} changed`}>
          {changes.map((c) => `${c.alias}: ${CHANGE_REASON[c.reason]}.`).join(" ")}{" "}
          {problems.length > 0
            ? `${plural(problems.length, "item")} no longer work, so reports using them won’t run until the model is fixed.`
            : "Check the model and save a new version."}
        </Alert>
      )}
      <PreviewActions>
        {isAdmin && review ? (
          <>
            <Button
              size="sm"
              title="Opens the model in Editing with the broken items first"
              onClick={() => shell.openDoc({ kind: "model", ref: model.id }, "edit")}
            >
              Review changes
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => shell.openDoc({ kind: "model", ref: model.id }, "read")}
            >
              Open
            </Button>
          </>
        ) : (
          <Button size="sm" onClick={() => shell.openDoc({ kind: "model", ref: model.id }, "read")}>
            Open
          </Button>
        )}
        {hasRole(shell.user, "editor") && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => shell.openFile("new", `?kind=report&model=${model.id}`)}
          >
            New report on this model
          </Button>
        )}
        {isAdmin && (
          <Button size="sm" variant="outline" onClick={() => setPermissions(true)}>
            Permissions
          </Button>
        )}
        {isAdmin && (
          <Button
            size="sm"
            variant="outline"
            className="text-bad"
            aria-disabled={inUse || !usageReady || undefined}
            title={
              inUse
                ? `Used by ${plural(reports.length, "report")}. Delete or move ${reports.length === 1 ? "that report" : "those reports"} first.`
                : undefined
            }
            onClick={() => !inUse && usageReady && askDelete()}
          >
            Delete model
          </Button>
        )}
      </PreviewActions>
      {permissions && (
        <ModelPermissionsDialog model={model} onClose={() => setPermissions(false)} />
      )}
      {model.grantCount === 0 && <OnlyAdmins />}
      {isAdmin && inUse && (
        <p className="-mt-1.5 text-xs text-fg-4">
          Can’t delete while {plural(reports.length, "report")}{" "}
          {reports.length === 1 ? "uses" : "use"} it.
        </p>
      )}
      {problems.length > 0 && (
        <PreviewSection title="Broken items">
          {problems.slice(0, 8).map((p) => (
            <PreviewRow key={`${p.code}:${p.itemId ?? p.message}`} k={p.message} />
          ))}
        </PreviewSection>
      )}
      <PreviewSection title="Contents" empty={detail.isPending ? "Loading…" : "Empty."}>
        {def && (
          <>
            <PreviewRow k="Tables" v={def.tables.length} />
            <PreviewRow k="Dimensions" v={def.dimensions.length} />
            <PreviewRow k="Measures" v={def.measures.length} />
            <PreviewRow k="Hierarchies" v={def.hierarchies.length} />
            <PreviewRow k="Joins" v={def.joins.length} />
          </>
        )}
      </PreviewSection>
      <PreviewSection title="Used by" empty={usageReady ? "No reports." : "Loading…"}>
        {reports.length
          ? reports.map((r) => (
              <PreviewRow
                key={r.id}
                k={r.name}
                v="report"
                onClick={() => shell.openDoc({ kind: "report", ref: r.id }, "read")}
              />
            ))
          : undefined}
      </PreviewSection>
      <PreviewSection title="Versions" empty={versions.isPending ? "Loading…" : "None."}>
        {versions.data?.length
          ? versions.data
              .slice(0, 5)
              .map((v) => (
                <PreviewRow
                  key={v.version}
                  k={`v${v.version}${v.version === model.currentVersion ? " · current" : ""}`}
                  v={shortDate(v.createdAt)}
                />
              ))
          : undefined}
      </PreviewSection>
      {del.error && <Alert>{message(del.error, "Couldn’t delete the model")}</Alert>}
    </>
  );
}
