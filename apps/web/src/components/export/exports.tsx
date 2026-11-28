import type { ExportFormat, ExportNotice, ReportExportRequest } from "@quackui/shared";
import { Loader2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ApiError, api, type ExportedFile } from "@/lib/api";

export const FORMAT_LABEL: Record<ExportFormat, string> = {
  csv: "CSV",
  xlsx: "Excel workbook",
  pdf: "PDF",
};

/** What an export comes from: a live report (with what the screen shows) or a finished run. */
export type ExportSource =
  | {
      kind: "report";
      id: string;
      /** The on-screen state sent with each export: draft, answers, drill, dates on screen. */
      request: () => Omit<ReportExportRequest, "format" | "blockId">;
    }
  | { kind: "run"; id: string };

/** What an export failure means for the person who asked for the file. */
export function exportErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError))
    return "The export failed. Check your connection and try again.";
  switch (error.code) {
    case "renderer_unavailable":
      return "PDF export is temporarily unavailable; Excel still works.";
    case "export_busy": {
      const wait = (error.details as { retryAfter?: number } | undefined)?.retryAfter;
      return `Too many exports are running. Try again ${wait ? `in ${wait} seconds` : "in a moment"}.`;
    }
    case "export_timeout":
      return "The export took too long and was stopped. Add filters, or export a single block.";
    case "export_too_large":
      return "The file would be larger than the export size limit. Add filters, or export a single block.";
    case "nothing_to_export":
      return error.message || "Nothing in this report has data to export.";
    case "block_not_exportable":
      return error.message || "This block has no data to export.";
    case "prompt_required":
      return "Answer the required prompts before exporting.";
    case "forbidden":
      return error.message || "You can’t export this.";
    case "source_changed":
      return "A source changed while the export ran, so no file was made. Try again.";
    case "aborted":
      return "Export cancelled.";
    default:
      return error.message || "The export failed.";
  }
}

/** Saves a file the API produced through the browser's download. */
export function saveFile(file: Pick<ExportedFile, "blob" | "fileName">) {
  const url = URL.createObjectURL(file.blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = file.fileName;
  a.rel = "noopener";
  a.style.display = "none";
  document.body.append(a);
  a.click();
  a.remove();
  // Give the download a moment to start before the bytes are released.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

type Job =
  | { state: "working"; id: number; label: string; startedAt: number }
  | { state: "done"; id: number; fileName: string; notices: ExportNotice[] }
  | { state: "failed"; id: number; message: string };

export type Exports = ReturnType<typeof useExports>;

/**
 * Exports for one document: starts a download, shows its progress, then any warnings the file
 * came with or why it failed. One export runs at a time per document.
 */
export function useExports(source: ExportSource | null) {
  const [job, setJob] = useState<Job | null>(null);
  const seq = useRef(0);
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const running = useRef<AbortController | null>(null);
  const busy = job?.state === "working";

  // A closed document stops its download.
  useEffect(() => () => running.current?.abort(), []);

  const start = useCallback(
    async (format: ExportFormat, blockId?: string, what?: string): Promise<ExportedFile> => {
      const src = sourceRef.current;
      if (!src) throw new ApiError(0, "unavailable", "Nothing to export");
      const id = ++seq.current;
      const controller = new AbortController();
      running.current?.abort();
      running.current = controller;
      setJob({
        state: "working",
        id,
        label: `Preparing ${what ? `${what} as ` : ""}${FORMAT_LABEL[format]}`,
        startedAt: Date.now(),
      });
      try {
        const file =
          src.kind === "report"
            ? await api.exportReport(
                src.id,
                { ...src.request(), format, ...(blockId ? { blockId } : {}) },
                controller.signal,
              )
            : await api.exportRun(
                src.id,
                { format, ...(blockId ? { blockId } : {}) },
                controller.signal,
              );
        saveFile(file);
        setJob((j) =>
          j?.id === id ? { state: "done", id, fileName: file.fileName, notices: file.notices } : j,
        );
        return file;
      } catch (error) {
        const e =
          controller.signal.aborted && !(error instanceof ApiError)
            ? new ApiError(0, "aborted", "Export cancelled")
            : error;
        setJob((j) =>
          j?.id === id
            ? e instanceof ApiError && e.code === "aborted"
              ? null
              : { state: "failed", id, message: exportErrorMessage(e) }
            : j,
        );
        throw e;
      } finally {
        if (running.current === controller) running.current = null;
      }
    },
    [],
  );
  const cancel = useCallback(() => running.current?.abort(), []);
  const dismiss = useCallback(() => setJob((j) => (j?.state === "working" ? j : null)), []);

  return {
    start,
    cancel,
    busy,
    /** Why a new export can't start now, for commands' disabled reason. */
    blocked: busy ? "An export is in progress" : null,
    panel: <ExportPanel job={job} onCancel={cancel} onDismiss={dismiss} />,
  };
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, Math.floor((now - since) / 1000));
  return s >= 2 ? <span className="tabular-nums text-fg-4">{s} s</span> : null;
}

/** Progress, then warnings or the error, above the document body. */
function ExportPanel({
  job,
  onCancel,
  onDismiss,
}: {
  job: Job | null;
  onCancel: () => void;
  onDismiss: () => void;
}) {
  // A clean download needs no lasting message.
  useEffect(() => {
    if (job?.state !== "done" || job.notices.length) return;
    const t = setTimeout(onDismiss, 5000);
    return () => clearTimeout(t);
  }, [job, onDismiss]);
  if (!job) return null;
  if (job.state === "working")
    return (
      <div
        role="status"
        aria-label="Export progress"
        className="flex items-center gap-2 border border-line bg-chrome px-3 py-2 text-[13px] text-fg-2"
      >
        <Loader2 aria-hidden className="size-4 animate-spin text-fg-4" />
        <span>{job.label}… This can take a while for large reports.</span>
        <Elapsed since={job.startedAt} />
        <span className="flex-1" />
        <Button size="sm" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    );
  const dismiss = (
    <Button size="sm" variant="ghost" className="mt-1 -ml-2" onClick={onDismiss}>
      Dismiss
    </Button>
  );
  if (job.state === "failed")
    return (
      <Alert title="Couldn’t export">
        {job.message}
        <div>{dismiss}</div>
      </Alert>
    );
  if (!job.notices.length)
    return (
      <Alert tone="info" title={`Downloaded ${job.fileName}`}>
        The file is in your downloads.
      </Alert>
    );
  return (
    <Alert tone="warning" title={`Downloaded ${job.fileName}, with warnings`}>
      <ul aria-label="Export warnings" className="list-disc pl-5">
        {job.notices.map((n, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: notices are positional
          <li key={i}>{n.message}</li>
        ))}
      </ul>
      <div>{dismiss}</div>
    </Alert>
  );
}
