import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Square status chips: a tint and its ink, no ring. */
const tones = {
  neutral: "bg-chrome text-fg-3",
  duck: "bg-tint text-accent-deep",
  green: "bg-ok-bg text-ok",
  red: "bg-bad-bg text-bad",
  blue: "bg-info-bg text-info",
  amber: "bg-warn-bg text-warn-fg",
};

export type BadgeTone = keyof typeof tones;

export function Badge({
  tone = "neutral",
  children,
  className,
}: {
  tone?: BadgeTone;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex h-5 shrink-0 items-center gap-1 rounded-sm px-1.5 text-[11px] leading-none font-semibold whitespace-nowrap",
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}
