import { hasMasked, type PartResults, tabBlocks, tabOrFirst, tabSections } from "@quackui/report";
import {
  type Block,
  type DataBlock,
  type ExportFormat,
  isActiveRun,
  isDataBlock,
  periodLabel,
  type QueryResult,
  type RenderBlockData,
  type ReportTab,
  type ResultValue,
  type RunDetail,
  type RunPart,
  type RunQueryInfo,
  type RunResultsResponse,
} from "@quackui/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Ban,
  Download,
  FileBarChart2,
  FileSpreadsheet,
  FileText,
  History,
  Info,
  Loader2,
  PanelBottom,
  PanelRight,
  Printer,
  RotateCw,
  Send,
  XCircle,
} from "lucide-react";
import { useId, useMemo, useState } from "react";
import { useExportCommands } from "@/browser/export";
import { RunAlert } from "@/components/delivery/AlertState";
import { DeliveryHistory, SendDialog } from "@/components/delivery/RunDelivery";
import { useExports } from "@/components/export/exports";
import { onlyTab, runPrintPayload } from "@/components/print/payloads";
import { usePrint } from "@/components/print/print";
import { BlockResultView, blockTitle } from "@/components/report/BlockView";
import { ContentFrame, ContentView, ImageReport } from "@/components/report/ContentView";
import { ContextMenu, type MenuState } from "@/components/report/canvas/ContextMenu";
import { pageHeight, ReportLayoutView } from "@/components/report/canvas/ReportLayout";
import { PeriodDates } from "@/components/report/periods";
import { formatValue } from "@/components/report/results";
import { SectionList } from "@/components/report/Sections";
import { TabBar } from "@/components/report/TabBar";
import { ColumnScopeNotice, RunDataWithheld } from "@/components/rows/notices";
import {
  dateTime,
  formatDuration,
  RUN_STATUS_LABEL,
  RunStatusBadge,
  triggerText,
} from "@/components/runs/RunBits";
import { Alert } from "@/components/ui/alert";
import { ApiError, api } from "@/lib/api";
import { RUNS_KEY } from "@/lib/keys";
import { cn } from "@/lib/utils";
import { useShell } from "@/shell/context";
import {
  DocBody,
  DocError,
  DocHeader,
  DocLoading,
  GONE,
  useDocSearch,
  useDocTitle,
  useForgetWhenGone,
} from "@/shell/DocFrame";
import { PaneEmpty, PaneSection, PaneSlot } from "@/shell/Pane";
import { type Command, DocRibbon, type RibbonTab } from "@/shell/Ribbon";
import { Status, type StatusTone } from "@/shell/Status";
import { useDoc } from "@/shell/slots";
import { useWorkspace, useWorkspaceState } from "@/shell/workspace";

export const runKey = (id: string) => [...RUNS_KEY, "detail", id] as const;

const PART_LABEL: Record<RunPart, string> = {
  main: "Cells",
  rowTotals: "Row totals",
  colTotals: "Column totals",
  grand: "Grand total",
  comparison: "Comparison",
};

function Note({
  children,
  tone = "muted",
}: {
  children: React.ReactNode;
  tone?: "muted" | "error";
}) {
  return tone === "error" ? (
    <p className="flex items-start gap-2 px-3 py-6 text-bad">
      <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
      {children}
    </p>
  ) : (
    <p className="px-3 py-6 text-center text-fg-3">{children}</p>
  );
}

type RecordedResult = RunResultsResponse["results"][number];

/** Why a block of a finished run has no stored data to export, or null when it has. */
export function runBlockReason(
  run: RunDetail,
  block: Block,
  queries: RunQueryInfo[],
): string | null {
  if (!isDataBlock(block)) return "Text and images have no data to export";
  if (!queries.length)
    return (
      run.logs.find((l) => l.blockId === block.id)?.message ??
      (run.status === "cancelled" ? "Not run: the run was cancelled" : "Not run")
    );
  const failed = queries.find((q) => q.status === "error");
  if (failed) return `This block failed${failed.error ? `: ${failed.error}` : ""}`;
  if (queries.some((q) => q.status === "running")) return "The run hasn’t finished";
  if (queries.some((q) => q.status === "cancelled")) return "Stopped: the run was cancelled";
  if (queries.some((q) => q.resultOmitted))
    return "Its rows weren’t kept: the run reached its storage limit";
  if (block.type === "chart" && block.unavailableChart)
    return "This chart requires a compatible version of QuackUI";
  return null;
}

/** A block's recorded results by part. */
function recordedParts(
  block: Block,
  queries: RunQueryInfo[],
  results: ReadonlyMap<number, RecordedResult>,
): PartResults {
  const parts: PartResults = {};
  for (const q of queries) {
    const r = results.get(q.seq);
    if (r?.blockId !== block.id || r.part !== q.part) continue;
    // Which sections Max rows cut is kept beside the rows.
    parts[q.part] =
      q.limitedPartitions && !r.result.limitedPartitions
        ? { ...r.result, limitedPartitions: q.limitedPartitions }
        : r.result;
  }
  return parts;
}

/** A run block's recorded results for the print layout, or why it has none. */
export function runBlockData(
  run: RunDetail,
  block: Block,
  queries: RunQueryInfo[],
  results: ReadonlyMap<number, RecordedResult>,
): RenderBlockData {
  const why =
    block.type === "chart" && block.unavailableChart ? null : runBlockReason(run, block, queries);
  if (why)
    return {
      status: "unavailable",
      message: `${why}.`,
      ...(queries.some((q) => q.resultOmitted) ? { omitted: true } : {}),
    };
  const byPart = recordedParts(block, queries, results);
  if (!byPart.main)
    return { status: "unavailable", message: "Recorded results are unavailable for this block." };
  return { status: "ok", results: byPart };
}

/** What a block of a run shows: its snapshot, or why there isn't one. */
function SnapshotBody({
  run,
  block,
  queries,
  results,
  resultState,
  label,
  section,
}: {
  run: RunDetail;
  block: DataBlock;
  queries: RunQueryInfo[];
  results: ReadonlyMap<number, RecordedResult>;
  resultState: "loading" | "error" | "settled";
  label: (id: string) => string;
  /** The section drawn: the block's part of its results, and the rows that set colour scales. */
  section?: { results: PartResults | undefined; scale: QueryResult | undefined };
}) {
  const active = isActiveRun(run.status);
  if (!queries.length) {
    if (active) return <Note>Waiting to run…</Note>;
    const why = run.logs.find((l) => l.blockId === block.id)?.message;
    return (
      <Note>
        {why ?? (run.status === "cancelled" ? "Not run: the run was cancelled." : "Not run.")}
      </Note>
    );
  }
  const failed = queries.find((q) => q.status === "error");
  if (failed) return <Note tone="error">{failed.error ?? "This block failed."}</Note>;
  if (queries.some((q) => q.status === "running"))
    return (
      <p className="flex items-center justify-center gap-2 px-3 py-6 text-fg-3">
        <Loader2 aria-hidden className="size-4 animate-spin" /> Running…
      </p>
    );
  if (queries.some((q) => q.status === "cancelled"))
    return <Note>Stopped: the run was cancelled.</Note>;
  const omitted = queries.filter((q) => q.resultOmitted);
  if (omitted.length)
    return (
      <Note>
        {omitted.reduce((n, q) => n + (q.rowCount ?? 0), 0).toLocaleString()} rows were returned but
        not kept ({omitted.map((q) => PART_LABEL[q.part].toLowerCase()).join(", ")}), because this
        run reached its storage limit. The SQL pane still shows what ran.
      </Note>
    );
  const byPart = section?.results ?? recordedParts(block, queries, results);
  if (!byPart.main && resultState === "error")
    return <Note tone="error">Couldn’t load the recorded results for this block.</Note>;
  if (!byPart.main && (active || resultState === "loading"))
    return (
      <p className="flex items-center justify-center gap-2 px-3 py-6 text-fg-3">
        <Loader2 aria-hidden className="size-4 animate-spin" /> Loading results…
      </p>
    );
  if (!byPart.main) return <Note>Recorded results are unavailable for this block.</Note>;
  if (block.type === "chart" && block.unavailableChart) {
    return (
      <>
        <Note>
          This chart requires a compatible version of QuackUI. Recorded data is shown below.
        </Note>
        <BlockResultView
          block={{
            ...block,
            type: "table",
            columns: byPart.main.columns.map(({ id, label }) => ({ field: id, label })),
          }}
          title="Recorded chart data"
          results={{ main: byPart.main }}
          label={label}
        />
      </>
    );
  }
  return (
    <BlockResultView
      block={block}
      title={blockTitle(block, label)}
      results={{ ...byPart, main: byPart.main }}
      label={label}
      scale={section?.scale}
    />
  );
}

/** One tab of a run, its sections as recorded. */
function RunTab({
  run,
  tab,
  results,
  resultState,
  label,
  actual,
  onFit,
  openMenu,
}: {
  run: RunDetail;
  tab: ReportTab;
  results: ReadonlyMap<number, RecordedResult>;
  resultState: "loading" | "error" | "settled";
  label: (id: string) => string;
  actual: boolean;
  onFit: (fit: number) => void;
  openMenu: (b: Block, at: { x: number; y: number }) => void;
}) {
  const blocks = useMemo(() => tabBlocks(run.definition, tab.id), [run.definition, tab.id]);
  const byBlock = useMemo(() => {
    const map = new Map<string, RunQueryInfo[]>();
    for (const q of run.queries) map.set(q.blockId, [...(map.get(q.blockId) ?? []), q]);
    return map;
  }, [run.queries]);
  const sections = useMemo(() => {
    if (!tab.section) return null;
    const data = blocks.filter(isDataBlock);
    return tabSections(
      tab.section,
      data.map((block) => {
        const queries = byBlock.get(block.id) ?? [];
        const parts = recordedParts(block, queries, results);
        return {
          block,
          results: parts.main && !runBlockReason(run, block, queries) ? parts : undefined,
          omitted: queries.some((q) => q.resultOmitted),
        };
      }),
    );
  }, [blocks, byBlock, results, run, tab.section]);
  const frame = (b: Block, section?: ResultValue) => {
    if (!isDataBlock(b))
      return (
        <ContentFrame block={b}>
          <ContentView block={b} />
        </ContentFrame>
      );
    return (
      <section
        aria-label={blockTitle(b, label)}
        className="flex h-full flex-col overflow-hidden border border-line bg-surface pt-2.5"
        onContextMenu={(e) => {
          e.preventDefault();
          openMenu(b, { x: e.clientX, y: e.clientY });
        }}
        onKeyDown={(e) => {
          if (e.key !== "ContextMenu" && !(e.shiftKey && e.key === "F10")) return;
          e.preventDefault();
          const rect = e.currentTarget.getBoundingClientRect();
          openMenu(b, { x: rect.left + 12, y: rect.top + 32 });
        }}
      >
        <h2 className="shrink-0 px-3 pb-2 text-[13px] font-semibold">{blockTitle(b, label)}</h2>
        <div className="flex min-h-0 flex-1 flex-col overflow-auto pb-2">
          <SnapshotBody
            run={run}
            block={b}
            queries={byBlock.get(b.id) ?? []}
            results={results}
            resultState={resultState}
            label={label}
            section={
              sections && section !== undefined
                ? { results: sections.results(b.id, section), scale: sections.scale(b.id) }
                : undefined
            }
          />
        </div>
      </section>
    );
  };
  if (!blocks.length) return <Note>This tab has no blocks.</Note>;
  if (!sections)
    return (
      <ReportLayoutView
        blocks={blocks}
        layout={run.definition.layout}
        actual={actual}
        onFit={onFit}
        render={(b) => frame(b)}
      />
    );
  // A block with nothing to split says why once.
  const reasons = blocks.filter((b) => isDataBlock(b) && !sections.scale(b.id));
  return (
    <SectionList
      sections={sections}
      label={label}
      height={pageHeight(blocks, run.definition.layout)}
      loading={isActiveRun(run.status) || resultState === "loading"}
      render={(value, i) => (
        <ReportLayoutView
          blocks={i === 0 ? blocks : blocks.filter((b) => !reasons.includes(b))}
          pageOf={blocks}
          layout={run.definition.layout}
          actual={actual}
          onFit={i === 0 ? onFit : undefined}
          render={(b) => frame(b, value)}
        />
      )}
      empty={
        reasons.length > 0 && (
          <ul className="flex flex-col gap-3">
            {reasons.map((b) => (
              <li key={b.id} className="min-h-32">
                {frame(b)}
              </li>
            ))}
          </ul>
        )
      }
    />
  );
}

function QueryList({ queries }: { queries: RunQueryInfo[] }) {
  return (
    <ol className="flex flex-col gap-2">
      {queries.map((q) => (
        <li key={q.seq} className="border border-line-soft bg-canvas">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 border-b border-line-soft px-2.5 py-1.5 text-[11px] text-fg-3">
            <span className="font-semibold text-fg-2">{PART_LABEL[q.part]}</span>
            <span>{formatDuration(q.durationMs)}</span>
            {q.rowCount !== null && (
              <span>
                {q.rowCount.toLocaleString()} row{q.rowCount === 1 ? "" : "s"}
                {q.truncated ? " (row limit reached)" : ""}
              </span>
            )}
            {q.status === "error" && <span className="text-bad">{q.error}</span>}
            {q.status === "cancelled" && <span>Cancelled</span>}
          </div>
          {q.sql ? (
            <pre className="overflow-x-auto px-2.5 py-2 font-mono text-[11px] leading-relaxed text-fg">
              {q.sql}
            </pre>
          ) : (
            <p className="px-2.5 py-2 text-xs text-fg-3">No SQL: the query couldn’t be built.</p>
          )}
          {q.params && q.params.length > 0 && (
            <p className="border-t border-line-soft px-2.5 py-1.5 font-mono text-[11px] text-fg-2">
              Parameters:{" "}
              {q.params.map((p, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: parameters are positional ($1, $2…)
                <span key={i}>
                  {i > 0 && ", "}${i + 1} = {JSON.stringify(p)}
                </span>
              ))}
            </p>
          )}
        </li>
      ))}
    </ol>
  );
}

const LOG_ICON = { info: Info, warn: AlertTriangle, error: XCircle } as const;
const LOG_TONE = { info: "text-fg-4", warn: "text-warn-icon", error: "text-bad" } as const;
const STATUS_TONE: Record<string, StatusTone> = {
  queued: "busy",
  running: "busy",
  succeeded: "ok",
  partial: "warn",
  failed: "bad",
  cancelled: "info",
  skipped: "info",
};

/** A run, live while it runs: snapshots laid out as the report was, SQL on the right, log below. */
export function RunDocument() {
  const doc = useDoc();
  const shell = useShell();
  const ws = useWorkspace();
  const qc = useQueryClient();
  const panes = useWorkspaceState((s) => s.panes);
  // Deleted or no longer visible: show not found and drop what it showed.
  const [gone, setGone] = useState(false);
  const run = useQuery({
    queryKey: runKey(doc.ref),
    queryFn: () => api.getRun(doc.ref),
    enabled: !gone,
    // Pause polling while the tab isn't showing; a stale run catches up when shown again.
    refetchInterval: (q) =>
      doc.active && q.state.data && isActiveRun(q.state.data.status) ? 1500 : false,
  });
  const done = run.data?.queries.filter((q) => q.status === "ok" && !q.resultOmitted).length ?? 0;
  const results = useQuery({
    queryKey: [...runKey(doc.ref), "results", done],
    queryFn: () => api.getRunResults(doc.ref),
    enabled: done > 0 && !gone,
    placeholderData: (prev) => prev,
  });
  const cancel = useMutation({
    mutationFn: () => api.cancelRun(doc.ref),
    onSuccess: (r) => {
      qc.setQueryData(runKey(doc.ref), r);
      void qc.invalidateQueries({ queryKey: RUNS_KEY });
    },
  });
  const again = useMutation({
    mutationFn: () => api.startRun(run.data?.report.id ?? "", run.data?.answers ?? {}),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: RUNS_KEY });
      shell.openDoc({ kind: "run", ref: r.id }, "read");
    },
  });
  const resultMap = useMemo(
    () => new Map((results.data ?? []).map((r) => [r.seq, r])),
    [results.data],
  );
  // Who may send the run may read where it went.
  const canSend = run.data?.canSend ?? false;
  const deliveriesKey = [...runKey(doc.ref), "deliveries"];
  const deliveries = useQuery({
    queryKey: deliveriesKey,
    queryFn: () => api.listDeliveries(doc.ref),
    enabled: canSend && !gone && !!run.data && !isActiveRun(run.data.status),
    refetchInterval: (q) =>
      doc.active && q.state.data?.some((d) => d.status === "pending") ? 3000 : false,
  });
  useForgetWhenGone(
    setGone,
    [run.error, results.error, deliveries.error],
    [runKey(doc.ref), [...runKey(doc.ref), "results", done], deliveriesKey],
  );
  const [sending, setSending] = useState(false);
  const [bottomTab, setBottomTab] = useState<string>();
  const resultState = results.isError ? "error" : results.isFetching ? "loading" : "settled";
  const [actual, setActual] = useState(false);
  const [fit, setFit] = useState(1);
  const r = run.data;
  useDocTitle(r ? `Run of ${r.report.name}` : undefined);

  const [params, setParams] = useDocSearch();
  const tab = r ? tabOrFirst(r.definition, params.get("tab")) : undefined;
  const setTab = (id: string) => {
    const p = new URLSearchParams(params);
    p.set("tab", id);
    setParams(p);
  };
  const panelId = `${useId()}-page`;
  const tabErrors = new Set(
    r?.definition.blocks.flatMap((b) =>
      r.queries.some((q) => q.blockId === b.id && q.status === "error") ? [b.tabId] : [],
    ),
  );

  const active = r ? isActiveRun(r.status) : false;
  const canCancel = !!r && active && !r.cancelRequested && r.canCancel;
  const fields = r?.labels?.fields ?? {};
  const label = (fid: string) => fields[fid] ?? fid;
  const byBlock = (bid: string) => r?.queries.filter((q) => q.blockId === bid) ?? [];
  const failedQueries = r?.queries.filter((q) => q.status === "error").length ?? 0;

  // Export and Print work on a finished run's stored results.
  const exports = useExports(r ? { kind: "run", id: r.id } : null);
  const printer = usePrint();
  const runReason = !r
    ? "Loading…"
    : active
      ? "The run hasn’t finished"
      : r.dataWithheld
        ? "This run’s data isn’t shown to you"
        : r.status === "skipped"
          ? "The run was skipped"
          : null;
  const blockReason = (b: Block) => (r ? runBlockReason(r, b, byBlock(b.id)) : "Loading…");
  const exportReason = (format: ExportFormat, blockId?: string): string | null => {
    if (exports.blocked) return exports.blocked;
    if (runReason) return runReason;
    if (!r) return "Loading…";
    if (!blockId)
      return r.definition.blocks.some((b) => !blockReason(b)) ||
        (format === "pdf" &&
          r.definition.blocks.length > 0 &&
          !r.definition.blocks.some(isDataBlock))
        ? null
        : "No block has stored data";
    const block = r.definition.blocks.find((b) => b.id === blockId);
    if (!block) return "That block isn’t in this run";
    if (format === "pdf") return "PDF export is whole-report only";
    return blockReason(block);
  };
  const exportFile = (format: ExportFormat, blockId?: string) => {
    const block = blockId ? r?.definition.blocks.find((b) => b.id === blockId) : undefined;
    return exports.start(format, blockId, block ? blockTitle(block, label) : undefined);
  };
  const runExport = (format: ExportFormat, blockId?: string) => () =>
    void exportFile(format, blockId).catch(() => {});
  const printReason = () =>
    runReason ??
    (printer.preparing
      ? "Preparing the printout…"
      : resultState === "loading"
        ? "Loading results…"
        : null);
  const print = async () => {
    if (!r) return;
    await printer.print(() => {
      // A chart this version can't draw prints its recorded data as a table, as on screen.
      const definition = {
        ...r.definition,
        blocks: r.definition.blocks.map((b): Block => {
          const main = results.data?.find((x) => x.blockId === b.id && x.part === "main")?.result;
          return b.type === "chart" && b.unavailableChart && main
            ? {
                ...b,
                type: "table",
                columns: main.columns.map(({ id, label }) => ({ field: id, label })),
              }
            : b;
        }),
      };
      const shown = onlyTab(definition, tab?.id ?? "");
      return {
        ...runPrintPayload(
          { ...r, definition: shown },
          Object.fromEntries(
            r.definition.blocks.flatMap((b) =>
              isDataBlock(b) && b.tabId === tab?.id
                ? [[b.id, runBlockData(r, b, byBlock(b.id), resultMap)]]
                : [],
            ),
          ),
        ),
        imageReport: r.report.id,
      };
    });
  };
  useExportCommands(
    doc.active
      ? { docId: doc.id, kind: "run", reason: exportReason, exportFile, print, printReason }
      : null,
  );
  const sendReason = !r
    ? "Loading…"
    : active
      ? "The run hasn’t finished"
      : r.status !== "succeeded" && r.status !== "partial"
        ? "Only a run with results can be sent"
        : !canSend
          ? "Sending needs edit access to the report and its data"
          : null;
  const exportCommands: Command[] = [
    {
      id: "run.send",
      label: "Send",
      icon: Send,
      keywords: "deliver email slack webhook share",
      disabled: sendReason,
      run: () => setSending(true),
    },
    {
      id: "run.export",
      label: "Export",
      icon: Download,
      keywords: "download excel xlsx pdf file",
      disabled: exports.blocked ?? runReason,
      menu: [
        {
          id: "run.export.xlsx",
          label: "Excel workbook (.xlsx)",
          icon: FileSpreadsheet,
          disabled: exportReason("xlsx"),
          run: runExport("xlsx"),
        },
        {
          id: "run.export.pdf",
          label: "PDF (.pdf)",
          icon: FileText,
          disabled: exportReason("pdf"),
          run: runExport("pdf"),
        },
      ],
    },
    {
      id: "run.print",
      label: "Print",
      icon: Printer,
      disabled: printReason(),
      run: () => void print().catch(() => {}),
      keywords: "paper",
    },
  ];
  const [menu, setMenu] = useState<MenuState | null>(null);
  const openBlockMenu = (b: Block, at: { x: number; y: number }) => {
    const why = exportReason("csv", b.id);
    setMenu({
      ...at,
      label: `${blockTitle(b, label)} actions`,
      sections: [
        {
          heading: "Export",
          items: [
            {
              label: "Export as CSV",
              disabled: !!why,
              hint: why ?? undefined,
              onSelect: runExport("csv", b.id),
            },
            {
              label: "Export as Excel",
              disabled: !!why,
              hint: why ?? undefined,
              onSelect: runExport("xlsx", b.id),
            },
          ],
        },
      ],
    });
  };

  const tabs: RibbonTab[] = [
    {
      id: "home",
      label: "Home",
      groups: [
        {
          label: "Run",
          commands: [
            {
              id: "run.again",
              label: "Run again",
              icon: RotateCw,
              disabled: !r ? "Loading…" : again.isPending ? "Starting…" : null,
              run: () => again.mutate(),
              keywords: "rerun",
            },
            {
              id: "run.cancel",
              label: "Cancel run",
              icon: Ban,
              disabled: !active
                ? "The run has finished"
                : r?.cancelRequested
                  ? "Cancelling…"
                  : !canCancel
                    ? "Only the person who started it or an editor can cancel"
                    : null,
              run: () => cancel.mutate(),
            },
          ],
        },
        { label: "Export", commands: exportCommands },
        {
          label: "Open",
          commands: [
            {
              id: "run.report",
              label: "Open report",
              icon: FileBarChart2,
              disabled: !r ? "Loading…" : null,
              run: () => r && shell.openDoc({ kind: "report", ref: r.report.id }, "read"),
            },
            {
              id: "run.history",
              label: "Runs of this report",
              icon: History,
              disabled: !r ? "Loading…" : null,
              run: () => r && shell.openFile("runs", `?report=${r.report.id}`),
            },
          ],
        },
        {
          label: "Show",
          commands: [
            {
              id: "run.sql",
              label: "SQL pane",
              icon: PanelRight,
              pressed: !panes.right.hidden,
              run: () => ws.setPane("right", { hidden: !panes.right.hidden }),
            },
            {
              id: "run.log",
              label: "Log pane",
              icon: PanelBottom,
              pressed: !panes.bottom.hidden,
              run: () => ws.setPane("bottom", { hidden: !panes.bottom.hidden }),
            },
          ],
        },
      ],
    },
  ];

  const body = () => {
    if (gone || run.error)
      return (
        <DocError
          error={run.error ?? GONE}
          what="run"
          onClose={() => void shell.closeDoc(doc.id)}
        />
      );
    if (!r) return <DocLoading what="run" />;
    const answers = Object.entries(r.answers);
    const promptLabel = (pid: string) => r.labels?.prompts[pid] ?? pid;
    const isPeriodPrompt = (pid: string) =>
      r.definition.filters.some((f) => f.id === pid && f.op === "in_period");
    return (
      <DocBody>
        <DocHeader
          title={r.report.name}
          badge={<RunStatusBadge status={r.status} />}
          meta={
            <>
              {triggerText(r)} · queued {dateTime(r.queuedAt)}
              {r.durationMs !== null && ` · took ${formatDuration(r.durationMs)}`} · report revision{" "}
              {r.reportRevision}
              {r.modelVersion !== null && ` · model v${r.modelVersion}`}
              {r.cancelRequested && active && " · cancelling…"}
            </>
          }
        />
        {cancel.error && (
          <Alert>
            {cancel.error instanceof ApiError ? cancel.error.message : "Couldn’t cancel the run"}
          </Alert>
        )}
        {again.error && (
          <Alert>
            {again.error instanceof ApiError ? again.error.message : "Couldn’t start the run"}
          </Alert>
        )}
        {r.error && r.status !== "succeeded" && <Alert>{r.error}</Alert>}
        {r.alert && <RunAlert result={r.alert} />}
        {exports.panel}
        {printer.error && <Alert title="Couldn’t print">{printer.error}</Alert>}
        {r.dataWithheld && (
          <RunDataWithheld onRunNow={again.isPending ? undefined : () => again.mutate()} />
        )}
        <ColumnScopeNotice
          limited={hasMasked((results.data ?? []).map((x) => x.result ?? undefined))}
        />
        {answers.length > 0 && (
          <dl aria-label="Prompt answers" className="flex flex-wrap gap-2">
            {answers.map(([pid, v]) => (
              <div
                key={pid}
                className="flex h-7 items-center gap-1 border border-line bg-surface px-2.5"
              >
                <dt className="font-medium text-fg-2">{promptLabel(pid)}:</dt>
                <dd>
                  {v === null
                    ? "cleared"
                    : v
                        .map((x) =>
                          isPeriodPrompt(pid) && typeof x === "string"
                            ? periodLabel(x)
                            : formatValue(x, undefined, "dimension"),
                        )
                        .join(", ")}
                </dd>
              </div>
            ))}
          </dl>
        )}
        {r.resolvedPeriods && r.resolvedPeriods.length > 0 && (
          <PeriodDates dates={r.resolvedPeriods} label={(id) => r.labels?.fields[id] ?? id} />
        )}
        {r.status !== "skipped" && !r.dataWithheld && tab && r.definition.blocks.length > 0 && (
          <section aria-label="Results">
            {r.definition.tabs.length > 1 && (
              <TabBar
                tabs={r.definition.tabs}
                active={tab.id}
                onSelect={setTab}
                errors={tabErrors}
                panelId={panelId}
                className="mb-4"
              />
            )}
            <div
              id={panelId}
              {...(r.definition.tabs.length > 1
                ? { role: "tabpanel", "aria-labelledby": `${panelId}-${tab.id}` }
                : {})}
            >
              <ImageReport.Provider value={r.report.id}>
                <RunTab
                  key={tab.id}
                  run={r}
                  tab={tab}
                  results={resultMap}
                  resultState={resultState}
                  label={label}
                  actual={actual}
                  onFit={setFit}
                  openMenu={openBlockMenu}
                />
              </ImageReport.Provider>
            </div>
          </section>
        )}
      </DocBody>
    );
  };

  return (
    <>
      <DocRibbon tabs={tabs} />
      <PaneSlot
        side="right"
        tabs={[
          {
            id: "sql",
            label: "SQL",
            count: r?.queries.length,
            alert: failedQueries > 0,
            content: r?.queries.length ? (
              <div>
                {r.definition.blocks
                  .filter((b) => byBlock(b.id).length)
                  .map((b) => {
                    const qs = byBlock(b.id);
                    const total = qs.reduce((n, q) => n + (q.durationMs ?? 0), 0);
                    return (
                      <PaneSection
                        key={b.id}
                        title={`${blockTitle(b, label)} · ${qs.length} quer${qs.length === 1 ? "y" : "ies"} · ${formatDuration(total)}`}
                      >
                        <QueryList queries={qs} />
                      </PaneSection>
                    );
                  })}
              </div>
            ) : (
              <PaneEmpty>
                {r ? (active ? "Queries appear here as they run." : "No queries ran.") : "Loading…"}
              </PaneEmpty>
            ),
          },
        ]}
      />
      <PaneSlot
        side="bottom"
        tab={bottomTab}
        onTab={setBottomTab}
        tabs={[
          {
            id: "log",
            label: "Log",
            count: r?.logs.length,
            alert: r?.logs.some((l) => l.level === "error"),
            content: r?.logs.length ? (
              <ol aria-label="Run log" className="flex flex-col py-1 text-xs">
                {r.logs.map((l) => {
                  const Icon = LOG_ICON[l.level];
                  return (
                    <li key={l.seq} className="flex items-start gap-2 px-3 py-1">
                      <Icon
                        aria-label={l.level}
                        className={cn("mt-px size-3.5 shrink-0", LOG_TONE[l.level])}
                      />
                      <time dateTime={l.at} title={dateTime(l.at)} className="shrink-0 text-fg-4">
                        {new Date(l.at).toLocaleTimeString()}
                      </time>
                      <span>{l.message}</span>
                    </li>
                  );
                })}
              </ol>
            ) : (
              <PaneEmpty>{r ? "Nothing logged yet." : "Loading…"}</PaneEmpty>
            ),
          },
          ...(canSend && !active
            ? [
                {
                  id: "deliveries",
                  label: "Deliveries",
                  count: deliveries.data?.length,
                  alert: deliveries.data?.some((d) => d.status === "failed"),
                  content: (
                    <DeliveryHistory
                      runId={doc.ref}
                      historyKey={deliveriesKey}
                      list={deliveries.data}
                      error={deliveries.error}
                    />
                  ),
                },
              ]
            : []),
        ]}
      />
      <Status
        items={
          r
            ? [
                { text: RUN_STATUS_LABEL[r.status], tone: STATUS_TONE[r.status] },
                r.durationMs !== null && { text: formatDuration(r.durationMs) },
                {
                  text: `${r.queries.length} queries${failedQueries ? `, ${failedQueries} failed` : ""}`,
                },
              ]
            : []
        }
        zoom={
          r?.definition.layout.mode === "free" && fit < 1
            ? { actual, pct: Math.round((actual ? 1 : fit) * 100), onChange: setActual }
            : null
        }
      />
      {body()}
      {sending && r && (
        <SendDialog
          run={r}
          label={label}
          onClose={() => setSending(false)}
          onSent={(list) => {
            qc.setQueryData(deliveriesKey, list);
            ws.setPane("bottom", { hidden: false });
            setBottomTab("deliveries");
          }}
        />
      )}
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </>
  );
}
