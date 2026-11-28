import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { cn } from "@/lib/utils";

/**
 * Panels for File pages that aren't lists (Home, New, Account). One rhythm everywhere:
 * 14px between panels, 14px row insets, 40px panel headers, forms padded 18px by 20px.
 */

export function Panel({
  title,
  action,
  children,
  className,
  labelledBy,
}: {
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  labelledBy?: string;
}) {
  return (
    <section
      aria-labelledby={labelledBy}
      className={cn("flex min-w-0 flex-col border border-line bg-surface", className)}
    >
      {title && (
        <div className="flex min-h-10 items-center gap-2.5 px-3.5 py-1.5">
          <h2 id={labelledBy} className="text-sm font-semibold">
            {title}
          </h2>
          <span className="flex-1" />
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

/** A clickable row in a panel: a leading mark, a main and quieter line, and a trailing note. */
export function PanelRow({
  to,
  onClick,
  lead,
  main,
  sub,
  trail,
}: {
  to?: string;
  onClick?: () => void;
  lead?: ReactNode;
  main: ReactNode;
  sub?: ReactNode;
  trail?: ReactNode;
}) {
  const body = (
    <>
      {lead && <span className="flex w-[18px] shrink-0 justify-center pt-px">{lead}</span>}
      <span className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="truncate">{main}</span>
        {sub && <span className="truncate text-xs text-fg-3">{sub}</span>}
      </span>
      {trail && <span className="shrink-0 text-right text-xs text-fg-3">{trail}</span>}
    </>
  );
  const cls =
    "flex items-start gap-3 border-t border-line-soft px-3.5 py-2.5 text-left text-fg hover:bg-hover/60 focus-visible:relative";
  if (to)
    return (
      <Link to={to} className={cls}>
        {body}
      </Link>
    );
  return (
    <button type="button" onClick={onClick} className={cls}>
      {body}
    </button>
  );
}

export function PanelFoot({ children }: { children: ReactNode }) {
  return <div className="border-t border-line-soft px-3.5 py-2.5 text-[13px]">{children}</div>;
}

export function PanelEmpty({ children }: { children: ReactNode }) {
  return <p className="border-t border-line-soft px-3.5 py-4 text-[13px] text-fg-4">{children}</p>;
}

/** A coloured dot that leads a status row. */
export function Dot({ tone }: { tone: "ok" | "warn" | "bad" | "info" | "neutral" }) {
  const bg = {
    ok: "bg-ok",
    warn: "bg-warn-icon",
    bad: "bg-bad",
    info: "bg-info",
    neutral: "bg-fg-faint",
  }[tone];
  return <span aria-hidden className={cn("mt-[5px] size-2 rounded-full", bg)} />;
}

/** A big start action on Home: icon, title and what it does. */
export function StartCard({
  to,
  icon: Icon,
  title,
  body,
}: {
  to: string;
  icon: LucideIcon;
  title: string;
  body: string;
}) {
  return (
    <Link
      to={to}
      className="flex min-w-0 items-start gap-3 border border-line bg-surface p-4 text-fg hover:border-fg-faint hover:bg-hover/40"
    >
      <Icon aria-hidden className="size-[26px] shrink-0 text-accent-deep" strokeWidth={1.6} />
      <span className="flex min-w-0 flex-col gap-[3px]">
        <strong className="font-semibold">{title}</strong>
        <span className="text-[12.5px] text-fg-3">{body}</span>
      </span>
    </Link>
  );
}

/** A form panel: 18px by 20px, 14px between fields. */
export function FormPanel({
  title,
  badge,
  children,
  className,
}: {
  title: string;
  badge?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const id = `panel-${title.toLowerCase().replace(/\W+/g, "-")}`;
  return (
    <section
      aria-labelledby={id}
      className={cn(
        "flex min-w-0 flex-col gap-3.5 border border-line bg-surface px-5 py-[18px]",
        className,
      )}
    >
      <div className="flex items-center gap-2.5">
        <h2 id={id} className="text-[15px] font-semibold">
          {title}
        </h2>
        {badge}
      </div>
      {children}
    </section>
  );
}
