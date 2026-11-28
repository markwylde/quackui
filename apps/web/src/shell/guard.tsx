import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
} from "react";
import { type Prompt, useDecisions } from "@/browser/decisions";
import { useDoc } from "./slots";
import { useWorkspace } from "./workspace";

/**
 * Leaving Editing with unsaved changes asks Save, Don't save or Cancel: switching to Reading,
 * closing the tab, signing out and reopening another session. Switching tabs or opening File keeps
 * the changes without asking. Reloading or closing the browser gets the browser's own prompt.
 */

export type GuardEntry = {
  title: string;
  /** Saves; resolves false when it could not (the dialog then stays in Editing). */
  save: () => Promise<boolean>;
  discard: () => void;
  /** Extra sentence for the dialog, such as which revision Reading shows. */
  note?: string;
};

type GuardApi = {
  register: (id: string, entry: GuardEntry | null) => void;
  /** Asks about each document with unsaved changes. Resolves true when it is fine to leave. */
  confirmLeave: (ids: string[], prompt?: Prompt) => Promise<boolean>;
};

const GuardContext = createContext<GuardApi | null>(null);

export function useGuard(): GuardApi {
  const g = useContext(GuardContext);
  if (!g) throw new Error("useGuard outside the desktop shell");
  return g;
}

export function GuardProvider({ children }: { children: ReactNode }) {
  const ws = useWorkspace();
  const entries = useRef(new Map<string, GuardEntry>());
  const decisions = useDecisions();

  const register = useCallback((id: string, entry: GuardEntry | null) => {
    if (entry) entries.current.set(id, entry);
    else entries.current.delete(id);
  }, []);

  const confirmLeave = useCallback(
    async (ids: string[], prompt: Prompt = decisions.ask) => {
      for (const id of ids) {
        if (!ws.get().dirty[id]) continue;
        const entry = entries.current.get(id);
        if (!entry) continue;
        const choice = await prompt({
          title: `Save changes to ${entry.title}?`,
          detail: `You have unsaved changes.${entry.note ? ` ${entry.note}` : ""}`,
          target: id,
          choices: [
            { id: "cancel", label: "Cancel" },
            { id: "discard", label: "Don't save" },
            { id: "save", label: "Save" },
          ],
        }).catch(() => "cancel");
        if (choice === "cancel") return false;
        if (!ws.get().dirty[id]) continue;
        if (choice === "save") {
          if (!(await entry.save().catch(() => false)) || ws.get().dirty[id]) return false;
        }
        if (choice === "discard") {
          entry.discard();
          ws.setDirty(id, false);
        }
      }
      return true;
    },
    [ws, decisions],
  );

  // Reload or closing the browser with unsaved work: the browser asks.
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (Object.keys(ws.get().dirty).length) e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [ws]);

  const api = useMemo(() => ({ register, confirmLeave }), [register, confirmLeave]);
  return <GuardContext.Provider value={api}>{children}</GuardContext.Provider>;
}

/**
 * Declares a document's unsaved state. The tab shows its marker, and leaving Editing asks first.
 */
export function useDocGuard(entry: (GuardEntry & { dirty: boolean }) | null) {
  const doc = useDoc();
  const ws = useWorkspace();
  const guard = useGuard();
  const latest = useRef(entry);
  latest.current = entry;
  const dirty = !!entry?.dirty;
  useEffect(() => {
    ws.setDirty(doc.id, dirty);
  }, [ws, doc.id, dirty]);
  useEffect(() => {
    guard.register(doc.id, {
      get title() {
        return latest.current?.title ?? "";
      },
      get note() {
        return latest.current?.note;
      },
      save: () => latest.current?.save() ?? Promise.resolve(true),
      discard: () => latest.current?.discard(),
    });
    return () => {
      guard.register(doc.id, null);
      ws.setDirty(doc.id, false);
    };
  }, [guard, ws, doc.id]);
}
