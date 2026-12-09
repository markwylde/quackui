import {
  type BlockEnvelope,
  blockFields,
  blockLimitProblem,
  calculationEdit,
  calculationScope,
  copyEnvelope,
  dropUnsuitedFormatting,
  duplicateTabProblem,
  freeTabName,
  newBlock,
  nextId,
  type Part,
  partField,
  partKey,
  placeNew,
  preparePaste,
  type Action as ReportAction,
  reduce,
  reportFieldIndex,
  TAB_BLOCK_LIMIT_MESSAGE,
  TAB_LIMIT_MESSAGE,
  tabBlocks,
  tableFields,
  tabNameProblem,
  tabOrFirst,
  validateReport,
} from "@quackui/report";
import {
  type Block,
  type BlockType,
  type Calculation,
  type ChartTemplateId,
  type DataBlock,
  defaultChartConfig,
  type ImageBlock,
  isDataBlock,
  MAX_REPORT_TABS,
  MAX_TAB_BLOCKS,
  type ModelDefinition,
  PAGE_WIDTH,
  type ReportDetail,
  type ReportTab,
  type TextBlock,
  type VersionSource,
} from "@quackui/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDownToLine,
  ArrowUpToLine,
  BarChart3,
  ClipboardCopy,
  ClipboardPaste,
  Copy,
  Gauge,
  Grid3x3,
  Image as ImageIcon,
  LayoutGrid,
  Magnet,
  Move,
  PanelBottom,
  PanelLeft,
  PanelRight,
  PanelTop,
  Redo2,
  Save,
  Scissors,
  Table2,
  Trash2,
  Type,
  Undo2,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { CommandError } from "@/browser/commands";
import { askToDelete, useDecisions } from "@/browser/decisions";
import { useReportEditorCommands, useReportViewCommands } from "@/browser/report";
import { CalculationEditor } from "@/components/model/CalculationEditor";
import { FieldTree } from "@/components/model/FieldTree";
import { aggregationChoices, applyAggregation } from "@/components/report/aggregation";
import { BLOCK_TYPE_LABEL, blockTitle, blockTypeNoun } from "@/components/report/BlockView";
import { ImageReport } from "@/components/report/ContentView";
import { ReportCalculations } from "@/components/report/calculations-context";
import { Canvas, type CanvasApi } from "@/components/report/canvas/Canvas";
import { ContentProperties, TabProperties } from "@/components/report/canvas/ContentProperties";
import { ContextMenu, type MenuState } from "@/components/report/canvas/ContextMenu";
import { type Doc, useHistory } from "@/components/report/canvas/history";
import { Outline } from "@/components/report/canvas/Outline";
import {
  applyTurn,
  BlockProperties,
  Breadcrumb,
  duplicateLayout,
  PartProperties,
  QUICK_TURN_TARGETS,
  ReportProperties,
  turnKey,
} from "@/components/report/canvas/Properties";
import { SectionedCanvas } from "@/components/report/canvas/SectionedCanvas";
import { ChartPicker } from "@/components/report/charts/ChartPicker";
import { readClipboard, useBlockClipboard, writeClipboard } from "@/components/report/clipboard";
import { moveInZone, removeField } from "@/components/report/edit";
import { FilterZone } from "@/components/report/filters";
import { REPORTS_KEY, reportKey, useLabels, useMeasureKinds } from "@/components/report/hooks";
import {
  activePeriodKeys,
  publishedPeriods as publishedDates,
  ViewPeriodsProvider,
} from "@/components/report/periods";
import {
  type RefreshPublication,
  ReportRefreshView,
  useReportRefresh,
} from "@/components/report/refresh";
import { useDebounced } from "@/components/report/results";
import { TabBar, type TabEditing } from "@/components/report/TabBar";
import { plural } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { Field, Input } from "@/components/ui/input";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { isNotFound } from "@/shell/DocFrame";
import { useDocGuard } from "@/shell/guard";
import { PaneEmpty, PaneSection, PaneSlot } from "@/shell/Pane";
import {
  type Command,
  type Contextual,
  DocRibbon,
  type ModeControl,
  type RibbonTab,
} from "@/shell/Ribbon";
import { Status } from "@/shell/Status";
import { DocSlot, useDoc } from "@/shell/slots";
import { QatButton } from "@/shell/TitleBar";
import { useWorkspace, useWorkspaceState } from "@/shell/workspace";
import { useReportExport } from "./reportExport";

/** A block with nothing to show yet. */
const isUnset = (b: Block) =>
  b.type === "text"
    ? !b.markdown.trim()
    : b.type === "image"
      ? !b.imageId
      : blockFields(b).length === 0;

/** Text picked out on the page: Ctrl+C copies it, not the selected block. */
const hasTextSelection = () => {
  const s = typeof window === "undefined" ? null : window.getSelection();
  return !!s && !s.isCollapsed && s.toString().length > 0;
};

/** Keys typed into a field belong to the field, not the editor. */
const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement &&
  (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));

const unversionedChartIds = (report: ReportDetail) =>
  new Set(
    report.definition.blocks.flatMap((block) =>
      block.type === "chart" && !block.chartConfig ? [block.id] : [],
    ),
  );

/** A report in Editing: fields on the left, the page in the middle, properties on the right. */
export function ReportEditing({
  initial,
  model,
  modelVersion,
  publication,
  setPublication,
  sources,
  mode,
  tabId,
  setTabId,
}: {
  initial: ReportDetail;
  model: ModelDefinition;
  modelVersion: number;
  publication: RefreshPublication | null;
  setPublication: (publication: RefreshPublication) => void;
  sources?: VersionSource[];
  mode: ModeControl;
  /** The tab in the address; an unknown one shows the first. */
  tabId: string | null;
  setTabId: (id: string) => void;
}) {
  const doc = useDoc();
  const ws = useWorkspace();
  const qc = useQueryClient();
  const panes = useWorkspaceState((s) => s.panes);
  const reportId = initial.id;
  const start: Doc = {
    def: initial.definition,
    name: initial.name,
    description: initial.description ?? "",
  };
  const h = useHistory(start);
  const { def, name, description } = h.doc;
  const [saved, setSaved] = useState({ ...start, revision: initial.revision });
  const legacyChartIds = useRef(unversionedChartIds(initial));
  const savedDefinition = useRef(initial.definition);
  const decisions = useDecisions();
  const savingNow = useRef(false);
  // The selection: nothing (the report), a block, or a part of a block.
  const [selection, setSelection] = useState<{ blockId: string; part?: Part } | null>(null);
  const selected = selection?.blockId ?? null;
  const setSelected = useCallback(
    (id: string | null, part?: Part) => setSelection(id ? { blockId: id, part } : null),
    [],
  );
  const tab = tabOrFirst(def, tabId);
  const pageBlocks = useMemo(() => tabBlocks(def, tab.id), [def, tab.id]);
  const limit = blockLimitProblem(def, tab.id);
  const panelId = `${useId()}-page`;
  const switchTab = useCallback(
    (id: string) => {
      setSelection(null);
      setTabId(id);
    },
    [setTabId],
  );
  // Selecting a block on another tab (a problem, a command) shows its tab.
  const selectedTab = def.blocks.find((b) => b.id === selected)?.tabId;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the selection moves
  useEffect(() => {
    if (selectedTab && selectedTab !== tab.id) setTabId(selectedTab);
  }, [selected, selectedTab]);
  const [chartPicker, setChartPicker] = useState<"insert" | DataBlock | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [zoom, setZoom] = useState<"fit" | 1>("fit");
  const [fit, setFit] = useState(1);
  const page = useRef<HTMLDivElement>(null);
  // Fit scales the page to the space between the panes, never above 100%.
  useEffect(() => {
    const el = page.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => {
      const w = e?.contentRect.width ?? PAGE_WIDTH;
      setFit(Math.max(0.5, Math.min(1, Math.floor(((w - 48) / PAGE_WIDTH) * 100) / 100)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const scale = zoom === "fit" ? fit : zoom;
  const [notice, setNotice] = useState<{ text: string; tone: "info" | "error"; n: number } | null>(
    null,
  );
  const [shownDef, setShownDef] = useDebounced(def, 400);
  const { label, promptLabel } = useLabels(model, def);
  const refresh = useReportRefresh({
    docId: doc.id,
    modelId: initial.model.id,
    version: modelVersion,
    model,
    definition: def,
    shown: shownDef,
    publication,
    setPublication,
    flushPreview: () => setShownDef(def),
    blockName: (block) => blockTitle(block, label),
  });
  // Blocks on the canvas never show one period resolved to different dates (design D2).
  const activePeriods = useMemo(() => activePeriodKeys(def), [def]);
  const publishedPeriods = useMemo(() => publishedDates(publication), [publication]);
  const kinds = useMeasureKinds(model, sources);
  const calcs = def.calculations;
  const fields = useMemo(
    () => reportFieldIndex(model, { calculations: calcs }, kinds),
    [model, calcs, kinds],
  );
  const dimensions = useMemo(
    () =>
      [...fields.values()].flatMap((f) =>
        f.role === "dimension" ? [{ id: f.id, label: f.label }] : [],
      ),
    [fields],
  );
  const prune = (blocks: Block[], index: typeof fields) => {
    const lost = new Set<string>();
    const kept = blocks.map((b) => {
      if (!isDataBlock(b)) return b;
      const r = dropUnsuitedFormatting(b, index);
      for (const id of r.lost) lost.add(id);
      return r.block;
    });
    if (lost.size)
      notify(
        `Removed formatting that doesn't suit the new values of ${[...lost].map(label).join(", ")}`,
      );
    return lost.size ? kept : null;
  };
  // A changed model or source can change a field's type too.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the fields change
  useEffect(() => {
    const blocks = prune(def.blocks, fields);
    if (blocks) h.commit({ ...h.doc, def: { ...def, blocks } });
  }, [fields]);
  // Formatting an edit's new value type can't take goes with that edit, in one undo step.
  const dispatch = (a: ReportAction) => {
    if (a.type !== "block" || !isDataBlock(a.block)) return h.dispatch(a);
    const { block, lost } = dropUnsuitedFormatting(a.block, fields);
    h.dispatch({ ...a, block });
    if (lost.length)
      notify(
        `Removed formatting that doesn't suit the new values of ${lost.map(label).join(", ")}`,
      );
  };
  const [editingCalc, setEditingCalc] = useState<Calculation | "new" | null>(null);
  const editCalculation = (id: string, next: Calculation | null) => {
    const r = calculationEdit(def, model, id, next, kinds);
    if (!r.ok) return r.message;
    const edited = reduce(def, { type: "calculations", calculations: r.calculations });
    const blocks = prune(
      edited.blocks,
      reportFieldIndex(model, { calculations: r.calculations }, kinds),
    );
    h.commit({ ...h.doc, def: blocks ? { ...edited, blocks } : edited });
    if (!blocks) notify(next ? `Saved ${next.label}` : "Calculation deleted");
    return undefined;
  };
  const problems = useMemo(() => validateReport(def, model, kinds), [def, model, kinds]);
  const calcProblems = useMemo(
    () => new Map(problems.filter((p) => p.itemId).map((p) => [p.itemId as string, p.message])),
    [problems],
  );
  const dirty =
    JSON.stringify(def) !== JSON.stringify(saved.def) ||
    name !== saved.name ||
    description !== saved.description;
  const sel = def.blocks.find((b) => b.id === selected) ?? null;

  const notify = useCallback((text: string, tone: "info" | "error" = "info") => {
    setNotice((n) => ({ text, tone, n: (n?.n ?? 0) + 1 }));
  }, []);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  const save = useMutation({
    // The submitted snapshot is the mutation's variables: edits made while saving stay unsaved.
    mutationFn: (snap: Doc) => {
      const persisted = new Map(savedDefinition.current.blocks.map((block) => [block.id, block]));
      const blocks = snap.def.blocks.map((block) => {
        if (block.type !== "chart" || block.chartConfig || !legacyChartIds.current.has(block.id))
          return block;
        const previous = persisted.get(block.id);
        return previous?.type !== "chart" || previous.chartConfig?.preset === "legacy"
          ? { ...block, chartConfig: defaultChartConfig("legacy") }
          : block;
      });
      return api.updateReport(reportId, {
        name: snap.name,
        description: snap.description || null,
        definition: { ...snap.def, blocks },
        revision: saved.revision,
      });
    },
    onSuccess: (r, snap) => {
      savedDefinition.current = r.definition;
      flushSync(() => setSaved({ ...snap, revision: r.revision }));
      qc.setQueryData(reportKey(reportId), r);
      void qc.invalidateQueries({ queryKey: REPORTS_KEY });
    },
    // Deleted, or access lost: reload the report so the document says it's gone.
    onError: (e) => {
      if (isNotFound(e)) void qc.invalidateQueries({ queryKey: reportKey(reportId) });
    },
  });
  const saveBlocked = !dirty
    ? "No changes to save"
    : !name.trim()
      ? "Give the report a name"
      : problems.length
        ? `Fix ${plural(problems.length, "problem")} first`
        : save.isPending
          ? "Saving…"
          : null;
  const saveDraft = async () => {
    if (savingNow.current)
      throw new CommandError("save_in_progress", "Saving is already in progress.");
    if (saveBlocked) {
      if (!dirty) return { revision: saved.revision, unchanged: true };
      throw new CommandError("save_blocked", saveBlocked, { problems });
    }
    savingNow.current = true;
    try {
      return await save.mutateAsync({ def, name, description });
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== "stale_revision") throw error;
      const pending = await decisions.run(async (prompt) => {
        const choice = await prompt({
          target: doc.id,
          title: "Someone else saved this report",
          detail: "Reload to replace your draft with the latest saved version, or keep editing.",
          choices: [
            { id: "cancel", label: "Keep editing" },
            { id: "reload", label: "Reload" },
          ],
        });
        if (choice === "cancel") return { reloaded: false };
        const fresh = await qc.fetchQuery({
          queryKey: reportKey(reportId),
          queryFn: () => api.getReport(reportId),
          staleTime: 0,
        });
        if (!ws.find(doc.id)) throw new CommandError("target_changed", "The report tab closed.");
        const current = {
          def: fresh.definition,
          name: fresh.name,
          description: fresh.description ?? "",
        };
        h.reset(current);
        savedDefinition.current = fresh.definition;
        legacyChartIds.current = unversionedChartIds(fresh);
        setSaved({ ...current, revision: fresh.revision });
        setSelected(null);
        save.reset();
        return { reloaded: true, revision: fresh.revision };
      });
      throw new CommandError(error.code, error.message, pending);
    } finally {
      savingNow.current = false;
    }
  };
  const doSave = async (): Promise<boolean> => {
    try {
      await saveDraft();
      return true;
    } catch {
      return false;
    }
  };
  const discard = () =>
    h.reset({ def: saved.def, name: saved.name, description: saved.description });

  useDocGuard({
    dirty,
    title: name || initial.name,
    save: doSave,
    discard,
    note: `Reading shows revision ${saved.revision}, the last saved.`,
  });

  // Undo, redo and save while this document shows, except while typing in a field.
  const keys = useRef({
    undo: h.undo,
    redo: h.redo,
    save: doSave,
    copy: (_cut: boolean): boolean => false,
    paste: (): boolean => false,
  });
  keys.current = {
    undo: h.undo,
    redo: h.redo,
    save: doSave,
    copy: (cut) => {
      if (!sel || hasTextSelection()) return false;
      if (cut) cutBlock(sel);
      else copyBlock(sel);
      return true;
    },
    paste: () => {
      if (!readClipboard()) return false;
      void pasteBlock();
      return true;
    },
  };
  useEffect(() => {
    if (!doc.active) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k === "s") {
        e.preventDefault();
        // A value still being typed is part of what's saved.
        const typing = document.activeElement;
        if (typing instanceof HTMLInputElement || typing instanceof HTMLTextAreaElement) {
          flushSync(() => typing.blur());
          typing.focus();
        }
        void keys.current.save();
        return;
      }
      if (isTyping(e.target)) return;
      if (k === "z") {
        e.preventDefault();
        if (e.shiftKey) keys.current.redo();
        else keys.current.undo();
      } else if (k === "y") {
        e.preventDefault();
        keys.current.redo();
      } else if ((k === "c" || k === "x") && !e.shiftKey && !e.altKey) {
        if (keys.current.copy(k === "x")) e.preventDefault();
      } else if (k === "v" && !e.shiftKey && !e.altKey) {
        if (keys.current.paste()) e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [doc.active]);
  // A selection whose block went away (undo, removal) is cleared; one whose part went goes up.
  useEffect(() => {
    if (!selection) return;
    const b = def.blocks.find((x) => x.id === selection.blockId);
    if (!b) setSelection(null);
    else if (
      selection.part &&
      isDataBlock(b) &&
      (selection.part.kind !== "chartRole" || selection.part.slot) &&
      partField(b, selection.part) === null
    )
      setSelection({ blockId: b.id });
  }, [def.blocks, selection]);

  const remove = (b: Block) => {
    dispatch({ type: "remove", id: b.id });
    setSelected(null);
    notify(`Removed ${blockTitle(b, label)}`);
  };
  const freshId = () =>
    nextId(
      "b",
      def.blocks.map((x) => x.id),
    );
  /** Why a block can't be added to a tab; says so. */
  const refused = (to: string) => {
    const why = blockLimitProblem(def, to);
    if (why) notify(why, "error");
    return !!why;
  };
  const duplicate = (b: Block, keepSelection = false, to = b.tabId) => {
    if (refused(to)) return;
    const newId = freshId();
    dispatch({
      type: "duplicate",
      id: b.id,
      newId,
      layout: to === b.tabId ? duplicateLayout(b, def.layout.mode) : b.layout,
      ...(to === b.tabId ? {} : { tabId: to }),
    });
    if (!keepSelection) setSelected(newId);
    return newId;
  };
  // Copy and paste (copy-paste): the copied block lives in this browser, for any report.
  const clipboard = useBlockClipboard();
  const latestDoc = useRef(h.doc);
  latestDoc.current = h.doc;
  const copyBlock = (b: Block) => {
    const envelope = copyEnvelope(def, b.id, {
      reportId,
      modelId: initial.model.id,
      modelName: initial.model.name,
    });
    if (!envelope) return;
    writeClipboard(envelope);
    notify(`Copied ${blockTitle(b, label)}`);
  };
  const cutBlock = (b: Block) => {
    copyBlock(b);
    dispatch({ type: "remove", id: b.id });
    setSelected(null);
    notify(`Cut ${blockTitle(b, label)}`);
  };
  const pasteBlock = async () => {
    let envelope = readClipboard();
    if (!envelope) {
      notify("Nothing to paste", "error");
      return;
    }
    const to = tab.id;
    const plan = (env: BlockEnvelope) =>
      preparePaste(latestDoc.current.def, env, {
        reportId,
        tabId: to,
        modelId: initial.model.id,
        newId: nextId(
          "b",
          latestDoc.current.def.blocks.map((x) => x.id),
        ),
      });
    const first = plan(envelope);
    if (!first.ok) {
      notify(first.problem, "error");
      return;
    }
    const src = envelope.block;
    if (src.type === "image" && src.imageId)
      try {
        if (envelope.reportId === reportId) {
          // Still here? An unused image is purged after a day.
          await api.reportImage(reportId, src.imageId);
        } else {
          // An image from another report is uploaded to this one first.
          const bytes = await api.reportImage(envelope.reportId, src.imageId);
          const image = await api.uploadReportImage(reportId, bytes);
          envelope = { ...envelope, block: { ...src, imageId: image.id } };
        }
      } catch (err) {
        notify(
          `Couldn't copy the image: ${err instanceof Error ? err.message : String(err)}`,
          "error",
        );
        return;
      }
    // The report may have changed while the image copied.
    const p = src.type === "image" ? plan(envelope) : first;
    if (!p.ok) {
      notify(p.problem, "error");
      return;
    }
    // One undo step: the block, its calculations, and formatting that doesn't suit them.
    const doc = latestDoc.current;
    const next = reduce(doc.def, { type: "paste", block: p.block, calculations: p.calculations });
    if (next === doc.def) {
      notify("There's no room left on this tab", "error");
      return;
    }
    const pruned = prune(
      next.blocks,
      reportFieldIndex(model, { calculations: next.calculations }, kinds),
    );
    h.commit({ ...doc, def: pruned ? { ...next, blocks: pruned } : next });
    setSelected(p.block.id);
    notify(
      p.calculations.length
        ? `Pasted ${blockTitle(p.block, label)} with ${p.calculations.map((c) => c.label).join(", ")}`
        : `Pasted ${blockTitle(p.block, label)}`,
    );
  };
  const nothingToPaste = clipboard ? null : "Nothing to paste";
  const moveBlock = (b: Block, to: ReportTab) => {
    // A move keeps the report's count, so only the target tab can be full.
    if (tabBlocks(def, to.id).length >= MAX_TAB_BLOCKS) {
      notify(TAB_BLOCK_LIMIT_MESSAGE, "error");
      return;
    }
    dispatch({ type: "moveBlock", id: b.id, tabId: to.id, layout: b.layout });
    setTabId(to.id);
    setSelected(b.id);
    notify(`Moved ${blockTitle(b, label)} to ${to.name}`);
  };
  const insert = (
    type: BlockType,
    columns?: string[],
    keepSelection = false,
    chart: ChartTemplateId = "column",
    to = tab.id,
    /** A new text or image block's content. */
    content?: Partial<
      { title: string } & Pick<TextBlock, "markdown"> &
        Pick<ImageBlock, "imageId" | "alt" | "decorative" | "fit">
    >,
  ) => {
    if (refused(to)) return;
    const id = freshId();
    const layout = placeNew(
      tabBlocks(def, to).map((b) => b.layout),
      type,
      def.layout.mode,
      def.layout.snap,
    );
    const block = newBlock(type, id, layout, to) as Block;
    dispatch({
      type: "place",
      block:
        columns && block.type === "table"
          ? { ...block, columns: columns.map((field) => ({ field })) }
          : block.type === "chart"
            ? { ...block, chart, chartConfig: defaultChartConfig() }
            : isDataBlock(block)
              ? block
              : ({ ...block, ...content } as Block),
    });
    if (!keepSelection) setSelected(id);
    notify(
      columns
        ? `New table with ${columns.map(label).join(", ")}`
        : type === "text" || type === "image"
          ? `New ${type} block: set it up in Properties`
          : `New ${blockTypeNoun(type)}: drag fields onto it`,
    );
    return id;
  };

  // ---- Tabs ----
  const addTab = () => {
    if (def.tabs.length >= MAX_REPORT_TABS) {
      notify(TAB_LIMIT_MESSAGE, "error");
      return;
    }
    const added = {
      id: nextId(
        "tab",
        def.tabs.map((t) => t.id),
      ),
      name: freeTabName(def),
    };
    dispatch({ type: "addTab", tab: added, index: def.tabs.indexOf(tab) + 1 });
    switchTab(added.id);
  };
  const renameTab = (t: ReportTab, to: string) => {
    const why = tabNameProblem(def, to, t.id);
    if (!why) dispatch({ type: "renameTab", tabId: t.id, name: to });
    return why;
  };
  const moveTab = (t: ReportTab, by: -1 | 1) =>
    dispatch({ type: "moveTab", tabId: t.id, index: def.tabs.indexOf(t) + by });
  const duplicateTab = (t: ReportTab) => {
    const why = duplicateTabProblem(def, t.id);
    if (why) {
      notify(why, "error");
      return;
    }
    const newId = nextId(
      "tab",
      def.tabs.map((x) => x.id),
    );
    dispatch({ type: "duplicateTab", tabId: t.id, newId });
    switchTab(newId);
  };
  const dropTab = (t: ReportTab) => {
    const at = def.tabs.indexOf(t);
    const next = def.tabs[at + 1] ?? def.tabs[at - 1];
    dispatch({ type: "removeTab", tabId: t.id });
    if (t.id === tab.id && next) switchTab(next.id);
    notify(`Removed ${t.name}`);
  };
  const latestDropTab = useRef(dropTab);
  latestDropTab.current = dropTab;
  const askToRemoveTab = (prompt: typeof decisions.ask, t: ReportTab) =>
    askToDelete(
      prompt,
      doc.id,
      `Delete “${t.name}”?`,
      `Its ${plural(tabBlocks(def, t.id).length, "block")} go with it. Undo brings it back.`,
      "Delete tab",
    );
  const removeTab = (t: ReportTab) => {
    if (def.tabs.length === 1) return notify("A report keeps at least one tab", "error");
    if (!tabBlocks(def, t.id).length) return dropTab(t);
    void askToRemoveTab(decisions.ask, t)
      .then((choice) => choice === "delete" && latestDropTab.current(t))
      .catch(() => {});
  };
  /** The same for commands, whose caller can answer the question. */
  const removeTabCommand = (tabId: string) => {
    const t = tabOrFirst(def, tabId);
    if (!tabBlocks(def, tabId).length) {
      flushSync(() => dropTab(t));
      return { tabId, deleted: true };
    }
    return decisions.run(async (prompt) => {
      const choice = await askToRemoveTab(prompt, t);
      if (choice === "cancel") return { tabId, deleted: false };
      flushSync(() => latestDropTab.current(t));
      return { tabId, deleted: true };
    });
  };
  const tabEditing: TabEditing = {
    add: addTab,
    addProblem: def.tabs.length >= MAX_REPORT_TABS ? TAB_LIMIT_MESSAGE : null,
    rename: renameTab,
    move: moveTab,
    remove: removeTab,
    menu: (t, at, rename) =>
      setMenu({
        ...at,
        label: `${t.name} tab actions`,
        sections: [
          {
            items: [
              { label: "Rename", onSelect: rename },
              { label: "Duplicate", onSelect: () => duplicateTab(t) },
              {
                label: "Move left",
                disabled: def.tabs[0]?.id === t.id,
                onSelect: () => moveTab(t, -1),
              },
              {
                label: "Move right",
                disabled: def.tabs.at(-1)?.id === t.id,
                onSelect: () => moveTab(t, 1),
              },
              {
                label: "Delete",
                danger: true,
                disabled: def.tabs.length === 1,
                onSelect: () => removeTab(t),
              },
            ],
          },
        ],
      }),
  };
  const problemTabs = new Set([
    ...refresh.errorTabs,
    ...problems.flatMap((p) => {
      const at = p.tabId ?? def.blocks.find((b) => b.id === p.blockId)?.tabId;
      return at ? [at] : [];
    }),
  ]);

  useReportEditorCommands(
    doc.active
      ? {
          docId: doc.id,
          draft: h.doc,
          revision: saved.revision,
          dirty,
          selection,
          problems,
          fields,
          model,
          kinds,
          dispatch,
          tabId: tab.id,
          selectTab: switchTab,
          removeTab: removeTabCommand,
          insert,
          duplicate,
          reportId,
          metadata: h.patchMeta,
          commit: h.commit,
          select: setSelected,
          zoom: setZoom,
          undo: h.undo,
          redo: h.redo,
          save: saveDraft,
          discard,
        }
      : null,
  );
  useReportViewCommands(
    doc.active
      ? {
          docId: doc.id,
          reportId,
          definition: def,
          tabId: tab.id,
          selectTab: switchTab,
          modelId: initial.model.id,
          model,
          qc,
          refresh: refresh.run,
          refreshView: refresh.view,
          canRefresh: refresh.canRefresh,
          zoom: setZoom,
        }
      : null,
  );

  const exporting = useReportExport({
    docId: doc.id,
    active: doc.active,
    reportId,
    title: name || initial.name,
    def,
    savedDef: saved.def,
    tabId: tab.id,
    model,
    modelId: initial.model.id,
    refreshView: refresh.view,
    qc,
    label,
    promptLabel,
    blockName: (block) => blockTitle(block, label),
    blocked: problems.length ? `Fix ${plural(problems.length, "problem")} first` : null,
    reading: false,
  });

  const openMenu = (block: Block, at: { x: number; y: number }, column?: string) => {
    const isMeasure = (id: string) => fields.get(id)?.role === "measure";
    const sections: MenuState["sections"] = [];
    if (column && block.type === "table")
      sections.push({
        heading: label(column),
        items: [
          {
            label: "Sort ascending",
            onSelect: () =>
              dispatch({
                type: "block",
                id: block.id,
                block: { ...block, sort: [{ field: column, dir: "asc" }] },
              }),
          },
          {
            label: "Sort descending",
            onSelect: () =>
              dispatch({
                type: "block",
                id: block.id,
                block: { ...block, sort: [{ field: column, dir: "desc" }] },
              }),
          },
          {
            label: "Move left",
            disabled: tableFields(block).indexOf(column) <= 0,
            onSelect: () =>
              dispatch({
                type: "block",
                id: block.id,
                block: moveInZone(block, "columns", column, -1),
              }),
          },
          {
            label: "Move right",
            disabled: tableFields(block).indexOf(column) >= block.columns.length - 1,
            onSelect: () =>
              dispatch({
                type: "block",
                id: block.id,
                block: moveInZone(block, "columns", column, 1),
              }),
          },
          {
            label: "Remove column",
            onSelect: () =>
              dispatch({
                type: "block",
                id: block.id,
                block: removeField(block, column, isMeasure(column)),
              }),
          },
        ],
      });
    if (isDataBlock(block)) addDataSections(sections, block, column, isMeasure);
    const others = def.tabs.filter((t) => t.id !== block.tabId);
    if (others.length)
      sections.push(
        {
          heading: "Move to tab",
          items: others.map((t) => ({ label: t.name, onSelect: () => moveBlock(block, t) })),
        },
        {
          heading: "Copy to tab",
          items: others.map((t) => ({
            label: t.name,
            onSelect: () => duplicate(block, false, t.id),
          })),
        },
      );
    sections.push({
      items: [
        { label: "Copy", onSelect: () => copyBlock(block) },
        { label: "Cut", onSelect: () => cutBlock(block) },
        {
          label: "Paste",
          onSelect: () => void pasteBlock(),
          disabled: !!nothingToPaste,
          hint: nothingToPaste ?? undefined,
        },
        { label: "Duplicate", onSelect: () => duplicate(block), disabled: !!limit },
        { label: "Bring to front", onSelect: () => dispatch({ type: "front", id: block.id }) },
        { label: "Send to back", onSelect: () => dispatch({ type: "back", id: block.id }) },
        { label: "Remove", danger: true, onSelect: () => remove(block) },
      ],
    });
    if (isDataBlock(block)) sections.push(exporting.blockMenu(block));
    setMenu({ ...at, label: `${blockTitle(block, label)} actions`, sections });
  };
  /** Aggregation and Turn into, which only data blocks have. */
  const addDataSections = (
    sections: MenuState["sections"],
    block: DataBlock,
    column: string | undefined,
    isMeasure: (id: string) => boolean,
  ) => {
    // Aggregations of the right-clicked measure, or of each measure in the block.
    for (const id of column ? [column] : blockFields(block).filter(isMeasure)) {
      const choices = aggregationChoices(block, id, fields, model);
      if (choices.length < 2) continue;
      sections.push({
        heading: `Aggregate ${label(id)} by`,
        items: choices.map((c) => ({
          label: c.name,
          checked: c.checked,
          disabled: !!c.disabled,
          onSelect: () => {
            const next = applyAggregation(block, id, c);
            if (next) dispatch({ type: "block", id: block.id, block: next });
          },
        })),
      });
    }
    // A KPI has no Turn into (kpi-tiles).
    if (block.type === "kpi") return;
    sections.push({
      heading: "Turn into",
      items: [
        ...QUICK_TURN_TARGETS.map((t) => ({
          label: t.label,
          checked: turnKey(block) === t.key,
          onSelect: () => applyTurn(block, t.to, fields, dispatch, notify, label),
        })),
        { label: "More charts…", onSelect: () => setChartPicker(block) },
      ],
    });
  };

  const canvasApi: CanvasApi = {
    def,
    tabId: tab.id,
    blocks: pageBlocks,
    limit,
    shown: shownDef,
    model,
    modelId: initial.model.id,
    fields,
    label,
    promptLabel,
    selected,
    part: selection?.part,
    select: setSelected,
    dispatch,
    notify,
    openMenu,
    scale,
  };

  const reportProblems = problems.filter((p) => p.filterId);
  const serverProblems =
    save.error instanceof ApiError && save.error.code === "invalid_report"
      ? save.error.problems
      : [];
  const needBlock = !sel ? "Select a block on the page" : null;
  // Blocks with no fields yet: the status bar counts them and a click selects the next one.
  const unset = def.blocks.filter(isUnset);
  const nextUnset = () => {
    const next = unset[(unset.findIndex((b) => b.id === selected) + 1) % unset.length];
    if (next) setSelected(next.id);
  };
  const nextProblem = () => {
    const ids = [...new Set(problems.map((p) => p.blockId).filter((x): x is string => !!x))];
    const next = ids[(ids.indexOf(selected ?? "") + 1) % ids.length];
    if (next) setSelected(next);
  };

  // Every field as a search command: Enter puts it on the page as a new table.
  const insertRef = useRef(insert);
  insertRef.current = insert;
  const fieldCommands: Command[] = useMemo(
    () =>
      [...fields.values()].map((f) => ({
        id: `field.${f.id}`,
        label: `Add ${f.label} as a new table`,
        icon: Table2,
        keywords: `field ${f.role}`,
        run: () => insertRef.current("table", [f.id]),
      })),
    [fields],
  );

  const tabs: RibbonTab[] = [
    {
      id: "home",
      label: "Home",
      groups: [
        {
          label: "Report",
          commands: [
            {
              id: "edit.save",
              label: "Save",
              icon: Save,
              accent: true,
              shortcut: "Ctrl+S",
              disabled: saveBlocked,
              run: () => void doSave(),
            },
            {
              id: "edit.undo",
              label: "Undo",
              icon: Undo2,
              shortcut: "Ctrl+Z",
              disabled: h.canUndo ? null : "Nothing to undo",
              run: h.undo,
            },
            {
              id: "edit.redo",
              label: "Redo",
              icon: Redo2,
              shortcut: "Ctrl+Shift+Z",
              disabled: h.canRedo ? null : "Nothing to redo",
              run: h.redo,
            },
            {
              id: "edit.paste",
              label: "Paste",
              icon: ClipboardPaste,
              shortcut: "Ctrl+V",
              disabled: nothingToPaste,
              run: () => void pasteBlock(),
            },
          ],
        },
        { label: "Data", commands: [refresh.command] },
        { label: "Export", commands: exporting.commands },
        {
          label: "Block",
          commands: [
            {
              id: "block.copy",
              label: "Copy",
              icon: ClipboardCopy,
              shortcut: "Ctrl+C",
              disabled: needBlock,
              run: () => sel && copyBlock(sel),
            },
            {
              id: "block.cut",
              label: "Cut",
              icon: Scissors,
              shortcut: "Ctrl+X",
              disabled: needBlock,
              run: () => sel && cutBlock(sel),
            },
            {
              id: "block.duplicate",
              label: "Duplicate",
              icon: Copy,
              disabled: needBlock ?? limit,
              run: () => sel && duplicate(sel),
            },
            {
              id: "block.front",
              label: "Bring to front",
              icon: ArrowUpToLine,
              disabled: needBlock,
              run: () => sel && dispatch({ type: "front", id: sel.id }),
            },
            {
              id: "block.back",
              label: "Send to back",
              icon: ArrowDownToLine,
              disabled: needBlock,
              run: () => sel && dispatch({ type: "back", id: sel.id }),
            },
            {
              id: "block.remove",
              label: "Remove",
              icon: Trash2,
              disabled: needBlock,
              run: () => sel && remove(sel),
            },
          ],
        },
      ],
    },
    {
      id: "insert",
      label: "Insert",
      groups: [
        {
          label: "Blocks",
          detail: `${pageBlocks.length} of ${MAX_TAB_BLOCKS} blocks on this tab`,
          commands: [
            {
              id: "insert.table",
              label: "Table",
              icon: Table2,
              disabled: limit,
              run: () => insert("table"),
              keywords: "new block",
            },
            {
              id: "insert.chart",
              label: "Chart",
              icon: BarChart3,
              disabled: limit,
              run: () => setChartPicker("insert"),
              keywords: "new block graph",
            },
            {
              id: "insert.crosstab",
              label: "Crosstab",
              icon: Grid3x3,
              disabled: limit,
              run: () => insert("crosstab"),
              keywords: "new block pivot",
            },
            {
              id: "insert.kpi",
              label: "KPI",
              icon: Gauge,
              disabled: limit,
              run: () => insert("kpi"),
              keywords: "new block tile headline number metric target",
            },
          ],
        },
        {
          label: "Content",
          commands: [
            {
              id: "insert.text",
              label: "Text",
              icon: Type,
              disabled: limit,
              run: () => insert("text"),
              keywords: "new block note markdown heading",
            },
            {
              id: "insert.image",
              label: "Image",
              icon: ImageIcon,
              disabled: limit,
              run: () => insert("image"),
              keywords: "new block logo picture upload",
            },
          ],
        },
        {
          label: "Tabs",
          detail: `${def.tabs.length} of ${MAX_REPORT_TABS} tabs`,
          commands: [
            {
              id: "insert.tab",
              label: "Tab",
              icon: PanelTop,
              disabled: def.tabs.length >= MAX_REPORT_TABS ? TAB_LIMIT_MESSAGE : null,
              run: addTab,
              keywords: "new page",
            },
            {
              id: "tab.duplicate",
              label: "Duplicate tab",
              icon: Copy,
              disabled: duplicateTabProblem(def, tab.id),
              run: () => duplicateTab(tab),
            },
            {
              id: "tab.remove",
              label: "Delete tab",
              icon: Trash2,
              disabled: def.tabs.length === 1 ? "A report keeps at least one tab" : null,
              run: () => removeTab(tab),
            },
          ],
        },
      ],
    },
    {
      id: "layout",
      label: "Layout",
      groups: [
        {
          label: "Page layout",
          segmented: true,
          commands: [
            {
              id: "layout.free",
              label: "Free-form",
              icon: Move,
              pressed: def.layout.mode === "free",
              run: () => dispatch({ type: "reportLayout", mode: "free" }),
              keywords: "layout",
            },
            {
              id: "layout.grid",
              label: "Grid",
              icon: LayoutGrid,
              pressed: def.layout.mode === "grid",
              run: () => dispatch({ type: "reportLayout", mode: "grid" }),
              keywords: "layout",
            },
          ],
        },
        {
          label: "Alignment",
          commands: [
            {
              id: "layout.snap",
              label: "Snap to grid",
              icon: Magnet,
              pressed: def.layout.mode === "free" && def.layout.snap,
              disabled: def.layout.mode === "free" ? null : "Grid layouts always snap",
              run: () => dispatch({ type: "reportLayout", snap: !def.layout.snap }),
            },
          ],
        },
      ],
    },
    {
      id: "view",
      label: "View",
      groups: [
        {
          label: "Panes",
          commands: [
            {
              id: "show.fields",
              label: "Fields pane",
              icon: PanelLeft,
              pressed: !panes.left.hidden,
              run: () => ws.setPane("left", { hidden: !panes.left.hidden }),
            },
            {
              id: "show.props",
              label: "Properties pane",
              icon: PanelRight,
              pressed: !panes.right.hidden,
              run: () => ws.setPane("right", { hidden: !panes.right.hidden }),
            },
            {
              id: "show.bottom",
              label: "History pane",
              icon: PanelBottom,
              pressed: !panes.bottom.hidden,
              run: () => ws.setPane("bottom", { hidden: !panes.bottom.hidden }),
            },
          ],
        },
      ],
    },
  ];

  const turnGroup = (b: DataBlock) => ({
    label: "Turn into",
    commands: [
      ...QUICK_TURN_TARGETS.map((t) => ({
        id: `turn.${t.key}`,
        label: t.label,
        icon: t.key === "table" ? Table2 : t.key === "crosstab" ? Grid3x3 : BarChart3,
        pressed: turnKey(b) === t.key,
        run: () => applyTurn(b, t.to, fields, dispatch, notify, label),
      })),
      {
        id: "turn.chartPicker",
        label: "More charts…",
        icon: BarChart3,
        run: () => setChartPicker(b),
      },
    ],
  });
  const contextual: Contextual | null = sel
    ? {
        label: "Selected block",
        tabs: [
          {
            id: `ctx.${sel.type}`,
            label: `${BLOCK_TYPE_LABEL[sel.type]} tools`,
            groups: [
              ...(isDataBlock(sel) && sel.type !== "kpi" ? [turnGroup(sel)] : []),
              {
                label: "Arrange",
                commands: [
                  {
                    id: "ctx.copy",
                    label: "Copy",
                    icon: ClipboardCopy,
                    run: () => copyBlock(sel),
                  },
                  { id: "ctx.cut", label: "Cut", icon: Scissors, run: () => cutBlock(sel) },
                  {
                    id: "ctx.duplicate",
                    label: "Duplicate",
                    icon: Copy,
                    disabled: limit,
                    run: () => duplicate(sel),
                  },
                  {
                    id: "ctx.front",
                    label: "Bring to front",
                    icon: ArrowUpToLine,
                    run: () => dispatch({ type: "front", id: sel.id }),
                  },
                  {
                    id: "ctx.back",
                    label: "Send to back",
                    icon: ArrowDownToLine,
                    run: () => dispatch({ type: "back", id: sel.id }),
                  },
                  { id: "ctx.remove", label: "Remove", icon: Trash2, run: () => remove(sel) },
                ],
              },
            ],
          },
        ],
      }
    : null;

  const editingModelCalc =
    editingCalc !== null && editingCalc !== "new" && calculationScope(editingCalc) === "model";
  return (
    <ReportCalculations.Provider value={calcs ?? []}>
      {editingCalc && (
        <CalculationEditor
          model={model}
          scope="report"
          others={calcs}
          kinds={kinds}
          initial={editingCalc === "new" ? undefined : editingCalc}
          readOnly={editingModelCalc}
          onSave={(c) => editCalculation(c.id, c)}
          onDelete={
            editingCalc === "new" || editingModelCalc
              ? undefined
              : () => editCalculation(editingCalc.id, null)
          }
          onClose={() => setEditingCalc(null)}
        />
      )}
      <DocRibbon tabs={tabs} contextual={contextual} mode={mode} extra={fieldCommands} />
      <DocSlot to="qat">
        <QatButton
          label="Save"
          shortcut="Ctrl+S"
          disabled={!!saveBlocked}
          onClick={() => void doSave()}
        >
          <Save />
        </QatButton>
        <QatButton label="Undo" shortcut="Ctrl+Z" disabled={!h.canUndo} onClick={h.undo}>
          <Undo2 />
        </QatButton>
        <QatButton label="Redo" shortcut="Ctrl+Shift+Z" disabled={!h.canRedo} onClick={h.redo}>
          <Redo2 />
        </QatButton>
      </DocSlot>
      <PaneSlot
        side="left"
        tabs={[
          {
            id: "fields",
            label: "Fields",
            count: fields.size,
            content: (
              <FieldTree
                definition={model}
                draggable
                stateKey={initial.model.id}
                sources={sources}
                calculations={calcs}
                problems={calcProblems}
                addCalculation={() => setEditingCalc("new")}
                onCalculation={(c) => setEditingCalc(c)}
              />
            ),
          },
          {
            id: "outline",
            label: "Outline",
            count: pageBlocks.length,
            content: pageBlocks.length ? (
              <Outline
                blocks={pageBlocks}
                selected={selected}
                part={selection?.part}
                label={label}
                select={setSelected}
                removeBlock={remove}
                setBlock={(b) => dispatch({ type: "block", id: b.id, block: b })}
                isMeasure={(id) => fields.get(id)?.role === "measure"}
              />
            ) : (
              <PaneEmpty>No blocks yet. Insert one, or drag a field onto the page.</PaneEmpty>
            ),
          },
        ]}
      />
      <PaneSlot
        side="right"
        tabs={[
          {
            id: "properties",
            label: "Properties",
            content: (
              <>
                <Breadcrumb block={sel} part={selection?.part} label={label} select={setSelected} />
                {sel && isDataBlock(sel) && selection?.part ? (
                  <PartProperties
                    key={`${sel.id}/${partKey(selection.part)}`}
                    block={sel}
                    part={selection.part}
                    model={model}
                    fields={fields}
                    label={label}
                    dispatch={dispatch}
                    select={setSelected}
                    notify={notify}
                  />
                ) : sel && !isDataBlock(sel) ? (
                  <ContentProperties
                    key={sel.id}
                    block={sel}
                    def={def}
                    reportId={reportId}
                    problems={problems.filter((p) => p.blockId === sel.id)}
                    dispatch={dispatch}
                    onDuplicate={() => duplicate(sel)}
                    onRemove={() => remove(sel)}
                  />
                ) : sel ? (
                  <BlockProperties
                    key={sel.id}
                    block={sel}
                    def={def}
                    model={model}
                    modelId={initial.model.id}
                    reportId={reportId}
                    fields={fields}
                    label={label}
                    problems={problems.filter((p) => p.blockId === sel.id)}
                    dispatch={dispatch}
                    notify={notify}
                    onDuplicate={() => duplicate(sel)}
                    onRemove={() => remove(sel)}
                  />
                ) : (
                  <div>
                    <PaneSection title="REPORT">
                      <div className="flex flex-col gap-2.5">
                        <Field label="Name" id={`${doc.id}-name`}>
                          <Input
                            id={`${doc.id}-name`}
                            aria-label="Report name"
                            value={name}
                            onChange={(e) => h.setMeta("name", e.target.value)}
                          />
                        </Field>
                        <Field label="Description" id={`${doc.id}-description`}>
                          <Input
                            id={`${doc.id}-description`}
                            aria-label="Description"
                            value={description}
                            onChange={(e) => h.setMeta("description", e.target.value)}
                          />
                        </Field>
                      </div>
                    </PaneSection>
                    <TabProperties
                      key={tab.id}
                      tab={tab}
                      dimensions={dimensions}
                      rename={(to) => renameTab(tab, to)}
                      dispatch={dispatch}
                      problems={problems.filter((p) => p.tabId === tab.id)}
                    />
                    <ReportProperties def={def} dispatch={dispatch} />
                  </div>
                )}
              </>
            ),
          },
        ]}
      />
      <Status
        items={[
          { text: plural(def.blocks.length, "block") },
          {
            text:
              def.layout.mode === "free" ? `Free-form${def.layout.snap ? " · snap" : ""}` : "Grid",
          },
          unset.length > 0 && {
            text: `${plural(unset.length, "block")} not set up yet`,
            tone: "warn",
            onClick: nextUnset,
            title: "Drag fields onto it, or add them in Properties",
          },
          problems.length > 0 && {
            text: `${plural(problems.length, "problem")}: ${problems[0]?.message ?? ""}`,
            tone: "bad",
            onClick: nextProblem,
            title: problems.map((p) => p.message).join("\n"),
          },
          {
            text: save.isPending
              ? "Saving…"
              : dirty
                ? "Unsaved changes"
                : `Saved · revision ${saved.revision}`,
            tone: save.isPending ? "busy" : dirty ? "warn" : "ok",
          },
          refresh.status,
        ]}
        zoom={{
          actual: zoom !== "fit",
          pct: Math.round(scale * 100),
          onChange: (actual) => setZoom(actual ? 1 : "fit"),
        }}
      />
      {refresh.error && <Alert className="mx-6 mt-3">{refresh.error}</Alert>}
      {exporting.panel && <div className="mx-6 mt-3 empty:hidden">{exporting.panel}</div>}
      {save.error && !(save.error instanceof ApiError && save.error.code === "stale_revision") && (
        <Alert className="mx-6 mt-3">
          {save.error instanceof ApiError ? save.error.message : "Couldn’t save the report"}
          {serverProblems.length > 0 && (
            <ul className="mt-1 list-disc pl-5 text-xs">
              {serverProblems.map((p) => (
                <li key={p.message}>{p.message}</li>
              ))}
            </ul>
          )}
        </Alert>
      )}
      <div className="shrink-0 border-b border-line bg-surface px-6 py-2">
        {/* Lined up with the page below it, at the same zoom width. */}
        <div className="mx-auto max-w-full" style={{ width: Math.round(PAGE_WIDTH * scale) }}>
          <FilterZone
            name="Report filters"
            timeZone={def.timeZone}
            filters={def.filters}
            model={model}
            modelId={initial.model.id}
            label={label}
            allowPrompt
            measures={[]}
            problems={new Map(reportProblems.map((p) => [p.filterId as string, p.message]))}
            onChange={(filters) => dispatch({ type: "filters", filters })}
          />
        </div>
      </div>
      <TabBar
        tabs={def.tabs}
        active={tab.id}
        onSelect={switchTab}
        errors={problemTabs}
        panelId={panelId}
        edit={tabEditing}
        className="shrink-0 bg-surface px-6"
      />
      <div
        ref={page}
        onPointerDownCapture={(e) => {
          // A value being typed in a pane is kept before a click here changes the selection.
          const typing = document.activeElement;
          if (
            (typing instanceof HTMLInputElement || typing instanceof HTMLTextAreaElement) &&
            !e.currentTarget.contains(typing)
          )
            flushSync(() => typing.blur());
        }}
        id={panelId}
        role="tabpanel"
        aria-labelledby={`${panelId}-${tab.id}`}
        className="min-h-0 min-w-0 flex-1 overflow-auto bg-canvas px-6 py-5"
      >
        <div className="mx-auto w-fit">
          <ImageReport.Provider value={reportId}>
            <ReportRefreshView.Provider value={refresh.view}>
              <ViewPeriodsProvider
                generation={publication?.generation ?? null}
                published={publishedPeriods}
                active={activePeriods}
                recalculate={refresh.run}
              >
                {tab.section ? (
                  <SectionedCanvas key={tab.id} api={canvasApi} section={tab.section} />
                ) : (
                  <Canvas api={canvasApi} />
                )}
              </ViewPeriodsProvider>
            </ReportRefreshView.Provider>
          </ImageReport.Provider>
        </div>
      </div>

      <div
        role="status"
        aria-live="polite"
        className={cn(
          "pointer-events-none fixed bottom-10 left-1/2 z-40 -translate-x-1/2 px-3 py-1.5 text-[13px] shadow-[0_6px_20px_rgb(0_0_0/0.2)] transition-opacity",
          notice && doc.active ? "opacity-100" : "opacity-0",
          notice?.tone === "error" ? "bg-bad text-white" : "bg-title text-title-fg",
        )}
      >
        {doc.active ? notice?.text : null}
      </div>
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
      {chartPicker && (
        <ChartPicker
          title={chartPicker === "insert" ? "Insert chart" : "Turn into chart"}
          active={
            chartPicker !== "insert" && chartPicker.type === "chart" ? chartPicker.chart : undefined
          }
          select={(chart) => {
            if (chartPicker === "insert") insert("chart", undefined, false, chart);
            else applyTurn(chartPicker, { type: "chart", chart }, fields, dispatch, notify, label);
            setChartPicker(null);
          }}
          onClose={() => setChartPicker(null)}
        />
      )}
    </ReportCalculations.Provider>
  );
}
