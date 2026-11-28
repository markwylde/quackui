import { type Action, reduce } from "@quackui/report";
import type { ReportDefinition } from "@quackui/shared";
import { useCallback, useState } from "react";

/** What the builder edits and can undo: the definition plus the report's name and description. */
export type Doc = { def: ReportDefinition; name: string; description: string };

type State = { past: Doc[]; present: Doc; future: Doc[]; key: string | null; at: number };

export const HISTORY_LIMIT = 100;
const COALESCE_MS = 1000;

const same = (a: Doc, b: Doc) =>
  a.name === b.name &&
  a.description === b.description &&
  (a.def === b.def || JSON.stringify(a.def) === JSON.stringify(b.def));

/**
 * Undo history over the builder's document. Changes that leave it as it was add no step; typing in
 * the same field within a second is one step.
 */
export function useHistory(initial: Doc) {
  const [s, setS] = useState<State>({ past: [], present: initial, future: [], key: null, at: 0 });

  const apply = useCallback((f: (d: Doc) => Doc, coalesceKey?: string) => {
    setS((prev) => {
      const next = f(prev.present);
      if (same(prev.present, next)) return prev;
      const now = Date.now();
      const merge = !!coalesceKey && prev.key === coalesceKey && now - prev.at < COALESCE_MS;
      return {
        past: merge ? prev.past : [...prev.past, prev.present].slice(-HISTORY_LIMIT),
        present: next,
        future: [],
        key: coalesceKey ?? null,
        at: now,
      };
    });
  }, []);

  const dispatch = useCallback(
    (a: Action) =>
      apply((d) => {
        const def = reduce(d.def, a);
        return def === d.def ? d : { ...d, def };
      }),
    [apply],
  );
  const setMeta = useCallback(
    (field: "name" | "description", value: string) =>
      apply((d) => (d[field] === value ? d : { ...d, [field]: value }), field),
    [apply],
  );
  const undo = useCallback(
    () =>
      setS((p) => {
        const prev = p.past[p.past.length - 1];
        return prev
          ? {
              past: p.past.slice(0, -1),
              present: prev,
              future: [p.present, ...p.future],
              key: null,
              at: 0,
            }
          : p;
      }),
    [],
  );
  const redo = useCallback(
    () =>
      setS((p) => {
        const [next, ...rest] = p.future;
        return next
          ? { past: [...p.past, p.present], present: next, future: rest, key: null, at: 0 }
          : p;
      }),
    [],
  );
  /** Replaces the document and forgets the history (after reloading another editor's save). */
  const reset = useCallback(
    (doc: Doc) => setS({ past: [], present: doc, future: [], key: null, at: 0 }),
    [],
  );
  return {
    doc: s.present,
    dispatch,
    commit: (doc: Doc) => apply(() => doc),
    setMeta,
    patchMeta: (patch: Partial<Pick<Doc, "name" | "description">>) =>
      apply((doc) => ({ ...doc, ...patch })),
    undo,
    redo,
    reset,
    canUndo: s.past.length > 0,
    canRedo: s.future.length > 0,
  };
}
