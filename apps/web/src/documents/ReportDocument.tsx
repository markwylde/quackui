import {
  activeSelections,
  applySelections,
  blockQueries,
  type DrillState,
  decodeThrough,
  drillUp,
  reportFieldIndex,
  type Selections,
  tabBlocks,
  tabOrFirst,
  targetFilters,
  toggleSelection,
  validateAnswer,
} from "@quackui/report";
import {
  type FilterValue,
  isDataBlock,
  type ModelDefinition,
  type PromptAnswer,
  PromptAnswerSchema,
  type ReportDefinition,
  type ReportDetail,
  type ReportFilter,
} from "@quackui/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Boxes,
  CalendarClock,
  Copy,
  FolderInput,
  History,
  Link2,
  PanelBottom,
  Pencil,
  Play,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router";
import { hasRole } from "@/auth";
import { CommandError } from "@/browser/commands";
import { askToDelete, useDecisions } from "@/browser/decisions";
import { useDocumentReady } from "@/browser/document-ready";
import { useReportViewCommands } from "@/browser/report";
import { inspectTableRendering } from "@/browser/report-rendering";
import { ReportFolderDialog } from "@/components/access/dialogs";
import { blockTitle } from "@/components/report/BlockView";
import { ContentFrame, ContentView, ImageReport } from "@/components/report/ContentView";
import {
  ReportCalculations,
  useReportCalculations,
} from "@/components/report/calculations-context";
import { ContextMenu, type MenuState } from "@/components/report/canvas/ContextMenu";
import { ValuesInput } from "@/components/report/filters";
import { REPORTS_KEY, reportKey, useLabels, useReportWithModel } from "@/components/report/hooks";
import {
  activePeriodKeys,
  PeriodDates,
  periodKey,
  publishedPeriods,
  useViewPeriods,
  ViewPeriodsProvider,
} from "@/components/report/periods";
import { ReportTabPage } from "@/components/report/ReportTabPage";
import {
  type RefreshPublication,
  ReportRefreshView,
  useReportRefresh,
} from "@/components/report/refresh";
import { ReportIdContext } from "@/components/report/report-id";
import { SelectionBar } from "@/components/report/SelectionBar";
import { TabBar } from "@/components/report/TabBar";
import { DrillThroughProvider, ThroughBanner, ThroughFilters } from "@/components/report/through";
import { ModelRowScopeNotice } from "@/components/rows/notices";
import { ShareDialog } from "@/components/share/ShareDialog";
import { plural } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ApiError, api } from "@/lib/api";
import { canEditReport } from "@/lib/folders";
import { timeAgo } from "@/lib/format";
import {
  FOLDERS_KEY,
  RUNS_KEY,
  restoredKey,
  revisionsKey,
  schedulesKey,
  shareLinksKey,
} from "@/lib/keys";
import { useShell } from "@/shell/context";
import {
  DocBody,
  DocError,
  DocHeader,
  DocLoading,
  DocNotAuthorized,
  GONE,
  isNotFound,
  useDocSearch,
  useDocTitle,
  useForgetWhenGone,
} from "@/shell/DocFrame";
import { DocRibbon, type ModeControl, type RibbonTab } from "@/shell/Ribbon";
import { docUrl } from "@/shell/routes";
import { Status } from "@/shell/Status";
import { useDoc } from "@/shell/slots";
import { useWorkspace, useWorkspaceState } from "@/shell/workspace";
import { ReportEditing } from "./ReportEditing";
import { type BottomTab, ReportBottomPane } from "./ReportPanes";
import { useReportExport } from "./reportExport";

const PARAM = (id: string) => `p.${id}`;
const CANT_EDIT = new ApiError(403, "forbidden", "You can’t edit this report.");

/** Prompt answers from the address, keeping only those that fit their prompt. */
export function readAnswers(
  params: URLSearchParams,
  def: ReportDefinition,
  model: ModelDefinition,
): { answers: Record<string, PromptAnswer | undefined>; ignored: string[] } {
  const answers: Record<string, PromptAnswer | undefined> = {};
  const ignored: string[] = [];
  for (const f of def.filters) {
    if (!f.prompt) continue;
    const raw = params.get(PARAM(f.id));
    if (raw === null) continue;
    try {
      const parsed = PromptAnswerSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) throw new Error("bad");
      const v = parsed.data;
      if (v === null) {
        if (f.prompt.required) throw new Error("required");
        answers[f.id] = null;
      } else if (validateAnswer(f, v, model, def)) throw new Error("bad");
      else answers[f.id] = v;
    } catch {
      ignored.push(f.prompt.label);
    }
  }
  return { answers, ignored };
}

/**
 * Counts one view of the report the first time its tab is shown with the report on screen
 * (report-usage-statistics): not for tabs restored in the background, not again on switching
 * back. A count that fails is of no concern to the reader.
 */
function useCountView(reportId: string, mode: "read" | "edit", active: boolean) {
  const counted = useRef<string | null>(null);
  // The address must already be this tab's: while another document opens, a restored tab can
  // briefly look active before the workspace switches to the new one.
  const path = useLocation().pathname;
  const shown = active && path === docUrl({ kind: "report", ref: reportId }, mode);
  useEffect(() => {
    if (!shown || counted.current === reportId) return;
    counted.current = reportId;
    api.recordView(reportId).catch(() => {});
  }, [reportId, shown]);
}

/** A report: Reading lays out the saved page; Editing is the canvas. Both keep runs and schedules below. */
export function ReportDocument() {
  const doc = useDoc();
  const shell = useShell();
  const [gone, setGone] = useState(false);
  const { report, model } = useReportWithModel(doc.ref, !gone);
  // Deleted or no longer visible: show not found and drop what it showed.
  useForgetWhenGone(
    setGone,
    [report.error, model.error],
    [
      reportKey(doc.ref),
      schedulesKey(doc.ref),
      shareLinksKey(doc.ref),
      [...RUNS_KEY, { reportId: doc.ref, limit: 10 }],
      ...(model.error ? [["model", report.data?.model.id]] : []),
    ],
  );
  // Its history is cached under several keys: forget them all.
  const qc = useQueryClient();
  useEffect(() => {
    if (gone) qc.removeQueries({ queryKey: revisionsKey(doc.ref) });
  }, [gone, qc, doc.ref]);
  useDocTitle(report.data?.name);
  const canEdit = !!report.data && canEditReport(shell.user, report.data);
  const dirty = useWorkspaceState((s) => !!s.dirty[doc.id]);
  const restores =
    useQuery({
      queryKey: restoredKey(doc.ref),
      queryFn: () => 0,
      initialData: 0,
      staleTime: Number.POSITIVE_INFINITY,
    }).data ?? 0;
  const [publication, setPublication] = useState<RefreshPublication | null>(null);
  const [params, setParams] = useDocSearch();
  const paneParam = params.get("pane");
  const bottom: BottomTab =
    paneParam === "schedules" || (paneParam === "versions" && canEdit) ? paneParam : "history";
  const setBottom = useCallback(
    (t: BottomTab) => {
      const p = new URLSearchParams(params);
      if (t !== "history") p.set("pane", t);
      else p.delete("pane");
      setParams(p);
    },
    [params, setParams],
  );
  const tab = params.get("tab");
  const setTab = useCallback(
    (id: string) => {
      const p = new URLSearchParams(params);
      p.set("tab", id);
      setParams(p);
    },
    [params, setParams],
  );
  const mode: ModeControl = { mode: doc.mode, canEdit, onChange: (m) => shell.setMode(doc.id, m) };

  const error = gone
    ? GONE
    : (!report.data && report.error) || (!model.data && model.error) || null;
  // Editing a report the user can only view: the address works, the editor doesn't open.
  const forbidden = doc.mode === "edit" && !!report.data && !canEdit;
  useDocumentReady(!!report.data && !!model.data, error ?? (forbidden ? CANT_EDIT : null));
  useCountView(
    doc.ref,
    doc.mode,
    doc.active && !!report.data && !!model.data && !error && !forbidden,
  );
  if (error)
    return <DocError error={error} what="report" onClose={() => void shell.closeDoc(doc.id)} />;
  if (forbidden)
    return (
      <DocNotAuthorized
        body="You can view this report but not change it. Ask someone who can edit its folder."
        action={{ label: "Open in Reading", run: () => void shell.setMode(doc.id, "read") }}
      />
    );
  const r = report.data;
  const modelVersion = model.data?.version;
  if (!r || !modelVersion) return <DocLoading what="report" />;
  const modelDef = modelVersion.definition;

  const pane = (
    <ReportBottomPane
      report={r}
      dirty={dirty}
      reportId={r.id}
      reportName={r.name}
      modelId={r.model.id}
      def={r.definition}
      model={modelDef}
      canEdit={canEdit}
      tab={bottom}
      onTab={setBottom}
    />
  );
  const saved = r.definition.calculations ?? [];
  if (doc.mode === "edit" && canEdit)
    return (
      <ReportIdContext.Provider value={r.id}>
        <ReportCalculations.Provider value={saved}>
          {pane}
          {/* Keyed by report and restores only: a newer revision never replaces the draft without
            asking, while a restore (allowed only without unsaved changes) reloads it. */}
          <ReportEditing
            key={`${r.id}:${restores}`}
            initial={r}
            model={modelDef}
            sources={modelVersion.sources}
            modelVersion={modelVersion.version}
            publication={publication}
            setPublication={setPublication}
            mode={mode}
            tabId={params.get("tab")}
            setTabId={setTab}
          />
        </ReportCalculations.Provider>
      </ReportIdContext.Provider>
    );
  return (
    <ReportIdContext.Provider value={r.id}>
      <ReportCalculations.Provider value={saved}>
        {pane}
        <ReportReading
          report={r}
          model={modelDef}
          modelVersion={modelVersion.version}
          publication={publication}
          setPublication={setPublication}
          mode={mode}
          params={params}
          setParams={setParams}
          tab={tab}
          setTab={setTab}
          showSchedules={() => setBottom("schedules")}
          showHistory={() => setBottom("history")}
        />
      </ReportCalculations.Provider>
    </ReportIdContext.Provider>
  );
}

/** The prompts that were answered. */
function given(answers: Record<string, PromptAnswer | undefined>): Record<string, PromptAnswer> {
  const out: Record<string, PromptAnswer> = {};
  for (const [k, v] of Object.entries(answers)) if (v !== undefined) out[k] = v;
  return out;
}

function ReportReading({
  report: r,
  model,
  modelVersion,
  publication,
  setPublication,
  mode,
  params,
  setParams,
  tab: tabId,
  setTab,
  showSchedules,
  showHistory,
}: {
  report: ReportDetail;
  model: ModelDefinition;
  modelVersion: number;
  publication: RefreshPublication | null;
  setPublication: (publication: RefreshPublication) => void;
  mode: ModeControl;
  params: URLSearchParams;
  setParams: (p: URLSearchParams) => void;
  tab: string | null;
  setTab: (id: string) => void;
  showSchedules: () => void;
  showHistory: () => void;
}) {
  const renderedBlocks = useRef(new Map<string, HTMLElement>());
  const doc = useDoc();
  const shell = useShell();
  const ws = useWorkspace();
  const qc = useQueryClient();
  const bottomHidden = useWorkspaceState((s) => s.panes.bottom.hidden);
  const canEdit = canEditReport(shell.user, r);
  const canDuplicate = hasRole(shell.user, "editor");
  const [placing, setPlacing] = useState<"move" | "duplicate" | null>(null);
  const [sharing, setSharing] = useState(false);
  const def = r.definition;
  const tab = tabOrFirst(def, tabId);
  const { label, promptLabel } = useLabels(model, def);
  const { answers, ignored } = useMemo(() => readAnswers(params, def, model), [params, def, model]);
  const [drills, setDrills] = useState<Record<string, DrillState | null>>({});
  const [selections, setSelections] = useState<Selections>({});
  // The report as the screen queries it: receiving blocks carry the selections (cross-filter D3).
  const viewed = useMemo(() => applySelections(def, selections), [def, selections]);
  const blocks = useMemo(() => tabBlocks(viewed, tab.id), [viewed, tab.id]);
  const tabSelections = useMemo(
    () => activeSelections(def, selections, tab.id),
    [def, selections, tab.id],
  );
  // Opened by drill-through: the context filters every block takes, and those it can't.
  const throughRaw = params.get("through");
  const fields = useMemo(() => reportFieldIndex(model, def), [model, def]);
  const opened = useMemo(() => {
    const param = decodeThrough(throughRaw);
    if (!param) return null;
    const { applied, skipped } = targetFilters(param.filters, fields);
    // Filters beyond a block's room are left out of it and named.
    const capped = def.blocks.filter(isDataBlock).flatMap((b) => {
      const q = blockQueries(b, def, model, {
        answers,
        drill: drills[b.id] ?? null,
        through: applied,
      });
      return q.kind === "ready" ? (q.throughSkipped ?? []) : [];
    });
    return { applied, skipped: [...skipped, ...capped] };
  }, [throughRaw, fields, def, model, answers, drills]);
  const through = opened?.applied.length ? opened.applied : undefined;
  const clearThrough = () => {
    const p = new URLSearchParams(params);
    p.delete("through");
    setParams(p);
  };
  const throughBlocked = through
    ? "Clear the drill-through filters first: they aren’t saved with the report."
    : null;
  const decisions = useDecisions();
  const [actual, setActual] = useState(false);
  const [fit, setFit] = useState(1);
  const panelId = `${useId()}-page`;
  const prompts = def.filters.filter((f) => f.prompt);
  const refresh = useReportRefresh({
    docId: doc.id,
    modelId: r.model.id,
    version: modelVersion,
    model,
    definition: viewed,
    answers,
    drills,
    through,
    publication,
    setPublication,
    blockName: (block) => blockTitle(block, label),
  });
  const exporting = useReportExport({
    docId: doc.id,
    active: doc.active,
    reportId: r.id,
    title: r.name,
    def,
    savedDef: def,
    tabId: tab.id,
    model,
    modelId: r.model.id,
    answers,
    drills,
    selections,
    refreshView: refresh.view,
    qc,
    label,
    promptLabel,
    blockName: (block) => blockTitle(block, label),
    blocked: throughBlocked,
    reading: true,
  });
  const drillThrough = useMemo(
    () => ({
      reportId: r.id,
      modelId: r.model.id,
      model,
      report: def,
      answers,
      label,
      openReport: (id: string, search: string) =>
        void shell.openDoc({ kind: "report", ref: id }, "read", { search }),
    }),
    [r.id, r.model.id, model, def, answers, label, shell],
  );
  const [menu, setMenu] = useState<MenuState | null>(null);
  const openBlockMenu = (b: (typeof def.blocks)[number], at: { x: number; y: number }) =>
    setMenu({
      ...at,
      label: `${blockTitle(b, label)} actions`,
      sections: [exporting.blockMenu(b)],
    });

  const runNow = useMutation({
    mutationFn: () => {
      return api.startRun(r.id, given(answers));
    },
    onSuccess: (run) => {
      void qc.invalidateQueries({ queryKey: RUNS_KEY });
      shell.openDoc({ kind: "run", ref: run.id }, "read");
    },
    // Hidden now: refetch the report so the document shows not found and drops what it showed.
    onError: (err) => {
      if (isNotFound(err)) void qc.refetchQueries({ queryKey: reportKey(r.id), exact: true });
    },
  });
  const remove = useMutation({
    mutationFn: () => api.deleteReport(r.id),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: REPORTS_KEY });
      await qc.invalidateQueries({ queryKey: FOLDERS_KEY });
      shell.dropDoc({ kind: "report", ref: r.id });
    },
  });
  const askDelete = () => {
    remove.reset();
    void askToDelete(
      decisions.ask,
      `report:${r.id}`,
      `Delete ${r.name}?`,
      "The report, its run history and its schedules are removed for everyone. This can’t be undone.",
      "Delete report",
      () => remove.mutateAsync(),
    ).catch(() => {});
  };
  const apply = (next: Record<string, PromptAnswer | undefined>) => {
    const p = new URLSearchParams(params);
    for (const f of prompts) {
      const v = next[f.id];
      if (v === undefined) p.delete(PARAM(f.id));
      else p.set(PARAM(f.id), JSON.stringify(v));
    }
    setParams(p);
  };
  useReportViewCommands(
    doc.active
      ? {
          docId: doc.id,
          reportId: r.id,
          definition: viewed,
          tabId: tab.id,
          selectTab: setTab,
          modelId: r.model.id,
          model,
          qc,
          answers,
          drills,
          refresh: refresh.run,
          refreshView: refresh.view,
          canRefresh: refresh.canRefresh,
          inspectRendering: (blockId, section = 0) =>
            inspectTableRendering(renderedBlocks.current.get(`${blockId}/${section}`)),
          setAnswers(next) {
            for (const [id, answer] of Object.entries(next)) {
              const prompt = prompts.find((filter) => filter.id === id);
              if (
                !prompt?.prompt ||
                (answer === null
                  ? prompt.prompt.required
                  : !!validateAnswer(prompt, answer, model, def))
              )
                throw new CommandError("invalid_input", `Invalid answer for prompt ${id}.`);
            }
            apply(next);
          },
          setDrill: (blockId, drill) =>
            setDrills((previous) => ({ ...previous, [blockId]: drill })),
          selections,
          setSelection: (blockId, terms) =>
            setSelections(({ [blockId]: _old, ...rest }) =>
              terms.length ? { ...rest, [blockId]: terms } : rest,
            ),
          zoom: (zoom) => setActual(zoom === 1),
        }
      : null,
  );
  const showPane = (fn: () => void) => () => {
    fn();
    if (bottomHidden) ws.setPane("bottom", { hidden: false });
  };

  const tabs: RibbonTab[] = [
    {
      id: "home",
      label: "Home",
      groups: [
        {
          label: "Run",
          commands: [
            {
              id: "report.run",
              label: "Run now",
              icon: Play,
              accent: true,
              disabled: throughBlocked ?? (runNow.isPending ? "Starting…" : null),
              run: () => runNow.mutate(),
              keywords: "snapshot",
            },
            refresh.command,
          ],
        },
        {
          label: "Report",
          // Only what this user may do with this report is offered.
          commands: [
            ...(canEdit
              ? [
                  {
                    id: "report.edit",
                    label: "Edit",
                    icon: Pencil,
                    run: () => shell.setMode(doc.id, "edit"),
                  },
                ]
              : []),
            ...(canDuplicate
              ? [
                  {
                    id: "report.duplicate",
                    label: "Duplicate",
                    icon: Copy,
                    run: () => setPlacing("duplicate"),
                  },
                ]
              : []),
            ...(canEdit
              ? [
                  {
                    id: "report.share",
                    label: "Share",
                    icon: Link2,
                    run: () => setSharing(true),
                    keywords: "link public",
                  },
                  {
                    id: "report.move",
                    label: "Move",
                    icon: FolderInput,
                    run: () => setPlacing("move"),
                    keywords: "folder publish",
                  },
                  { id: "report.delete", label: "Delete", icon: Trash2, run: askDelete },
                ]
              : []),
            {
              id: "report.model",
              label: "Open model",
              icon: Boxes,
              run: () => shell.openDoc({ kind: "model", ref: r.model.id }, "read"),
            },
          ],
        },
        { label: "Export", commands: exporting.commands },
        {
          label: "Keep",
          commands: [
            {
              id: "report.schedules",
              label: "Schedules",
              icon: CalendarClock,
              disabled: throughBlocked,
              run: showPane(showSchedules),
            },
            {
              id: "report.history",
              label: "History",
              icon: History,
              run: showPane(showHistory),
              keywords: "runs",
            },
          ],
        },
        {
          label: "Show",
          commands: [
            {
              id: "report.bottom",
              label: "Bottom pane",
              icon: PanelBottom,
              pressed: !bottomHidden,
              run: () => ws.setPane("bottom", { hidden: !bottomHidden }),
            },
          ],
        },
      ],
    },
  ];

  // Periods in effect now, so a changed answer's old dates aren't listed.
  const activePeriods = useMemo(() => activePeriodKeys(def, answers), [def, answers]);
  const published = useMemo(() => publishedPeriods(publication), [publication]);
  return (
    <ImageReport.Provider value={r.id}>
      <ThroughFilters.Provider value={through}>
        <DrillThroughProvider value={drillThrough}>
          <ReportRefreshView.Provider value={refresh.view}>
            <ViewPeriodsProvider
              generation={publication?.generation ?? null}
              published={published}
              active={activePeriods}
              recalculate={refresh.run}
            >
              <DocRibbon tabs={tabs} mode={mode} />
              {sharing && canEdit && (
                <ShareDialog
                  report={{ id: r.id, name: r.name }}
                  answers={given(answers)}
                  onClose={() => setSharing(false)}
                />
              )}
              <Status
                items={[
                  { text: plural(def.blocks.length, "block") },
                  def.tabs.length > 1 && { text: plural(def.tabs.length, "tab") },
                  { text: def.layout.mode === "free" ? "Free-form" : "Grid" },
                  { text: `${r.model.name} · revision ${r.revision}` },
                  {
                    text: `Saved ${timeAgo(r.updatedAt)}${r.updatedBy ? ` by ${r.updatedBy.displayName}` : ""}`,
                  },
                  { text: r.folder.name },
                  !canEdit && { text: "View only" },
                  refresh.status,
                ]}
                zoom={
                  def.layout.mode === "free"
                    ? {
                        actual,
                        pct: Math.round((actual ? 1 : Math.min(fit, 1)) * 100),
                        onChange: setActual,
                      }
                    : null
                }
              />
              {prompts.length > 0 && (
                <PromptBar
                  key={params.toString()}
                  prompts={prompts}
                  answers={answers}
                  model={model}
                  modelId={r.model.id}
                  onApply={apply}
                  timeZone={def.timeZone}
                />
              )}
              <DocBody>
                <DocHeader
                  title={r.name}
                  meta={
                    <>
                      {r.description ? `${r.description} · ` : ""}
                      {r.folder.name} · {r.model.name} · revision {r.revision} · saved{" "}
                      {timeAgo(r.updatedAt)}
                      {r.updatedBy ? ` by ${r.updatedBy.displayName}` : ""}
                    </>
                  }
                />
                {runNow.error && (
                  <Alert>
                    {runNow.error instanceof ApiError
                      ? runNow.error.message
                      : "Couldn’t start a run"}
                  </Alert>
                )}
                {refresh.error && <Alert>{refresh.error}</Alert>}
                {exporting.panel}
                {exporting.printError && (
                  <Alert title="Couldn’t print">{exporting.printError}</Alert>
                )}
                <ModelRowScopeNotice modelId={r.model.id} />
                <ViewDates label={label} active={activePeriods} />
                {opened && (opened.applied.length > 0 || opened.skipped.length > 0) && (
                  <ThroughBanner
                    filters={opened.applied}
                    skipped={opened.skipped}
                    label={label}
                    onClear={clearThrough}
                  />
                )}
                {throughRaw && !opened && (
                  <p role="status" className="text-xs text-warn-fg">
                    The drill-through link couldn’t be read, so the report shows without its
                    filters.
                  </p>
                )}
                {ignored.length > 0 && (
                  <p role="status" className="text-xs text-warn-fg">
                    Ignored answers that don’t fit: {ignored.join(", ")}.
                  </p>
                )}
                {def.tabs.length > 1 && (
                  <TabBar
                    tabs={def.tabs}
                    active={tab.id}
                    onSelect={setTab}
                    errors={refresh.errorTabs}
                    panelId={panelId}
                  />
                )}
                <SelectionBar
                  selections={tabSelections}
                  label={label}
                  blockName={(id) => {
                    const b = def.blocks.find((x) => x.id === id);
                    return b ? blockTitle(b, label) : id;
                  }}
                  onClear={(id) => setSelections(({ [id]: _cleared, ...rest }) => rest)}
                  onClearAll={() =>
                    setSelections((s) =>
                      Object.fromEntries(
                        Object.entries(s).filter(
                          ([id]) => !tabSelections.some((a) => a.block.id === id),
                        ),
                      ),
                    )
                  }
                />
                <div
                  id={panelId}
                  {...(def.tabs.length > 1
                    ? { role: "tabpanel", "aria-labelledby": `${panelId}-${tab.id}` }
                    : {})}
                >
                  {blocks.length === 0 ? (
                    <p className="py-14 text-center text-fg-3">
                      {def.blocks.length
                        ? "This tab has no blocks yet."
                        : "This report has no blocks yet."}
                      {canEdit ? " Switch to Editing to add some." : ""}
                    </p>
                  ) : (
                    <ReportTabPage
                      key={tab.id}
                      tab={tab}
                      modelId={r.model.id}
                      model={model}
                      report={viewed}
                      blocks={blocks}
                      answers={answers}
                      drills={drills}
                      onDrill={(id, next) => setDrills({ ...drills, [id]: next })}
                      selections={selections}
                      onSelect={(id, terms) => setSelections((s) => toggleSelection(s, id, terms))}
                      label={label}
                      promptLabel={promptLabel}
                      actual={actual}
                      onFit={setFit}
                      content={(b) => (isDataBlock(b) ? null : <ContentView block={b} />)}
                      frame={(b, body, section) => {
                        if (!isDataBlock(b)) return <ContentFrame block={b}>{body}</ContentFrame>;
                        const drill = drills[b.id] ?? null;
                        const key = `${b.id}/${section ?? 0}`;
                        return (
                          <section
                            ref={(element) => {
                              if (element) renderedBlocks.current.set(key, element);
                              else renderedBlocks.current.delete(key);
                            }}
                            aria-label={blockTitle(b, label)}
                            className="flex h-full flex-col overflow-hidden border border-line bg-surface pt-2.5"
                            onContextMenu={(e) => {
                              e.preventDefault();
                              openBlockMenu(b, { x: e.clientX, y: e.clientY });
                            }}
                            onKeyDown={(e) => {
                              if (e.key !== "ContextMenu" && !(e.shiftKey && e.key === "F10"))
                                return;
                              e.preventDefault();
                              const rect = e.currentTarget.getBoundingClientRect();
                              openBlockMenu(b, { x: rect.left + 12, y: rect.top + 32 });
                            }}
                          >
                            <h2 className="shrink-0 px-3 pb-2 text-[13px] font-semibold">
                              {blockTitle(b, label)}
                            </h2>
                            {drill && (
                              <Breadcrumb
                                drill={drill}
                                onUp={(depth) =>
                                  setDrills({ ...drills, [b.id]: drillUp(drill, depth) })
                                }
                              />
                            )}
                            <div className="flex min-h-0 flex-1 flex-col overflow-auto pb-2">
                              {body}
                            </div>
                          </section>
                        );
                      }}
                    />
                  )}
                </div>
              </DocBody>
              {remove.error && <Alert>{"Couldn’t delete the report"}</Alert>}
              {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
              {placing && (
                <ReportFolderDialog
                  report={r}
                  action={placing}
                  onClose={() => setPlacing(null)}
                  onDone={(copy) => {
                    if (placing === "duplicate")
                      shell.openDoc({ kind: "report", ref: copy.id }, "edit");
                  }}
                />
              )}
            </ViewPeriodsProvider>
          </ReportRefreshView.Provider>
        </DrillThroughProvider>
      </ThroughFilters.Provider>
    </ImageReport.Provider>
  );
}

/** The prompts bar above a report in Reading: answer, Apply, Reset to default. */
function PromptBar({
  prompts,
  answers,
  model,
  modelId,
  onApply,
  timeZone,
}: {
  timeZone?: string;
  prompts: ReportFilter[];
  answers: Record<string, PromptAnswer | undefined>;
  model: ModelDefinition;
  modelId: string;
  onApply: (next: Record<string, PromptAnswer | undefined>) => void;
}) {
  const calcs = useReportCalculations();
  const report = { calculations: [...calcs] };
  const fields = reportFieldIndex(model, report);
  const [draft, setDraft] = useState(answers);
  const current = (f: ReportFilter): FilterValue[] => {
    const a = draft[f.id];
    return a === null ? [] : (a ?? f.values ?? []);
  };
  const invalid = prompts.some((f) => {
    const v = draft[f.id];
    return Array.isArray(v) && v.length > 0 && !!validateAnswer(f, v, model, report);
  });
  const changed = JSON.stringify(draft) !== JSON.stringify(answers);
  const answered = Object.values(answers).some((v) => v !== undefined);
  return (
    <form
      aria-label="Prompts"
      className="flex shrink-0 flex-wrap items-end gap-x-4 gap-y-2.5 border-b border-line bg-surface px-6 py-2.5"
      onSubmit={(e) => {
        e.preventDefault();
        onApply(draft);
      }}
    >
      {prompts.map((f) => {
        const field = fields.get(f.field);
        if (!field) return null;
        return (
          <fieldset key={f.id} className="flex flex-col gap-1">
            <legend className="pb-1 text-xs font-medium text-fg-2">
              {f.prompt?.label}
              {f.prompt?.required ? " *" : ""}
            </legend>
            <div className="flex items-center gap-1 [&_input]:w-56">
              <ValuesInput
                modelId={modelId}
                field={{ ...field, label: f.prompt?.label ?? field.label }}
                op={f.op}
                values={current(f)}
                timeZone={timeZone}
                onChange={(v) => setDraft({ ...draft, [f.id]: v.length ? v : undefined })}
              />
              {!f.prompt?.required && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setDraft({ ...draft, [f.id]: null })}
                  aria-label={`Clear ${f.prompt?.label}`}
                >
                  Clear
                </Button>
              )}
            </div>
          </fieldset>
        );
      })}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={invalid || !changed}>
          Apply
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!answered}
          onClick={() => {
            setDraft({});
            onApply({});
          }}
        >
          Reset to default
        </Button>
      </div>
    </form>
  );
}

/** The resolved dates and zone of the data on screen. */
function ViewDates({ label, active }: { label: (id: string) => string; active: Set<string> }) {
  const view = useViewPeriods();
  if (!view) return null;
  const dates = view.dates.filter((p) => active.has(periodKey(p)));
  return (
    <>
      <PeriodDates dates={dates} label={label} />
      {view.failed && (
        <p role="status" className="text-xs text-warn-fg">
          The day has changed, but the report couldn’t be recalculated for the new dates. Showing
          the earlier dates; use Refresh Data to try again.
        </p>
      )}
    </>
  );
}

function Breadcrumb({ drill, onUp }: { drill: DrillState; onUp: (depth: number) => void }) {
  return (
    <nav
      aria-label="Drill path"
      className="flex flex-wrap items-center gap-1 px-3 pb-2 text-xs text-fg-3"
    >
      <button type="button" className="underline" onClick={() => onUp(0)}>
        All
      </button>
      {drill.steps.map((s, i) => (
        <span key={JSON.stringify([i, s.value])} className="flex items-center gap-1">
          ›
          {i < drill.steps.length - 1 ? (
            <button type="button" className="underline" onClick={() => onUp(i + 1)}>
              {String(s.value)}
            </button>
          ) : (
            <span className="font-medium text-fg">{String(s.value)}</span>
          )}
        </span>
      ))}
    </nav>
  );
}
