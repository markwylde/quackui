import type { ModelSummary, Source, SourceStatus } from "@quackui/shared";
import { Badge, type BadgeTone } from "@/components/ui/badge";

/** Status words and tones for sources and models, used by lists, previews and documents. */

export const SOURCE_STATUS: Record<SourceStatus, { tone: BadgeTone; label: string }> = {
  ready: { tone: "green", label: "Ready" },
  pending: { tone: "blue", label: "Reading…" },
  missing: { tone: "red", label: "Missing" },
  error: { tone: "red", label: "Error" },
};

export function SourceStatusBadge({ source }: { source: Pick<Source, "status" | "error"> }) {
  const s = SOURCE_STATUS[source.status];
  return (
    <span title={source.error ?? undefined} className="inline-flex">
      <Badge tone={s.tone}>{s.label}</Badge>
    </span>
  );
}

/** Where a source lives, in words: its path in the data folder, or that it was uploaded. */
export function sourceWhere(s: Pick<Source, "location" | "relativePath" | "status" | "error">) {
  if (s.status === "missing") return "No longer in the data folder";
  if (s.status === "error") return s.error ?? "Couldn’t be read";
  if (s.location === "postgres") return `postgres/${s.relativePath}`;
  return s.location === "data" ? `data/${s.relativePath}` : "Uploaded";
}

export const MODEL_STATUS: Record<ModelSummary["status"], { tone: BadgeTone; label: string }> = {
  ok: { tone: "green", label: "OK" },
  needs_review: { tone: "amber", label: "Needs review" },
};

export function ModelStatusBadge({ status }: { status: ModelSummary["status"] }) {
  const s = MODEL_STATUS[status];
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

export const ROLE_TONE = { admin: "neutral", editor: "neutral", viewer: "neutral" } as const;

/** 25 Nov, or 25 Nov 2025 when not this year. */
export function shortDate(iso: string): string {
  const d = new Date(iso);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

/** Today 18:48, Yesterday 07:00, or 25 Nov 09:10. */
export function when(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  const day = new Date(d);
  day.setHours(0, 0, 0, 0);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diff = Math.round((today.getTime() - day.getTime()) / 86_400_000);
  if (diff === 0) return `Today ${time}`;
  if (diff === 1) return `Yesterday ${time}`;
  return `${shortDate(iso)} ${time}`;
}

export const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;
