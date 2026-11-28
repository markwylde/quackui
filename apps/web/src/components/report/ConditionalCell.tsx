/** How a conditionally formatted cell looks: theme tokens plus the rule's non-colour cue. */
import type { CellStyle } from "@quackui/report";
import type { RuleIcon } from "@quackui/shared";
import { ArrowDown, ArrowUp, Check, Circle, type LucideIcon, TriangleAlert, X } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { cn } from "@/lib/utils";

export const RULE_ICON: Record<RuleIcon, { icon: LucideIcon; label: string }> = {
  up: { icon: ArrowUp, label: "Up arrow" },
  down: { icon: ArrowDown, label: "Down arrow" },
  check: { icon: Check, label: "Check" },
  cross: { icon: X, label: "Cross" },
  warning: { icon: TriangleAlert, label: "Warning" },
  dot: { icon: Circle, label: "Dot" },
};

/** A cell's colours, as theme tokens that follow the light and dark themes. */
export function cellColors(style: CellStyle | null): CSSProperties | undefined {
  if (!style) return undefined;
  if (style.kind === "scale")
    return {
      backgroundColor: `var(--cf-${style.scheme}-${style.step})`,
      color: "var(--cf-on-scale)",
    };
  return style.apply === "fill"
    ? {
        backgroundColor: `var(--cf-${style.tone}-fill)`,
        color: `var(--cf-${style.tone}-on-fill)`,
      }
    : { color: `var(--cf-${style.tone}-text)` };
}

/** Attributes for a formatted cell; inspection reads the data attributes back. */
export function cellProps(style: CellStyle | null, total = false) {
  if (!style) return {};
  if (style.kind === "scale")
    return { "data-cf": "", "data-scale": style.scheme, "data-step": style.step };
  return {
    "data-cf": "",
    "data-rule": style.ruleId,
    "data-tone": style.tone,
    // Totals are semibold already, so bold has to go further there to be a cue.
    ...(style.bold ? { "data-bold": total ? "black" : "bold" } : {}),
  };
}

/** A cell's content with its rule's icon, and its note or condition for everyone. */
export function CellContent({
  style,
  text,
  children,
}: {
  style: CellStyle | null;
  /** The cell's text; a bold empty cell shows a dash so that the cue can be seen. */
  text: string;
  children?: ReactNode;
}) {
  if (style?.kind !== "rule") return <>{children ?? text}</>;
  const Icon = style.icon && RULE_ICON[style.icon].icon;
  return (
    // Positioned, so the hidden cue stays inside the cell and its scroller.
    <span title={style.cue} className="relative">
      {Icon && (
        <Icon
          aria-hidden
          data-icon={style.icon}
          className={cn(
            "mr-1 inline size-3.5 align-[-0.15em]",
            style.icon === "dot" && "size-2.5 fill-current align-[-0.02em]",
          )}
        />
      )}
      {text === "" && !Icon ? <span aria-hidden>–</span> : (children ?? text)}
      <span className="sr-only select-none"> ({style.cue})</span>
    </span>
  );
}
