import { flushSync } from "react-dom";
import { z } from "zod";
import { api } from "@/lib/api";
import type { ShellApi } from "@/shell/context";
import { matches } from "@/shell/Palette";
import { canEdit, FILE_PATH, type Route } from "@/shell/routes";
import type { Slots } from "@/shell/slots";
import { type createWorkspace, docId } from "@/shell/workspace";
import { commandBinding, commandsFor } from "./binding";
import { browserCommands, CommandError, noInput } from "./commands";
import type { createDecisions } from "./decisions";
import { waitForDocument } from "./document-ready";
import { getFileList } from "./file-list";
import { documentNotes, openedDocument, pendingResult } from "./report-help";

const workspace = commandBinding<{
  shell: ShellApi;
  slots: Slots;
  ws: ReturnType<typeof createWorkspace>;
  decisions: ReturnType<typeof createDecisions>;
  route: Route;
  search: string;
  setTheme: (choice: "light" | "dark" | "system") => void;
  theme: string;
  setRibbon: (id: string) => void;
}>();

const dock = commandBinding<{
  moveTool: (key: string, position: "left" | "right" | "bottom") => boolean;
} | null>();
export const useDockCommands = dock.useBinding;

export const useWorkspaceCommands = workspace.useBinding;
export const getBrowserWorkspace = workspace.get;
const define = commandsFor(workspace);
const mode = z.enum(["read", "edit"]);
const doc = z.strictObject({ docId: z.string().min(1) });
const page = z.enum(
  Object.keys(FILE_PATH) as [keyof typeof FILE_PATH, ...(keyof typeof FILE_PATH)[]],
);
const side = z.enum(["left", "right", "bottom"]);
const ref = z.string().regex(/^[a-zA-Z0-9_-]+$/);

function workspaceMessages() {
  const user = workspace.get()?.shell.user;
  return user?.mustChangePassword && user.hasPassword
    ? [{ code: "password_change_required", page: "account" }]
    : [];
}

define(
  "workspace.inspect",
  noInput,
  "Inspect the workspace",
  "Route, tab IDs, dirty state, panes and theme",
  "Reads the current workspace",
  {},
  ({ ws, route, search, theme, decisions, slots }) => {
    const { docs, ...state } = ws.get();
    return {
      ...state,
      docs: docs.map(({ data: _data, ...tab }) => tab),
      route,
      selection: getFileList()?.selected ?? new URLSearchParams(search).get("selected"),
      theme,
      tools: slots.tools().map(({ choose: _choose, ...tool }) => tool),
      activeTool: slots.selection()?.key,
      decision: decisions.current(),
      messages: workspaceMessages(),
    };
  },
);
define(
  "workspace.openFile",
  z.strictObject({ page, parameters: z.record(z.string(), z.string()).optional() }),
  "Open a File page",
  "Requested page",
  "Changes the visible page",
  { page: "reports" },
  async ({ shell }, input) => {
    if (
      (["users", "groups", "destinations"].includes(input.page) && shell.user.role !== "admin") ||
      (input.page === "new" && shell.user.role === "viewer")
    )
      throw new CommandError("forbidden", "You cannot open this File page.");
    await shell.openFile(
      input.page,
      input.parameters ? `?${new URLSearchParams(input.parameters)}` : "",
    );
    return { page: input.page };
  },
);
define(
  "workspace.back",
  noInput,
  "Return to the workspace",
  "Active document ID",
  "Closes File view",
  {},
  async ({ shell, ws }) => {
    const tab = ws.find(ws.get().active);
    await shell.back();
    if (tab) await waitForDocument(ws, tab);
    return { docId: ws.get().active };
  },
);

export async function openBrowserDocument(
  kind: "report" | "model" | "modelDraft" | "source" | "run",
  ref: string,
  mode?: "read" | "edit",
  data?: unknown,
) {
  const context = workspace.get();
  if (!context) throw new CommandError("context_unavailable", "The workspace is unavailable.");
  const { shell, ws, decisions } = context;
  const id = docId({ kind, ref });
  if ((mode === "edit" || kind === "modelDraft") && !canEdit(kind, shell.user))
    throw new CommandError("forbidden", "You cannot edit this document.");
  return decisions.run(async (prompt) => {
    const before = ws.get().docs.map((tab) => tab.id);
    const existing = ws.find(id);
    if (existing && mode && existing.mode !== mode) {
      if (!(await shell.setMode(id, mode, prompt))) return { state: "cancelled" };
    } else {
      await shell.openDoc({ kind, ref }, mode, { data, commit: true });
    }
    await waitForDocument(ws, { id, kind, mode: mode ?? existing?.mode ?? "read" });
    return { docId: id, evicted: before.filter((tabId) => !ws.find(tabId)) };
  });
}

define(
  "workspace.open",
  z.strictObject({
    kind: z.enum(["report", "model", "modelDraft", "source", "run"]),
    ref,
    mode: mode.optional(),
  }),
  "Open a document",
  {
    description: "Ready document ID and evicted clean tabs",
    schema: openedDocument,
    notes: documentNotes,
    relatedCommands: ["reports.fields", "models.inspectDraft", "operations.inspect"],
  },
  "Activates a tab and may evict a clean tab at capacity",
  { kind: "report", ref: "report-id", mode: "read" },
  (_, input) => {
    if (input.kind === "modelDraft" && !workspace.get()?.ws.find(docId(input)))
      throw new CommandError("not_found", "Draft tab is unavailable.");
    return openBrowserDocument(input.kind, input.ref, input.mode);
  },
);
define(
  "workspace.activate",
  doc,
  "Activate a tab",
  "Document ID",
  "Changes the active tab",
  { docId: "report:report-id" },
  async ({ shell, ws }, { docId }) => {
    const tab = ws.find(docId);
    if (!tab) throw new CommandError("not_found", "Document is not open.");
    await shell.openDoc(tab, tab.mode, { commit: true });
    await waitForDocument(ws, tab);
    return { docId };
  },
);
define(
  "workspace.close",
  doc,
  "Close a tab",
  "Closed status or pending operation",
  "May ask to save changes",
  { docId: "report:report-id" },
  ({ ws, shell, decisions }, { docId }) => {
    if (!ws.find(docId)) throw new CommandError("not_found", "Document is not open.");
    return decisions.run(async (prompt) => ({ closed: await shell.closeDoc(docId, prompt) }));
  },
);
define(
  "workspace.setMode",
  doc.extend({ mode }),
  "Switch document mode",
  {
    description: "Switch status or pending operation",
    schema: z.union([z.object({ switched: z.boolean() }), pendingResult]),
    notes: documentNotes,
    relatedCommands: ["workspace.inspect", "operations.inspect", "reports.fields"],
  },
  "Changes Reading or Editing and may ask to save",
  { docId: "report:report-id", mode: "edit" },
  ({ ws, shell, decisions }, { docId, mode }) => {
    const tab = ws.find(docId);
    if (!tab) throw new CommandError("not_found", "Document is not open.");
    if ((mode === "edit" && !canEdit(tab.kind, shell.user)) || tab.kind === "modelDraft")
      throw new CommandError("forbidden", "This document cannot switch to that mode.");
    return decisions.run(async (prompt) => {
      const switched = await shell.setMode(docId, mode, prompt);
      if (switched) await waitForDocument(ws, { ...tab, mode });
      return { switched };
    });
  },
);
define(
  "workspace.reopen",
  noInput,
  "Reopen the previous session",
  "Active document ID",
  "Restores the saved tab set",
  {},
  ({ ws, shell, decisions }) =>
    decisions.run(async (prompt) => {
      if (!(await shell.confirmLeave(Object.keys(ws.get().dirty), prompt)))
        return { state: "cancelled" };
      const id = ws.restoreLast();
      const tab = ws.find(id);
      if (tab) {
        await shell.openDoc(tab, tab.mode, { commit: true });
        await waitForDocument(ws, tab);
      }
      return { docId: id };
    }),
);
define(
  "workspace.search",
  z.strictObject({ query: z.string() }),
  "Search reports, models, sources and commands",
  "Matching resources and available command help",
  "Reads search results",
  { query: "sales" },
  async (_, { query }) => {
    const [reports, models, sources] = await Promise.all([
      api.listReports(),
      api.listModels(),
      api.listSources(),
    ]);
    return {
      commands: browserCommands.facade
        .help()
        .commands.filter(
          (entry) => entry.available && matches(query, `${entry.id} ${entry.summary}`),
        ),
      reports: reports.filter((record) => matches(query, record.name)),
      models: models.filter((record) => matches(query, record.name)),
      sources: sources.sources.filter((record) => matches(query, record.name)),
    };
  },
);
define(
  "workspace.selectRecord",
  z.strictObject({ id: ref }),
  "Select a record in the current File list",
  "Selected record ID",
  "Changes the list preview",
  { id: "report-id" },
  (_, { id }) => {
    const list = getFileList();
    if (!list) throw new CommandError("context_unavailable", "Open a File list first.");
    if (!list.ids.includes(id))
      throw new CommandError("not_found", "This record is not in the current list.");
    flushSync(() => list.select(id));
    return { id };
  },
);
define(
  "workspace.setTheme",
  z.strictObject({ theme: z.enum(["light", "dark", "system"]) }),
  "Change theme",
  "Theme choice",
  "Persists the theme on this device",
  { theme: "dark" },
  ({ setTheme }, { theme }) => {
    setTheme(theme);
    return { theme };
  },
);
define(
  "workspace.setPane",
  z.strictObject({ side, hidden: z.boolean().optional(), size: z.number().positive().optional() }),
  "Configure a pane",
  "Pane state",
  "Changes visibility or size in CSS pixels",
  { side: "left", hidden: true },
  ({ ws }, { side, ...patch }) => {
    flushSync(() => ws.setPane(side, patch));
    return ws.get().panes[side];
  },
);
define(
  "workspace.selectTool",
  z.strictObject({ toolKey: z.string() }),
  "Select a docked tool",
  "Selected tool and dock",
  "Brings the tool into view",
  { toolKey: "report:bottom:schedules" },
  ({ slots }, { toolKey }) => {
    const tool = slots.tools().find((entry) => entry.key === toolKey);
    if (!tool)
      throw new CommandError("not_found", "Show the pane and discover its tool keys first.");
    flushSync(() => {
      tool.choose?.();
      slots.selectTool(tool.position, tool.key);
    });
    return { toolKey, position: tool.position };
  },
);

commandsFor({ get: () => dock.get() ?? undefined })(
  "workspace.moveTool",
  z.strictObject({ toolKey: z.string(), position: side }),
  "Move a tool to another dock",
  "Committed tool position",
  "Moves a tool in the desktop workspace and remembers its position",
  { toolKey: "report:bottom:schedules", position: "right" },
  ({ moveTool }, { toolKey, position }) => {
    if (!moveTool(toolKey, position))
      throw new CommandError("not_found", "The tool is unavailable.");
    return { toolKey, position };
  },
);

define(
  "workspace.setRibbon",
  z.strictObject({ tabId: z.string() }),
  "Select a ribbon tab",
  "Ribbon tab ID",
  "Changes the visible ribbon tab",
  { tabId: "home" },
  ({ setRibbon }, { tabId }) => {
    setRibbon(tabId);
    return { tabId };
  },
);
define(
  "auth.signOut",
  noInput,
  "Sign out",
  "Pending operation if there are unsaved changes",
  "Ends the signed-in session",
  {},
  ({ shell, decisions }) => decisions.run((prompt) => shell.signOut(prompt)),
);
define(
  "operations.inspect",
  z.strictObject({ operationId: z.uuid() }),
  "Inspect a pending operation",
  "State, outcome and current decision",
  "Reads the operation",
  { operationId: "00000000-0000-4000-8000-000000000001" },
  ({ decisions }, { operationId }) => decisions.inspect(operationId),
);
define(
  "decisions.answer",
  z.strictObject({ decisionId: z.uuid(), choice: z.string() }),
  "Answer a displayed decision",
  "Accepted decision ID",
  "Resumes the operation",
  { decisionId: "00000000-0000-4000-8000-000000000001", choice: "cancel" },
  async ({ decisions }, { decisionId, choice }) => {
    await decisions.respond(decisionId, choice);
    return { decisionId };
  },
);
