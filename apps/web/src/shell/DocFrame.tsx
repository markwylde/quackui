import { type QueryKey, useQueryClient } from "@tanstack/react-query";
import { ShieldAlert } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { Alert } from "@/components/ui/alert";
import { ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";
import { docUrl } from "./routes";
import { useDoc } from "./slots";
import { useWorkspace } from "./workspace";

/**
 * The centre of a document: a scrolling body inset 20px by 24px, with an optional header (20px
 * title, meta line, actions on the right) that every non-canvas document shares.
 */
export function DocBody({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("min-h-0 flex-1 overflow-auto bg-canvas px-6 py-5 max-md:px-4", className)}>
      <div className="flex min-w-0 flex-col gap-3.5">{children}</div>
    </div>
  );
}

export function DocHeader({
  title,
  badge,
  meta,
  actions,
}: {
  title: ReactNode;
  badge?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-xl leading-tight font-semibold">{title}</h1>
          {badge}
        </div>
        {meta && <p className="mt-1 text-fg-3">{meta}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/**
 * The query string of this document's address (prompt answers, the open pane). Documents stay
 * mounted behind others, so each keeps its own copy and only follows the URL while it is showing.
 */
export function useDocSearch(): [URLSearchParams, (next: URLSearchParams) => void] {
  const doc = useDoc();
  const location = useLocation();
  const navigate = useNavigate();
  const mine = location.pathname === docUrl(doc, doc.mode);
  const [search, setSearch] = useState(() => (doc.active && mine ? location.search : ""));
  useEffect(() => {
    if (doc.active && mine) setSearch(location.search);
  }, [doc.active, mine, location.search]);
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const set = useCallback(
    (next: URLSearchParams) => {
      const s = next.toString();
      const q = s ? `?${s}` : "";
      setSearch(q);
      if (doc.active) navigate(`${docUrl(doc, doc.mode)}${q}`, { replace: true });
    },
    [doc, navigate],
  );
  return [params, set];
}

/** Keeps the tab title in step with what the document shows. */
export function useDocTitle(title: string | undefined) {
  const doc = useDoc();
  const ws = useWorkspace();
  useEffect(() => {
    if (title) ws.setTitle(doc.id, title);
  }, [ws, doc.id, title]);
}

/** Stands in for the 404 of a document that has gone. */
export const GONE = new ApiError(404, "not_found", "Not found");

/** A request answered as not found: deleted, or hidden from this user. */
export const isNotFound = (e: unknown) => e instanceof ApiError && e.status === 404;

/**
 * Lost documents: once a request for an open document answers 404 (it was deleted, or the user
 * lost access), the document is gone for good. The caller keeps `gone` in state, stops its
 * queries with `enabled: !gone`, and this drops their cached data, so nothing the document showed
 * lingers behind the not-found message.
 *
 *     const [gone, setGone] = useState(false);
 *     const q = useQuery({ ..., enabled: !gone });
 *     useForgetWhenGone(setGone, [q.error], [key]);
 */
export function useForgetWhenGone(
  setGone: (gone: true) => void,
  errors: unknown[],
  keys: readonly QueryKey[],
) {
  const qc = useQueryClient();
  const hit = errors.some(isNotFound);
  const key = JSON.stringify(keys);
  // biome-ignore lint/correctness/useExhaustiveDependencies: keys are captured by key
  useEffect(() => {
    if (!hit) return;
    setGone(true);
    for (const queryKey of keys) qc.removeQueries({ queryKey, exact: true });
  }, [hit, key, qc, setGone]);
}

/** Loading and failure states for a document's first fetch. */
export function DocLoading({ what }: { what: string }) {
  return (
    <div className="flex flex-1 items-center justify-center text-fg-4" role="status">
      Loading {what}…
    </div>
  );
}

export function DocError({
  error,
  what,
  onClose,
}: {
  error: unknown;
  what: string;
  onClose?: () => void;
}) {
  const gone = isNotFound(error);
  return (
    <div className="flex flex-1 items-start justify-center p-10">
      <div className="flex w-full max-w-md flex-col gap-3">
        <Alert title={gone ? `This ${what} isn’t available` : `Couldn’t open this ${what}`}>
          {gone
            ? "It may have been deleted, or you no longer have access to it. You can close this tab."
            : error instanceof ApiError
              ? error.message
              : "Something went wrong."}
        </Alert>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="self-start text-fg-2 underline underline-offset-2"
          >
            Close tab
          </button>
        )}
      </div>
    </div>
  );
}

/** Shown in place of a document mode the user may not use, such as Editing a view-only report. */
export function DocNotAuthorized({
  body,
  action,
}: {
  body: string;
  action?: { label: string; run: () => void };
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-8 text-center">
      <ShieldAlert aria-hidden className="size-7 text-fg-4" strokeWidth={1.5} />
      <h1 className="text-lg font-semibold">You're not authorised to view this page</h1>
      <p className="max-w-sm text-fg-3">{body}</p>
      {action && (
        <button
          type="button"
          onClick={action.run}
          className="mt-1 text-fg-2 underline underline-offset-2"
        >
          {action.label}
        </button>
      )}
    </div>
  );
}

/** A bordered white block inside a document, with an optional 40px heading row. */
export function DocPanel({
  title,
  action,
  children,
  className,
}: {
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("min-w-0 border border-line bg-surface", className)}>
      {title && (
        <div className="flex min-h-10 items-center gap-2.5 border-b border-line-soft px-3.5 py-1.5">
          <h2 className="text-sm font-semibold">{title}</h2>
          <span className="flex-1" />
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

/** A plain data table inside a document: 12px semibold header on chrome, 9px by 14px cells. */
export function DocTable({
  head,
  children,
  label,
}: {
  head: { label: string; align?: "right"; className?: string }[];
  children: ReactNode;
  label?: string;
}) {
  return (
    <div className="overflow-x-auto">
      <table aria-label={label} className="w-full text-left">
        <thead className="bg-chrome text-xs font-semibold text-fg-2">
          <tr>
            {head.map((h) => (
              <th
                key={h.label}
                className={cn(
                  "px-3.5 py-2 whitespace-nowrap",
                  h.align === "right" && "text-right",
                  h.className,
                )}
              >
                {h.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="[&>tr]:border-t [&>tr]:border-line-soft [&_td]:px-3.5 [&_td]:py-[9px] [&_td]:align-top">
          {children}
        </tbody>
      </table>
    </div>
  );
}
