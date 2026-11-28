import type { User } from "@quackui/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router";
import { hasRole, ME_KEY } from "@/auth";
import { CommandError } from "@/browser/commands";
import { DecisionProvider, useDecisions } from "@/browser/decisions";
import { useResourceCommands } from "@/browser/resources";
import { useWorkspaceCommands } from "@/browser/workspace";
import { api } from "@/lib/api";
import { useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { type ShellApi, ShellContext } from "./context";
import { FileView } from "./FileView";
import { GuardProvider, useGuard } from "./guard";
import { MessageBar } from "./MessageBar";
import { Palette } from "./Palette";
import { type Command, RibbonHostContext } from "./Ribbon";
import { docUrl, FILE_PATH, parseRoute } from "./routes";
import { SlotsProvider, useHostRef, useSlotsApi } from "./slots";
import { TitleBar } from "./TitleBar";
import { Workspace } from "./WorkspaceView";
import { createWorkspace, type DocRef, docId, useWorkspace, WorkspaceContext } from "./workspace";

/**
 * The signed-in window: title bar, then either File (managing things) or the workspace (open
 * documents with the ribbon, docked panes and status bar). The URL decides what is shown; the
 * workspace store keeps every open document mounted behind it.
 */
export function Shell({ user }: { user: User }) {
  const ws = useMemo(() => createWorkspace(user.id), [user.id]);
  return (
    <WorkspaceContext.Provider value={ws}>
      <SlotsProvider>
        <DecisionProvider>
          <GuardProvider>
            <Window user={user} />
          </GuardProvider>
        </DecisionProvider>
      </SlotsProvider>
    </WorkspaceContext.Provider>
  );
}

function Window({ user }: { user: User }) {
  const ws = useWorkspace();
  const guard = useGuard();
  const decisions = useDecisions();
  const location = useLocation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { choice: theme, set: setTheme } = useTheme();
  const ribbon = useRef<((id: string) => boolean) | null>(null);
  const route = parseRoute(location.pathname, location.search);
  const allowed = !("minRole" in route) || !route.minRole || hasRole(user, route.minRole);
  const view =
    route.type === "doc" && allowed ? "workspace" : route.type === "redirect" ? "redirect" : "file";
  const [palette, setPalette] = useState(false);
  const viewRef = useRef(view);
  viewRef.current = view;
  // The query string each document was last shown with (prompt answers, open pane).
  const searches = useRef(new Map<string, string>());
  const commands = useRef<Command[]>([]);

  // URL → workspace: a document address opens or activates it, in the address's mode.
  const routeKey = `${location.pathname}${location.search}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per address
  useEffect(() => {
    if (route.type !== "doc" || !allowed) return;
    const id = docId(route.doc);
    searches.current.set(id, location.search);
    const existing = ws.find(id);
    if (existing?.mode === "edit" && route.mode === "read" && ws.get().dirty[id]) {
      // Browser back out of Editing with unsaved changes.
      void guard.confirmLeave([id]).then((ok) => {
        if (ok) ws.open(route.doc, { mode: "read" });
        else navigate(docUrl(route.doc, "edit"), { replace: true });
      });
      return;
    }
    ws.open(route.doc, { mode: route.mode });
  }, [routeKey]);

  const urlFor = useCallback(
    (id: string) => {
      const d = ws.find(id);
      return d ? `${docUrl(d, d.mode)}${searches.current.get(id) ?? ""}` : "/home";
    },
    [ws],
  );

  const shell: ShellApi = useMemo(
    () => ({
      user,
      theme,
      setTheme,
      confirmLeave: guard.confirmLeave,
      openDoc(ref: DocRef, mode, opts = {}) {
        const id = docId(ref);
        if (opts.data !== undefined) ws.open(ref, { data: opts.data, ...(mode ? { mode } : {}) });
        const m = mode ?? ws.find(id)?.mode ?? "read";
        const search = opts.search ?? (m === "read" ? (searches.current.get(id) ?? "") : "");
        if (opts.commit) ws.open(ref, { mode: m });
        return navigate(`${docUrl(ref, m)}${search}`);
      },
      async closeDoc(id, prompt) {
        if (!(await guard.confirmLeave([id], prompt))) return false;
        const wasActive = ws.get().active === id;
        const next = ws.close(id);
        decisions.invalidate((decision) => decision.target === id);
        searches.current.delete(id);
        if (wasActive && viewRef.current === "workspace") navigate(next ? urlFor(next) : "/home");
        return true;
      },
      dropDoc(ref) {
        const id = docId(ref);
        const wasActive = ws.get().active === id;
        const next = ws.close(id);
        decisions.invalidate((decision) => decision.target === id);
        ws.forgetRecent(ref);
        if (wasActive && viewRef.current === "workspace")
          navigate(next ? urlFor(next) : "/home", { replace: true });
      },
      async setMode(id, mode, prompt) {
        const d = ws.find(id);
        if (!d) return false;
        if (d.mode === "edit" && mode === "read" && !(await guard.confirmLeave([id], prompt))) {
          return false;
        }
        if (!ws.find(id)) return false;
        if (prompt) ws.open(d, { mode });
        await navigate(
          `${docUrl(d, mode)}${mode === "read" ? (searches.current.get(id) ?? "") : ""}`,
        );
        return true;
      },
      openFile(page = "home", search = "") {
        return navigate(`${FILE_PATH[page]}${search}`);
      },
      back() {
        const a = ws.get().active;
        return navigate(a ? urlFor(a) : "/home");
      },
      async signOut(prompt) {
        const dirty = Object.keys(ws.get().dirty);
        if (!(await guard.confirmLeave(dirty, prompt))) return;
        ws.endSession();
        try {
          await api.logout();
        } finally {
          // Leave the protected page first so the sign-in gate doesn't record it as `next`.
          navigate("/login", { replace: true });
          qc.setQueryData(ME_KEY, null);
          qc.removeQueries({ predicate: (q) => q.queryKey[0] !== ME_KEY[0] });
        }
      },
      search: () => setPalette(true),
    }),
    [user, ws, guard, navigate, qc, urlFor, decisions, theme, setTheme],
  );

  useResourceCommands();
  const slots = useSlotsApi();
  useWorkspaceCommands({
    shell,
    slots,
    ws,
    decisions,
    route,
    search: location.search,
    theme,
    setTheme,
    setRibbon(id) {
      if (view !== "workspace" || !ribbon.current?.(id))
        throw new CommandError("context_unavailable", "This ribbon tab is unavailable.");
    },
  });

  const ribbonHost = useMemo(
    () => ({
      openFile: () => shell.openFile("home"),
      registerTabs: (select: (id: string) => boolean) => {
        ribbon.current = select;
        return () => {
          if (ribbon.current === select) ribbon.current = null;
        };
      },
      register: (list: Command[]) => {
        commands.current = list;
        return () => {
          if (commands.current === list) commands.current = [];
        };
      },
    }),
    [shell],
  );

  // Escape in File goes back to the documents; Ctrl/Cmd+K opens search anywhere.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette(true);
        return;
      }
      if (
        e.key === "Escape" &&
        view === "file" &&
        !e.defaultPrevented &&
        ws.get().active &&
        !document.querySelector('[role="dialog"]')
      ) {
        const t = e.target as HTMLElement | null;
        if (t?.closest("input, textarea, select")) return;
        shell.back();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [view, ws, shell]);

  const ribbonRef = useHostRef("ribbon");
  const statusRef = useHostRef("status");

  if (route.type === "redirect") return <Navigate to={route.to} replace />;
  const inWorkspace = view === "workspace";

  return (
    <ShellContext.Provider value={shell}>
      <RibbonHostContext.Provider value={ribbonHost}>
        <div className="flex h-full min-h-0 flex-col bg-canvas text-fg">
          <MessageBar />
          <TitleBar workspace={inWorkspace} />
          <div ref={ribbonRef} className={cn("shrink-0", !inWorkspace && "hidden")} />
          <div className="flex min-h-0 flex-1">
            {!inWorkspace && <FileView route={route} allowed={allowed} />}
            <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col", !inWorkspace && "hidden")}>
              <Workspace visible={inWorkspace} />
            </div>
          </div>
          <section
            ref={statusRef}
            aria-label="Status bar"
            className={cn(
              "flex h-[26px] shrink-0 items-center gap-4 border-t border-line bg-chrome px-3 text-xs text-fg-2",
              !inWorkspace && "hidden",
            )}
          />
          <Palette open={palette} onClose={() => setPalette(false)} commands={commands} />
        </div>
      </RibbonHostContext.Provider>
    </ShellContext.Provider>
  );
}
