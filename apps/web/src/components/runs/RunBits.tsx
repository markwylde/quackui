import type { RunStatus, RunSummary } from "@quackui/shared";
import {
  Ban,
  CheckCircle2,
  Clock,
  Loader2,
  SkipForward,
  TriangleAlert,
  XCircle,
} from "lucide-react";
import { Badge, type BadgeTone } from "@/components/ui/badge";

const STATUS: Record<RunStatus, { label: string; tone: BadgeTone; icon: typeof Clock }> = {
  queued: { label: "Queued", tone: "neutral", icon: Clock },
  running: { label: "Running", tone: "blue", icon: Loader2 },
  succeeded: { label: "Succeeded", tone: "green", icon: CheckCircle2 },
  partial: { label: "Partly failed", tone: "amber", icon: TriangleAlert },
  failed: { label: "Failed", tone: "red", icon: XCircle },
  cancelled: { label: "Cancelled", tone: "neutral", icon: Ban },
  skipped: { label: "Skipped", tone: "neutral", icon: SkipForward },
};

export const RUN_STATUS_TONE = Object.fromEntries(
  Object.entries(STATUS).map(([k, v]) => [k, v.tone]),
) as Record<RunStatus, BadgeTone>;

export const RUN_STATUS_LABEL = Object.fromEntries(
  Object.entries(STATUS).map(([k, v]) => [k, v.label]),
) as Record<RunStatus, string>;

export function RunStatusBadge({ status }: { status: RunStatus }) {
  const s = STATUS[status];
  const Icon = s.icon;
  return (
    <Badge tone={s.tone}>
      <Icon aria-hidden className={status === "running" ? "size-3 animate-spin" : "size-3"} />
      {s.label}
    </Badge>
  );
}

/** 0.4 s, 12.3 s, 3 m 05 s, 1 h 02 m. */
export function formatDuration(ms: number | null): string {
  if (ms === null) return "–";
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const s = Math.round(ms / 1000);
  if (s < 3600) return `${Math.floor(s / 60)} m ${String(s % 60).padStart(2, "0")} s`;
  return `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")} m`;
}

export function triggerText(run: Pick<RunSummary, "trigger" | "schedule" | "requestedBy">): string {
  if (run.trigger === "schedule") return `Schedule “${run.schedule?.name ?? "deleted"}”`;
  return run.requestedBy?.displayName ?? "Someone (account removed)";
}

/** Local date and time, to the second, for titles and logs. */
export const dateTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" });
