import { createContext, useContext, useSyncExternalStore } from "react";

/**
 * The open set of the desktop: which documents are open, in what order, which is active, their
 * mode and unsaved state, recently opened documents, and the docked panes' sizes. The URL says
 * what is on screen; this store says what stays open behind it.
 *
 * Remembered per user on this device. Signing out moves the open documents to "last session",
 * which Home can reopen.
 */

export type DocKind = "report" | "model" | "modelDraft" | "run" | "source";
export type DocMode = "read" | "edit";
export type DocRef = { kind: DocKind; ref: string };
export type OpenDoc = DocRef & {
  id: string;
  mode: DocMode;
  title?: string;
  /** Kind-specific state that must survive a reload (a model draft before it is saved). */
  data?: unknown;
};
export type RecentDoc = DocRef & { title: string; at: string };
export type PaneSide = "left" | "right" | "bottom";
export type PaneState = { size: number; hidden: boolean };

export type WorkspaceState = {
  v: 1;
  docs: OpenDoc[];
  active: string | null;
  recent: RecentDoc[];
  tabPositions: Record<string, PaneSide>;
  placement: Record<PaneSide, PaneSide>;
  panes: Record<PaneSide, PaneState>;
  /** Not persisted: which documents have unsaved changes. */
  dirty: Record<string, boolean>;
};

export const MAX_TABS = 12;
export const MAX_RECENT = 10;
export const DEFAULT_PANES: Record<PaneSide, PaneState> = {
  left: { size: 248, hidden: false },
  right: { size: 280, hidden: false },
  bottom: { size: 180, hidden: false },
};

export const docId = (d: DocRef) => `${d.kind}:${d.ref}`;

export const storageKey = (userId: string) => `quackui.ws.${userId}`;
export const lastSessionKey = (userId: string) => `quackui.ws.last.${userId}`;

type Persisted = Omit<WorkspaceState, "dirty">;

function empty(): WorkspaceState {
  return {
    v: 1,
    docs: [],
    active: null,
    recent: [],
    tabPositions: {},
    placement: { left: "left", right: "right", bottom: "bottom" },
    panes: structuredClone(DEFAULT_PANES),
    dirty: {},
  };
}

const KINDS: DocKind[] = ["report", "model", "modelDraft", "run", "source"];

function isDoc(x: unknown): x is OpenDoc {
  const d = x as OpenDoc;
  return (
    !!d &&
    typeof d.ref === "string" &&
    KINDS.includes(d.kind) &&
    (d.mode === "read" || d.mode === "edit")
  );
}

/** Reads a saved workspace; anything unknown, corrupt or from another version is ignored. */
export function readSaved(raw: string | null): Persisted | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as Partial<Persisted>;
    if (p?.v !== 1 || !Array.isArray(p.docs)) return null;
    const docs = p.docs.filter(isDoc).map((d) => ({ ...d, id: docId(d) }));
    const panes = structuredClone(DEFAULT_PANES);
    for (const side of ["left", "right", "bottom"] as const) {
      const s = p.panes?.[side];
      if (s && typeof s.size === "number" && s.size > 40) panes[side].size = Math.round(s.size);
      if (s && typeof s.hidden === "boolean") panes[side].hidden = s.hidden;
    }
    const recent = Array.isArray(p.recent)
      ? p.recent
          .filter((r) => r && KINDS.includes(r.kind) && typeof r.ref === "string")
          .slice(0, MAX_RECENT)
      : [];
    const active = docs.some((d) => d.id === p.active) ? (p.active as string) : null;
    const placement = empty().placement;
    const positions = Object.keys(placement) as PaneSide[];
    const stored = p.placement;
    if (
      stored &&
      positions.every((side) => positions.includes(stored[side])) &&
      new Set(positions.map((side) => stored[side])).size === positions.length
    )
      Object.assign(placement, stored);
    const tabPositions = Object.fromEntries(
      Object.entries(p.tabPositions ?? {}).filter(([, value]) => positions.includes(value)),
    );
    return { v: 1, docs, active, recent, panes, placement, tabPositions };
  } catch {
    return null;
  }
}

type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export type Workspace = ReturnType<typeof createWorkspace>;

export function createWorkspace(userId: string, storage: Storage | null = safeStorage()) {
  const saved = readSaved(storage?.getItem(storageKey(userId)) ?? null);
  let state: WorkspaceState = saved ? { ...saved, dirty: {} } : empty();
  // Activation order, for closing the least recently used clean tab past the limit.
  let tick = 0;
  const used = new Map<string, number>(state.docs.map((d) => [d.id, tick++]));
  const listeners = new Set<() => void>();

  const persist = () => {
    const { dirty: _dirty, ...rest } = state;
    try {
      storage?.setItem(storageKey(userId), JSON.stringify(rest));
    } catch {
      // storage full or unavailable: the workspace still works for this visit
    }
  };
  const set = (next: WorkspaceState, save = true) => {
    state = next;
    if (save) persist();
    for (const l of listeners) l();
  };

  const remember = (docs: RecentDoc[], d: OpenDoc): RecentDoc[] => {
    if (!d.title || d.kind === "modelDraft") return docs;
    const rest = docs.filter((r) => !(r.kind === d.kind && r.ref === d.ref));
    return [
      { kind: d.kind, ref: d.ref, title: d.title, at: new Date().toISOString() },
      ...rest,
    ].slice(0, MAX_RECENT);
  };

  /** Past the tab limit, the least recently used tab without changes is closed. */
  const trim = (docs: OpenDoc[], keep: string): OpenDoc[] => {
    let out = docs;
    while (out.length > MAX_TABS) {
      const victim = [...out]
        .filter((d) => d.id !== keep && !state.dirty[d.id])
        .sort((a, b) => (used.get(a.id) ?? 0) - (used.get(b.id) ?? 0))[0];
      if (!victim) break;
      out = out.filter((d) => d.id !== victim.id);
      used.delete(victim.id);
    }
    return out;
  };

  const api = {
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    get: () => state,
    find: (id: string | null) => (id ? state.docs.find((d) => d.id === id) : undefined),

    /** Opens a document (or finds it already open) and makes it active. */
    open(ref: DocRef, opts: { mode?: DocMode; data?: unknown; title?: string } = {}): string {
      const id = docId(ref);
      used.set(id, tick++);
      const existing = state.docs.find((d) => d.id === id);
      let docs: OpenDoc[];
      if (existing) {
        const mode = opts.mode ?? existing.mode;
        const changed =
          mode !== existing.mode ||
          (opts.data !== undefined && opts.data !== existing.data) ||
          (opts.title !== undefined && opts.title !== existing.title);
        if (!changed && state.active === id) return id;
        docs = state.docs.map((d) =>
          d.id === id
            ? {
                ...d,
                mode,
                ...(opts.data !== undefined ? { data: opts.data } : {}),
                ...(opts.title !== undefined ? { title: opts.title } : {}),
              }
            : d,
        );
      } else {
        const doc: OpenDoc = {
          ...ref,
          id,
          mode: opts.mode ?? "read",
          ...(opts.title ? { title: opts.title } : {}),
          ...(opts.data !== undefined ? { data: opts.data } : {}),
        };
        // New tabs open next to the active one, like a desktop suite.
        const at = state.docs.findIndex((d) => d.id === state.active);
        docs = [...state.docs];
        docs.splice(at < 0 ? docs.length : at + 1, 0, doc);
        docs = trim(docs, id);
      }
      const doc = docs.find((d) => d.id === id) as OpenDoc;
      set({ ...state, docs, active: id, recent: remember(state.recent, doc) });
      return id;
    },

    activate(id: string) {
      if (state.active === id || !state.docs.some((d) => d.id === id)) return;
      used.set(id, tick++);
      const doc = state.docs.find((d) => d.id === id) as OpenDoc;
      set({ ...state, active: id, recent: remember(state.recent, doc) });
    },

    /** Closes a document. Returns the document that becomes active, if any. */
    close(id: string): string | null {
      const i = state.docs.findIndex((d) => d.id === id);
      if (i < 0) return state.active;
      const docs = state.docs.filter((d) => d.id !== id);
      used.delete(id);
      let active = state.active;
      if (active === id) {
        const neighbour = docs[Math.min(i, docs.length - 1)];
        active = neighbour?.id ?? null;
      }
      const { [id]: _gone, ...dirty } = state.dirty;
      set({ ...state, docs, active, dirty });
      return active;
    },

    /** Closes every document of a kind and ref (after it is deleted elsewhere). */
    closeRef(ref: DocRef) {
      return api.close(docId(ref));
    },

    reorder(ids: string[]) {
      const byId = new Map(state.docs.map((d) => [d.id, d]));
      const docs = ids.flatMap((id) => (byId.has(id) ? [byId.get(id) as OpenDoc] : []));
      for (const d of state.docs) if (!ids.includes(d.id)) docs.push(d);
      if (docs.every((d, i) => d === state.docs[i])) return;
      set({ ...state, docs });
    },

    setMode(id: string, mode: DocMode) {
      const d = api.find(id);
      if (!d || d.mode === mode) return;
      set({ ...state, docs: state.docs.map((x) => (x.id === id ? { ...x, mode } : x)) });
    },

    setTitle(id: string, title: string) {
      const d = api.find(id);
      if (!d || d.title === title) return;
      const docs = state.docs.map((x) => (x.id === id ? { ...x, title } : x));
      const doc = docs.find((x) => x.id === id) as OpenDoc;
      const recent =
        state.active === id || state.recent.some((r) => r.kind === d.kind && r.ref === d.ref)
          ? remember(state.recent, doc)
          : state.recent;
      set({ ...state, docs, recent });
    },

    setData(id: string, data: unknown) {
      if (!api.find(id)) return;
      set({ ...state, docs: state.docs.map((x) => (x.id === id ? { ...x, data } : x)) });
    },

    setDirty(id: string, dirty: boolean) {
      if (!!state.dirty[id] === dirty) return;
      const next = { ...state.dirty };
      if (dirty) next[id] = true;
      else delete next[id];
      set({ ...state, dirty: next }, false);
    },

    moveTab(key: string, position: PaneSide) {
      set({ ...state, tabPositions: { ...state.tabPositions, [key]: position } });
    },

    setPane(side: PaneSide, patch: Partial<PaneState>) {
      const cur = state.panes[side];
      const next = { ...cur, ...patch };
      if (next.size === cur.size && next.hidden === cur.hidden) return;
      set({ ...state, panes: { ...state.panes, [side]: next } });
    },

    forgetRecent(ref: DocRef) {
      set({
        ...state,
        recent: state.recent.filter((r) => !(r.kind === ref.kind && r.ref === ref.ref)),
      });
    },

    /** Sign-out: the open documents become the last session and the workspace empties. */
    endSession() {
      const session = state.docs.filter((d) => d.kind !== "modelDraft");
      try {
        if (session.length)
          storage?.setItem(
            lastSessionKey(userId),
            JSON.stringify({ docs: session, active: state.active }),
          );
      } catch {}
      used.clear();
      set({ ...state, docs: [], active: null, dirty: {} });
    },

    lastSession(): { docs: OpenDoc[]; active: string | null } | null {
      const raw = storage?.getItem(lastSessionKey(userId)) ?? null;
      const p = readSaved(raw ? JSON.stringify({ v: 1, ...JSON.parse(raw) }) : null);
      return p?.docs.length ? { docs: p.docs, active: p.active } : null;
    },

    /** Replaces the open documents with the last session's. Returns the one to show. */
    restoreLast(): string | null {
      const last = api.lastSession();
      if (!last) return null;
      for (const d of last.docs) used.set(d.id, tick++);
      const active = last.active ?? last.docs[0]?.id ?? null;
      set({ ...state, docs: last.docs, active, dirty: {} });
      try {
        storage?.removeItem(lastSessionKey(userId));
      } catch {}
      return active;
    },
  };
  return api;
}

export const WorkspaceContext = createContext<Workspace | null>(null);

export function useWorkspace(): Workspace {
  const ws = useContext(WorkspaceContext);
  if (!ws) throw new Error("useWorkspace outside the desktop shell");
  return ws;
}

/** Subscribes to part of the workspace state. */
export function useWorkspaceState<T>(pick: (s: WorkspaceState) => T): T {
  const ws = useWorkspace();
  return useSyncExternalStore(ws.subscribe, () => pick(ws.get()));
}
