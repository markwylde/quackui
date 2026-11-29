import * as D from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * A desktop dialog for editing one record in context (a filter, a schedule, a user, save
 * changes): a 40px title bar, a 20px-padded body, and a footer of actions on the canvas ground.
 * Focus is trapped, Escape closes it and focus returns to what opened it.
 */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  wide,
  explicitClose,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  wide?: boolean;
  /** Escape and clicks outside don't close it (what it shows can't be shown again). */
  explicitClose?: boolean;
}) {
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-40 bg-[#1c1b18]/35" />
        <D.Content
          onEscapeKeyDown={explicitClose ? (e) => e.preventDefault() : undefined}
          onInteractOutside={explicitClose ? (e) => e.preventDefault() : undefined}
          className={cn(
            "fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100vh-4rem)] -translate-x-1/2 -translate-y-1/2 flex-col border border-fg-faint bg-surface text-[13px] text-fg shadow-[0_24px_60px_rgb(0_0_0/0.28)] focus:outline-none",
            wide ? "w-[min(40rem,calc(100vw-2rem))]" : "w-[min(30rem,calc(100vw-2rem))]",
          )}
        >
          <div className="flex h-10 shrink-0 items-center justify-between gap-4 border-b border-line bg-chrome pr-2 pl-4">
            <D.Title className="truncate text-[13px] font-semibold text-fg">{title}</D.Title>
            <D.Close
              className="flex h-7 w-[30px] shrink-0 items-center justify-center text-fg-2 hover:bg-hover"
              aria-label="Close"
            >
              <X className="size-3.5" strokeWidth={2.4} />
            </D.Close>
          </div>
          <div className="flex min-h-0 flex-col overflow-y-auto px-5 pt-[18px] pb-[18px]">
            {description ? (
              <D.Description className="mb-4 text-fg-3">{description}</D.Description>
            ) : (
              <D.Description className="sr-only">{title}</D.Description>
            )}
            {children}
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}

/** The dialog's footer: actions on the right, on the canvas ground, ruled off from the body. */
export function DialogActions({ children, start }: { children: ReactNode; start?: ReactNode }) {
  return (
    <div className="-mx-5 mt-[18px] -mb-[18px] flex items-center gap-2 border-t border-line-soft bg-canvas px-5 py-3">
      {start}
      <span className="flex-1" />
      {children}
    </div>
  );
}
