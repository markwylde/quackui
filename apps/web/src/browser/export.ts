import { EXPORT_FORMATS, type ExportFormat, type ExportNotice } from "@quackui/shared";
import { z } from "zod";
import type { ExportedFile } from "@/lib/api";
import { commandBinding, commandsFor } from "./binding";
import { available, CommandError, unavailable } from "./commands";
import { getBrowserWorkspace } from "./workspace";

/** The active report or run document's export and print actions, as its ribbon offers them. */
export type ExportCommandContext = {
  docId: string;
  kind: "report" | "run";
  /** Why this export can't be made now (the same reason the menu item shows), or null. */
  reason: (format: ExportFormat, blockId?: string) => string | null;
  /** Makes the file and starts its download, as the ribbon or block menu does. */
  exportFile: (format: ExportFormat, blockId?: string) => Promise<ExportedFile>;
  /** Opens the print dialog on the print layout; absent where Print isn't offered. */
  print?: () => Promise<void>;
  /** Why Print can't be used now, or null. */
  printReason?: () => string | null;
};

const binding = commandBinding<ExportCommandContext | null>();
export const useExportCommands = binding.useBinding;

const of = (kind: ExportCommandContext["kind"]) => ({
  get: () => {
    const c = binding.get();
    return c?.kind === kind ? c : undefined;
  },
});
const reportExport = commandsFor(of("report"));
const runExport = commandsFor(of("run"));
const reportPrint = commandsFor(of("report"), (c) =>
  c.print ? available : unavailable("context_unavailable", "Switch to Reading."),
);
const runPrint = commandsFor(of("run"));

const doc = z.strictObject({ docId: z.string().min(1) });
const exportInput = doc
  .extend({ format: z.enum(EXPORT_FORMATS), blockId: z.string().min(1).optional() })
  .refine((v) => v.format !== "csv" || !!v.blockId, {
    message: "CSV export needs a block",
    path: ["blockId"],
  })
  .refine((v) => v.format !== "pdf" || !v.blockId, {
    message: "PDF export is whole-report only",
    path: ["blockId"],
  });
const exportResult = z.object({
  fileName: z.string(),
  bytes: z.number(),
  contentType: z.string(),
  notices: z.array(
    z.object({ code: z.string(), message: z.string(), blockId: z.string().optional() }),
  ),
});
const exportNotes = [
  "csv and xlsx export one block with blockId; xlsx without blockId and pdf export the whole report. The download starts in the browser as it does from the ribbon.",
  "notices are the warnings the file came with, such as rows left out or blocks that failed.",
  "Failures use the API's codes: renderer_unavailable, export_busy, export_timeout, export_too_large, nothing_to_export, block_not_exportable, prompt_required, forbidden, source_changed.",
];

function target(context: { docId: string }, id: string) {
  const workspace = getBrowserWorkspace();
  if (context.docId !== id || workspace?.ws.get().active !== id || workspace.route.type !== "doc")
    throw new CommandError("target_changed", "Activate the specified document first.");
}

async function runExportCommand(
  context: ExportCommandContext,
  input: z.output<typeof exportInput>,
) {
  target(context, input.docId);
  const why = context.reason(input.format, input.blockId);
  if (why) throw new CommandError("export_unavailable", why);
  const file = await context.exportFile(input.format, input.blockId);
  return {
    fileName: file.fileName,
    bytes: file.blob.size,
    contentType: file.blob.type,
    notices: file.notices.map((n: ExportNotice) => ({ ...n })),
  };
}

async function runPrintCommand(context: ExportCommandContext, input: { docId: string }) {
  target(context, input.docId);
  const why = context.printReason?.();
  if (why) throw new CommandError("print_unavailable", why);
  if (!context.print) throw new CommandError("context_unavailable", "Switch to Reading.");
  await context.print();
  return { printed: true };
}

reportExport(
  "reports.export",
  exportInput,
  "Export report data as a file",
  {
    description: "The downloaded file's name, size, type and warnings",
    schema: exportResult,
    notes: [
      ...exportNotes,
      "Uses the report as on screen: unsaved edits, applied prompt answers and drill.",
    ],
    relatedCommands: ["reports.inspectDraft", "reports.setAnswers", "reports.drill"],
  },
  "Downloads a CSV, XLSX or PDF file computed afresh by the server",
  { docId: "report:report-id", format: "xlsx" },
  runExportCommand,
);
reportPrint(
  "reports.print",
  doc,
  "Print the report",
  {
    description: "Whether the print dialog opened",
    schema: z.object({ printed: z.literal(true) }),
  },
  "Draws the print layout from the results on screen and opens the browser's print dialog",
  { docId: "report:report-id" },
  runPrintCommand,
);
runExport(
  "runs.export",
  exportInput,
  "Export a run's stored results as a file",
  {
    description: "The downloaded file's name, size, type and warnings",
    schema: exportResult,
    notes: [...exportNotes, "Open the run document first; it exports once the run has finished."],
    relatedCommands: ["runs.inspect", "workspace.open"],
  },
  "Downloads a CSV, XLSX or PDF file of the run's stored results without running any query",
  { docId: "run:run-id", format: "csv", blockId: "b1" },
  runExportCommand,
);
runPrint(
  "runs.print",
  doc,
  "Print a finished run",
  {
    description: "Whether the print dialog opened",
    schema: z.object({ printed: z.literal(true) }),
  },
  "Draws the print layout from the run's stored results and opens the browser's print dialog",
  { docId: "run:run-id" },
  runPrintCommand,
);
