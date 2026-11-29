import * as M from "@radix-ui/react-dropdown-menu";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

export const DropdownMenu = M.Root;
export const DropdownTrigger = M.Trigger;

export function DropdownContent({
  children,
  align = "end",
}: {
  children: ReactNode;
  align?: "start" | "end";
}) {
  return (
    <M.Portal>
      <M.Content
        align={align}
        sideOffset={4}
        className="z-50 min-w-48 rounded-sm border border-line bg-surface py-1 text-fg shadow-[0_6px_20px_rgb(0_0_0/0.14)]"
      >
        {children}
      </M.Content>
    </M.Portal>
  );
}

export function DropdownItem({ className, ...props }: ComponentProps<typeof M.Item>) {
  return (
    <M.Item
      className={cn(
        "flex h-7 cursor-default items-center gap-2 px-3 text-[13px] text-fg outline-none select-none data-[disabled]:opacity-40 data-[highlighted]:bg-hover dark:focus-visible:shadow-[inset_0_0_0_2px_var(--color-accent-rule)] [&_svg]:size-3.5 [&_svg]:text-fg-4",
        className,
      )}
      {...props}
    />
  );
}

export const DropdownSeparator = () => <M.Separator className="my-1 h-px bg-line-soft" />;
export const DropdownLabel = ({ children }: { children: ReactNode }) => (
  <M.Label className="px-3 py-1 text-[11px] font-semibold text-fg-4">{children}</M.Label>
);
