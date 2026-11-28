import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";

/** A bordered white surface. Flat: depth comes from rules, not shadows. */
export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("rounded-sm border border-line bg-surface", className)} {...props} />;
}
