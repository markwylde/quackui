import type { Folder, ReportSummary } from "@quackui/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileBarChart2, FolderPlus, Pencil, ShieldCheck, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { hasRole } from "@/auth";
import { askToDelete, useDecisions } from "@/browser/decisions";
import { useFileListCommands } from "@/browser/file-list";
import {
  FolderNameDialog,
  FolderPermissionsDialog,
  folderDeleteMessage,
  ReportFolderDialog,
  useFolders,
} from "@/components/access/dialogs";
import { ALL, FolderTree, findFolder } from "@/components/access/FolderTree";
import { describeCron } from "@/components/runs/cron";
import { RunStatusBadge } from "@/components/runs/RunBits";
import { plural, when } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ApiError, api } from "@/lib/api";
import {
  canEditReport,
  folderLabel,
  folderPath,
  folderTree,
  isMine,
  isPrivateRoot,
} from "@/lib/folders";
import { timeAgo } from "@/lib/format";
import {
  FOLDERS_KEY,
  PRIVATE_FOLDERS_KEY,
  REPORTS_KEY,
  RUNS_KEY,
  reportKey,
  schedulesKey,
} from "@/lib/keys";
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
const TYPE_LABEL = {
  table: "Table",
  chart: "Chart",
  crosstab: "Crosstab",
  kpi: "KPI",
  text: "Text",
  image: "Image",
} as const;

/** Every folder the user can see, plus (for admins) each user's My reports root. */
function useAllFolders(isAdmin: boolean) {
  const folders = useFolders();
  const privateRoots = useQuery({
    queryKey: PRIVATE_FOLDERS_KEY,
    queryFn: api.listPrivateFolders,
    enabled: isAdmin,
  });
  const all = useMemo(() => {
    const list = [...(folders.data ?? [])];
    for (const p of privateRoots.data ?? [])
      if (!list.some((f) => f.id === p.folder.id)) list.push({ ...p.folder, owner: p.owner });
    return list;
  }, [folders.data, privateRoots.data]);
  return { all, folders, privateRoots };
}

export function ReportsPage() {
  const shell = useShell();
  const qc = useQueryClient();
  const decisions = useDecisions();
  const user = shell.user;
  const canCreate = hasRole(user, "editor");
  const isAdmin = hasRole(user, "admin");
  const list = useQuery({ queryKey: REPORTS_KEY, queryFn: api.listReports });
  const { all: folders, folders: folderList, privateRoots } = useAllFolders(isAdmin);
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState("");
  const [model, setModel] = useState("");
  const [dialog, setDialog] = useState<
    | { kind: "create"; parent: Folder | null }
    | { kind: "rename"; folder: Folder }
    | { kind: "permissions"; folder: Folder }
    | null
  >(null);
  const wanted = params.get("folder") ?? ALL;
  const folder = findFolder(folders, wanted);
  const folderId = folder?.id ?? ALL;
  const setFolder = (id: string) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (id) n.set("folder", id);
        else n.delete("folder");
        n.delete("selected");
        return n;
      },
      { replace: true },
    );
  // A folder's own listing, so admins see private reports the full list may leave out.
  const inFolder = useQuery({
    queryKey: [...REPORTS_KEY, { folderId }],
    queryFn: () => api.listFolderReports(folderId),
    enabled: !!folder && !q,
  });
  const removeFolder = useMutation({
    mutationFn: (f: Folder) => api.deleteFolder(f.id),
    onSuccess: async (_, f) => {
      setFolder(f.parentId ?? ALL);
      await qc.invalidateQueries({ queryKey: FOLDERS_KEY });
    },
  });

  const models = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of list.data ?? []) m.set(r.model.id, r.model.name);
    return [...m].sort((a, b) => a[1].localeCompare(b[1]));
  }, [list.data]);
  // Searching covers every report the user can view, whichever folder is selected.
  const source = q || !folder ? list : inFolder;
  const rows = (source.data ?? []).filter(
    (r) =>
      (q || !folder || r.folder.id === folder.id) &&
      (!model || r.model.id === model) &&
      matches(q, r.name),
  );
  const [selected, select] = useSelected(rows.map((r) => r.id));
  useFileListCommands({
    ids: rows.map((row) => row.id),
    selected,
    select,
    filters: { query: q, modelId: model, folderId },
    setFilters(input) {
      if (input.query !== undefined) setQ(input.query);
      if (input.modelId !== undefined) setModel(input.modelId);
      if (input.folderId !== undefined) setFolder(input.folderId);
    },
  });
  const current = rows.find((r) => r.id === selected) ?? null;
  const open = (r: ReportSummary) => shell.openDoc({ kind: "report", ref: r.id }, "read");
  const where = (r: ReportSummary) => folderPath(r.folder.id, folders, user) ?? r.folder.name;

  const tree = useMemo(() => folderTree(folders, user), [folders, user]);
  const sections = [
    { nodes: tree.filter((n) => isPrivateRoot(n.folder) && isMine(n.folder, user)) },
    { label: "Shared", nodes: tree.filter((n) => n.folder.kind === "shared") },
    {
      label: "People’s folders",
      nodes: tree.filter((n) => n.folder.kind === "private" && !isMine(n.folder, user)),
    },
  ];
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of privateRoots.data ?? []) m.set(p.folder.id, p.reportCount);
    return m;
  }, [privateRoots.data]);

  const askDeleteFolder = (f: Folder) => {
    removeFolder.reset();
    void askToDelete(
      decisions.ask,
      `folder:${f.id}`,
      `Delete ${f.name}?`,
      "Only an empty folder can be deleted.",
      "Delete folder",
      () => removeFolder.mutateAsync(f),
    ).catch(() => {});
  };

  const columns: Column<ReportSummary>[] = [
    {
      key: "name",
      label: "Report",
      width: "minmax(0,1.6fr)",
      render: (r) => <Cell strong main={r.name} sub={r.description} />,
    },
    {
      key: "folder",
      label: "Folder",
      width: "minmax(0,1fr)",
      render: (r) => <Cell main={where(r)} />,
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

  const canNewFolder = folder ? folder.canCreate : isAdmin;
  const newHere =
    folder && folder.permission === "edit" ? `?kind=report&folder=${folder.id}` : "?kind=report";
  const filtered = !!(q || model);
  const folderName = folder ? folderLabel(folder, user) : null;
  const folderError = folderList.error ?? removeFolder.error;
  return (
    <FilePage
      title="Reports"
      sub="Every report you can open, by folder. Select one to preview it; double-click or Open to work on it."
      actions={
        canCreate && <Button onClick={() => shell.openFile("new", newHere)}>New report</Button>
      }
      filters={
        <>
          <FilterInput
            label="Search reports"
            value={q}
            onChange={setQ}
            placeholder="Search all folders"
          />
          <FilterSelect label="Model" value={model} onChange={setModel}>
            <option value="">All models</option>
            {models.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </FilterSelect>
          {q && folder && <span className="text-xs text-fg-3">Searching all folders</span>}
        </>
      }
      preview={
        current ? (
          <ReportPreview report={current} where={where(current)} />
        ) : (
          <PreviewEmpty>
            Select a report to see its blocks, prompts, schedules and runs.
          </PreviewEmpty>
        )
      }
    >
      {list.error && <Alert>{message(list.error, "Couldn’t load reports")}</Alert>}
      <div className="flex min-w-0 items-start gap-3.5 max-md:flex-col">
        <section
          aria-label="Folder list"
          className="w-60 shrink-0 border border-line bg-surface max-md:w-full"
        >
          <div className="flex h-9 items-center gap-0.5 border-b border-line-soft bg-chrome pr-1 pl-3">
            <h2 className="min-w-0 flex-1 truncate text-xs font-semibold text-fg-2">
              {folderName ?? "Folders"}
            </h2>
            {canNewFolder && (
              <Button
                size="icon"
                variant="ghost"
                aria-label={folder ? `New folder in ${folderName}` : "New top-level folder"}
                title={folder ? "New subfolder" : "New top-level folder"}
                onClick={() => setDialog({ kind: "create", parent: folder })}
              >
                <FolderPlus />
              </Button>
            )}
            {folder?.canManage && (
              <>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={`Rename ${folderName}`}
                  title="Rename folder"
                  onClick={() => setDialog({ kind: "rename", folder })}
                >
                  <Pencil />
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={`Delete ${folderName}`}
                  title="Delete folder"
                  onClick={() => askDeleteFolder(folder)}
                >
                  <Trash2 />
                </Button>
              </>
            )}
            {isAdmin && folder?.kind === "shared" && (
              <Button
                size="icon"
                variant="ghost"
                aria-label={`Permissions for ${folderName}`}
                title="Permissions"
                onClick={() => setDialog({ kind: "permissions", folder })}
              >
                <ShieldCheck />
              </Button>
            )}
          </div>
          <FolderTree
            sections={sections}
            selected={folderId}
            onSelect={setFolder}
            user={user}
            counts={counts}
          />
          {folderList.isPending && <p className="px-3 pb-2 text-xs text-fg-4">Loading folders…</p>}
        </section>
        <div className="flex min-w-0 flex-1 flex-col gap-3.5 max-md:w-full">
          {folderError && (
            <Alert>
              {removeFolder.error
                ? folderDeleteMessage(removeFolder.error)
                : message(folderError, "Couldn’t load folders")}
            </Alert>
          )}
          <DataGrid
            label="Reports"
            columns={columns}
            rows={rows}
            rowKey={(r) => r.id}
            rowLabel={(r) => r.name}
            selected={selected}
            onSelect={select}
            onOpen={open}
            loading={source.isPending && source.fetchStatus !== "idle"}
            empty={
              filtered ? (
                "No reports match these filters."
              ) : folder ? (
                `No reports you can open in ${folderName}.`
              ) : (
                <>
                  <FileBarChart2 aria-hidden className="size-6 text-fg-faint" strokeWidth={1.5} />
                  <span>
                    No reports yet.
                    {canCreate
                      ? " Create one from New and drag fields onto it."
                      : " An editor can create one."}
                  </span>
                </>
              )
            }
          />
        </div>
      </div>
      {dialog?.kind === "permissions" && (
        <FolderPermissionsDialog folder={dialog.folder} onClose={() => setDialog(null)} />
      )}
      {(dialog?.kind === "create" || dialog?.kind === "rename") && (
        <FolderNameDialog
          action={dialog}
          onClose={() => setDialog(null)}
          onDone={(f) => dialog.kind === "create" && setFolder(f.id)}
        />
      )}
    </FilePage>
  );
}

function ReportPreview({ report, where }: { report: ReportSummary; where: string }) {
  const shell = useShell();
  const qc = useQueryClient();
  const canEdit = canEditReport(shell.user, report);
  const canDuplicate = hasRole(shell.user, "editor");
  const [placing, setPlacing] = useState<"move" | "duplicate" | null>(null);
  const detail = useQuery({
    queryKey: reportKey(report.id),
    queryFn: () => api.getReport(report.id),
  });
  const schedules = useQuery({
    queryKey: schedulesKey(report.id),
    queryFn: () => api.listSchedules(report.id),
    select: (d) => d.schedules,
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
  const del = useMutation({
    mutationFn: () => api.deleteReport(report.id),
    onSuccess: async () => {
      shell.dropDoc({ kind: "report", ref: report.id });
      await qc.invalidateQueries({ queryKey: REPORTS_KEY });
      await qc.invalidateQueries({ queryKey: FOLDERS_KEY });
    },
  });
  const def = detail.data?.definition;
  const prompts = def?.filters.filter((f) => f.prompt) ?? [];
  const error = run.error;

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
        meta={`${where} · ${report.model.name} · revision ${report.revision} · saved ${timeAgo(report.updatedAt)}${report.updatedBy ? ` by ${report.updatedBy.displayName}` : ""}`}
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
        {canDuplicate && (
          <Button size="sm" variant="outline" onClick={() => setPlacing("duplicate")}>
            Duplicate
          </Button>
        )}
        {canEdit && (
          <Button size="sm" variant="outline" onClick={() => setPlacing("move")}>
            Move
          </Button>
        )}
        {canEdit && (
          <Button size="sm" variant="outline" className="text-bad" onClick={askDelete}>
            Delete
          </Button>
        )}
      </PreviewActions>
      {placing && (
        <ReportFolderDialog
          report={report}
          action={placing}
          onClose={() => setPlacing(null)}
          onDone={(r) => {
            if (placing === "duplicate") shell.openDoc({ kind: "report", ref: r.id }, "edit");
          }}
        />
      )}
      {error && <Alert>{message(error, "That didn’t work")}</Alert>}
      <PreviewSection title="Blocks" empty={detail.isPending ? "Loading…" : "No blocks yet."}>
        {def?.blocks.length
          ? def.blocks.map((b) => (
              <PreviewRow
                key={b.id}
                k={
                  b.title ||
                  `Untitled ${b.type === "kpi" ? "KPI" : TYPE_LABEL[b.type].toLowerCase()}`
                }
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
