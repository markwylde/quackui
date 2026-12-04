import {
  applySelections,
  type BlockSpecs,
  blockQueries,
  type DrillState,
  type Selections,
} from "@quackui/report";
import {
  type Block,
  type ExportFormat,
  isDataBlock,
  type ModelDefinition,
  type PromptAnswer,
  type ReportDefinition,
  type RunAnswers,
} from "@quackui/shared";
import type { QueryClient } from "@tanstack/react-query";
import { Download, FileSpreadsheet, FileText, Printer } from "lucide-react";
import { useCallback, useMemo } from "react";
import { useExportCommands } from "@/browser/export";
import { useExports } from "@/components/export/exports";
import { livePrintPayload, onlyTab, resultPeriodList } from "@/components/print/payloads";
import { usePrint } from "@/components/print/print";
import type { MenuSection } from "@/components/report/canvas/ContextMenu";
import type { RefreshView } from "@/components/report/refresh";
import { type BlockState, readBlockPreview } from "@/components/report/results";
import type { Command } from "@/shell/Ribbon";

/** Why one block has nothing to export, or null when it can be exported. */
export function liveBlockReason(
  block: Block,
  def: ReportDefinition,
  model: ModelDefinition,
  answers: Record<string, PromptAnswer | undefined> | undefined,
  drill: DrillState | null | undefined,
  promptLabel: (id: string) => string,
): string | null {
  if (!isDataBlock(block)) return "Text and images have no data to export";
  const q = blockQueries(block, def, model, { answers, drill: drill ?? null });
  if (q.kind === "incomplete") return "Not set up yet";
  if (q.kind === "waiting")
    return `Answer ${q.prompts.map((p) => `“${promptLabel(p)}”`).join(" and ")} first`;
  if (q.kind === "invalid") return q.message;
  return null;
}

const NO_DATA = "No block has data to export";

/** The commands and block menu items for exporting and printing a live report. */
export function useReportExport({
  docId,
  active,
  reportId,
  title,
  def,
  savedDef,
  tabId,
  model,
  modelId,
  answers,
  drills,
  selections,
  refreshView,
  qc,
  label,
  promptLabel,
  blockName,
  blocked,
  reading,
}: {
  docId: string;
  /** The document is the active one (it owns the browser commands). */
  active: boolean;
  reportId: string;
  title: string;
  def: ReportDefinition;
  /** The saved definition: an on-screen one that differs is sent with the export. */
  savedDef: ReportDefinition;
  /** The tab on screen, which Print prints. */
  tabId: string;
  model: ModelDefinition;
  modelId: string;
  answers?: Record<string, PromptAnswer | undefined>;
  drills?: Record<string, DrillState | null>;
  /** The viewer's cross-filter selections, applied as on screen. */
  selections?: Selections;
  refreshView: RefreshView;
  qc: QueryClient;
  label: (id: string) => string;
  promptLabel: (id: string) => string;
  blockName: (block: Block) => string;
  /** Why the whole report can't be exported now (an invalid draft), if it can't. */
  blocked?: string | null;
  /** Print is offered in Reading only. */
  reading: boolean;
}) {
  // The report as the screen queries it; `def` stays the one compared with the saved report.
  const shown = useMemo(() => applySelections(def, selections ?? {}), [def, selections]);
  const read = useCallback(
    (specs: BlockSpecs): BlockState =>
      refreshView.blockState(specs) ?? readBlockPreview(qc, modelId, specs, refreshView.scope),
    [refreshView, qc, modelId],
  );
  const request = () => {
    const given: RunAnswers = {};
    for (const [k, v] of Object.entries(answers ?? {})) if (v !== undefined) given[k] = v;
    // The dates the screen shows, so the file can say when its own dates differ.
    const held = shown.blocks.filter(isDataBlock).flatMap((b) => {
      const q = blockQueries(b, shown, model, { answers, drill: drills?.[b.id] ?? null });
      if (q.kind !== "ready") return [];
      const s = read(q.specs);
      return s.status === "success" ? [s.results] : [];
    });
    const screenPeriods = resultPeriodList(held);
    return {
      answers: given,
      drill: drills ?? {},
      ...(selections && Object.keys(selections).length ? { selections } : {}),
      ...(JSON.stringify(def) !== JSON.stringify(savedDef) ? { definition: def } : {}),
      ...(screenPeriods.length ? { screenPeriods } : {}),
    };
  };
  const exports = useExports({ kind: "report", id: reportId, request });
  const printer = usePrint();

  const blockReason = (block: Block) =>
    liveBlockReason(block, shown, model, answers, drills?.[block.id], promptLabel);
  const reportReason =
    exports.blocked ??
    blocked ??
    (def.blocks.length === 0
      ? "This report has no blocks"
      : shown.blocks.every((b) => blockReason(b))
        ? NO_DATA
        : null);
  const reason = (format: ExportFormat, blockId?: string): string | null => {
    if (exports.blocked) return exports.blocked;
    if (blocked) return blocked;
    // A PDF can hold only text and images; data files can't.
    if (!blockId)
      return format === "pdf" && reportReason === NO_DATA && !def.blocks.some(isDataBlock)
        ? null
        : reportReason;
    const block = shown.blocks.find((b) => b.id === blockId);
    if (!block) return "That block isn’t in this report";
    if (format === "pdf") return "PDF export is whole-report only";
    return blockReason(block);
  };
  const exportFile = (format: ExportFormat, blockId?: string) => {
    const block = blockId ? def.blocks.find((b) => b.id === blockId) : undefined;
    return exports.start(format, blockId, block ? blockName(block) : undefined);
  };
  const run = (format: ExportFormat, blockId?: string) => () =>
    void exportFile(format, blockId).catch(() => {});

  const shownTab = onlyTab(shown, tabId);
  const print = () =>
    printer.print(() => ({
      ...livePrintPayload({
        title,
        def: shownTab,
        model,
        answers,
        drills,
        selections,
        read,
        label,
        promptLabel,
        blockName,
      }),
      imageReport: reportId,
    }));
  const printReason = () =>
    blocked ??
    (printer.preparing
      ? "Preparing the printout…"
      : shownTab.blocks.length === 0
        ? def.blocks.length
          ? "This tab has no blocks"
          : "This report has no blocks"
        : null);

  useExportCommands(
    active
      ? {
          docId,
          kind: "report",
          reason,
          exportFile,
          ...(reading ? { print, printReason } : {}),
        }
      : null,
  );

  const commands: Command[] = [
    {
      id: "report.export",
      label: "Export",
      icon: Download,
      keywords: "download excel xlsx pdf file",
      disabled: exports.blocked,
      menu: [
        {
          id: "report.export.xlsx",
          label: "Excel workbook (.xlsx)",
          icon: FileSpreadsheet,
          disabled: reason("xlsx"),
          run: run("xlsx"),
          keywords: "excel spreadsheet",
        },
        {
          id: "report.export.pdf",
          label: "PDF (.pdf)",
          icon: FileText,
          disabled: reason("pdf"),
          run: run("pdf"),
        },
      ],
    },
    ...(reading
      ? [
          {
            id: "report.print",
            label: "Print",
            icon: Printer,
            disabled: printReason(),
            run: () => void print().catch(() => {}),
            keywords: "paper",
          },
        ]
      : []),
  ];

  const blockMenu = (block: Block): MenuSection => {
    const why = reason("csv", block.id);
    return {
      heading: "Export",
      items: [
        {
          label: "Export as CSV",
          disabled: !!why,
          hint: why ?? undefined,
          onSelect: run("csv", block.id),
        },
        {
          label: "Export as Excel",
          disabled: !!why,
          hint: why ?? undefined,
          onSelect: run("xlsx", block.id),
        },
      ],
    };
  };

  return {
    commands,
    blockMenu,
    panel: exports.panel,
    printError: printer.error,
    clearPrintError: printer.clear,
  };
}
