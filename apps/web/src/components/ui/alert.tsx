import { AlertTriangle, CircleAlert, Info } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

const styles = {
  error: "border-bad/30 bg-bad-bg text-bad",
  warning: "border-warn-line bg-warn-bg text-warn-fg",
  info: "border-line bg-chrome text-fg-2 [&>svg]:text-fg-4",
};
const icons = { error: CircleAlert, warning: AlertTriangle, info: Info };

export function Alert({
  tone = "error",
  title,
  children,
  className,
}: {
  tone?: keyof typeof styles;
  /** A bold first line, such as what happened; the children say what it means. */
  title?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const Icon = icons[tone];
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={cn(
        "flex items-start gap-2 border px-3 py-2 text-[13px] leading-snug",
        styles[tone],
        className,
      )}
    >
      <Icon className="mt-px size-4 shrink-0" />
      <div className="min-w-0 flex-1">
        {title && <p className="mb-0.5 font-semibold">{title}</p>}
        {children}
      </div>
    </div>
  );
}
