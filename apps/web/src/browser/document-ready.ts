import { useLayoutEffect } from "react";
import { useDoc } from "@/shell/slots";
import { type createWorkspace, useWorkspace } from "@/shell/workspace";
import { CommandError, describeCommandError } from "./commands";

type Workspace = ReturnType<typeof createWorkspace>;
type DocumentView = Pick<NonNullable<ReturnType<Workspace["find"]>>, "id" | "mode" | "kind">;
type Status = { mode: DocumentView["mode"]; error: unknown };

const byWorkspace = new WeakMap<
  Workspace,
  {
    documents: Map<string, Status>;
    listeners: Set<() => void>;
  }
>();

function channel(ws: Workspace) {
  let value = byWorkspace.get(ws);
  if (!value) {
    value = { documents: new Map(), listeners: new Set() };
    byWorkspace.set(ws, value);
  }
  return value;
}

export function useDocumentReady(loaded: boolean, error?: unknown) {
  const { active, id, mode } = useDoc();
  const ws = useWorkspace();
  useLayoutEffect(() => {
    if (!active || (!loaded && !error)) return;
    const { documents, listeners } = channel(ws);
    const status = { mode, error };
    documents.set(id, status);
    for (const listener of listeners) listener();
    return () => {
      if (documents.get(id) === status) documents.delete(id);
    };
  }, [active, error, id, loaded, mode, ws]);
}

export function waitForDocument(ws: Workspace, target: DocumentView, timeout = 15_000) {
  if (!["report", "model", "modelDraft"].includes(target.kind)) return Promise.resolve();
  const { documents, listeners } = channel(ws);
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(
        new CommandError("document_timeout", "The document is still loading.", {
          docId: target.id,
        }),
      );
    }, timeout);
    const unsubscribe = ws.subscribe(check);
    listeners.add(check);
    check();

    function cleanup() {
      clearTimeout(timer);
      unsubscribe();
      listeners.delete(check);
    }
    function check() {
      const current = ws.find(target.id);
      if (!current || ws.get().active !== target.id || current.mode !== target.mode) {
        cleanup();
        reject(
          new CommandError("target_changed", "The requested view is no longer active.", {
            docId: target.id,
          }),
        );
        return;
      }
      const status = documents.get(target.id);
      if (status?.mode !== target.mode) return;
      cleanup();
      if (status.error) {
        reject(
          new CommandError("document_load_failed", "QuackUI could not load the document.", {
            docId: target.id,
            cause: describeCommandError(status.error),
          }),
        );
      } else {
        resolve();
      }
    }
  });
}
