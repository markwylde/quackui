import { ChevronDown, Eye, type LucideIcon, Pencil, Square, SquareCheck } from "lucide-react";
import {
  createContext,
  type KeyboardEvent,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Link } from "react-router";
import { ContextMenu, type MenuState } from "@/components/report/canvas/ContextMenu";
import { cn } from "@/lib/utils";
import { DocSlot } from "./slots";
import type { DocMode } from "./workspace";

/** The active document's ribbon, shown in the window's ribbon area. */
export function DocRibbon(props: Parameters<typeof Ribbon>[0]) {
  return (
    <DocSlot to="ribbon">
      <Ribbon {...props} />
    </DocSlot>
  );
}

/**
 * The ribbon is data: tabs of labelled groups of commands. The same command list feeds the title
 * bar's quick access and the search palette, so a command has one definition.
 *
 */

export type Command = {
  id: string;
  label: string;
  icon: LucideIcon;
  run?: () => void;
  href?: string;
  /** Why the command can't be used now. Shown as its tooltip; the command stays focusable. */
  disabled?: string | false | null;
  pressed?: boolean;
  accent?: boolean;
  shortcut?: string;
  /** Extra words the search palette matches. */
  keywords?: string;
  /** A menu of commands opened from this one (Export ▸ …); search lists each of them. */
  menu?: Command[];
};

export type RibbonGroup = {
  label: string;
  detail?: string;
  segmented?: boolean;
  commands: Command[];
};
export type RibbonTab = { id: string; label: string; groups: RibbonGroup[] };
export type Contextual = { label: string; tabs: RibbonTab[] };
export type ModeControl = {
  mode: DocMode;
  canEdit: boolean;
  onChange: (mode: DocMode) => void;
};

/** Shell actions the ribbon needs: opening File, and where commands are registered for search. */
export type RibbonHost = {
  openFile: () => void;
  registerTabs?: (select: (id: string) => boolean) => () => void;
  register: (commands: Command[]) => () => void;
};
export const RibbonHostContext = createContext<RibbonHost | null>(null);

export const flatten = (tabs: RibbonTab[]) =>
  tabs.flatMap((t) =>
    t.groups.flatMap((g) =>
      g.commands.flatMap((c) =>
        c.menu
          ? c.menu.map((m) => ({
              ...m,
              label: `${c.label}: ${m.label}`,
              disabled: c.disabled || m.disabled,
            }))
          : [c],
      ),
    ),
  );

export function Ribbon({
  tabs,
  contextual,
  mode,
  extra,
}: {
  tabs: RibbonTab[];
  contextual?: Contextual | null;
  mode?: ModeControl;
  /** Commands offered by search only, such as adding each field as a new table. */
  extra?: Command[];
}) {
  const host = useContext(RibbonHostContext);
  const ids = useId();
  const ctxTabs = contextual?.tabs ?? [];
  const all = [...tabs, ...ctxTabs];
  const [active, setActive] = useState(tabs[0]?.id ?? "");
  const ctxKey = ctxTabs.map((t) => t.id).join(",");
  const prevCtx = useRef(ctxKey);

  // A contextual tab is selected when it appears; when it goes, its tab falls back to the first.
  useEffect(() => {
    if (ctxKey && ctxKey !== prevCtx.current) setActive(ctxTabs[0]?.id ?? "");
    prevCtx.current = ctxKey;
  }, [ctxKey, ctxTabs]);
  const current = all.find((t) => t.id === active) ?? tabs[0];

  // Re-registered every render (a ref swap): search always sees the commands as they are now.
  useEffect(() => host?.register([...flatten(all), ...(extra ?? [])]));

  useEffect(() =>
    host?.registerTabs?.((id) => {
      if (!all.some((tab) => tab.id === id)) return false;
      setActive(id);
      return true;
    }),
  );

  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const to =
      e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : step ? i + step : Number.NaN;
    if (Number.isNaN(to)) return;
    e.preventDefault();
    const t = all[(to + all.length) % all.length];
    if (!t) return;
    setActive(t.id);
    tabRefs.current.get(t.id)?.focus();
  };

  const tabButton = (t: RibbonTab, i: number, ctx = false) => {
    const on = t.id === current?.id;
    return (
      <button
        key={t.id}
        ref={(el) => {
          if (el) tabRefs.current.set(t.id, el);
          else tabRefs.current.delete(t.id);
        }}
        type="button"
        role="tab"
        id={`${ids}-tab-${t.id}`}
        aria-selected={on}
        aria-controls={`${ids}-panel`}
        tabIndex={on ? 0 : -1}
        onClick={() => setActive(t.id)}
        onKeyDown={(e) => onTabKey(e, i)}
        className={cn(
          "flex items-center px-3 text-xs text-fg-2 hover:bg-hover focus-visible:-outline-offset-2",
          ctx && "bg-surface",
          on && "font-semibold text-fg shadow-[inset_0_-3px_0_var(--color-accent-rule)]",
        )}
      >
        {t.label}
      </button>
    );
  };

  return (
    <div className="flex shrink-0 flex-col bg-surface text-xs text-fg">
      <div className="flex h-8 items-stretch overflow-x-auto [scrollbar-width:none] whitespace-nowrap border-b border-line-soft px-1.5">
        <button
          type="button"
          onClick={host?.openFile}
          title="File: home, new, open, models, sources, runs, account"
          className="flex items-center px-3 text-xs text-fg-2 hover:bg-hover"
        >
          File
        </button>
        <div role="tablist" aria-label="Ribbon" className="flex items-stretch">
          {tabs.map((t, i) => tabButton(t, i))}
          {contextual && ctxTabs.length > 0 && (
            <div className="ml-2.5 flex items-stretch border-t-2 border-accent-rule bg-tint">
              <span className="flex items-center pr-2 pl-2.5 text-[11px] font-bold tracking-[0.04em] text-accent-deep uppercase">
                {contextual.label}
              </span>
              {ctxTabs.map((t, i) => tabButton(t, tabs.length + i, true))}
            </div>
          )}
        </div>
        <span className="flex-1" />
        {mode && (
          <DocSlot to="mode">
            <ModeSwitch {...mode} />
          </DocSlot>
        )}
      </div>
      <div
        role="tabpanel"
        id={`${ids}-panel`}
        aria-labelledby={current ? `${ids}-tab-${current.id}` : undefined}
        className="flex h-10 items-center gap-2 overflow-x-auto border-b border-line px-3"
      >
        {current?.groups.map((g) => (
          <CommandGroup key={g.label} group={g} />
        ))}
      </div>
    </div>
  );
}

function CommandGroup({ group }: { group: RibbonGroup }) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a ribbon group is a labelled cluster, not a form fieldset
    <div
      role="group"
      aria-label={group.label}
      className={cn(
        "flex shrink-0 items-center gap-1 [&+div]:border-l [&+div]:border-line [&+div]:pl-2",
        group.segmented && "gap-0 rounded-sm border border-field",
      )}
    >
      {group.commands.map((c) => (
        <CommandButton key={c.id} command={c} segmented={group.segmented} />
      ))}
      {group.detail && (
        <span className="ml-2 border-l border-line pl-3 text-xs text-fg-4">{group.detail}</span>
      )}
    </div>
  );
}

export function CommandButton({
  command: c,
  segmented = false,
}: {
  command: Command;
  segmented?: boolean;
}) {
  const disabled = !!c.disabled;
  const toggle = c.pressed !== undefined && !segmented;
  const Icon = toggle ? (c.pressed ? SquareCheck : Square) : c.icon;
  const tip = disabled
    ? `${c.label}: ${c.disabled}`
    : c.shortcut
      ? `${c.label} (${c.shortcut})`
      : c.label;
  const cls = cn(
    "flex text-fg hover:bg-hover focus-visible:-outline-offset-2",
    "h-7 shrink-0 items-center gap-1.5 rounded-sm px-2 whitespace-nowrap",
    segmented && c.pressed && "bg-tint font-semibold",
    disabled && "cursor-default text-fg-muted hover:bg-transparent",
  );
  const icon = (
    <Icon
      aria-hidden
      strokeWidth={1.8}
      className={cn(
        "shrink-0",
        "size-4",
        disabled ? "text-fg-faint" : c.accent ? "text-accent-ink" : "text-fg-2",
      )}
    />
  );
  const label = c.label;
  if (c.menu) return <MenuButton command={c} cls={cls} icon={icon} tip={tip} disabled={disabled} />;
  if (c.href && !disabled)
    return (
      <Link to={c.href} title={tip} className={cls}>
        {icon}
        {label}
      </Link>
    );
  return (
    <button
      type="button"
      title={tip}
      aria-disabled={disabled || undefined}
      aria-pressed={c.pressed === undefined ? undefined : c.pressed}
      aria-keyshortcuts={c.shortcut}
      onClick={() => !disabled && c.run?.()}
      className={cls}
    >
      {icon}
      {label}
    </button>
  );
}

/** A ribbon command that opens a menu of commands below it. */
function MenuButton({
  command: c,
  cls,
  icon,
  tip,
  disabled,
}: {
  command: Command;
  cls: string;
  icon: React.ReactNode;
  tip: string;
  disabled: boolean;
}) {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const ref = useRef<HTMLButtonElement>(null);
  const open = () => {
    const r = ref.current?.getBoundingClientRect();
    setMenu({
      x: r?.left ?? 0,
      y: r?.bottom ?? 0,
      label: c.label,
      sections: [
        {
          items: (c.menu ?? []).map((m) => ({
            label: m.label,
            disabled: !!m.disabled,
            hint: m.disabled || undefined,
            onSelect: () => m.run?.(),
          })),
        },
      ],
    });
  };
  return (
    <>
      <button
        ref={ref}
        type="button"
        title={tip}
        aria-disabled={disabled || undefined}
        aria-haspopup="menu"
        aria-expanded={!!menu}
        onClick={() => !disabled && (menu ? setMenu(null) : open())}
        className={cls}
      >
        {icon}
        {c.label}
        <ChevronDown aria-hidden className="size-3 text-fg-4" />
      </button>
      {menu && (
        <ContextMenu
          menu={menu}
          onClose={() => {
            setMenu(null);
            ref.current?.focus();
          }}
        />
      )}
    </>
  );
}

function ModeSwitch({ mode, canEdit, onChange }: ModeControl) {
  if (!canEdit)
    return (
      <span className="my-auto mr-1 flex h-6 items-center gap-1.5 border border-title-line px-2.5 text-title-fg">
        <Eye aria-hidden className="size-[13px]" strokeWidth={2} /> Reading · view only
      </span>
    );
  const seg = (m: DocMode, label: string, Icon: LucideIcon) => {
    const on = mode === m;
    return (
      <button
        type="button"
        aria-label={label}
        title={label}
        aria-pressed={on}
        onClick={() => !on && onChange(m)}
        className={cn(
          "flex items-center gap-1.5 px-2 max-sm:px-1.5",
          on ? "bg-accent font-semibold text-[#1c1b18]" : "text-title-fg hover:bg-title-field",
        )}
      >
        <Icon aria-hidden className="size-[13px]" strokeWidth={2} />
        <span className="max-sm:sr-only">{label}</span>
      </button>
    );
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: a two-button toggle, not a form fieldset
    <div
      role="group"
      aria-label="Mode"
      className="flex h-7 shrink-0 overflow-hidden rounded-sm border border-title-line"
    >
      {seg("read", "Reading", Eye)}
      {seg("edit", "Editing", Pencil)}
    </div>
  );
}
