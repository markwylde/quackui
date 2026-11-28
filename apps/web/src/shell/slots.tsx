import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import type { DocKind, DocMode, PaneSide } from "./workspace";

/**
 * The window has one ribbon, one status bar, one quick-access toolbar and three docked panes,
 * shared by every open document. Each document keeps its own React tree (so its state survives
 * tab switches) and portals its ribbon, status and pane content into those hosts while active.
 */

export type HostName = `tool:${string}` | "ribbon" | "status" | "qat" | "mode";

export type Tool = {
  key: string;
  id: string;
  side: PaneSide;
  position: PaneSide;
  label: string;
  count?: number;
  alert?: boolean;
  choose?: () => void;
};
export function createSlots() {
  const groups = new Map<string, Tool[]>();
  let selection: { serial: number; key: string } | undefined;
  const selected = new Map<PaneSide, string>();
  const hosts = new Map<HostName, HTMLElement>();
  const listeners = new Set<() => void>();
  let version = 0;
  const emit = () => {
    version++;
    for (const l of listeners) l();
  };
  return {
    tools: () => [...groups.values()].flat(),
    register(owner: string, tabs: Tool[]) {
      groups.set(owner, tabs);
      emit();
      return () => {
        groups.delete(owner);
        emit();
      };
    },
    selection: () => selection,
    activeTool: (side: PaneSide) => selected.get(side),
    selectTool(side: PaneSide, key: string) {
      if (selected.get(side) === key) return;
      selected.set(side, key);
      selection = { serial: (selection?.serial ?? 0) + 1, key };
      emit();
    },
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    version: () => version,
    host: (name: HostName) => hosts.get(name) ?? null,
    setHost(name: HostName, el: HTMLElement | null) {
      if ((hosts.get(name) ?? null) === el) return;
      if (el) hosts.set(name, el);
      else hosts.delete(name);
      emit();
    },
  };
}

export type Slots = ReturnType<typeof createSlots>;
export const SlotsContext = createContext<Slots | null>(null);

function useSlots(): Slots {
  const s = useContext(SlotsContext);
  if (!s) throw new Error("slots outside the desktop shell");
  return s;
}

/** Re-renders when any host or pane occupancy changes. */
export function useSlotsVersion(): number {
  const s = useSlots();
  return useSyncExternalStore(s.subscribe, s.version);
}

export function useHost(name: HostName): HTMLElement | null {
  const s = useSlots();
  return useSyncExternalStore(s.subscribe, () => s.host(name));
}

/** A callback ref that makes an element the host for a slot. */
export function useHostRef(name: HostName) {
  const s = useSlots();
  return useCallback((el: HTMLElement | null) => s.setHost(name, el), [s, name]);
}

/** The document a component belongs to. */
export type DocInfo = {
  id: string;
  kind: DocKind;
  ref: string;
  mode: DocMode;
  active: boolean;
};

export const DocContext = createContext<DocInfo | null>(null);

export function useDoc(): DocInfo {
  const d = useContext(DocContext);
  if (!d) throw new Error("useDoc outside a document");
  return d;
}

/** Renders children into a shared host while this document is active. */
export function DocSlot({ to, children }: { to: HostName; children: ReactNode }) {
  const doc = useContext(DocContext);
  const host = useHost(to);
  const live = !!doc?.active;
  if (!live || !host) return null;
  return createPortal(children, host);
}

export function SlotsProvider({ children }: { children: ReactNode }) {
  const slots = useMemo(createSlots, []);
  return <SlotsContext.Provider value={slots}>{children}</SlotsContext.Provider>;
}

export function useSlotsApi(): Slots {
  return useSlots();
}
