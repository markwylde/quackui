import {
  type Aggregate,
  type AggregateProblem,
  type ModelDefinition,
  refKey,
} from "@quackui/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Plus } from "lucide-react";
import { useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ApiError, api } from "@/lib/api";
import { formatBytes, timeAgo } from "@/lib/format";
import { aggregatesKey } from "@/lib/keys";
import { aggregateChoices, factTables, reduction, STATUS_LABEL, STATUS_TONE } from "./aggregates";

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** The problems a 400 `invalid_aggregate` names, if that's what this error is. */
function problemsOf(e: unknown): AggregateProblem[] {
  if (!(e instanceof ApiError) || e.code !== "invalid_aggregate") return [];
  const d = e.details as { problems?: AggregateProblem[] } | undefined;
  return d?.problems ?? [];
}

type Draft = {
  label: string;
  table: string;
  grain: string[];
  measures: string[];
  autoRefresh: boolean;
};

function ProblemList({ problems, def }: { problems: AggregateProblem[]; def: ModelDefinition }) {
  const name = (item: string) =>
    def.dimensions.find((d) => d.id === item)?.label ??
    def.measures.find((m) => m.id === item)?.label ??
    def.tables.find((t) => refKey(t.ref) === item)?.label ??
    item;
  return (
    <ul aria-label="Problems" className="flex flex-col gap-0.5 text-xs">
      {problems.map((p) => (
        <li key={`${p.item}|${p.message}`}>
          <span className="font-medium">{name(p.item)}</span>: {p.message}
        </li>
      ))}
    </ul>
  );
}

function Checklist({
  label,
  items,
  selected,
  onChange,
}: {
  label: string;
  items: { id: string; label: string }[];
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  return (
    <fieldset aria-label={label} className="flex flex-col gap-0.5">
      {items.map((it) => (
        <label key={it.id} className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={selected.includes(it.id)}
            onChange={(e) =>
              onChange(
                e.target.checked ? [...selected, it.id] : selected.filter((x) => x !== it.id),
              )
            }
            className="size-3.5 accent-[var(--color-ink)]"
          />
          {it.label}
        </label>
      ))}
    </fieldset>
  );
}

/** Define or change an aggregate: a fact table, then the grain its joins reach and its measures. */
function AggregateForm({
  modelId,
  def,
  initial,
  onDone,
}: {
  modelId: string;
  def: ModelDefinition;
  initial: Aggregate | null;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const facts = factTables(def);
  const [draft, setDraft] = useState<Draft>(() =>
    initial
      ? {
          label: initial.label,
          table: refKey(initial.table),
          grain: initial.grain,
          measures: initial.measures,
          autoRefresh: initial.autoRefresh,
        }
      : {
          label: "",
          table: facts[0] ? refKey(facts[0].ref) : "",
          grain: [],
          measures: [],
          autoRefresh: true,
        },
  );
  const table =
    facts.find((t) => refKey(t.ref) === draft.table) ??
    (initial && refKey(initial.table) === draft.table
      ? { id: "current", ref: initial.table, label: initial.table.table }
      : undefined);
  const options =
    table && !facts.includes(table as (typeof facts)[number]) ? [table, ...facts] : facts;
  const choices = table ? aggregateChoices(def, table.ref) : { grain: [], measures: [] };
  // Items an invalid aggregate keeps that the model no longer offers, so they can be removed.
  const offered = new Set([
    ...choices.grain.flatMap((g) => g.dimensions.map((d) => d.id)),
    ...choices.measures.map((m) => m.id),
  ]);
  const gone = [...draft.grain, ...draft.measures]
    .filter((id) => !offered.has(id))
    .map((id) => ({ id, label: id }));
  const save = useMutation({
    mutationFn: () => {
      if (!table) throw new Error("Pick a fact table");
      const body = {
        label: draft.label.trim(),
        table: table.ref,
        grain: draft.grain,
        measures: draft.measures,
        autoRefresh: draft.autoRefresh,
      };
      return initial
        ? api.updateAggregate(modelId, initial.id, body)
        : api.createAggregate(modelId, body);
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: aggregatesKey(modelId) });
      onDone();
    },
  });
  const problems = problemsOf(save.error);
  const ready = draft.label.trim() && table && draft.grain.length && draft.measures.length;
  return (
    <form
      aria-label={initial ? "Edit aggregate" : "New aggregate"}
      className="flex flex-col gap-3 border border-line-soft bg-canvas p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) save.mutate();
      }}
    >
      <Field label="Label" id="aggregate-label">
        <Input
          id="aggregate-label"
          value={draft.label}
          maxLength={120}
          placeholder="Sales by month and store"
          onChange={(e) => setDraft({ ...draft, label: e.target.value })}
        />
      </Field>
      <Field label="Fact table" id="aggregate-table">
        <Select
          id="aggregate-table"
          value={draft.table}
          onChange={(e) => setDraft({ ...draft, table: e.target.value, grain: [], measures: [] })}
        >
          {options.map((t) => (
            <option key={t.id} value={refKey(t.ref)}>
              {t.label}
            </option>
          ))}
        </Select>
      </Field>
      <div className="grid grid-cols-2 gap-4">
        <div className="flex flex-col gap-1.5">
          <h4 className="text-xs font-semibold text-fg-2">Grain</h4>
          <p className="text-xs text-fg-3">Queries by these dimensions, or fewer, can use it.</p>
          {choices.grain.map((g) => (
            <div key={g.table} className="flex flex-col gap-0.5">
              <span className="text-[11px] font-semibold tracking-wide text-fg-4 uppercase">
                {g.table}
              </span>
              <Checklist
                label={`${g.table} dimensions`}
                items={g.dimensions}
                selected={draft.grain}
                onChange={(grain) => setDraft({ ...draft, grain })}
              />
            </div>
          ))}
        </div>
        <div className="flex flex-col gap-1.5">
          <h4 className="text-xs font-semibold text-fg-2">Measures</h4>
          <p className="text-xs text-fg-3">Kept as parts that roll up exactly.</p>
          <Checklist
            label="Measures"
            items={choices.measures}
            selected={draft.measures}
            onChange={(measures) => setDraft({ ...draft, measures })}
          />
        </div>
      </div>
      {gone.length > 0 && (
        <div className="flex flex-col gap-1">
          <h4 className="text-xs font-semibold text-fg-2">No longer in the model</h4>
          <Checklist
            label="No longer in the model"
            items={gone}
            selected={gone.map((g) => g.id)}
            onChange={(keep) =>
              setDraft({
                ...draft,
                grain: draft.grain.filter((id) => offered.has(id) || keep.includes(id)),
                measures: draft.measures.filter((id) => offered.has(id) || keep.includes(id)),
              })
            }
          />
        </div>
      )}
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={draft.autoRefresh}
          onChange={(e) => setDraft({ ...draft, autoRefresh: e.target.checked })}
          className="size-3.5 accent-[var(--color-ink)]"
        />
        Rebuild automatically when its sources change
      </label>
      {save.error &&
        (problems.length ? (
          <Alert title="This aggregate can’t be used">
            <ProblemList problems={problems} def={def} />
          </Alert>
        ) : (
          <Alert>{message(save.error, "Couldn’t save the aggregate")}</Alert>
        ))}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={!ready || save.isPending}>
          {initial ? "Save" : "Add aggregate"}
        </Button>
      </div>
    </form>
  );
}

function AggregateCard({
  modelId,
  def,
  a,
  onEdit,
}: {
  modelId: string;
  def: ModelDefinition;
  a: Aggregate;
  onEdit: () => void;
}) {
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const done = () => qc.invalidateQueries({ queryKey: aggregatesKey(modelId) });
  const refresh = useMutation({
    mutationFn: () => api.refreshAggregate(modelId, a.id),
    onSuccess: done,
  });
  const toggle = useMutation({
    mutationFn: () => api.updateAggregate(modelId, a.id, { enabled: !a.enabled }),
    onSuccess: done,
  });
  const remove = useMutation({
    mutationFn: () => api.deleteAggregate(modelId, a.id),
    onSuccess: done,
  });
  const table = def.tables.find((t) => refKey(t.ref) === refKey(a.table))?.label ?? a.table.table;
  const name = (id: string) =>
    def.dimensions.find((d) => d.id === id)?.label ??
    def.measures.find((m) => m.id === id)?.label ??
    id;
  const error = refresh.error ?? toggle.error ?? remove.error;
  return (
    <li
      aria-label={a.label}
      className="flex flex-col gap-1.5 border-t border-line-soft py-2.5 first:border-t-0"
    >
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-medium">{a.label}</span>
        {a.building && a.status !== "building" && (
          <span className="flex items-center gap-1 text-xs text-fg-3">
            <Loader2 className="size-3 animate-spin" /> Rebuilding
          </span>
        )}
        <Badge tone={STATUS_TONE[a.status]}>
          {a.status === "building" && <Loader2 className="size-3 animate-spin" />}
          {STATUS_LABEL[a.status]}
        </Badge>
      </div>
      <p className="truncate text-xs text-fg-2" title={a.grain.map(name).join(", ")}>
        {table} by {a.grain.map(name).join(", ")} · {a.measures.map(name).join(", ")}
      </p>
      <p className="text-xs text-fg-3">
        {a.lastBuild
          ? `${reduction(a.lastBuild.rows, a.lastBuild.factRows)} · ${formatBytes(a.lastBuild.bytes)} · built ${timeAgo(a.lastBuild.builtAt)}`
          : "Not built yet"}
        {" · "}
        {a.hits === 1 ? "1 query" : `${a.hits.toLocaleString("en")} queries`}
        {a.lastUsedAt ? `, last ${timeAgo(a.lastUsedAt)}` : ""}
        {!a.autoRefresh && " · manual refresh"}
      </p>
      {a.status === "invalid" && (
        <Alert tone="warning" title="No longer fits the model">
          <ProblemList problems={a.problems} def={def} />
        </Alert>
      )}
      {a.lastError && a.status !== "invalid" && (
        <p className="text-xs text-bad">Last build failed: {a.lastError}</p>
      )}
      <div className="flex items-center gap-1.5">
        <Button
          size="sm"
          variant="outline"
          disabled={!a.enabled || a.status === "invalid" || a.building || refresh.isPending}
          onClick={() => refresh.mutate()}
        >
          Refresh
        </Button>
        <Button size="sm" variant="outline" onClick={onEdit}>
          Edit
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={toggle.isPending}
          onClick={() => toggle.mutate()}
        >
          {a.enabled ? "Disable" : "Enable"}
        </Button>
        <span className="flex-1" />
        {confirm ? (
          <>
            <span className="text-xs text-fg-2">Delete it?</span>
            <Button
              size="sm"
              variant="danger"
              disabled={remove.isPending}
              onClick={() => remove.mutate()}
            >
              Delete
            </Button>
            <Button size="sm" variant="outline" onClick={() => setConfirm(false)}>
              Keep
            </Button>
          </>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setConfirm(true)}>
            Delete
          </Button>
        )}
      </div>
      {error && <Alert>{message(error, "Couldn’t change the aggregate")}</Alert>}
    </li>
  );
}

/** Admins: summaries of the model's fact tables that queries read instead of base rows. */
export function AggregatesDialog({
  model,
  definition,
  onClose,
}: {
  model: { id: string; name: string };
  definition: ModelDefinition;
  onClose: () => void;
}) {
  const q = useQuery({
    queryKey: aggregatesKey(model.id),
    queryFn: () => api.listAggregates(model.id),
    refetchInterval: (query) => (query.state.data?.some((a) => a.building) ? 3000 : false),
  });
  const [editing, setEditing] = useState<Aggregate | "new" | null>(null);
  const list = q.data ?? [];
  return (
    <Dialog
      open
      wide
      onOpenChange={(o) => !o && onClose()}
      title={`Aggregates · ${model.name}`}
      description="Pre-computed summaries of large fact tables. Queries read one automatically when it gives the same result as the base rows."
    >
      {q.error ? (
        <Alert>{message(q.error, "Couldn’t load aggregates")}</Alert>
      ) : !q.data ? (
        <p className="text-fg-4">Loading…</p>
      ) : (
        <div className="flex flex-col gap-3">
          {editing ? (
            <AggregateForm
              key={editing === "new" ? "new" : editing.id}
              modelId={model.id}
              def={definition}
              initial={editing === "new" ? null : editing}
              onDone={() => setEditing(null)}
            />
          ) : (
            <Button
              size="sm"
              variant="outline"
              className="self-start"
              disabled={list.length >= 20 || !factTables(definition).length}
              onClick={() => setEditing("new")}
            >
              <Plus /> New aggregate
            </Button>
          )}
          {list.length ? (
            <ul aria-label="Aggregates" className="flex flex-col">
              {list.map((a) => (
                <AggregateCard
                  key={a.id}
                  modelId={model.id}
                  def={definition}
                  a={a}
                  onEdit={() => setEditing(a)}
                />
              ))}
            </ul>
          ) : (
            !editing && (
              <p className="text-xs text-fg-4">
                No aggregates yet. Add one for summaries your reports ask for often.
              </p>
            )
          )}
        </div>
      )}
      <DialogActions>
        <Button type="button" variant="outline" onClick={onClose}>
          Close
        </Button>
      </DialogActions>
    </Dialog>
  );
}
