/** Favourites and tags on reports (report-favourites-tags-search). */
import {
  MAX_REPORT_TAG_LENGTH,
  MAX_REPORT_TAGS,
  type ReportSearchMatch,
  type ReportSummary,
  uniqueTags,
} from "@quackui/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Star, X } from "lucide-react";
import { type FormEvent, type SyntheticEvent, useId, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { REPORTS_KEY, reportKey } from "./hooks";

/** Refreshes every list, search and open report after a tag or favourite change. */
export async function refreshReport(
  qc: ReturnType<typeof useQueryClient>,
  id: string,
): Promise<void> {
  await Promise.all([
    qc.invalidateQueries({ queryKey: REPORTS_KEY }),
    qc.invalidateQueries({ queryKey: reportKey(id) }),
  ]);
}

/** The tags on these reports, once each ignoring case (first spelling), sorted. */
export function knownTags(reports: readonly Pick<ReportSummary, "tags">[]): string[] {
  return uniqueTags(reports.flatMap((r) => r.tags)).sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: "base" }),
  );
}

export const hasTag = (r: Pick<ReportSummary, "tags">, tag: string) =>
  r.tags.some((t) => t.toLowerCase() === tag.toLowerCase());

const MATCH_LABEL: Record<ReportSearchMatch["in"], string> = {
  name: "Name",
  description: "Description",
  tag: "Tag",
  tab: "Tab",
  title: "Title",
  text: "Text",
  image: "Image",
  column: "Column",
  prompt: "Prompt",
  calculation: "Calculation",
};

/** Where a search matched, as a row's second line; null for a name match. */
export function matchLine(match: ReportSearchMatch | undefined): string | null {
  if (!match || match.in === "name") return null;
  return `${MATCH_LABEL[match.in]}: ${match.text}`;
}

/** Keeps a click, double-click or Enter on a control from reaching the row around it. */
const stop = (e: SyntheticEvent) => e.stopPropagation();

/** A star that marks or unmarks the report as the user's favourite. */
export function FavouriteButton({
  report,
  className,
}: {
  report: Pick<ReportSummary, "id" | "name" | "favourite">;
  className?: string;
}) {
  const qc = useQueryClient();
  const toggle = useMutation({
    mutationFn: (on: boolean) => api.setFavourite(report.id, on),
    onSettled: () => refreshReport(qc, report.id),
  });
  // Shows the new state at once; the list catches up when it refetches.
  const on = toggle.isPending ? (toggle.variables ?? report.favourite) : report.favourite;
  return (
    <>
      <button
        type="button"
        aria-pressed={on}
        aria-label={`Favourite ${report.name}`}
        title={
          toggle.error
            ? "Couldn’t change favourite; try again"
            : on
              ? "Remove from favourites"
              : "Add to favourites"
        }
        onClick={(e) => {
          stop(e);
          // One change at a time, so the last click is the state that sticks.
          if (!toggle.isPending) toggle.mutate(!on);
        }}
        onDoubleClick={stop}
        onKeyDown={stop}
        className={cn(
          "inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-fg-4 hover:bg-hover hover:text-fg-2 focus-visible:outline-2 focus-visible:outline-accent",
          on && "text-accent-deep hover:text-accent-deep",
          toggle.error && "text-bad",
          className,
        )}
      >
        <Star aria-hidden className={cn("size-3.5", on && "fill-current")} />
      </button>
      {toggle.error && (
        <span role="alert" className="sr-only">
          Couldn’t change favourite for {report.name}
        </span>
      )}
    </>
  );
}

/** A report's tags as small chips. */
export function TagChips({
  tags,
  onRemove,
  className,
}: {
  tags: readonly string[];
  onRemove?: (tag: string) => void;
  className?: string;
}) {
  if (!tags.length) return null;
  return (
    <ul aria-label="Tags" className={cn("flex min-w-0 flex-wrap gap-1", className)}>
      {tags.map((t) => (
        <li
          key={t}
          className="inline-flex h-5 max-w-full shrink-0 items-center gap-0.5 rounded-sm bg-chrome px-1.5 text-[11px] leading-none font-medium text-fg-2"
        >
          <span className="truncate">{t}</span>
          {onRemove && (
            <button
              type="button"
              aria-label={`Remove tag ${t}`}
              onClick={() => onRemove(t)}
              className="-mr-1 inline-flex size-4 items-center justify-center rounded-sm text-fg-4 hover:bg-hover hover:text-fg"
            >
              <X aria-hidden className="size-3" />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** The preview's tags, with add and remove for users who can edit the report. */
export function ReportTags({
  report,
  canEdit,
  suggestions,
}: {
  report: Pick<ReportSummary, "id" | "tags">;
  canEdit: boolean;
  suggestions: readonly string[];
}) {
  const qc = useQueryClient();
  const listId = useId();
  const [draft, setDraft] = useState("");
  const save = useMutation({
    // Sent with the tags it was made from, so a change someone else just made isn't lost.
    mutationFn: (tags: string[]) => api.setReportTags(report.id, tags, report.tags),
    onSuccess: () => {
      setDraft("");
      return refreshReport(qc, report.id);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === "stale_tags") return refreshReport(qc, report.id);
    },
  });
  const add = (e: FormEvent) => {
    e.preventDefault();
    const tag = draft.trim();
    if (!tag) return;
    save.mutate([...report.tags, tag]);
  };
  const full = report.tags.length >= MAX_REPORT_TAGS;
  const offered = suggestions.filter(
    (s) => !report.tags.some((t) => t.toLowerCase() === s.toLowerCase()),
  );
  return (
    <div className="flex flex-col gap-2">
      {report.tags.length ? (
        <TagChips
          tags={report.tags}
          onRemove={
            canEdit && !save.isPending
              ? (tag) => save.mutate(report.tags.filter((t) => t !== tag))
              : undefined
          }
        />
      ) : (
        <p className="text-[12.5px] text-fg-4">No tags.</p>
      )}
      {canEdit && (
        <form onSubmit={add} className="flex items-center gap-2">
          <input
            aria-label="New tag"
            placeholder={full ? `At most ${MAX_REPORT_TAGS} tags` : "Add a tag"}
            value={draft}
            maxLength={MAX_REPORT_TAG_LENGTH}
            disabled={full || save.isPending}
            list={listId}
            onChange={(e) => setDraft(e.target.value)}
            className="h-7 min-w-0 flex-1 border border-field bg-surface px-2 text-[13px] text-fg placeholder:text-fg-muted focus:border-fg-4 focus:outline-2 focus:outline-offset-0 focus:outline-accent/60 disabled:opacity-60"
          />
          <datalist id={listId}>
            {offered.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
          <Button
            type="submit"
            size="sm"
            variant="outline"
            disabled={full || save.isPending || !draft.trim()}
          >
            Add
          </Button>
        </form>
      )}
      {save.error && (
        <Alert>
          {save.error instanceof ApiError ? save.error.message : "Couldn’t change the tags"}
        </Alert>
      )}
    </div>
  );
}
