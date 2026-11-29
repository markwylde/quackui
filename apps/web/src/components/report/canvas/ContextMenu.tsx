import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

export type MenuItem = {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  /** Why the item can't be used now, shown under it while disabled. */
  hint?: string;
  danger?: boolean;
  checked?: boolean;
};
export type MenuSection = { heading?: string; items: MenuItem[] };
export type MenuState = { x: number; y: number; label: string; sections: MenuSection[] };

/** A right-click menu at a screen point: arrow keys move, Enter selects, Escape closes. */
export function ContextMenu({ menu, onClose }: { menu: MenuState; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  // Kept inside the window: shifted up and left when it would run off an edge.
  const [pos, setPos] = useState({ left: menu.x, top: menu.y });
  useLayoutEffect(() => {
    const el = ref.current;
    const w = el?.offsetWidth ?? 0;
    const h = el?.offsetHeight ?? 0;
    setPos({
      left: Math.max(4, Math.min(menu.x, window.innerWidth - w - 4)),
      top: Math.max(4, Math.min(menu.y, window.innerHeight - h - 4)),
    });
  }, [menu.x, menu.y]);
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>("[role=menuitem]:not([disabled])")?.focus();
    const away = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener("mousedown", away);
    window.addEventListener("blur", onClose);
    return () => {
      document.removeEventListener("mousedown", away);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);
  const onKey = (e: KeyboardEvent) => {
    const items = [
      ...(ref.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]:not([disabled])") ??
        []),
    ];
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const n = items.length;
      items[(i + (e.key === "ArrowDown" ? 1 : n - 1)) % n]?.focus();
    }
  };
  // Portalled to <body>: the zoomed page is a CSS transform, which would make `fixed`
  // position against the page instead of the window and put the menu away from the pointer.
  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label={menu.label}
      tabIndex={-1}
      onKeyDown={onKey}
      className="fixed z-50 max-h-[calc(100vh-8px)] w-56 overflow-auto border border-line bg-surface py-1 text-[13px] shadow-lg"
      style={{ left: pos.left, top: pos.top }}
    >
      {menu.sections.map((s, si) => (
        // biome-ignore lint/a11y/useSemanticElements: a menu group, not a form fieldset
        <div
          key={(s.heading ?? "") + s.items.map((i) => i.label).join("|")}
          role="group"
          aria-label={s.heading}
          className={cn(si > 0 && "mt-1 border-t border-line-soft pt-1")}
        >
          {s.heading && (
            <p className="px-3 pt-1 pb-0.5 text-[11px] font-semibold tracking-[0.04em] text-fg-4 uppercase">
              {s.heading}
            </p>
          )}
          {s.items.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              disabled={it.disabled}
              title={it.disabled ? it.hint : undefined}
              onClick={() => {
                onClose();
                it.onSelect();
              }}
              className={cn(
                "flex w-full items-center justify-between px-3 py-1.5 text-left hover:bg-hover focus:bg-hover focus:outline-none dark:focus-visible:shadow-[inset_0_0_0_2px_var(--color-accent-rule)] disabled:text-fg-muted",
                it.danger && "text-red-700",
              )}
            >
              {it.disabled && it.hint ? (
                <span className="flex min-w-0 flex-col">
                  {it.label}
                  <span className="text-[11px] text-fg-muted">{it.hint}</span>
                </span>
              ) : (
                it.label
              )}
              {it.checked && <span aria-hidden>✓</span>}
            </button>
          ))}
        </div>
      ))}
    </div>,
    document.body,
  );
}
