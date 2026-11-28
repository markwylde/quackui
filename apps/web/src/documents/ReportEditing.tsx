import {
  BLOCK_LIMIT_MESSAGE,
  blockFields,
  calculationEdit,
  calculationScope,
  dropUnsuitedFormatting,
  newBlock,
  nextId,
  type Part,
  partField,
  partKey,
  placeNew,
  type Action as ReportAction,
  reduce,
  reportFieldIndex,
  tableFields,
  validateReport,
} from "@quackui/report";
import {
  type Block,
  type BlockType,
  type Calculation,
  type ChartTemplateId,
  defaultChartConfig,
  MAX_REPORT_BLOCKS,
  type ModelDefinition,
  PAGE_WIDTH,
  type ReportDetail,
  type VersionSource,
} from "@quackui/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDownToLine,
  ArrowUpToLine,
  BarChart3,
  Copy,
  Grid3x3,
  LayoutGrid,
  Magnet,
  Move,
  PanelBottom,
  PanelLeft,
  PanelRight,
  Redo2,
  Save,
  Table2,
  Trash2,
  Undo2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { CommandError } from "@/browser/commands";
import { useDecisions } from "@/browser/decisions";
import { useReportEditorCommands, useReportViewCommands } from "@/browser/report";
import { CalculationEditor } from "@/components/model/CalculationEditor";
import { FieldTree } from "@/components/model/FieldTree";
import { aggregationChoices, applyAggregation } from "@/components/report/aggregation";
import { BLOCK_TYPE_LABEL, blockTitle } from "@/components/report/BlockView";
import { ReportCalculations } from "@/components/report/calculations-context";
import { Canvas, type CanvasApi } from "@/components/report/canvas/Canvas";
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
import { ChartPicker } from "@/components/report/charts/ChartPicker";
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
}: {
  initial: ReportDetail;
  model: ModelDefinition;
  modelVersion: number;
  publication: RefreshPublication | null;
  setPublication: (publication: RefreshPublication) => void;
  sources?: VersionSource[];
  mode: ModeControl;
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
  const [chartPicker, setChartPicker] = useState<"insert" | Block | null>(null);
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
  const prune = (blocks: Block[], index: typeof fields) => {
    const lost = new Set<string>();
    const kept = blocks.map((b) => {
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
    if (a.type !== "block") return h.dispatch(a);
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
  const full = def.blocks.length >= MAX_REPORT_BLOCKS;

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
  const keys = useRef({ undo: h.undo, redo: h.redo, save: doSave });
  keys.current = { undo: h.undo, redo: h.redo, save: doSave };
  useEffect(() => {
    if (!doc.active) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k === "s") {
        e.preventDefault();
        // A value still being typed is part of what's saved.
        const typing = document.activeElement;
        if (typing instanceof HTMLInputElement) {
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
  const duplicate = (b: Block, keepSelection = false) => {
    if (full) {
      notify(BLOCK_LIMIT_MESSAGE, "error");
      return;
    }
    const newId = nextId(
      "b",
      def.blocks.map((x) => x.id),
    );
    dispatch({ type: "duplicate", id: b.id, newId, layout: duplicateLayout(b, def.layout.mode) });
    if (!keepSelection) setSelected(newId);
    return newId;
  };
  const insert = (
    type: BlockType,
    columns?: string[],
    keepSelection = false,
    chart: ChartTemplateId = "column",
  ) => {
    if (full) {
      notify(BLOCK_LIMIT_MESSAGE, "error");
      return;
    }
    const id = nextId(
      "b",
      def.blocks.map((b) => b.id),
    );
    const layout = placeNew(
      def.blocks.map((b) => b.layout),
      type,
      def.layout.mode,
      def.layout.snap,
    );
    const block = newBlock(type, id, layout);
    dispatch({
      type: "place",
      block:
        columns && block.type === "table"
          ? { ...block, columns: columns.map((field) => ({ field })) }
          : block.type === "chart"
            ? { ...block, chart, chartConfig: defaultChartConfig() }
            : block,
    });
    if (!keepSelection) setSelected(id);
    notify(
      columns
        ? `New table with ${columns.map(label).join(", ")}`
        : `New ${BLOCK_TYPE_LABEL[type].toLowerCase()}: drag fields onto it`,
    );
    return id;
  };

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
          insert,
          duplicate,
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
          definition: def,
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
    // Aggregations of the right-clicked measure, or of each measure in the block.
    for (const id of column
      ? [column]
      : blockFields(block).filter((x) => fields.get(x)?.role === "measure")) {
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
    sections.push({
      items: [
        { label: "Duplicate", onSelect: () => duplicate(block), disabled: full },
        { label: "Bring to front", onSelect: () => dispatch({ type: "front", id: block.id }) },
        { label: "Send to back", onSelect: () => dispatch({ type: "back", id: block.id }) },
        { label: "Remove", danger: true, onSelect: () => remove(block) },
      ],
    });
    sections.push(exporting.blockMenu(block));
    setMenu({ ...at, label: `${blockTitle(block, label)} actions`, sections });
  };

  const canvasApi: CanvasApi = {
    def,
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
  const unset = def.blocks.filter((b) => blockFields(b).length === 0);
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
          ],
        },
        { label: "Data", commands: [refresh.command] },
        { label: "Export", commands: exporting.commands },
        {
          label: "Block",
          commands: [
            {
              id: "block.duplicate",
              label: "Duplicate",
              icon: Copy,
              disabled: needBlock ?? (full ? BLOCK_LIMIT_MESSAGE : null),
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
          detail: `${def.blocks.length} of ${MAX_REPORT_BLOCKS} blocks`,
          commands: [
            {
              id: "insert.table",
              label: "Table",
              icon: Table2,
              disabled: full ? BLOCK_LIMIT_MESSAGE : null,
              run: () => insert("table"),
              keywords: "new block",
            },
            {
              id: "insert.chart",
              label: "Chart",
              icon: BarChart3,
              disabled: full ? BLOCK_LIMIT_MESSAGE : null,
              run: () => setChartPicker("insert"),
              keywords: "new block graph",
            },
            {
              id: "insert.crosstab",
              label: "Crosstab",
              icon: Grid3x3,
              disabled: full ? BLOCK_LIMIT_MESSAGE : null,
              run: () => insert("crosstab"),
              keywords: "new block pivot",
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

  const contextual: Contextual | null = sel
    ? {
        label: "Selected block",
        tabs: [
          {
            id: `ctx.${sel.type}`,
            label: `${BLOCK_TYPE_LABEL[sel.type]} tools`,
            groups: [
              {
                label: "Turn into",
                commands: [
                  ...QUICK_TURN_TARGETS.map((t) => ({
                    id: `turn.${t.key}`,
                    label: t.label,
                    icon: t.key === "table" ? Table2 : t.key === "crosstab" ? Grid3x3 : BarChart3,
                    pressed: turnKey(sel) === t.key,
                    run: () => applyTurn(sel, t.to, fields, dispatch, notify, label),
                  })),
                  {
                    id: "turn.chartPicker",
                    label: "More charts…",
                    icon: BarChart3,
                    run: () => setChartPicker(sel),
                  },
                ],
              },
              {
                label: "Arrange",
                commands: [
                  {
                    id: "ctx.duplicate",
                    label: "Duplicate",
                    icon: Copy,
                    disabled: full ? BLOCK_LIMIT_MESSAGE : null,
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
            count: def.blocks.length,
            content: def.blocks.length ? (
              <Outline
                blocks={def.blocks}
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
                {sel && selection?.part ? (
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
                ) : sel ? (
                  <BlockProperties
                    key={sel.id}
                    block={sel}
                    def={def}
                    model={model}
                    modelId={initial.model.id}
                    fields={fields}
                    label={label}
                    problems={problems.filter((p) => p.blockId === sel.id)}
                    dispatch={dispatch}
                    notify={notify}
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
      <div ref={page} className="min-h-0 min-w-0 flex-1 overflow-auto bg-canvas px-6 py-5">
        <div className="mx-auto w-fit">
          <ReportRefreshView.Provider value={refresh.view}>
            <ViewPeriodsProvider
              generation={publication?.generation ?? null}
              published={publishedPeriods}
              active={activePeriods}
              recalculate={refresh.run}
            >
              <Canvas api={canvasApi} />
            </ViewPeriodsProvider>
          </ReportRefreshView.Provider>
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
