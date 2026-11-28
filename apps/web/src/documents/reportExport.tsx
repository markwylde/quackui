import { type BlockSpecs, blockQueries, type DrillState } from "@quackui/report";
import type {
  Block,
  ExportFormat,
  ModelDefinition,
  PromptAnswer,
  ReportDefinition,
  RunAnswers,
} from "@quackui/shared";
import type { QueryClient } from "@tanstack/react-query";
import { Download, FileSpreadsheet, FileText, Printer } from "lucide-react";
import { useCallback } from "react";
import { useExportCommands } from "@/browser/export";
import { useExports } from "@/components/export/exports";
import { livePrintPayload, resultPeriodList } from "@/components/print/payloads";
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
  const q = blockQueries(block, def, model, { answers, drill: drill ?? null });
  if (q.kind === "incomplete") return "Not set up yet";
  if (q.kind === "waiting")
    return `Answer ${q.prompts.map((p) => `“${promptLabel(p)}”`).join(" and ")} first`;
  if (q.kind === "invalid") return q.message;
  return null;
}

/** The commands and block menu items for exporting and printing a live report. */
export function useReportExport({
  docId,
  active,
  reportId,
  title,
  def,
  savedDef,
  model,
  modelId,
  answers,
  drills,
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
  model: ModelDefinition;
  modelId: string;
  answers?: Record<string, PromptAnswer | undefined>;
  drills?: Record<string, DrillState | null>;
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
  const read = useCallback(
    (specs: BlockSpecs): BlockState =>
      refreshView.blockState(specs) ?? readBlockPreview(qc, modelId, specs, refreshView.scope),
    [refreshView, qc, modelId],
  );
  const request = () => {
    const given: RunAnswers = {};
    for (const [k, v] of Object.entries(answers ?? {})) if (v !== undefined) given[k] = v;
    // The dates the screen shows, so the file can say when its own dates differ.
    const held = def.blocks.flatMap((b) => {
      const q = blockQueries(b, def, model, { answers, drill: drills?.[b.id] ?? null });
      if (q.kind !== "ready") return [];
      const s = read(q.specs);
      return s.status === "success" ? [s.results] : [];
    });
    const screenPeriods = resultPeriodList(held);
    return {
      answers: given,
      drill: drills ?? {},
      ...(JSON.stringify(def) !== JSON.stringify(savedDef) ? { definition: def } : {}),
      ...(screenPeriods.length ? { screenPeriods } : {}),
    };
  };
  const exports = useExports({ kind: "report", id: reportId, request });
  const printer = usePrint();

  const blockReason = (block: Block) =>
    liveBlockReason(block, def, model, answers, drills?.[block.id], promptLabel);
  const reportReason =
    exports.blocked ??
    blocked ??
    (def.blocks.length === 0
      ? "This report has no blocks"
      : def.blocks.every((b) => blockReason(b))
        ? "No block has data to export"
        : null);
  const reason = (format: ExportFormat, blockId?: string): string | null => {
    if (exports.blocked) return exports.blocked;
    if (blocked) return blocked;
    if (!blockId) return reportReason;
    const block = def.blocks.find((b) => b.id === blockId);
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

  const print = () =>
    printer.print(() =>
      livePrintPayload({
        title,
        def,
        model,
        answers,
        drills,
        read,
        label,
        promptLabel,
        blockName,
      }),
    );
  const printReason = () =>
    printer.preparing
      ? "Preparing the printout…"
      : def.blocks.length === 0
        ? "This report has no blocks"
        : null;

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
