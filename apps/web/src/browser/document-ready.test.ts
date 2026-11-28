import { expect, test } from "bun:test";
import { createWorkspace } from "@/shell/workspace";
import { waitForDocument } from "./document-ready";

test("document waits end when the active target changes", async () => {
  const ws = createWorkspace("test");
  const id = ws.open({ kind: "report", ref: "test" }, { mode: "edit" });
  const result = waitForDocument(ws, { id, kind: "report", mode: "edit" }, 100);
  ws.open({ kind: "report", ref: "other" });
  await expect(result).rejects.toMatchObject({ code: "target_changed" });
});

test("document waits have a bounded load deadline", async () => {
  const ws = createWorkspace("test");
  const id = ws.open({ kind: "model", ref: "test" });
  await expect(waitForDocument(ws, { id, kind: "model", mode: "read" }, 10)).rejects.toMatchObject({
    code: "document_timeout",
    details: { docId: id },
  });
});
