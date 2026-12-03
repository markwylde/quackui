import { kindOfType, type SourceCatalogs, validate } from "@quackui/catalog/validate";
import { baseId, referencedIds } from "@quackui/formula";
import {
  AGGREGATIONS,
  aggregationsFor,
  type BindingStamp,
  CALC_LIMITS,
  type Calculation,
  type Catalog,
  DIMENSION_KINDS,
  type Dimension,
  dimensionId,
  formatFits,
  type Inference,
  type InferenceSuggestion,
  type Measure,
  type ModelDefinition,
  mergeModelDrafts,
  modelItems,
  modelItemTables,
  type Overlap,
  type Problem,
  type SourceChange,
  semanticItemKey,
  TABLE_ROLES,
} from "@quackui/shared";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDownToLine,
  Check,
  CircleAlert,
  GitMerge,
  Hash,
  Layers,
  type LucideIcon,
  PanelRight,
  RefreshCw,
  Save,
  SquareFunction,
  Table2,
  Tag,
  Trash2,
} from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { CommandError } from "@/browser/commands";
import { useModelCommands } from "@/browser/model";
import { OverlapAlert, overlapsOf } from "@/components/access/RowSecurityDialog";
import { AddPanel, SourcesPanel } from "@/components/model/AddPanels";
import { CalculationEditor } from "@/components/model/CalculationEditor";
import { catalogColumns, removeAlias, removeTable } from "@/components/model/edit";
import { FormatControl, formatKindsFor } from "@/components/report/FormatControl";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ApiError, api } from "@/lib/api";
import { MODELS_KEY, SOURCES_KEY } from "@/lib/keys";
import { cn } from "@/lib/utils";
import { useDocGuard } from "@/shell/guard";
import { Cell, type Column, DataGrid } from "@/shell/ListPreview";
import { PaneEmpty, PaneSection, PaneSlot } from "@/shell/Pane";
import { DocRibbon, type ModeControl, type RibbonTab } from "@/shell/Ribbon";
import { Status } from "@/shell/Status";
import { DocSlot, useDoc } from "@/shell/slots";
import { QatButton } from "@/shell/TitleBar";
import { useWorkspace, useWorkspaceState } from "@/shell/workspace";
import { type MergeChoices, ModelMergeReview } from "./ModelMergeReview";
import {
  type Draft,
  draftFromVersion,
  type FieldReplacement,
  type ModelEditSession,
  repairField,
  sameBinding,
} from "./modelSession";

export type { Draft } from "./modelSession";

/**
 * The review document for a new model draft or a model in Editing: every item in one list, the
 * ones QuackUI wasn't sure about first; the selected item's properties on the right; F8 to move
 * to the next item to check.
 */

type Kind = "tables" | "dimensions" | "measures" | "joins" | "hierarchies";
type Filter = "check" | "all" | Kind;
const KINDS: Kind[] = ["tables", "dimensions", "measures", "joins", "hierarchies"];
const KIND_LABEL: Record<Kind, string> = {
  tables: "Tables",
  dimensions: "Dimensions",
  measures: "Measures",
  joins: "Joins",
  hierarchies: "Hierarchies",
};
const KIND_ONE: Record<Kind, string> = {
  tables: "table",
  dimensions: "dimension",
  measures: "measure",
  joins: "join",
  hierarchies: "hierarchy",
};
const KIND_ICON: Record<Kind, LucideIcon> = {
  tables: Table2,
  dimensions: Tag,
  measures: Hash,
  joins: GitMerge,
  hierarchies: Layers,
};

type Item = { id: string; kind: Kind; label: string; where: string; inference?: Inference };

const reviewedBy = (reason: string): Inference => ({ confidence: "sure", reason, reviewed: true });
const reviewed = (inf?: Inference) => (inf ? { ...inf, reviewed: true } : undefined);

function itemsOf(def: ModelDefinition): Item[] {
  const label = (id: string) =>
    [...def.dimensions, ...def.measures].find((x) => x.id === id)?.label ?? id;
  return [
    ...def.tables.map((t) => ({
      id: t.id,
      kind: "tables" as const,
      label: t.label,
      where: `${t.ref.alias}.${t.ref.table} · ${t.role}`,
      inference: t.inference,
    })),
    ...def.dimensions.map((d) => ({
      id: d.id,
      kind: "dimensions" as const,
      label: d.label,
      where: `${d.table.table}.${d.column} · ${d.kind}`,
      inference: d.inference,
    })),
    ...def.measures.map((m) => ({
      id: m.id,
      kind: "measures" as const,
      label: m.label,
      where: `${m.aggregation}(${m.column === null ? "*" : `${m.table.table}.${m.column}`})`,
      inference: m.inference,
    })),
    ...def.joins.map((j) => ({
      id: j.id,
      kind: "joins" as const,
      label: `${j.from.table.table} → ${j.to.table.table}`,
      where: `${j.from.columns.join(", ")} → ${j.to.columns.join(", ")}`,
      inference: j.inference,
    })),
    ...def.hierarchies.map((h) => ({
      id: h.id,
      kind: "hierarchies" as const,
      label: h.label,
      where: h.levels.map(label).join(" › "),
      inference: h.inference,
    })),
  ];
}

const toCheck = (i: Item) => i.inference?.confidence === "unsure" && !i.inference.reviewed;

function suggestionDefinition(
  def: ModelDefinition,
  suggestion: InferenceSuggestion,
): ModelDefinition {
  return { ...def, [suggestion.kind]: [...def[suggestion.kind], suggestion.item] };
}

/** Rule dimensions a save would rebind, when that is the only conflict (D9). */
function ruleRebinds(e: unknown): string[] | null {
  if (!(e instanceof ApiError) || e.code !== "row_rule_conflict") return null;
  const d = e.details as
    | { removed?: { dimension: string }[]; changed?: { dimension: string }[] }
    | undefined;
  if (d?.removed?.length || !d?.changed?.length) return null;
  return d.changed.map((c) => c.dimension);
}

export function ModelEditor({
  initial,
  onSaved,
  mode,
}: {
  initial: Draft;
  onSaved: (modelId: string) => void;
  mode?: ModeControl;
}) {
  const doc = useDoc();
  const ws = useWorkspace();
  const qc = useQueryClient();
  const panes = useWorkspaceState((s) => s.panes);
  const [session, setSession] = useState<ModelEditSession>(() => {
    const stored = ws.find(doc.id)?.data as Draft | ModelEditSession | undefined;
    return stored && "draft" in stored ? stored : { base: initial, draft: initial };
  });
  const { base, draft } = session;
  const initialSession = useRef(session);
  const revision = useRef(0);
  const mounted = useRef(false);
  const currentVersion = useRef(initial.expectedVersion);
  useLayoutEffect(() => {
    currentVersion.current = initial.expectedVersion;
  }, [initial.expectedVersion]);
  useLayoutEffect(() => {
    mounted.current = true;
    ws.setData(doc.id, initialSession.current);
    return () => {
      mounted.current = false;
      revision.current++;
    };
  }, [doc.id, ws]);
  const commit = (next: Draft, nextBase = base) => {
    const updated = { base: nextBase, draft: next };
    revision.current++;
    ws.setData(doc.id, updated);
    setSession(updated);
  };
  const def = draft.definition;
  const [filter, setFilter] = useState<Filter>("check");
  const [selected, setSelected] = useState<string | null>(null);
  const [rightTab, setRightTab] = useState("properties");
  const [editingCalc, setEditingCalc] = useState<Calculation | "new" | null>(null);
  const [serverProblems, setServerProblems] = useState<Problem[]>([]);
  const [sourceConflict, setSourceConflict] = useState<SourceChange[]>([]);
  const [versionConflict, setVersionConflict] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [reviewMessage, setReviewMessage] = useState<{ error?: boolean; text: string }>();
  const [merge, setMerge] = useState<{ published: Draft; choices: MergeChoices }>();

  const catalogQueries = useQueries({
    queries: draft.sources.map((b) => ({
      queryKey: ["source", b.sourceId],
      queryFn: () => api.getSource(b.sourceId),
    })),
  });
  const catalogs: SourceCatalogs | null = useMemo(() => {
    const out: SourceCatalogs = {};
    for (const [i, b] of draft.sources.entries()) {
      const d = catalogQueries[i]?.data;
      if (!d?.catalog) return null;
      // Only admins edit models, and admins always get row counts (row-level security D10).
      out[b.alias] = { catalog: d.catalog as Catalog, stats: d.stats };
    }
    return out;
  }, [draft.sources, catalogQueries]);
  const allSources = useQuery({ queryKey: SOURCES_KEY, queryFn: api.listSources });
  const setDraft = (next: Draft) => {
    setMerge(undefined);
    const removed = draft.sources.filter((old) => !next.sources.some((b) => sameBinding(old, b)));
    const added = next.sources.filter((b) => !draft.sources.some((old) => sameBinding(old, b)));
    if (removed.length || added.length) {
      let definition = next.definition;
      if (removed.length && definition === def) {
        definition = removed.reduce((result, old) => removeAlias(result, old.alias), def);
      } else if (removed.length) {
        // Browser commands may supply their own definition for the newly attached binding.
        const oldIds = new Set(
          modelItems(def)
            .filter((entry) =>
              modelItemTables(entry, def).some((ref) => removed.some((b) => b.alias === ref.alias)),
            )
            .map((entry) => entry.item.id),
        );
        const kept = (item: { id: string }) => !oldIds.has(item.id);
        definition = {
          ...definition,
          tables: definition.tables.filter(kept),
          dimensions: definition.dimensions.filter(kept),
          measures: definition.measures.filter(kept),
          joins: definition.joins.filter(kept),
          hierarchies: definition.hierarchies.filter(kept),
        };
      }
      const stamps = (draft.stamps ?? []).filter((stamp) =>
        next.sources.some((b) => sameBinding(stamp, b)),
      );
      for (const binding of added) {
        const listed = allSources.data?.sources.find((s) => s.id === binding.sourceId);
        const cached = qc.getQueryData<Awaited<ReturnType<typeof api.getSource>>>([
          "source",
          binding.sourceId,
        ])?.source;
        const source = cached ?? listed;
        if (source?.status === "ready" && source.fingerprint)
          stamps.push({ ...binding, fingerprint: source.fingerprint });
      }
      next = { ...next, definition, stamps, suggestions: [] };
      setSourceConflict((current) =>
        current.filter((changed) => next.sources.some((b) => sameBinding(changed, b))),
      );
    }
    if (next.definition !== def) {
      const ids = new Set(modelItems(next.definition).map(({ item }) => item.id));
      const review = next.review;
      if (review && !removed.length) {
        const previous = new Set(modelItems(def).map(({ item }) => item.id));
        const dismissed = review.offered
          .filter((entry) => entry.itemId && previous.has(entry.itemId) && !ids.has(entry.itemId))
          .map((entry) => entry.key);
        next = {
          ...next,
          review: { ...review, dismissed: [...new Set([...review.dismissed, ...dismissed])] },
        };
      }
      setServerProblems([]);
    }
    commit(next);
  };
  const problems = useMemo(() => (catalogs ? validate(def, catalogs) : []), [def, catalogs]);
  const fixes = [
    ...new Map(
      [...problems, ...serverProblems]
        .filter((p) => p.code !== "unreviewed")
        .map((p) => [JSON.stringify([p.code, p.itemId, p.message]), p]),
    ).values(),
  ];
  const problemsFor = (id: string) => fixes.filter((p) => p.itemId === id).map((p) => p.message);
  const items = useMemo(() => itemsOf(def), [def]);
  const checking = items.filter(toCheck);
  // Items with problems sort with those to check: both need the admin.
  const attention = items.filter((i) => toCheck(i) || fixes.some((p) => p.itemId === i.id));
  const shown =
    filter === "check"
      ? attention
      : filter === "all"
        ? items
        : items.filter((i) => i.kind === filter);
  const current = items.find((i) => i.id === selected) ?? null;
  const suggestions = useMemo(() => {
    const keyOf = (item: Parameters<typeof semanticItemKey>[0]) =>
      semanticItemKey(item, def, draft.sources);
    const present = new Set(modelItems(def).map(keyOf));
    return draft.suggestions?.filter((suggestion) => !present.has(keyOf(suggestion))) ?? [];
  }, [def, draft.sources, draft.suggestions]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(base) || !draft.modelId;
  const hasNewVersion =
    !!draft.modelId &&
    initial.expectedVersion !== draft.expectedVersion &&
    (initial.expectedVersion ?? 0) > (draft.expectedVersion ?? 0);
  const needsVersionMerge = versionConflict || hasNewVersion;
  const mergeInput = (value: Draft) => ({ ...value, stamps: value.stamps ?? [] });
  const mergeResult =
    merge &&
    mergeModelDrafts(
      mergeInput(base),
      mergeInput(draft),
      mergeInput(merge.published),
      merge.choices,
    );
  const unreviewedSources = draft.sources.filter(
    (binding) => !draft.stamps?.some((stamp) => sameBinding(stamp, binding)),
  );
  const sourcesToReview = draft.sources.filter((binding, i) => {
    const stamp = draft.stamps?.find((entry) => sameBinding(entry, binding));
    const query = catalogQueries[i];
    const source = query?.data?.source;
    return (
      !stamp ||
      query?.isError ||
      (source && source.status !== "ready") ||
      (source?.fingerprint && source.fingerprint !== stamp.fingerprint) ||
      sourceConflict.some((changed) => sameBinding(changed, binding))
    );
  });

  const handleConflict = (error: ApiError) => {
    if (error.code === "model_version_conflict") setVersionConflict(true);
    if (error.code === "source_conflict") {
      const { changes } = (error.details ?? {}) as { changes?: SourceChange[] };
      setSourceConflict(
        changes?.length
          ? changes
          : draft.sources.map((b) => ({
              ...b,
              reason: "schema_changed",
            })),
      );
      setFilter("check");
      for (const { sourceId } of changes ?? draft.sources)
        void qc.invalidateQueries({ queryKey: ["source", sourceId], exact: true });
    }
  };

  const verifyCatalogs = async (stamps?: BindingStamp[]) => {
    const requests = new Map<string, ReturnType<typeof api.getSource>>();
    const fetchCatalog = async (sourceId: string) => {
      const queryKey = ["source", sourceId];
      await qc.cancelQueries({ queryKey, exact: true });
      await qc.invalidateQueries({ queryKey, exact: true, refetchType: "none" });
      return qc.fetchQuery({ queryKey, queryFn: () => api.getSource(sourceId) });
    };
    const fresh = await Promise.all(
      draft.sources.map(async (binding) => {
        const request = requests.get(binding.sourceId) ?? fetchCatalog(binding.sourceId);
        requests.set(binding.sourceId, request);
        const { source, catalog } = await request.catch((error: unknown) => {
          const reason = error instanceof Error ? error.message : "Catalog unavailable";
          throw new Error(`Couldn’t read source ${binding.alias}. ${reason}`);
        });
        if (source.status !== "ready" || !source.fingerprint || !catalog)
          throw new Error(
            `Source ${binding.alias} is ${source.status}. Try again when it is ready.`,
          );
        const stamp = { ...binding, fingerprint: source.fingerprint };
        if (
          stamps &&
          !stamps.some(
            (expected) =>
              sameBinding(expected, stamp) && expected.fingerprint === stamp.fingerprint,
          )
        )
          throw new Error(`Source ${binding.alias} changed during review. Review it again.`);
        return stamp;
      }),
    );
    if (stamps && stamps.length !== fresh.length)
      throw new Error("The reviewed source bindings changed. Review them again.");
    return fresh;
  };

  const reviewSources = async (infer: boolean) => {
    if (reviewing || needsVersionMerge) return;
    setReviewing(true);
    setReviewMessage(undefined);
    const started = revision.current;
    const version = currentVersion.current;
    const active = () =>
      mounted.current && !!ws.find(doc.id) && (!mode || ws.find(doc.id)?.mode === "edit");
    const stillCurrent = () =>
      active() && started === revision.current && version === currentVersion.current;
    const superseded = () => {
      if (active())
        setReviewMessage({ text: "The draft changed during review. Run the review again." });
    };
    try {
      const proposal = infer
        ? await api.refreshModel({
            sources: draft.sources,
            previousSources: draft.sources,
            definition: def,
            review: draft.review,
            base:
              draft.modelId && draft.expectedVersion
                ? { modelId: draft.modelId, expectedVersion: draft.expectedVersion }
                : undefined,
          })
        : undefined;
      if (!stillCurrent()) {
        superseded();
        return;
      }
      const stamps = await verifyCatalogs(proposal?.stamps);
      if (!stillCurrent()) {
        superseded();
        return;
      }
      if (proposal) {
        commit({
          ...draft,
          definition: proposal.definition,
          review: proposal.review,
          suggestions: proposal.suggestions,
          stamps,
        });
        const added = itemsOf(proposal.definition).filter(
          (item) => !items.some((old) => old.id === item.id),
        );
        setReviewMessage({
          text: added.length
            ? `Re-inference added ${added.length} ${added.length === 1 ? "item" : "items"} to the draft.`
            : "Re-inference reviewed the latest schema.",
        });
        setServerProblems(proposal.problems);
      } else {
        commit({
          ...draft,
          stamps: stamps.map((stamp) =>
            sourcesToReview.some((b) => sameBinding(stamp, b))
              ? stamp
              : (draft.stamps?.find((entry) => sameBinding(entry, stamp)) ?? stamp),
          ),
        });
        setServerProblems([]);
        setReviewMessage({
          text: "Updated schema reviewed. Resolve any remaining problems before saving.",
        });
      }
      setSourceConflict([]);
      save.reset();
      setFilter("check");
    } catch (error) {
      if (!stillCurrent()) {
        superseded();
        return;
      }
      if (error instanceof ApiError) handleConflict(error);
      setReviewMessage({
        error: true,
        text:
          error instanceof ApiError && error.problems.length
            ? error.problems.map((problem) => problem.message).join(" ")
            : error instanceof Error
              ? error.message
              : "Couldn’t review the sources",
      });
    } finally {
      if (mounted.current) setReviewing(false);
    }
  };

  const reconcileVersion = async (discard: boolean) => {
    if (!draft.modelId || reviewing) return;
    setReviewing(true);
    setReviewMessage(undefined);
    const started = revision.current;
    try {
      const queryKey = ["model", draft.modelId];
      await qc.cancelQueries({ queryKey, exact: true });
      await qc.invalidateQueries({ queryKey, exact: true, refetchType: "none" });
      const published = draftFromVersion(
        await qc.fetchQuery({
          queryKey,
          queryFn: () => api.getModel(draft.modelId as string),
        }),
      );
      if (!mounted.current || started !== revision.current) return;
      if (!discard && (published.expectedVersion ?? 0) <= (draft.expectedVersion ?? 0)) {
        setReviewMessage({ error: true, text: "The latest version is unavailable. Try again." });
        return;
      }
      if (discard) {
        commit(published, published);
        ws.setData(doc.id, undefined);
        setVersionConflict(false);
        setSourceConflict([]);
        setServerProblems([]);
        save.reset();
      }
      setMerge(discard ? undefined : { published, choices: {} });
    } catch (error) {
      if (mounted.current && started === revision.current)
        setReviewMessage({
          error: true,
          text: error instanceof Error ? error.message : "Couldn’t load the latest version",
        });
    } finally {
      if (mounted.current) setReviewing(false);
    }
  };

  const applyMerge = () => {
    if (!merge || !mergeResult || mergeResult.conflicts.length) return;
    const { draft: merged, unreviewedSources } = mergeResult;
    commit(
      {
        ...merge.published,
        ...merged,
        description: merged.description ?? "",
        stamps: merged.stamps.filter(
          (stamp) => !unreviewedSources.some((b) => sameBinding(stamp, b)),
        ),
        suggestions: [],
      },
      merge.published,
    );
    setMerge(undefined);
    setVersionConflict(false);
    setSourceConflict([]);
    setServerProblems([]);
    setFilter("check");
    setReviewMessage({
      text: "Your edits were applied to the latest version. Review the draft before saving.",
    });
    save.reset();
  };

  const setDef = (next: ModelDefinition) => setDraft({ ...draft, definition: next });
  const markReviewed = <X extends { id: string; inference?: Inference }>(
    xs: X[],
    id: string,
  ): X[] =>
    xs.map((x) =>
      x.id === id && x.inference ? { ...x, inference: { ...x.inference, reviewed: true } } : x,
    );
  const accept = (id: string) =>
    setDef({
      ...def,
      tables: markReviewed(def.tables, id),
      dimensions: markReviewed(def.dimensions, id),
      measures: markReviewed(def.measures, id),
      joins: markReviewed(def.joins, id),
      hierarchies: markReviewed(def.hierarchies, id),
    });
  const remove = (item: Item) => {
    if (item.kind === "tables") setDef(removeTable(def, item.id));
    else if (item.kind === "dimensions")
      setDef({
        ...def,
        dimensions: def.dimensions.filter((d) => d.id !== item.id),
        hierarchies: def.hierarchies.filter((h) => !h.levels.includes(item.id)),
      });
    else
      setDef({
        ...def,
        [item.kind]: (def[item.kind] as { id: string }[]).filter((x) => x.id !== item.id),
      });
    setSelected(null);
  };
  const applySuggestion = (suggestion: InferenceSuggestion) => {
    if (!draft.review) return;
    const { key, item } = suggestion;
    setDraft({
      ...draft,
      definition: suggestionDefinition(def, suggestion),
      review: {
        ...draft.review,
        dismissed: draft.review.dismissed.filter((entry) => entry !== key),
        offered: draft.review.offered.map((entry) =>
          entry.key === key ? { key, itemId: item.id } : entry,
        ),
      },
    });
    setSelected(item.id);
    setRightTab("properties");
  };
  const suggestionRow = (suggestion: InferenceSuggestion, dismissed: boolean) => {
    const { key, item, kind } = suggestion;
    const label =
      "label" in item ? item.label : `${item.from.table.table} → ${item.to.table.table}`;
    const issues = catalogs
      ? validate(suggestionDefinition(def, suggestion), catalogs).filter(
          (problem) => problem.itemId === item.id && problem.code !== "unreviewed",
        )
      : (suggestion.problems ?? []);
    return (
      <li
        key={key}
        className="flex flex-wrap items-start gap-2 border-b border-line px-3 py-2 last:border-0"
      >
        <div className="min-w-40 flex-1">
          <p className="font-medium">
            {label} <span className="font-normal text-fg-3">· {KIND_ONE[kind]}</span>
          </p>
          {item.inference?.reason && <p className="text-fg-3">{item.inference.reason}</p>}
          {issues.map((problem) => (
            <p className="text-bad" key={problem.message}>
              {problem.message}
            </p>
          ))}
        </div>
        <Button
          size="sm"
          variant="outline"
          aria-label={`${dismissed ? "Restore" : "Add"} ${label}`}
          disabled={!catalogs || !!issues.length}
          onClick={() => applySuggestion(suggestion)}
        >
          {dismissed ? "Restore" : "Add"}
        </Button>
        {!dismissed && (
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Dismiss ${label}`}
            onClick={() => {
              if (draft.review)
                commit({
                  ...draft,
                  review: {
                    ...draft.review,
                    dismissed: [...draft.review.dismissed, key],
                  },
                });
            }}
          >
            Dismiss
          </Button>
        )}
      </li>
    );
  };

  /** F8: the next item to check after the selected one, wrapping round. */
  const next = useCallback(() => {
    const list = attention;
    if (!list.length) return;
    const at = list.findIndex((i) => i.id === selected);
    const n = list[(at + 1) % list.length];
    if (!n) return;
    setFilter((f) => (f === "check" || f === "all" || f === n.kind ? f : "check"));
    setSelected(n.id);
    setRightTab("properties");
  }, [attention, selected]);

  useEffect(() => {
    if (!doc.active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F8") {
        e.preventDefault();
        next();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [doc.active, next]);

  // Start on the first thing that needs checking.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the draft first arrives
  useEffect(() => {
    if (!selected && attention[0]) setSelected(attention[0].id);
    if (!attention.length) setFilter("all");
  }, []);

  // Row security: confirmations a save may need (rebound rule dimensions, overlaps), kept only
  // to combine with the next confirmation for the same draft.
  const [rowExtra, setRowExtra] = useState<{
    confirmRowRules?: string[];
    acknowledgeOverlap?: Overlap[];
  }>({});
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset whenever the draft changes
  useEffect(() => setRowExtra({}), [draft]);
  const save = useMutation({
    mutationFn: async (extra: typeof rowExtra = {}) => {
      const body = {
        name: draft.name.trim(),
        ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
        sources: draft.sources,
        definition: def,
        stamps: draft.stamps ?? [],
        review: draft.review,
      };
      return draft.modelId && draft.expectedVersion
        ? api.updateModel(draft.modelId, {
            ...body,
            expectedVersion: draft.expectedVersion,
            ...extra,
          })
        : api.createModel(body);
    },
    onMutate: () => setServerProblems([]),
    onError: (err) => {
      if (err instanceof ApiError) {
        handleConflict(err);
        setServerProblems(err.problems);
      }
    },
  });
  const blockedReason = needsVersionMerge
    ? "Apply your edits to the latest version before saving"
    : unreviewedSources.length || sourceConflict.length
      ? "Review the updated schema before saving"
      : reviewing
        ? "Reviewing sources…"
        : !draft.name.trim()
          ? "Give the model a name"
          : !catalogs
            ? "Reading the sources…"
            : checking.length
              ? `${checking.length} item${checking.length === 1 ? "" : "s"} still to check (F8)`
              : fixes.length
                ? `Fix ${fixes.length} problem${fixes.length === 1 ? "" : "s"} first`
                : null;
  // Confirmations go only with the retry they were given for, never with a later plain save.
  const saveModel = async (extra: typeof rowExtra = {}) => {
    if (blockedReason) throw new CommandError("save_blocked", blockedReason, { problems });
    if (save.isPending)
      throw new CommandError("save_in_progress", "Saving is already in progress.");
    const res = await save.mutateAsync(extra);
    setRowExtra({});
    const saved = draftFromVersion(res);
    revision.current++;
    setSession({ base: saved, draft: saved });
    ws.setData(doc.id, undefined);
    ws.setDirty(doc.id, false);
    qc.setQueryData(["model", res.model.id], res);
    onSaved(res.model.id);
    await qc.invalidateQueries({ queryKey: MODELS_KEY });
    await qc.invalidateQueries({ queryKey: ["model", res.model.id] });
    return res;
  };
  const doSave = async (): Promise<boolean> => {
    try {
      await saveModel();
      return true;
    } catch {
      return false;
    }
  };

  useModelCommands(
    doc.active
      ? {
          docId: doc.id,
          draft,
          dirty,
          selected,
          problems: [...problems, ...serverProblems],
          ready: !!catalogs,
          select(id) {
            setSelected(id);
            setFilter("all");
            setRightTab("properties");
          },
          next,
          accept,
          remove(kind, id) {
            const item = items.find((item) => item.kind === kind && item.id === id);
            if (item) remove(item);
          },
          update: setDraft,
          save: saveModel,
        }
      : null,
  );

  useDocGuard({
    dirty,
    title: draft.name || "New model",
    save: doSave,
    discard: () => {
      revision.current++;
      setMerge(undefined);
      setSession({ base, draft: base });
      if (draft.modelId) ws.setData(doc.id, undefined);
    },
    note: draft.modelId ? undefined : "This model hasn’t been saved yet, so it will be lost.",
  });

  const tabs: RibbonTab[] = [
    {
      id: "home",
      label: "Home",
      groups: [
        {
          label: "Model",
          commands: [
            {
              id: "model.save",
              label: draft.modelId ? "Save version" : "Save model",
              icon: Save,
              accent: true,
              shortcut: "Ctrl+S",
              disabled: save.isPending ? "Saving…" : blockedReason,
              run: () => void doSave(),
            },
            {
              id: "model.reinfer",
              label: "Re-infer changes",
              icon: RefreshCw,
              disabled:
                reviewing || save.isPending
                  ? "Reviewing sources…"
                  : needsVersionMerge
                    ? "Apply your edits to the latest version first"
                    : null,
              run: () => void reviewSources(true),
            },
          ],
        },
        {
          label: "Review",
          commands: [
            {
              id: "model.next",
              label: "Next to check",
              icon: ArrowDownToLine,
              shortcut: "F8",
              disabled: attention.length ? null : "Nothing left to check",
              run: next,
            },
            {
              id: "model.accept",
              label: "Looks right",
              icon: Check,
              disabled: !current ? "Select an item" : !toCheck(current) ? "Already checked" : null,
              run: () => current && accept(current.id),
              keywords: "accept review",
            },
            {
              id: "model.remove",
              label: "Remove item",
              icon: Trash2,
              disabled: !current ? "Select an item" : null,
              run: () => current && remove(current),
            },
          ],
        },
        {
          label: "Show",
          commands: [
            {
              id: "model.props",
              label: "Properties pane",
              icon: PanelRight,
              pressed: !panes.right.hidden,
              run: () => ws.setPane("right", { hidden: !panes.right.hidden }),
            },
          ],
        },
      ],
    },
  ];

  // Ctrl/Cmd+S saves while this document is showing.
  useEffect(() => {
    if (!doc.active) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (!blockedReason) void doSave();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const columns: Column<Item>[] = [
    {
      key: "item",
      label: "Item",
      width: "minmax(0,1.2fr)",
      render: (i) => {
        const Icon = KIND_ICON[i.kind];
        return (
          <span className="flex min-w-0 items-center gap-2">
            <Icon aria-hidden className="size-3.5 shrink-0 text-fg-4" strokeWidth={1.8} />
            <span className="truncate font-medium">{i.label}</span>
          </span>
        );
      },
    },
    {
      key: "from",
      label: "From",
      width: "minmax(0,1.3fr)",
      render: (i) => <Cell mono main={i.where} />,
    },
    {
      key: "check",
      label: "Check",
      width: "minmax(0,1.5fr)",
      render: (i) => {
        const probs = problemsFor(i.id);
        if (probs.length)
          return (
            <span className="flex min-w-0 items-start gap-2">
              <CircleAlert aria-hidden className="mt-px size-3.5 shrink-0 text-bad" />
              <span className="text-xs text-bad">{probs[0]}</span>
            </span>
          );
        if (toCheck(i))
          return (
            <span className="flex min-w-0 items-start gap-2">
              <Badge tone="amber">To check</Badge>
              <span className="min-w-0 text-xs text-fg-3">{i.inference?.reason}</span>
            </span>
          );
        return (
          <span className="text-xs text-fg-4">
            {i.inference?.confidence === "unsure" ? "Checked" : (i.inference?.reason ?? "")}
          </span>
        );
      },
    },
  ];

  const counts: Record<Filter, number> = {
    check: attention.length,
    all: items.length,
    ...(Object.fromEntries(KINDS.map((k) => [k, def[k].length])) as Record<Kind, number>),
  };

  return (
    <>
      <DocRibbon tabs={tabs} mode={mode} />
      <DocSlot to="qat">
        <QatButton
          label={draft.modelId ? "Save version" : "Save model"}
          shortcut="Ctrl+S"
          disabled={!!blockedReason || save.isPending}
          onClick={() => void doSave()}
        >
          <Save />
        </QatButton>
      </DocSlot>
      <PaneSlot
        side="right"
        tab={rightTab}
        onTab={setRightTab}
        tabs={[
          {
            id: "properties",
            label: "Properties",
            content: current ? (
              <ItemProperties
                key={current.id}
                item={current}
                def={def}
                catalogs={catalogs}
                problems={problemsFor(current.id)}
                onChange={setDef}
                onRepair={(replacement) => setDraft(repairField(draft, base, replacement))}
                onAccept={() => accept(current.id)}
                onRemove={() => remove(current)}
              />
            ) : (
              <PaneEmpty>Select an item to change it. F8 goes to the next one to check.</PaneEmpty>
            ),
          },
          {
            id: "calculations",
            label: "Calculations",
            count: def.calculations?.length ?? 0,
            content: (
              <ModelCalculations
                def={def}
                problemsFor={problemsFor}
                onChange={setDef}
                catalogs={catalogs}
                editing={editingCalc}
                setEditing={setEditingCalc}
              />
            ),
          },
          {
            id: "model",
            label: "Model",
            content: (
              <div>
                <PaneSection title="Details">
                  <div className="flex flex-col gap-2.5">
                    <Field label="Name" id={`${doc.id}-name`}>
                      <Input
                        id={`${doc.id}-name`}
                        value={draft.name}
                        onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                      />
                    </Field>
                    <Field label="Description" id={`${doc.id}-description`}>
                      <Input
                        id={`${doc.id}-description`}
                        value={draft.description}
                        onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                      />
                    </Field>
                  </div>
                </PaneSection>
                <PaneSection title="Sources">
                  <SourcesPanel
                    bindings={draft.sources}
                    available={allSources.data?.sources ?? []}
                    definition={def}
                    locked={new Set(draft.lockedAliases ?? [])}
                    onChange={(sources, definition) => setDraft({ ...draft, sources, definition })}
                  />
                </PaneSection>
              </div>
            ),
          },
        ]}
      />
      <Status
        items={[
          checking.length
            ? {
                text: `${checking.length} to check`,
                tone: "warn",
                onClick: next,
                title: "Next to check (F8)",
              }
            : { text: "Everything checked", tone: "ok" },
          fixes.length > 0 && {
            text: `${fixes.length} problem${fixes.length === 1 ? "" : "s"}`,
            tone: "bad",
          },
          { text: `${def.dimensions.length} dimensions · ${def.measures.length} measures` },
          {
            text: !draft.modelId ? "Not saved yet" : dirty ? "Unsaved changes" : "Saved",
            tone: dirty ? "warn" : undefined,
          },
        ]}
      />
      <div className="flex min-h-0 flex-1 flex-col bg-canvas">
        <div
          role="tablist"
          aria-label="Show items"
          className="flex h-[30px] shrink-0 items-stretch border-b border-line-strip bg-strip text-xs"
        >
          {(["check", "all", ...KINDS] as Filter[]).map((f) => {
            const on = filter === f;
            return (
              <button
                key={f}
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => setFilter(f)}
                className={cn(
                  "flex items-center gap-[7px] border-r border-line-strip px-3 whitespace-nowrap",
                  on
                    ? "bg-surface font-semibold text-fg shadow-[inset_0_2px_0_var(--color-accent-rule)]"
                    : "text-fg-3 hover:bg-hover",
                )}
              >
                {f === "check" ? "To check" : f === "all" ? "All" : KIND_LABEL[f]}
                <span
                  className={cn(
                    "min-w-4 px-[5px] text-center text-[11px] font-normal",
                    f === "check" && counts.check
                      ? "bg-tint text-accent-deep"
                      : "bg-chrome text-fg-3",
                  )}
                >
                  {counts[f]}
                </span>
              </button>
            );
          })}
        </div>
        <div className="min-h-0 flex-1 overflow-auto px-6 py-5">
          <div className="flex flex-col gap-3.5">
            {sourcesToReview.length > 0 && (
              <Alert title="Review source changes" tone="warning">
                <p>
                  Review the current schema for {sourcesToReview.map((b) => b.alias).join(", ")}.
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={reviewing || needsVersionMerge || save.isPending}
                    onClick={() => void reviewSources(false)}
                  >
                    Review updated schema
                  </Button>
                </div>
              </Alert>
            )}
            {needsVersionMerge && (
              <Alert title="A newer model version is available" tone="warning">
                <p>
                  Your draft is still open. Apply your edits to the latest version or discard them.
                </p>
                {!merge && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={reviewing}
                      onClick={() => void reconcileVersion(false)}
                    >
                      Apply my edits to the latest version
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={reviewing}
                      onClick={() => void reconcileVersion(true)}
                    >
                      Discard my edits
                    </Button>
                  </div>
                )}
                {merge && !!mergeResult?.conflicts.length && (
                  <ModelMergeReview
                    conflicts={mergeResult.conflicts}
                    choices={merge.choices}
                    aliases={[
                      ...mergeResult.draft.sources.map((s) => s.alias),
                      ...draft.sources.map((s) => s.alias),
                    ]}
                    onChoice={(key, value) =>
                      setMerge({ ...merge, choices: { ...merge.choices, [key]: value } })
                    }
                  />
                )}
                {merge && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!!mergeResult?.conflicts.length}
                      onClick={applyMerge}
                    >
                      Apply choices
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setMerge(undefined)}>
                      Cancel merge
                    </Button>
                  </div>
                )}
              </Alert>
            )}
            {reviewMessage && (
              <Alert tone={reviewMessage.error ? "error" : "info"}>{reviewMessage.text}</Alert>
            )}
            {save.error &&
              !serverProblems.length &&
              !sourceConflict.length &&
              !needsVersionMerge &&
              !overlapsOf(save.error) && (
                <Alert>
                  {save.error instanceof ApiError ? save.error.message : "Couldn’t save the model"}
                  {(() => {
                    const changed = ruleRebinds(save.error);
                    if (!changed) return null;
                    return (
                      <Button
                        size="sm"
                        className="mt-2 block"
                        disabled={save.isPending}
                        onClick={() => {
                          const next = { ...rowExtra, confirmRowRules: changed };
                          setRowExtra(next);
                          void saveModel(next).catch(() => {});
                        }}
                      >
                        Rules apply to the new column: save
                      </Button>
                    );
                  })()}
                </Alert>
              )}
            {(() => {
              const overlaps = save.error ? overlapsOf(save.error) : null;
              if (!overlaps) return null;
              return (
                <OverlapAlert
                  overlaps={overlaps}
                  action="save"
                  busy={save.isPending}
                  onAcknowledge={() => {
                    const next = { ...rowExtra, acknowledgeOverlap: overlaps };
                    setRowExtra(next);
                    void saveModel(next).catch(() => {});
                  }}
                />
              );
            })()}
            {fixes.some((p) => !p.itemId) && (
              <Alert title="Fix these before saving">
                {fixes
                  .filter((p) => !p.itemId)
                  .map((p) => p.message)
                  .join(" ")}
              </Alert>
            )}
            <DataGrid
              label={
                filter === "check"
                  ? "Items to check"
                  : filter === "all"
                    ? "All items"
                    : KIND_LABEL[filter]
              }
              columns={columns}
              rows={shown}
              rowKey={(i) => i.id}
              rowLabel={(i) => `${i.label}, ${KIND_ONE[i.kind]}`}
              selected={selected}
              onSelect={(id) => {
                setSelected(id);
                setRightTab("properties");
              }}
              empty={
                filter === "check"
                  ? "Nothing left to check. Save when you’re ready."
                  : "Nothing here yet."
              }
            />
            {filter === "check" && suggestions.length > 0 && (
              <section
                className="border border-line bg-surface text-xs"
                aria-label="Optional suggestions"
              >
                <h2 className="border-b border-line px-3 py-2 font-semibold">
                  Optional suggestions
                </h2>
                <ul>
                  {suggestions
                    .filter((s) => !draft.review?.dismissed.includes(s.key))
                    .map((s) => suggestionRow(s, false))}
                </ul>
                {suggestions.some((s) => draft.review?.dismissed.includes(s.key)) && (
                  <details>
                    <summary className="cursor-pointer px-3 py-2 font-medium">
                      Dismissed suggestions
                    </summary>
                    <ul>
                      {suggestions
                        .filter((s) => draft.review?.dismissed.includes(s.key))
                        .map((s) => suggestionRow(s, true))}
                    </ul>
                  </details>
                )}
              </section>
            )}
            {filter !== "check" && filter !== "all" && (
              <AddPanel
                tab={filter}
                def={def}
                catalogs={catalogs}
                bindings={draft.sources}
                onChange={setDef}
              />
            )}
          </div>
        </div>
      </div>
    </>
  );
}

/** The model's calculations: list, problems, and create, edit or delete (admins only). */
function ModelCalculations({
  def,
  problemsFor,
  onChange,
  editing,
  setEditing,
  catalogs,
}: {
  catalogs: SourceCatalogs | null;
  def: ModelDefinition;
  problemsFor: (id: string) => string[];
  onChange: (d: ModelDefinition) => void;
  editing: Calculation | "new" | null;
  setEditing: (c: Calculation | "new" | null) => void;
}) {
  const calcs = def.calculations ?? [];
  // Column kinds of measures, so Min or Max of text or dates type-check as they will run.
  const kinds = useMemo(() => {
    const out: Record<string, ReturnType<typeof kindOfType>> = {};
    for (const m of def.measures) {
      if (m.column === null) continue;
      const table = catalogs?.[m.table.alias]?.catalog.tables.find(
        (t) => t.schema === m.table.schema && t.name === m.table.table,
      );
      const col = table?.columns.find((c) => c.name === m.column);
      if (col) out[m.id] = kindOfType(col.type);
    }
    return out;
  }, [def.measures, catalogs]);
  const put = (c: Calculation) => {
    const next = calcs.some((x) => x.id === c.id)
      ? calcs.map((x) => (x.id === c.id ? c : x))
      : [...calcs, c];
    if (next.length > CALC_LIMITS.modelCalculations)
      return `A model can have at most ${CALC_LIMITS.modelCalculations} calculations`;
    onChange({ ...def, calculations: next });
    return undefined;
  };
  const remove = (c: Calculation) => {
    const users = calcs.filter(
      (x) => x.id !== c.id && referencedIds(x.formula).some((r) => baseId(r) === c.id),
    );
    if (users.length) return `${c.label} is used by ${users.map((u) => u.label).join(", ")}`;
    const rest = calcs.filter((x) => x.id !== c.id);
    const { calculations: _old, ...without } = def;
    onChange(rest.length ? { ...def, calculations: rest } : without);
    return undefined;
  };
  const [refused, setRefused] = useState<string>();
  return (
    <div>
      {editing && (
        <CalculationEditor
          model={def}
          scope="model"
          kinds={kinds}
          initial={editing === "new" ? undefined : editing}
          onSave={put}
          onClose={() => setEditing(null)}
        />
      )}
      <PaneSection title="Calculations">
        <div className="flex flex-col gap-2">
          <Button
            size="sm"
            variant="outline"
            className="self-start"
            onClick={() => setEditing("new")}
          >
            <SquareFunction /> New calculation
          </Button>
          {refused && <Alert>{refused}</Alert>}
          {calcs.length ? (
            <ul aria-label="Model calculations" className="-mx-3">
              {calcs.map((c) => {
                const p = problemsFor(c.id);
                return (
                  <li key={c.id} className="flex items-center gap-1 px-3 py-1 hover:bg-hover">
                    <button
                      type="button"
                      className="min-w-0 flex-1 truncate text-left text-xs"
                      onClick={() => setEditing(c)}
                      title={p[0]}
                    >
                      <span className={p.length ? "text-bad" : "text-fg"}>{c.label}</span>{" "}
                      <span className="text-fg-4">{c.role}</span>
                    </button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Delete ${c.label}`}
                      onClick={() => setRefused(remove(c))}
                    >
                      <Trash2 />
                    </Button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-xs text-fg-4">
              No calculations yet. A calculation is a field defined by a formula over other fields.
            </p>
          )}
          {calcs
            .flatMap((c) => problemsFor(c.id))
            .map((m) => (
              <Alert key={m}>{m}</Alert>
            ))}
        </div>
      </PaneSection>
    </div>
  );
}

/** The selected item's editor in the Properties pane. */
function ItemProperties({
  item,
  def,
  catalogs,
  problems,
  onChange,
  onRepair,
  onAccept,
  onRemove,
}: {
  item: Item;
  def: ModelDefinition;
  catalogs: SourceCatalogs | null;
  problems: string[];
  onChange: (d: ModelDefinition) => void;
  onRepair: (replacement: FieldReplacement) => void;
  onAccept: () => void;
  onRemove: () => void;
}) {
  const id = `prop-${item.id}`;
  const dateDims = def.dimensions.filter((d) => d.kind === "date");
  const set = <K extends Kind>(
    kind: K,
    fn: (x: ModelDefinition[K][number]) => ModelDefinition[K][number],
  ) =>
    onChange({
      ...def,
      [kind]: (def[kind] as { id: string }[]).map((x) => (x.id === item.id ? fn(x as never) : x)),
    });
  const label = (value: string, apply: (v: string) => void) => (
    <Field label="Label" id={`${id}-label`}>
      <Input id={`${id}-label`} value={value} onChange={(e) => apply(e.target.value)} />
    </Field>
  );
  const replacement = (edit: FieldReplacement) => {
    const { field } = edit;
    if (field.column === null || !catalogs) return null;
    const columns = catalogColumns(catalogs, field.table);
    const compatible = columns.filter((column) => {
      const kind = kindOfType(column.type);
      return (
        kind !== null &&
        (edit.kind === "dimensions"
          ? edit.field.kind === kind || edit.field.kind === "text"
          : aggregationsFor(edit.field, kind).includes(edit.field.aggregation))
      );
    });
    if (compatible.some((column) => column.name === field.column)) return null;
    return (
      <Field label="Replacement column" id={`${id}-column`}>
        <Select
          id={`${id}-column`}
          value=""
          disabled={!compatible.length}
          onChange={(e) => {
            const column = e.target.value;
            if (column)
              onRepair(
                edit.kind === "dimensions"
                  ? {
                      kind: "dimensions",
                      field: { ...edit.field, column, inference: reviewed(edit.field.inference) },
                    }
                  : {
                      kind: "measures",
                      field: { ...edit.field, column, inference: reviewed(edit.field.inference) },
                    },
              );
          }}
        >
          <option value="">
            {compatible.length ? "Select a compatible column…" : "No compatible columns"}
          </option>
          {compatible.map((column) => (
            <option key={column.name} value={column.name}>
              {column.name}
            </option>
          ))}
        </Select>
      </Field>
    );
  };

  let fields: ReactNode = null;
  if (item.kind === "tables") {
    const t = def.tables.find((x) => x.id === item.id);
    if (t)
      fields = (
        <>
          {label(t.label, (v) => set("tables", (x) => ({ ...x, label: v })))}
          <Field label="Role" id={`${id}-role`}>
            <Select
              id={`${id}-role`}
              value={t.role}
              onChange={(e) =>
                set("tables", (x) => ({
                  ...x,
                  role: e.target.value as (typeof TABLE_ROLES)[number],
                  inference: reviewed(x.inference),
                }))
              }
            >
              {TABLE_ROLES.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </Select>
          </Field>
        </>
      );
  } else if (item.kind === "dimensions") {
    const d = def.dimensions.find((x) => x.id === item.id);
    if (d)
      fields = (
        <>
          {label(d.label, (v) => set("dimensions", (x) => ({ ...x, label: v })))}
          {replacement({ kind: "dimensions", field: d })}
          <Field label="Kind" id={`${id}-kind`}>
            <Select
              id={`${id}-kind`}
              value={d.kind}
              onChange={(e) =>
                set("dimensions", (x) => {
                  const kind = e.target.value as Dimension["kind"];
                  // A default that no longer fits the kind goes with the old kind.
                  const { format, ...rest } = x;
                  return {
                    ...rest,
                    kind,
                    ...(format && formatFits(format, kind) ? { format } : {}),
                    inference: reviewed(x.inference),
                  };
                })
              }
            >
              {DIMENSION_KINDS.map((k) => (
                <option key={k}>{k}</option>
              ))}
            </Select>
          </Field>
          {/* Shown for a saved default that doesn't fit, so it can be cleared. */}
          {(formatKindsFor(d.kind).length > 0 || d.format) && (
            <FormatControl
              id={`${id}-format`}
              label="Default format"
              value={d.format}
              valueKind={d.kind}
              onChange={(format) =>
                set("dimensions", ({ format: _old, ...x }) => ({
                  ...x,
                  ...(format ? { format } : {}),
                }))
              }
            />
          )}
        </>
      );
  } else if (item.kind === "measures") {
    const m = def.measures.find((x) => x.id === item.id);
    if (m) {
      /** A Min or Max of a date column is a date; every other measure is a number. */
      const measureValueKind = (x: Measure) => {
        if (x.column === null || (x.aggregation !== "min" && x.aggregation !== "max"))
          return "number" as const;
        const column = catalogColumns(catalogs, x.table).find((c) => c.name === x.column);
        return column && kindOfType(column.type) === "date"
          ? ("date" as const)
          : ("number" as const);
      };
      const makeDimension = () => {
        if (m.column === null) return;
        const did = dimensionId(m.table, m.column);
        const exists = def.dimensions.some((d) => d.id === did);
        const dim: Dimension = {
          id: did,
          label: m.label.replace(/^Average /i, "").replace(/^./, (c) => c.toUpperCase()),
          table: m.table,
          column: m.column,
          kind: "number",
          ...(m.folder ? { folder: m.folder } : {}),
          inference: reviewedBy("changed from a measure"),
        };
        onChange({
          ...def,
          measures: def.measures.filter((x) => x.id !== m.id),
          dimensions: exists ? def.dimensions : [...def.dimensions, dim],
        });
      };
      fields = (
        <>
          {label(m.label, (v) => set("measures", (x) => ({ ...x, label: v })))}
          {replacement({ kind: "measures", field: m })}
          <Field label="Aggregation" id={`${id}-agg`}>
            <Select
              id={`${id}-agg`}
              value={m.aggregation}
              disabled={m.column === null}
              onChange={(e) =>
                set(
                  "measures",
                  (x) =>
                    ({
                      ...x,
                      aggregation: e.target.value as Measure["aggregation"],
                      inference: reviewed(x.inference),
                    }) as Measure,
                )
              }
            >
              {AGGREGATIONS.map((a) => (
                <option key={a}>{a}</option>
              ))}
            </Select>
          </Field>
          <Field label="Adds up" id={`${id}-add`}>
            <Select
              id={`${id}-add`}
              value={
                m.additivity.kind === "semi_additive"
                  ? `semi:${m.additivity.over}`
                  : m.additivity.kind
              }
              onChange={(e) => {
                const v = e.target.value;
                set(
                  "measures",
                  (x) =>
                    ({
                      ...x,
                      additivity: v.startsWith("semi:")
                        ? { kind: "semi_additive", over: v.slice(5) }
                        : { kind: v as "additive" | "non_additive" },
                      inference: reviewed(x.inference),
                    }) as Measure,
                );
              }}
            >
              <option value="additive">Adds up</option>
              <option value="non_additive">Doesn’t add up</option>
              {dateDims.map((d) => (
                <option key={d.id} value={`semi:${d.id}`}>
                  Adds up except over {d.label}
                </option>
              ))}
            </Select>
          </Field>
          <FormatControl
            id={`${id}-format`}
            label="Default format"
            value={m.format}
            valueKind={measureValueKind(m)}
            onChange={(format) =>
              set(
                "measures",
                ({ format: _old, ...x }) => ({ ...x, ...(format ? { format } : {}) }) as Measure,
              )
            }
          />
          {m.column !== null && (
            <Button size="sm" variant="outline" className="self-start" onClick={makeDimension}>
              Make it a dimension
            </Button>
          )}
        </>
      );
    }
  } else if (item.kind === "hierarchies") {
    const h = def.hierarchies.find((x) => x.id === item.id);
    if (h) fields = label(h.label, (v) => set("hierarchies", (x) => ({ ...x, label: v })));
  }

  return (
    <div>
      <PaneSection title={KIND_ONE[item.kind].toUpperCase()}>
        <div className="flex flex-col gap-1">
          <span className="text-[13px] font-semibold">{item.label}</span>
          <span className="font-mono text-[11px] text-fg-3">{item.where}</span>
        </div>
      </PaneSection>
      {(toCheck(item) || problems.length > 0) && (
        <PaneSection title="Check">
          <div className="flex flex-col gap-2 text-xs">
            {problems.map((p) => (
              <p key={p} className="text-bad">
                {p}
              </p>
            ))}
            {toCheck(item) && (
              <p className="text-fg-2">QuackUI wasn’t sure: {item.inference?.reason}.</p>
            )}
          </div>
        </PaneSection>
      )}
      {fields && (
        <PaneSection title="Properties">
          <div className="flex flex-col gap-2.5">{fields}</div>
        </PaneSection>
      )}
      <PaneSection>
        <div className="flex flex-wrap gap-2">
          {toCheck(item) && (
            <Button size="sm" onClick={onAccept} aria-label={`Looks right: ${item.label}`}>
              <Check /> Looks right
            </Button>
          )}
          <Button size="sm" variant="outline" className="text-bad" onClick={onRemove}>
            <Trash2 /> Remove
          </Button>
        </div>
      </PaneSection>
    </div>
  );
}
