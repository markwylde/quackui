import { defaultAlias, type Source } from "@quackui/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Database } from "lucide-react";
import { type ChangeEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { hasRole } from "@/auth";
import { askToDelete, useDecisions } from "@/browser/decisions";
import { useFileListCommands } from "@/browser/file-list";
import { plural, SOURCE_STATUS, SourceStatusBadge, sourceWhere, when } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ApiError, api } from "@/lib/api";
import { formatBytes, formatCount, timeAgo } from "@/lib/format";
import { localId } from "@/lib/id";
import { SOURCES_KEY, sourcesPollInterval } from "@/lib/keys";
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
  const all = list.data?.sources ?? [];
  const rows = all.filter((s) => matches(q, `${s.name} ${s.relativePath}`));
  const [selected, select] = useSelected(rows.map((s) => s.id));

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

  useFileListCommands({
    ids: rows.map((row) => row.id),
    selected,
    select,
    filters: { query: q },
    setFilters(input) {
      if (input.query !== undefined) setQ(input.query);
    },
  });
  const current = rows.find((s) => s.id === selected) ?? null;
  const scanning = !!list.data?.scanning || scan.isPending;

  const columns: Column<Source>[] = [
    {
      key: "name",
      label: "Source",
      width: "minmax(0,1.6fr)",
      render: (s) => <Cell strong main={s.name} sub={sourceWhere(s)} />,
    },
    {
      key: "tables",
      label: "Tables",
      width: "minmax(56px,0.5fr)",
      align: "right",
      render: (s) => <Cell main={s.tableCount ?? "—"} />,
    },
    {
      key: "size",
      label: "Size",
      width: "minmax(64px,0.6fr)",
      align: "right",
      render: (s) => <Cell main={formatBytes(s.sizeBytes)} />,
    },
    {
      key: "status",
      label: "Status",
      width: "minmax(0,1fr)",
      render: (s) => (
        <span className="pl-3">
          <SourceStatusBadge source={s} />
        </span>
      ),
    },
    {
      key: "scanned",
      label: "Last scanned",
      width: "minmax(0,1fr)",
      render: (s) => <Cell main={when(s.lastScannedAt)} />,
    },
  ];

  return (
    <FilePage
      title="Sources"
      sub="DuckDB and Parquet files in the data folder, plus uploads. Rescan to pick up new or changed files."
      actions={
        isAdmin && (
          <>
            <Button variant="outline" onClick={() => scan.mutate()} disabled={scanning}>
              {scanning ? "Scanning…" : "Rescan folder"}
            </Button>
            <Button onClick={() => fileInput.current?.click()} aria-busy={status === "uploading"}>
              {progress !== null ? `Uploading ${Math.round(progress * 100)}%` : "Upload…"}
            </Button>
            <input
              ref={fileInput}
              type="file"
              accept=".duckdb,.ddb,.db,.parquet"
              className="hidden"
              aria-label="Data file to upload"
              onChange={onFile}
            />
          </>
        )
      }
      filters={<FilterInput label="Filter sources" value={q} onChange={setQ} />}
      preview={
        current ? (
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
        rowKey={(s) => s.id}
        rowLabel={(s) => `${s.name}, ${SOURCE_STATUS[s.status].label}`}
        selected={selected}
        onSelect={select}
        onOpen={(s) => shell.openDoc({ kind: "source", ref: s.id }, "read")}
        loading={list.isPending}
        empty={
          q ? (
            "No sources match this filter."
          ) : (
            <>
              <Database aria-hidden className="size-6 text-fg-faint" strokeWidth={1.5} />
              <span>
                No DuckDB or Parquet files yet. Put files in the data folder
                {isAdmin ? " and rescan, or upload one" : ""}.
              </span>
            </>
          )
        }
      />
    </FilePage>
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
  const detail = useQuery({
    queryKey: ["source", source.id],
    queryFn: () => api.getSource(source.id),
    enabled: source.status === "ready",
  });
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
    source.location === "data" ? `data/${source.relativePath}` : "Uploaded",
    formatBytes(source.sizeBytes),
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
      "The uploaded file is removed. Models that use it will need review.",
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
        <Alert title="QuackUI couldn’t read this file">{source.error ?? "Unknown error."}</Alert>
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
        {isAdmin && source.location === "uploads" && (
          <Button size="sm" variant="outline" className="text-bad" onClick={askDelete}>
            Delete
          </Button>
        )}
      </PreviewActions>
      {scan.error && <Alert>{message(scan.error)}</Alert>}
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
