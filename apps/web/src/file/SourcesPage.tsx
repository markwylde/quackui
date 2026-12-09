import { defaultAlias, type Source } from "@quackui/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Database, Folder } from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { hasRole } from "@/auth";
import { askToDelete, useDecisions } from "@/browser/decisions";
import { useFileListCommands } from "@/browser/file-list";
import {
  connectionLine,
  PostgresSourceDialog,
  SSL_MODE_LABEL,
} from "@/components/sources/PostgresSourceDialog";
import { plural, SOURCE_STATUS, SourceStatusBadge, sourceWhere, when } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ApiError, api } from "@/lib/api";
import { dialectLine, FORMAT_LABEL } from "@/lib/csv-settings";
import { formatBytes, formatCount, timeAgo } from "@/lib/format";
import { localId } from "@/lib/id";
import { SOURCES_KEY, sourcesPollInterval } from "@/lib/keys";
import {
  ancestorsOf,
  buildSourceTree,
  POSTGRES_FOLDER,
  readCollapsed,
  type SourceFolderRow,
  type SourceTreeRow,
  UPLOADS_FOLDER,
  writeCollapsed,
} from "@/lib/source-tree";
import { cn } from "@/lib/utils";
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

const message = (e: unknown, fallback = "Something went wrong") =>
  e instanceof ApiError ? e.message : fallback;

type DraftIntent = {
  controller: AbortController;
  source?: Source;
  phase: "uploading" | "waiting" | "drafting" | "scan-error" | "draft-error" | "scan-retry";
};

export function SourcesPage() {
  const shell = useShell();
  const qc = useQueryClient();
  const isAdmin = hasRole(shell.user, "admin");
  const list = useQuery({
    queryKey: SOURCES_KEY,
    queryFn: api.listSources,
    refetchInterval: (q) => sourcesPollInterval(q.state.data),
  });
  const scan = useMutation({
    mutationFn: api.scanSources,
    onSuccess: () => qc.invalidateQueries({ queryKey: SOURCES_KEY }),
  });
  const fileInput = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const intent = useRef<DraftIntent | null>(null);
  const [status, setStatus] = useState<DraftIntent["phase"] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  useLayoutEffect(() => {
    const cancel = () => {
      intent.current?.controller.abort();
      intent.current = null;
    };
    window.addEventListener("pagehide", cancel);
    return () => {
      window.removeEventListener("pagehide", cancel);
      cancel();
    };
  }, []);

  const [q, setQ] = useState("");
  const filtering = q.trim() !== "";
  const all = useMemo(() => list.data?.sources ?? [], [list.data?.sources]);
  const userId = shell.user.id;
  const [collapsed, setCollapsed] = useState(() => readCollapsed(userId));
  const updateCollapsed = useCallback(
    (change: (prev: Set<string>) => Set<string>) =>
      setCollapsed((prev) => {
        const next = change(prev);
        writeCollapsed(userId, next);
        return next;
      }),
    [userId],
  );
  const tree = useMemo(() => buildSourceTree(all, { collapsed, query: q }), [all, collapsed, q]);
  const rows = tree.rows;
  // Visible sources first so the default selection is still the first file, then folders, then
  // sources in collapsed folders, which stay selectable (their folders open when selected).
  const selectable = useMemo(() => {
    const visible = new Set(rows.map((r) => r.id));
    return [
      ...rows.filter((r) => r.kind === "source").map((r) => r.id),
      ...rows.filter((r) => r.kind === "folder").map((r) => r.id),
      ...tree.sourceIds.filter((id) => !visible.has(id)),
    ];
  }, [rows, tree.sourceIds]);
  const [selected, select] = useSelected(selectable);

  // A source selected inside a collapsed folder (by link, upload or command) opens its folders.
  const lastSelected = useRef<string | null>(null);
  // The source a collapse just hid: it stays selected until the folder takes over, so leave it.
  const hiddenByCollapse = useRef<string | null>(null);
  useEffect(() => {
    // Filtered folders already show open, and clearing the filter leaves the saved state alone.
    if (selected === lastSelected.current) return;
    if (filtering) {
      lastSelected.current = selected;
      return;
    }
    if (selected && selected === hiddenByCollapse.current) return;
    hiddenByCollapse.current = null;
    lastSelected.current = selected;
    if (!selected || !tree.parents.has(selected)) return;
    const closed = ancestorsOf(tree, selected).filter((id) => collapsed.has(id));
    if (closed.length)
      updateCollapsed((prev) => new Set([...prev].filter((id) => !closed.includes(id))));
  }, [selected, tree, collapsed, updateCollapsed, filtering]);

  const toggle = (folder: SourceFolderRow) => {
    if (filtering) return;
    if (folder.expanded && selected && ancestorsOf(tree, selected).includes(folder.id)) {
      hiddenByCollapse.current = selected;
      select(folder.id);
    }
    updateCollapsed((prev) => {
      const next = new Set(prev);
      if (folder.expanded) next.add(folder.id);
      else next.delete(folder.id);
      return next;
    });
  };

  const setPhase = useCallback((job: DraftIntent, phase: DraftIntent["phase"]) => {
    job.phase = phase;
    setStatus(phase);
  }, []);
  const startDraft = useCallback(
    async (job: DraftIntent, source: Source) => {
      if (intent.current !== job || (job.phase !== "waiting" && job.phase !== "draft-error"))
        return;
      setPhase(job, "drafting");
      setError(null);
      try {
        const d = await api.draftModel({
          sources: [{ sourceId: source.id, alias: defaultAlias(source.name) }],
        });
        if (intent.current !== job) return;
        intent.current = null;
        setStatus(null);
        const name = source.name
          .replace(/\.[^.]+$/, "")
          .replaceAll("_", " ")
          .trim();
        await shell.openDoc({ kind: "modelDraft", ref: localId() }, "edit", {
          data: { ...d, name: name || "New model", description: "" },
        });
      } catch (err) {
        if (intent.current !== job) return;
        setPhase(job, "draft-error");
        setError(message(err, "Couldn’t draft a model from this source"));
      }
    },
    [setPhase, shell],
  );

  const activeSource = all.find((s) => s.id === intent.current?.source?.id);
  useEffect(() => {
    const job = intent.current;
    if (status !== "waiting" || job?.phase !== "waiting" || !activeSource) return;
    if (activeSource.status === "ready") {
      void startDraft(job, activeSource);
    } else if (activeSource.status === "error" || activeSource.status === "missing") {
      setPhase(job, "scan-error");
      setError(activeSource.error ?? "The uploaded file could not be read.");
    }
  }, [activeSource, setPhase, startDraft, status]);

  const transfer = async (file: File) => {
    intent.current?.controller.abort();
    const job: DraftIntent = { controller: new AbortController(), phase: "uploading" };
    intent.current = job;
    setPhase(job, "uploading");
    setProgress(0);
    setError(null);
    try {
      const { source, scanWarning } = await api.uploadSource(
        file,
        (fraction) => {
          if (intent.current === job) setProgress(fraction);
        },
        job.controller.signal,
      );
      void qc.invalidateQueries({ queryKey: SOURCES_KEY });
      if (intent.current !== job) return;
      job.source = source;
      select(source.id);
      setPhase(job, scanWarning ? "scan-error" : "waiting");
      setError(scanWarning ?? null);
    } catch (err) {
      if (intent.current !== job) return;
      intent.current = null;
      setStatus(null);
      setError(message(err, "Upload failed"));
    } finally {
      if (intent.current === job || !intent.current) setProgress(null);
    }
  };
  const onFile = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) void transfer(f);
    e.target.value = "";
  };
  const draftFromPreview = (source: Source) => {
    const job = intent.current;
    if (job?.source?.id === source.id && job.phase === "drafting") return;
    job?.controller.abort();
    const next: DraftIntent = { controller: new AbortController(), source, phase: "waiting" };
    intent.current = next;
    void startDraft(next, source);
  };
  const retry = async () => {
    const job = intent.current;
    const source = activeSource ?? job?.source;
    if (!job || !source || (job.phase !== "scan-error" && job.phase !== "draft-error")) return;
    if (source.status === "ready") {
      setPhase(job, "waiting");
      await startDraft(job, source);
      return;
    }
    setPhase(job, "scan-retry");
    setError(null);
    try {
      await api.scanSources();
      if (intent.current !== job) return;
      await qc.invalidateQueries({ queryKey: SOURCES_KEY });
      if (intent.current !== job) return;
      setPhase(job, "waiting");
    } catch (err) {
      if (intent.current !== job) return;
      setPhase(job, "scan-error");
      setError(message(err, "Couldn’t request a scan"));
    }
  };

  const current =
    (selected && all.find((s) => s.id === selected && tree.parents.has(s.id))) || null;
  const currentFolder = selected ? (tree.folders.get(selected) ?? null) : null;
  useFileListCommands({
    ids: tree.sourceIds,
    selected: current?.id ?? null,
    select,
    filters: { query: q },
    setFilters(input) {
      if (input.query !== undefined) setQ(input.query);
    },
  });
  const scanning = !!list.data?.scanning || scan.isPending;

  const columns: Column<SourceTreeRow>[] = [
    {
      key: "name",
      label: "Source",
      width: "minmax(0,1.6fr)",
      render: (r) =>
        r.kind === "folder" ? (
          <div className="flex min-w-0 items-center gap-1" style={{ paddingLeft: r.depth * 16 }}>
            <button
              type="button"
              tabIndex={-1}
              aria-label={`${r.expanded ? "Collapse" : "Expand"} ${r.name}`}
              disabled={filtering}
              onClick={(e) => {
                e.stopPropagation();
                toggle(r);
              }}
              onDoubleClick={(e) => e.stopPropagation()}
              className="grid size-4 shrink-0 place-items-center text-fg-3 hover:text-fg disabled:opacity-40"
            >
              <ChevronRight
                aria-hidden
                className={cn("size-3.5 transition-transform", r.expanded && "rotate-90")}
              />
            </button>
            <Folder aria-hidden className="size-4 shrink-0 text-fg-3" strokeWidth={1.75} />
            <span className="flex min-w-0 flex-col gap-px pl-1">
              <Cell
                strong
                main={`${r.name}/`}
                sub={plural(r.count, r.id === POSTGRES_FOLDER ? "database" : "file")}
              />
            </span>
          </div>
        ) : (
          <div className="flex min-w-0 flex-col gap-px" style={{ paddingLeft: r.depth * 16 + 20 }}>
            <Cell
              strong
              main={r.source.name}
              sub={
                r.source.status === "missing" || r.source.status === "error"
                  ? sourceWhere(r.source)
                  : undefined
              }
            />
          </div>
        ),
    },
    {
      key: "tables",
      label: "Tables",
      width: "minmax(56px,0.5fr)",
      align: "right",
      render: (r) => (r.kind === "source" ? <Cell main={r.source.tableCount ?? "—"} /> : null),
    },
    {
      key: "size",
      label: "Size",
      width: "minmax(64px,0.6fr)",
      align: "right",
      render: (r) => (
        <Cell main={formatBytes(r.kind === "source" ? r.source.sizeBytes : r.sizeBytes)} />
      ),
    },
    {
      key: "status",
      label: "Status",
      width: "minmax(0,1fr)",
      render: (r) =>
        r.kind === "source" ? (
          <span className="pl-3">
            <SourceStatusBadge source={r.source} />
          </span>
        ) : null,
    },
    {
      key: "scanned",
      label: "Last scanned",
      width: "minmax(0,1fr)",
      render: (r) => (r.kind === "source" ? <Cell main={when(r.source.lastScannedAt)} /> : null),
    },
  ];

  const onRowKey = (
    e: KeyboardEvent<Element>,
    row: SourceTreeRow,
    focus: (id: string) => void,
  ): boolean => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
    const go = (id: string) => {
      select(id);
      focus(id);
    };
    if (e.key === "ArrowRight") {
      e.preventDefault();
      if (row.kind === "folder") {
        if (!row.expanded) toggle(row);
        else {
          const next = rows[rows.findIndex((r) => r.id === row.id) + 1];
          if (next?.parentId === row.id) go(next.id);
        }
      }
      return true;
    }
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      if (row.kind === "folder" && row.expanded && !filtering) toggle(row);
      else if (row.parentId) go(row.parentId);
      return true;
    }
    return false;
  };

  return (
    <FilePage
      title="Sources"
      sub="DuckDB, Parquet and CSV files in the data folder, uploads and Postgres databases. Rescan to pick up new or changed files."
      actions={
        isAdmin && (
          <>
            <Button variant="outline" onClick={() => scan.mutate()} disabled={scanning}>
              {scanning ? "Scanning…" : "Rescan folder"}
            </Button>
            <Button variant="outline" onClick={() => setAdding(true)}>
              Add Postgres…
            </Button>
            <Button onClick={() => fileInput.current?.click()} aria-busy={status === "uploading"}>
              {progress !== null ? `Uploading ${Math.round(progress * 100)}%` : "Upload…"}
            </Button>
            <input
              ref={fileInput}
              type="file"
              accept=".duckdb,.ddb,.db,.parquet,.csv,.tsv"
              className="hidden"
              aria-label="Data file to upload"
              onChange={onFile}
            />
          </>
        )
      }
      filters={<FilterInput label="Filter sources" value={q} onChange={setQ} />}
      preview={
        currentFolder ? (
          <FolderPreview
            key={currentFolder.id}
            folder={currentFolder}
            canToggle={!filtering}
            onToggle={() => toggle(currentFolder)}
          />
        ) : current ? (
          <SourcePreview
            key={current.id}
            source={current}
            drafting={activeSource?.id === current.id && status === "drafting"}
            onDraft={() => draftFromPreview(current)}
            onRetryScan={
              activeSource?.id === current.id &&
              (status === "scan-error" || status === "scan-retry")
                ? () => void retry()
                : undefined
            }
            retrying={status === "scan-retry"}
          />
        ) : (
          <PreviewEmpty>Select a source to see its tables.</PreviewEmpty>
        )
      }
    >
      {adding && (
        <PostgresSourceDialog
          onClose={() => setAdding(false)}
          onSaved={(s, scanWarning) => {
            select(s.id);
            if (scanWarning) setError(scanWarning);
          }}
        />
      )}
      {error && (
        <Alert>
          <p>{error}</p>
          {(status === "scan-error" || status === "draft-error") && (
            <Button size="sm" variant="outline" onClick={() => void retry()}>
              {status === "draft-error" || activeSource?.status === "ready"
                ? "Retry draft"
                : "Retry scan"}
            </Button>
          )}
        </Alert>
      )}
      {(status === "drafting" || status === "waiting") && (
        <p role="status" className="text-fg-3">
          {status === "drafting"
            ? "Preparing the model draft…"
            : "Waiting for the uploaded catalog…"}
        </p>
      )}
      {scan.error && <Alert>{message(scan.error)}</Alert>}
      {list.error && <Alert>{message(list.error, "Couldn’t load sources")}</Alert>}
      {list.data?.scanning && (
        <p role="status" className="text-fg-3">
          Scanning the data folder…
        </p>
      )}
      <DataGrid
        label="Sources"
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        rowLabel={(r) =>
          r.kind === "folder"
            ? `${r.name}/, ${plural(r.count, r.id === POSTGRES_FOLDER ? "database" : "file")}`
            : `${r.source.name}, ${SOURCE_STATUS[r.source.status].label}`
        }
        rowAttrs={(r) => ({
          level: r.depth + 1,
          expanded: r.kind === "folder" ? r.expanded : undefined,
        })}
        onRowKey={onRowKey}
        selected={selected}
        onSelect={select}
        onOpen={(r) =>
          r.kind === "folder"
            ? toggle(r)
            : shell.openDoc({ kind: "source", ref: r.source.id }, "read")
        }
        loading={list.isPending}
        empty={
          q ? (
            "No sources match this filter."
          ) : (
            <>
              <Database aria-hidden className="size-6 text-fg-faint" strokeWidth={1.5} />
              <span>
                No DuckDB, Parquet or CSV files yet. Put files in the data folder
                {isAdmin ? " and rescan, or upload one" : ""}.
              </span>
            </>
          )
        }
      />
    </FilePage>
  );
}

function FolderPreview({
  folder,
  canToggle,
  onToggle,
}: {
  folder: SourceFolderRow;
  canToggle: boolean;
  onToggle: () => void;
}) {
  const pg = folder.id === POSTGRES_FOLDER;
  const meta = [
    folder.id === UPLOADS_FOLDER ? "Uploads" : pg ? "Postgres databases" : folder.path,
    plural(folder.count, pg ? "database" : "file"),
    pg ? null : formatBytes(folder.sizeBytes),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      <PreviewHeader title={`${folder.name}/`} meta={meta} />
      {canToggle && (
        <PreviewActions>
          <Button size="sm" variant="outline" onClick={onToggle}>
            {folder.expanded ? "Collapse" : "Expand"}
          </Button>
        </PreviewActions>
      )}
    </>
  );
}

function SourcePreview({
  source,
  drafting,
  onDraft,
  onRetryScan,
  retrying,
}: {
  source: Source;
  drafting: boolean;
  onDraft: () => void;
  onRetryScan?: () => void;
  retrying: boolean;
}) {
  const shell = useShell();
  const qc = useQueryClient();
  const isAdmin = hasRole(shell.user, "admin");
  const pg = source.location === "postgres";
  const detail = useQuery({
    queryKey: ["source", source.id],
    queryFn: () => api.getSource(source.id),
    enabled: source.status === "ready" || source.format === "csv" || (pg && isAdmin),
  });
  const [editing, setEditing] = useState(false);
  const [scanWarning, setScanWarning] = useState<string | null>(null);
  const scan = useMutation({
    mutationFn: api.scanSources,
    onSuccess: () => qc.invalidateQueries({ queryKey: SOURCES_KEY }),
  });
  const decisions = useDecisions();
  const del = useMutation({
    mutationFn: () => api.deleteSource(source.id),
    onSuccess: async () => {
      shell.dropDoc({ kind: "source", ref: source.id });
      await qc.invalidateQueries({ queryKey: SOURCES_KEY });
    },
  });
  const tables = detail.data?.catalog?.tables ?? [];
  const ready = source.status === "ready";
  const meta = [
    source.location === "data" ? `data/${source.relativePath}` : pg ? "Postgres" : "Uploaded",
    pg ? null : formatBytes(source.sizeBytes),
    source.tableCount !== null ? plural(source.tableCount, "table") : null,
    source.lastScannedAt ? `scanned ${timeAgo(source.lastScannedAt)}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const askDelete = () => {
    del.reset();
    void askToDelete(
      decisions.ask,
      `source:${source.id}`,
      `Delete ${source.name}?`,
      pg
        ? "Its connection and stored password are removed; the database itself is untouched."
        : "The uploaded file is removed. Models that use it will need review.",
      "Delete source",
      () => del.mutateAsync(),
    ).catch(() => {});
  };
  return (
    <>
      <PreviewHeader title={source.name} badge={SOURCE_STATUS[source.status]} meta={meta} />
      {source.status === "missing" && (
        <Alert tone="warning" title="No longer in the data folder">
          Models built on it can’t run until the file is back. Put it back and rescan.
        </Alert>
      )}
      {source.status === "error" && (
        <Alert
          title={pg ? "QuackUI couldn’t read this database" : "QuackUI couldn’t read this file"}
        >
          {source.error ?? "Unknown error."}
        </Alert>
      )}
      <PreviewActions>
        {isAdmin && ready && (
          <Button size="sm" disabled={drafting} onClick={onDraft}>
            New model from this source
          </Button>
        )}
        <Button
          size="sm"
          variant={isAdmin && ready ? "outline" : "primary"}
          onClick={() => shell.openDoc({ kind: "source", ref: source.id }, "read")}
        >
          Open
        </Button>
        {isAdmin && (
          <Button
            size="sm"
            variant="outline"
            disabled={scan.isPending || retrying}
            onClick={onRetryScan ?? (() => scan.mutate())}
          >
            {source.status === "pending" || source.status === "error" ? "Retry scan" : "Rescan"}
          </Button>
        )}
        {isAdmin && pg && (
          <Button
            size="sm"
            variant="outline"
            disabled={!detail.data?.postgres}
            onClick={() => setEditing(true)}
          >
            Edit
          </Button>
        )}
        {isAdmin && (source.location === "uploads" || pg) && (
          <Button size="sm" variant="outline" className="text-bad" onClick={askDelete}>
            Delete
          </Button>
        )}
      </PreviewActions>
      {editing && detail.data?.postgres && (
        <PostgresSourceDialog
          source={source}
          connection={detail.data.postgres}
          onClose={() => setEditing(false)}
          onSaved={(_, warning) => setScanWarning(warning ?? null)}
        />
      )}
      {scanWarning && <Alert>{scanWarning}</Alert>}
      {scan.error && <Alert>{message(scan.error)}</Alert>}
      <PreviewRow
        k="Format"
        v={
          source.format === "csv"
            ? dialectLine(detail.data?.csv?.dialect)
            : FORMAT_LABEL[source.format]
        }
      />
      {detail.data?.postgres && (
        <>
          <PreviewRow k="Connection" mono v={connectionLine(detail.data.postgres)} />
          <PreviewRow k="TLS" v={SSL_MODE_LABEL[detail.data.postgres.sslMode]} />
          <PreviewRow
            k="Schemas"
            v={
              detail.data.postgres.schemas.length ? detail.data.postgres.schemas.join(", ") : "All"
            }
          />
          <PreviewRow k="Password" v={detail.data.postgres.passwordSet ? "Set" : "Not set"} />
        </>
      )}
      {ready && (
        <PreviewSection title="Tables" empty={detail.isPending ? "Loading…" : "No tables."}>
          {tables.length
            ? tables.map((t) => (
                <PreviewRow
                  key={`${t.schema}.${t.name}`}
                  mono
                  k={t.schema === "main" ? t.name : `${t.schema}.${t.name}`}
                  v={`${t.rowCount === undefined ? "rows hidden" : `${formatCount(t.rowCount)} rows`} · ${t.columns.length} cols`}
                />
              ))
            : undefined}
        </PreviewSection>
      )}
      {del.error && <Alert>{message(del.error)}</Alert>}
    </>
  );
}
