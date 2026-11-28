import {
  type DockviewApi,
  DockviewReact,
  type DockviewReadyEvent,
  type IDockviewHeaderActionsProps,
  type IDockviewPanelHeaderProps,
  type IDockviewPanelProps,
} from "dockview";
import { FileBarChart2, Minus, PanelsTopLeft, X } from "lucide-react";
import {
  createContext,
  type MouseEvent,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useDockCommands } from "@/browser/workspace";
import { useNarrow } from "@/components/report/canvas/ReportLayout";
import {
  DropdownContent,
  DropdownItem,
  DropdownLabel,
  DropdownMenu,
  DropdownTrigger,
} from "@/components/ui/dropdown";
import { cn } from "@/lib/utils";
import { useShell } from "./context";
import { DOCS } from "./documents";
import { PaneFrame } from "./Pane";
import { DocContext, useHostRef, useSlotsApi, useSlotsVersion } from "./slots";
import { type OpenDoc, type PaneSide, useWorkspace, useWorkspaceState } from "./workspace";

/**
 * Desktop documents and tools are panels in the same Dockview grid. Documents supply
 * tool contents through portals so edits and commands keep their document context.
 *
 * Tests and very narrow windows use the static layout: the same hosts in plain flex boxes.
 */

export type LayoutMode = "dock" | "static";
export const LayoutModeContext = createContext<LayoutMode>("dock");

const panelId = (docId: string) => `doc:${docId}`;
const WELCOME = "doc:welcome";

/** A document's tree. Mounted for as long as its tab is open, active or not. */
export function DocHost({ doc, visible }: { doc: OpenDoc; visible: boolean }) {
  const active = useWorkspaceState((s) => s.active === doc.id) && visible;
  const info = useMemo(
    () => ({ id: doc.id, kind: doc.kind, ref: doc.ref, mode: doc.mode, active }),
    [doc.id, doc.kind, doc.ref, doc.mode, active],
  );
  const Comp = DOCS[doc.kind].component;
  return (
    <DocContext.Provider value={info}>
      <Comp />
    </DocContext.Provider>
  );
}

/**
 * dockview activates a tab on a native pointerdown on the tab, before React sees the event, so
 * closing an inactive tab would first make it active (and navigate to it). Marking the close
 * button's pointerdown as handled tells dockview to leave the tab alone.
 */
const preventActivate = (e: PointerEvent) => e.preventDefault();
const keepTabInactive = (el: HTMLButtonElement | null) => {
  if (!el) return;
  el.addEventListener("pointerdown", preventActivate);
  return () => el.removeEventListener("pointerdown", preventActivate);
};

/** A document tab: icon, title, unsaved marker and close. */
export function DocTab({
  doc,
  active,
  onSelect,
}: {
  doc: OpenDoc;
  active: boolean;
  onSelect?: () => void;
}) {
  const shell = useShell();
  const dirty = useWorkspaceState((s) => !!s.dirty[doc.id]);
  const Icon = DOCS[doc.kind].icon;
  const title = doc.title ?? DOCS[doc.kind].noun;
  const close = (e: MouseEvent) => {
    e.stopPropagation();
    void shell.closeDoc(doc.id);
  };
  return (
    <div
      role="tab"
      aria-selected={active}
      tabIndex={onSelect ? (active ? 0 : -1) : undefined}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (onSelect && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onSelect();
        }
      }}
      onAuxClick={(e) => e.button === 1 && close(e)}
      title={title}
      className={cn(
        "group flex h-full max-w-64 items-center gap-[7px] pr-1.5 pl-3 text-xs whitespace-nowrap",
        active ? "font-semibold text-fg" : "text-fg-3",
      )}
    >
      <Icon
        aria-hidden
        className={cn("size-[13px] shrink-0", active ? "text-fg-2" : "text-fg-4")}
        strokeWidth={1.8}
      />
      <span className="truncate">{title}</span>
      {dirty && (
        <>
          <span
            aria-hidden
            title="Unsaved changes"
            className="mx-0.5 size-[7px] shrink-0 rounded-full bg-fg"
          />
          <span className="sr-only">unsaved changes</span>
        </>
      )}
      <button
        type="button"
        aria-label={`Close ${title}`}
        ref={keepTabInactive}
        onClick={close}
        onMouseDown={(e) => e.stopPropagation()}
        className={cn(
          "flex size-5 shrink-0 items-center justify-center text-fg-4 hover:bg-hover hover:text-fg",
          !active && "opacity-55 group-hover:opacity-100",
        )}
      >
        <X className="size-2.5" strokeWidth={2.6} />
      </button>
    </div>
  );
}

function PaneHost({ side, className }: { side: PaneSide; className?: string }) {
  return (
    <div className={cn("h-full min-h-0 min-w-0", className)}>
      <PaneFrame side={side} />
    </div>
  );
}

/** Pane visibility: the active document fills it and the user hasn't hidden it. */
function usePaneVisibility(): Record<PaneSide, boolean> {
  const slots = useSlotsApi();
  const visible = useSyncExternalStore(slots.subscribe, () => {
    const tools = slots.tools();
    return (["left", "right", "bottom"] as const)
      .filter((side) => tools.some((t) => t.position === side))
      .join(",");
  });
  return {
    left: visible.includes("left"),
    right: visible.includes("right"),
    bottom: visible.includes("bottom"),
  };
}

export function Workspace({ visible }: { visible: boolean }) {
  const mode = useContext(LayoutModeContext);
  // Under 768px there is no room to dock: one document at a time, panes stacked.
  const narrow = useNarrow();
  return mode === "static" || narrow ? (
    <StaticWorkspace visible={visible} narrow={narrow} />
  ) : (
    <DockWorkspace visible={visible} />
  );
}

/* Static layout: tests (no layout engine) and windows under 768px. */

function StaticWorkspace({ visible, narrow }: { visible: boolean; narrow: boolean }) {
  const docs = useWorkspaceState((s) => s.docs);
  const active = useWorkspaceState((s) => s.active);
  const shell = useShell();
  const visibleNow = usePaneVisibility();
  const hidden = useWorkspaceState((s) => s.panes);
  // Under 768px the side panes are drawers over the document. They start closed and open when
  // their toggle turns them on; tapping outside closes them.
  const [open, setOpen] = useState({ left: false, right: false });
  const prev = useRef({ left: hidden.left.hidden, right: hidden.right.hidden });
  useEffect(() => {
    for (const s of ["left", "right"] as const) {
      const now = hidden[s].hidden;
      if (now !== prev.current[s]) setOpen((o) => ({ ...o, [s]: !now }));
      prev.current[s] = now;
    }
  }, [hidden]);
  const show = narrow
    ? { ...visibleNow, left: visibleNow.left && open.left, right: visibleNow.right && open.right }
    : visibleNow;
  const side = (s: "left" | "right") =>
    narrow
      ? cn(
          "absolute inset-y-0 z-30 w-[min(300px,85%)] bg-surface shadow-[0_8px_28px_rgb(0_0_0/0.25)]",
          s === "left" ? "left-0 border-r border-line" : "right-0 border-l border-line",
        )
      : cn(
          "shrink-0",
          s === "left" ? "w-[248px] border-r border-line" : "w-[280px] border-l border-line",
        );
  const overlay = narrow && (show.left || show.right);
  return (
    <div className="relative flex min-h-0 flex-1">
      {overlay && (
        <button
          type="button"
          aria-label="Close pane"
          className="absolute inset-0 z-20 bg-black/25"
          onClick={() => setOpen({ left: false, right: false })}
        />
      )}
      <div className={cn(side("left"), !show.left && "hidden")}>
        <PaneHost side="left" />
      </div>
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <div
          role="tablist"
          aria-label="Documents"
          className="flex h-[30px] shrink-0 border-b border-line-strip bg-strip"
        >
          {docs.map((d) => (
            <div
              key={d.id}
              className={cn(
                "border-r border-line-strip",
                d.id === active && "bg-surface shadow-[inset_0_2px_0_var(--color-accent-rule)]",
              )}
            >
              <DocTab doc={d} active={d.id === active} onSelect={() => shell.openDoc(d, d.mode)} />
            </div>
          ))}
        </div>
        <div className="relative min-h-0 flex-1">
          {docs.map((d) => (
            <div
              key={d.id}
              className={cn("absolute inset-0 flex flex-col", d.id !== active && "hidden")}
            >
              <DocHost doc={d} visible={visible} />
            </div>
          ))}
        </div>
        <div
          className={cn(
            "h-[180px] shrink-0 border-t border-line max-md:h-[30vh]",
            !show.bottom && "hidden",
          )}
        >
          <PaneHost side="bottom" />
        </div>
      </div>
      <div className={cn(side("right"), !show.right && "hidden")}>
        <PaneHost side="right" />
      </div>
    </div>
  );
}

/* Dockview layout. */

type DocParams = { id: string };

const DocPanel = ({ params }: IDockviewPanelProps<DocParams>) => {
  const doc = useWorkspaceState((s) => s.docs.find((d) => d.id === params.id));
  const visible = useContext(VisibleContext);
  if (!doc) return null;
  return (
    <div className="flex h-full flex-col bg-canvas">
      <DocHost doc={doc} visible={visible} />
    </div>
  );
};

const DocPanelTab = ({ params, api }: IDockviewPanelHeaderProps<DocParams>) => {
  const doc = useWorkspaceState((s) => s.docs.find((d) => d.id === params.id));
  const active = useWorkspaceState((s) => s.active === params.id);
  if (!doc) return null;
  void api;
  return <DocTab doc={doc} active={active} />;
};

const Welcome = () => (
  <div className="flex h-full flex-col items-center justify-center gap-2 bg-canvas text-center text-fg-4">
    <FileBarChart2 aria-hidden className="size-7 text-fg-faint" strokeWidth={1.5} />
    <p className="text-[13px]">No documents open. Open one from File.</p>
  </div>
);

const VisibleContext = createContext(true);

type ToolParams = { key: string; label: string };
function ToolPanel({ params }: IDockviewPanelProps<ToolParams>) {
  const ref = useHostRef(`tool:${params.key}`);
  return (
    <section ref={ref} aria-label={params.label} className="h-full overflow-auto bg-surface" />
  );
}
function ToolTab({ params, api }: IDockviewPanelHeaderProps<ToolParams>) {
  const slots = useSlotsApi();
  useSlotsVersion();
  const tool = slots.tools().find((t) => t.key === params.key);
  return (
    <button
      type="button"
      role="tab"
      aria-selected={api.group.activePanel?.id === api.id}
      onClick={() => {
        api.setActive();
        tool?.choose?.();
      }}
      className="flex h-full items-center gap-1.5 px-3 text-xs whitespace-nowrap"
    >
      {params.label}
      {tool?.count !== undefined && (
        <span className="bg-chrome px-1 text-[11px]">{tool.count}</span>
      )}
    </button>
  );
}
function ToolActions({ activePanel, containerApi }: IDockviewHeaderActionsProps) {
  const slots = useSlotsApi();
  useSlotsVersion();
  const ws = useWorkspace();
  const tool = slots.tools().find((t) => toolId(t.key) === activePanel?.id);
  if (!tool || !activePanel) return null;
  const move = (position: PaneSide) => moveDockTool(containerApi, slots, ws, tool.key, position);
  return (
    <div className="flex items-center text-fg-4">
      <DropdownMenu>
        <DropdownTrigger asChild>
          <button type="button" aria-label={`Move ${tool.label}`} className="p-1.5 hover:bg-hover">
            <PanelsTopLeft size={14} />
          </button>
        </DropdownTrigger>
        <DropdownContent>
          <DropdownLabel>Move {tool.label}</DropdownLabel>
          {(["left", "right", "bottom"] as const).map((side) => (
            <DropdownItem key={side} onSelect={() => move(side)}>
              Dock {side}
            </DropdownItem>
          ))}
        </DropdownContent>
      </DropdownMenu>
      <button
        type="button"
        aria-label={`Hide ${tool.label}`}
        onClick={() => ws.setPane(tool.side, { hidden: true })}
        className="p-1.5 hover:bg-hover"
      >
        <Minus size={14} />
      </button>
    </div>
  );
}
const toolId = (key: string) => `tool:${key}`;
function moveDockTool(
  containerApi: DockviewApi,
  slots: ReturnType<typeof useSlotsApi>,
  ws: ReturnType<typeof useWorkspace>,
  key: string,
  position: PaneSide,
) {
  const tool = slots.tools().find((entry) => entry.key === key);
  const activePanel = containerApi.getPanel(toolId(key));
  if (!tool || !activePanel) return false;
  const peer = slots
    .tools()
    .find(
      (t) => t.key !== tool.key && t.position === position && containerApi.getPanel(toolId(t.key)),
    );
  const group = peer && containerApi.getPanel(toolId(peer.key))?.group;
  if (group === activePanel.group || (!group && position === tool.position)) return true;
  const destination =
    group ?? containerApi.addGroup({ direction: position === "bottom" ? "below" : position });
  activePanel.api.moveTo({ group: destination, position: "center" });
  if (!group)
    destination.api.setSize(
      position === "bottom"
        ? { height: ws.get().panes.bottom.size }
        : { width: ws.get().panes[position].size },
    );
  ws.moveTab(tool.key, position);
  return true;
}

const SIDES = ["left", "right", "bottom"] as const;

/** The dock group holding the tools docked at each position. */
function toolGroups(api: DockviewApi, slots: ReturnType<typeof useSlotsApi>) {
  const tools = slots.tools();
  return SIDES.flatMap((side) => {
    const tool = tools.find((t) => t.position === side && api.getPanel(toolId(t.key)));
    const group = tool && api.getPanel(toolId(tool.key))?.group;
    return group ? [{ side, group }] : [];
  });
}

/**
 * Dockview sizes its grid proportionally: it shares the space out equally when a group is removed
 * and scales every group with the window. Tool panes keep an exact pixel size instead, so after
 * any such change they are put back to the size the user last gave them.
 */
function pinToolSizes(
  api: DockviewApi,
  slots: ReturnType<typeof useSlotsApi>,
  ws: ReturnType<typeof useWorkspace>,
) {
  // Twice: sizing one pane can take space from another before the document gives way.
  for (let pass = 0; pass < 2; pass++)
    for (const { side, group } of toolGroups(api, slots)) {
      const wanted = ws.get().panes[side].size;
      if (side === "bottom") {
        const height = Math.round(Math.min(wanted, api.height * 0.7));
        if (group.api.height !== height) group.api.setSize({ height });
      } else {
        const width = Math.round(Math.min(wanted, api.width * 0.6));
        if (group.api.width !== width) group.api.setSize({ width });
      }
    }
}

/** Remembers the tool panes' sizes after the user drags a divider. */
function recordToolSizes(
  api: DockviewApi,
  slots: ReturnType<typeof useSlotsApi>,
  ws: ReturnType<typeof useWorkspace>,
) {
  for (const { side, group } of toolGroups(api, slots)) {
    const size = Math.round(side === "bottom" ? group.api.height : group.api.width);
    if (size > 40) ws.setPane(side, { size });
  }
}

const COMPONENTS = { doc: DocPanel, tool: ToolPanel, welcome: Welcome };
const TABS = { doc: DocPanelTab, tool: ToolTab, none: () => null };

function DockWorkspace({ visible }: { visible: boolean }) {
  const ws = useWorkspace();
  const shell = useShell();
  const docs = useWorkspaceState((s) => s.docs);
  const active = useWorkspaceState((s) => s.active);
  const slots = useSlotsApi();
  const version = useSlotsVersion();
  const restored = useRef(false);
  const lastSelection = useRef(0);
  const layoutKey = `quackui.dock.${shell.user.id}`;
  const apiRef = useRef<DockviewApi | null>(null);
  const shellRef = useRef(shell);
  shellRef.current = shell;

  useDockCommands(
    visible
      ? {
          moveTool(key, position) {
            return !!apiRef.current && moveDockTool(apiRef.current, slots, ws, key, position);
          },
        }
      : null,
  );

  const onReady = (e: DockviewReadyEvent) => {
    const api = e.api;
    apiRef.current = api;
    try {
      const saved = JSON.parse(localStorage.getItem(layoutKey) ?? "null");
      if (saved && saved.active === ws.get().active) {
        api.fromJSON(saved.layout);
        restored.current = true;
      }
    } catch {
      api.clear();
    }
    if (!api.panels.length)
      api.addPanel({ id: WELCOME, component: "welcome", tabComponent: "none", title: "Welcome" });
    api.onDidActivePanelChange((p) => {
      if (!p?.id.startsWith("doc:") || p.id === WELCOME) return;
      const id = p.id.slice(4);
      if (ws.get().active === id) return;
      const doc = ws.find(id);
      if (doc) shellRef.current.openDoc(doc, doc.mode);
    });
    // Dockview creates the edge group. Give a new tool sidebar the saved tool width
    // after the native drop completes, rather than the default half-window split.
    api.onWillDrop((event) => {
      const id = event.getData()?.panelId;
      const edge = event.position;
      if (!id?.startsWith("tool:") || edge === "center") return;
      queueMicrotask(() => {
        const group = api.getPanel(id)?.group;
        if (!group || group.panels.length !== 1) return;
        const horizontal = edge === "left" || edge === "right";
        group.api.setSize(
          horizontal
            ? { width: ws.get().panes[edge].size }
            : { height: ws.get().panes.bottom.size },
        );
      });
    });
    // The window (or the space around the dock) changed size: dockview scaled every group.
    let box = { width: api.width, height: api.height };
    api.onDidLayoutChange(() => {
      if (api.width === box.width && api.height === box.height) return;
      box = { width: api.width, height: api.height };
      pinToolSizes(api, slots, ws);
    });
    api.onDidMovePanel(({ panel }) => {
      if (panel.id.startsWith("tool:")) {
        const peer = panel.group.panels.find((p) => p !== panel && p.id.startsWith("tool:"));
        const neighbor = slots.tools().find((t) => toolId(t.key) === peer?.id);
        const canvas = api
          .getPanel(panelId(ws.get().active ?? ""))
          ?.group.element.getBoundingClientRect();
        const target = panel.group.element.getBoundingClientRect();
        if (neighbor || canvas) {
          const position =
            neighbor?.position ??
            (canvas && target.right <= canvas.left + 2
              ? "left"
              : canvas && target.top >= canvas.bottom - 2
                ? "bottom"
                : "right");
          ws.moveTab(panel.id.slice(5), position);
        }
        return;
      }
      ws.reorder(
        api.panels
          .filter((x) => x.id.startsWith("doc:") && x.id !== WELCOME)
          .map((x) => x.id.slice(4)),
      );
    });
    sync();
  };

  // Mirror the open documents into dockview panels.
  const sync = () => {
    const api = apiRef.current;
    if (!api) return;
    const state = ws.get();
    const wanted = new Set(state.docs.map((d) => panelId(d.id)));
    // New documents join the active document's group, else any document's, else the welcome's:
    // never a pane group.
    const anchor = () =>
      api.panels.find((p) => p.id === panelId(state.active ?? ""))?.id ??
      api.panels.find((p) => p.id.startsWith("doc:") && p.id !== WELCOME)?.id ??
      api.getPanel(WELCOME)?.id;
    for (const d of state.docs) {
      if (api.getPanel(panelId(d.id))) continue;
      const ref = anchor();
      api.addPanel<DocParams>({
        id: panelId(d.id),
        component: "doc",
        tabComponent: "doc",
        params: { id: d.id },
        renderer: "always",
        inactive: true,
        ...(ref ? { position: { referencePanel: ref, direction: "within" as const } } : {}),
      });
    }
    for (const p of [...api.panels])
      if (p.id.startsWith("doc:") && p.id !== WELCOME && !wanted.has(p.id)) api.removePanel(p);
    const welcome = api.getPanel(WELCOME);
    if (state.docs.length && welcome) api.removePanel(welcome);
    if (!state.docs.length && !welcome) {
      api.addPanel({
        id: WELCOME,
        component: "welcome",
        tabComponent: "none",
      });
    }
    const target = api.getPanel(panelId(state.active ?? ""));
    if (target && !target.api.isActive) target.api.setActive();
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: sync reads the store directly
  useEffect(sync, [docs, active]);

  useEffect(() => {
    const save = () => {
      const api = apiRef.current;
      if (api)
        try {
          localStorage.setItem(
            layoutKey,
            JSON.stringify({ active: ws.get().active, layout: api.toJSON() }),
          );
        } catch {
          /* Storage is optional. */
        }
    };
    window.addEventListener("pagehide", save);
    return () => window.removeEventListener("pagehide", save);
  }, [layoutKey, ws]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the slots version signals changes in the tool registry
  useEffect(() => {
    const api = apiRef.current;
    if (!api || !visible) return;
    const tools = slots.tools();
    if (restored.current && !tools.length) return;
    restored.current = false;
    for (const panel of [...api.panels]) {
      if (panel.id.startsWith("tool:") && !tools.some((t) => toolId(t.key) === panel.id))
        api.removePanel(panel);
    }
    const doc = api.getPanel(panelId(active ?? "")) ?? api.getPanel(WELCOME);
    if (!doc) return;
    for (const tool of tools) {
      if (api.getPanel(toolId(tool.key))) continue;
      const peer = tools.find((t) => t.position === tool.position && api.getPanel(toolId(t.key)));
      const bottom = tool.position === "bottom";
      api.addPanel<ToolParams>({
        id: toolId(tool.key),
        component: "tool",
        tabComponent: "tool",
        title: tool.label,
        params: { key: tool.key, label: tool.label },
        position: peer
          ? { referencePanel: toolId(peer.key), direction: "within" }
          : {
              referencePanel: doc.id,
              direction: bottom ? "below" : tool.position === "left" ? "left" : "right",
            },
        inactive: !!peer,
      });
    }
    pinToolSizes(api, slots, ws);
    const selection = slots.selection();
    if (selection && selection.serial !== lastSelection.current) {
      const panel = api.getPanel(toolId(selection.key));
      if (panel) {
        lastSelection.current = selection.serial;
        if (panel.group.activePanel !== panel) panel.api.setActive();
      }
    }
  }, [version, slots, active, visible, ws]);
  // A divider drag is the user choosing a pane size: remember it in pixels.
  const hostRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let dragging = false;
    const down = (e: PointerEvent) => {
      dragging = e.target instanceof Element && !!e.target.closest(".dv-sash");
    };
    const up = () => {
      if (!dragging) return;
      dragging = false;
      // After dockview's own pointerup handling has settled the sizes.
      requestAnimationFrame(() => {
        if (apiRef.current) recordToolSizes(apiRef.current, slots, ws);
      });
    };
    // Dockview lays out a frame after the resize; pin once it has.
    let frame = 0;
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() => {
              frame = requestAnimationFrame(() => {
                if (apiRef.current) pinToolSizes(apiRef.current, slots, ws);
              });
            });
          });
    observer?.observe(host);
    host.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up);
    document.addEventListener("pointercancel", up);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      host.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("pointercancel", up);
    };
  }, [slots, ws]);

  return (
    <VisibleContext.Provider value={visible}>
      <div ref={hostRef} data-testid="dock-workspace" className="min-h-0 min-w-0 flex-1">
        <DockviewReact
          className="h-full"
          theme={{ name: "quack", className: "dockview-theme-quack", dndPanelOverlay: "group" }}
          components={COMPONENTS}
          tabComponents={TABS}
          rightHeaderActionsComponent={ToolActions}
          onReady={onReady}
          disableFloatingGroups
          singleTabMode="default"
        />
      </div>
    </VisibleContext.Provider>
  );
}
