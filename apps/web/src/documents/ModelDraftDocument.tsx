import { useCallback } from "react";
import { useDocumentReady } from "@/browser/document-ready";
import { useShell } from "@/shell/context";
import { DocBody, useDocTitle } from "@/shell/DocFrame";
import { useDoc } from "@/shell/slots";
import { useWorkspaceState } from "@/shell/workspace";
import { ModelEditor } from "./ModelEditor";
import type { Draft, ModelEditSession } from "./modelSession";

const missingDraft = new Error("The model draft is unavailable.");

/**
 * A new model before its first save. The draft lives with the workspace, so it survives a reload;
 * saving turns the tab into the saved model's document.
 */
export function ModelDraftDocument() {
  const doc = useDoc();
  const shell = useShell();
  const data = useWorkspaceState((s) => s.docs.find((d) => d.id === doc.id)?.data) as
    | Draft
    | ModelEditSession
    | undefined;
  const draft = data && ("draft" in data ? data.draft : data);
  useDocTitle(draft?.name ? `${draft.name} (draft)` : "New model");
  const saved = useCallback(
    (modelId: string) => {
      shell.dropDoc({ kind: "modelDraft", ref: doc.ref });
      shell.openDoc({ kind: "model", ref: modelId }, "read");
    },
    [shell, doc.ref],
  );
  useDocumentReady(!!data, data ? undefined : missingDraft);
  if (!draft)
    return (
      <DocBody>
        <p className="text-fg-3">
          This draft is no longer available. Start a new model from File › New.
        </p>
      </DocBody>
    );
  return <ModelEditor initial={draft} onSaved={saved} />;
}
