import {
  type FilterValue,
  type Group,
  type ModelDefinition,
  type Overlap,
  type PutRowRuleRequest,
  ROW_RULE_MAX_CONDITIONS,
  type RowFilter,
  type RowRule,
  type RowRuleCondition,
  type RowSecurityResponse,
  refKey,
  type UserAttribute,
} from "@quackui/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { ApiError, api } from "@/lib/api";
import { ATTRIBUTES_KEY, GROUPS_KEY, rowSecurityKey, USERS_KEY } from "@/lib/keys";

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** The overlap list a 409 `row_security_overlap` carries, if that's what this error is. */
export function overlapsOf(e: unknown): Overlap[] | null {
  if (!(e instanceof ApiError) || e.code !== "row_security_overlap") return null;
  const d = e.details as { overlaps?: Overlap[] } | undefined;
  return d?.overlaps ?? [];
}

/** Tables two models share, for an admin to acknowledge. */
export function OverlapList({ overlaps }: { overlaps: Overlap[] }) {
  return (
    <ul aria-label="Overlapping models" className="flex flex-col gap-0.5 text-xs">
      {overlaps.map((o) => (
        <li key={`${o.securedModelId}|${o.otherModelId}|${o.sourceId}|${o.schema}|${o.table}`}>
          <span className="font-medium">{o.otherModelName}</span> also reads{" "}
          <span className="font-mono">
            {o.sourceName} · {o.schema === "main" ? o.table : `${o.schema}.${o.table}`}
          </span>{" "}
          of <span className="font-medium">{o.securedModelName}</span>
          {o.acknowledgedAt && (
            <span className="text-fg-4">
              {" "}
              · acknowledged{o.acknowledgedBy ? ` by ${o.acknowledgedBy}` : ""}{" "}
              {new Date(o.acknowledgedAt).toLocaleDateString()}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Explains an overlap refusal and offers to acknowledge it. */
export function OverlapAlert({
  overlaps,
  action,
  onAcknowledge,
  busy,
}: {
  overlaps: Overlap[];
  action: string;
  onAcknowledge: () => void;
  busy?: boolean;
}) {
  return (
    <Alert tone="warning" title="Another model reads the same tables">
      <p className="mb-1.5">
        Row security protects only queries through the secured model. Groups that can use the models
        below read these tables without its row rules.
      </p>
      <OverlapList overlaps={overlaps} />
      <Button size="sm" className="mt-2" disabled={busy} onClick={onAcknowledge}>
        Acknowledge and {action}
      </Button>
    </Alert>
  );
}

type Draft = {
  mode: "none" | "unrestricted" | "values";
  /** `attribute` null: fixed values from `text`. */
  conditions: { key: string; dimension: string; text: string; attribute: string | null }[];
};
const newKey = () => crypto.randomUUID();

const draftOf = (rule: RowRule | undefined): Draft =>
  !rule
    ? { mode: "none", conditions: [] }
    : rule.unrestricted
      ? { mode: "unrestricted", conditions: [] }
      : {
          mode: "values",
          conditions: rule.conditions.map((c) => ({
            key: newKey(),
            dimension: c.dimension,
            text: "values" in c ? c.values.map(String).join("\n") : "",
            attribute: "attribute" in c ? c.attribute : null,
          })),
        };

/** Values typed one per line (text may hold commas), read as the dimension's kind. */
export function parseValues(kind: string, text: string): FilterValue[] | string {
  const parts = text
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parts.length) return "Add at least one value";
  const out: FilterValue[] = [];
  for (const p of parts) {
    if (kind === "number") {
      const n = Number(p);
      if (!Number.isFinite(n)) return `“${p}” isn’t a number`;
      out.push(n);
    } else if (kind === "boolean") {
      if (p !== "true" && p !== "false") return `“${p}” isn’t true or false`;
      out.push(p === "true");
    } else if (kind === "date") {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(p)) return `“${p}” isn’t a date like 2024-01-31`;
      out.push(p);
    } else out.push(p);
  }
  return out;
}

/** Tables reachable from `root` over the model's many-to-one joins (as the compiler walks them). */
function reachable(def: ModelDefinition, root: string): Set<string> {
  const seen = new Set([root]);
  const queue = [root];
  for (let k = queue.shift(); k !== undefined; k = queue.shift())
    for (const j of def.joins)
      if (refKey(j.from.table) === k && !seen.has(refKey(j.to.table))) {
        seen.add(refKey(j.to.table));
        queue.push(refKey(j.to.table));
      }
  return seen;
}

/** Facts whose queries would be refused for users with this rule: they can't reach a dimension. */
export function unreachableFacts(def: ModelDefinition, dimensionIds: string[]) {
  const out: { fact: string; dimension: string }[] = [];
  for (const id of dimensionIds) {
    const d = def.dimensions.find((x) => x.id === id);
    if (!d) continue;
    for (const t of def.tables.filter((x) => x.role === "fact"))
      if (!reachable(def, refKey(t.ref)).has(refKey(d.table)))
        out.push({ fact: t.label, dimension: d.label });
  }
  return out;
}

/** A filter in words, with dimension labels. */
export function describeFilter(def: ModelDefinition, f: RowFilter): string {
  if (f.kind === "unrestricted") return "All rows";
  if (f.kind === "none") return "No rows";
  const label = (id: string) => def.dimensions.find((d) => d.id === id)?.label ?? id;
  return f.rules.map((rule) => describeRule(label, rule, [])).join("; or ");
}

function describeRule(
  label: (dimension: string) => string,
  rule: RowRuleCondition[],
  attributes: UserAttribute[],
) {
  return rule
    .map((c) =>
      "attribute" in c
        ? `${label(c.dimension)} is the user’s ${attributes.find((a) => a.id === c.attribute)?.name ?? "attribute"}`
        : `${label(c.dimension)} is ${c.values.join(" or ")}`,
    )
    .join(" and ");
}

function ruleSummary(def: ModelDefinition, rule: RowRule | undefined, attributes: UserAttribute[]) {
  if (!rule) return "No rule";
  if (rule.unrestricted) return "Unrestricted";
  const label = (id: string) => def.dimensions.find((d) => d.id === id)?.label ?? id;
  return describeRule(label, rule.conditions, attributes);
}

function RuleEditor({
  modelId,
  group,
  rule,
  definition,
  attributes,
  onDone,
}: {
  modelId: string;
  group: Group;
  rule: RowRule | undefined;
  definition: ModelDefinition;
  attributes: UserAttribute[];
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Draft>(() => draftOf(rule));
  const [problem, setProblem] = useState<string | null>(null);
  const dims = definition.dimensions;
  const blank = () => ({
    key: newKey(),
    dimension: dims[0]?.id ?? "",
    text: "",
    attribute: null,
  });
  const choices = (dimension: string) =>
    attributes.filter((a) => a.kind === dims.find((d) => d.id === dimension)?.kind);
  const save = useMutation({
    mutationFn: async () => {
      if (draft.mode === "none") return api.deleteRowRule(modelId, group.id);
      let body: PutRowRuleRequest = { unrestricted: true };
      if (draft.mode === "values") {
        const conditions: Extract<PutRowRuleRequest, { conditions: unknown }>["conditions"] = [];
        for (const c of draft.conditions) {
          const d = dims.find((x) => x.id === c.dimension);
          if (!d) throw new Error("Pick a dimension for every condition");
          if (c.attribute !== null) {
            // The dimension may have changed to another kind since it was picked.
            const a = attributes.find((x) => x.id === c.attribute && x.kind === d.kind);
            if (!a) throw new Error(`${d.label}: pick a user attribute`);
            conditions.push({ dimension: d.id, attribute: a.id });
            continue;
          }
          const values = parseValues(d.kind, c.text);
          if (typeof values === "string") throw new Error(`${d.label}: ${values}`);
          conditions.push({ dimension: d.id, values });
        }
        if (!conditions.length) throw new Error("Add at least one condition");
        body = { conditions };
      }
      return api.setRowRule(modelId, group.id, body);
    },
    onSuccess: (data) => {
      qc.setQueryData(rowSecurityKey(modelId), data);
      onDone();
    },
    onError: (e) => setProblem(e instanceof Error ? e.message : "Couldn’t save the rule"),
  });
  const warnings =
    draft.mode === "values"
      ? unreachableFacts(
          definition,
          draft.conditions.map((c) => c.dimension),
        )
      : [];
  const setCond = (i: number, patch: Partial<Draft["conditions"][number]>) =>
    setDraft({
      ...draft,
      conditions: draft.conditions.map((c, j) => (j === i ? { ...c, ...patch } : c)),
    });
  return (
    <form
      aria-label={`Row rule for ${group.name}`}
      className="flex flex-col gap-2 border border-line bg-canvas p-3"
      onSubmit={(e) => {
        e.preventDefault();
        setProblem(null);
        save.mutate();
      }}
    >
      <fieldset className="flex flex-wrap gap-3">
        <legend className="sr-only">Rule kind</legend>
        {(
          [
            ["none", "No rule"],
            ["unrestricted", "Unrestricted"],
            ["values", "Allowed values"],
          ] as const
        ).map(([mode, label]) => (
          <label key={mode} className="flex items-center gap-1.5">
            <input
              type="radio"
              name={`mode-${group.id}`}
              checked={draft.mode === mode}
              onChange={() =>
                setDraft({
                  mode,
                  conditions:
                    mode === "values" && !draft.conditions.length ? [blank()] : draft.conditions,
                })
              }
              className="accent-[var(--color-ink)]"
            />
            {label}
          </label>
        ))}
      </fieldset>
      {draft.mode === "values" && (
        <>
          <p className="text-xs text-fg-3">
            Members see rows matching every condition. Empty values never match. Someone with no
            value of an attribute sees no rows through this rule.
          </p>
          {draft.conditions.map((c, i) => (
            <div key={c.key} className="flex items-start gap-2">
              <label
                htmlFor={`${c.key}-dim`}
                className="flex w-52 flex-col gap-1 text-xs text-fg-2"
              >
                Dimension
                <Select
                  id={`${c.key}-dim`}
                  aria-label={`Condition ${i + 1} dimension`}
                  value={c.dimension}
                  onChange={(e) => setCond(i, { dimension: e.target.value })}
                >
                  {dims.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.label}
                    </option>
                  ))}
                </Select>
              </label>
              <label
                htmlFor={`${c.key}-source`}
                className="flex w-40 flex-col gap-1 text-xs text-fg-2"
              >
                Is one of
                <Select
                  id={`${c.key}-source`}
                  aria-label={`Condition ${i + 1} source`}
                  value={c.attribute === null ? "values" : "attribute"}
                  onChange={(e) =>
                    setCond(i, {
                      attribute:
                        e.target.value === "values" ? null : (choices(c.dimension)[0]?.id ?? ""),
                    })
                  }
                >
                  <option value="values">Fixed values</option>
                  <option value="attribute">User attribute</option>
                </Select>
              </label>
              {c.attribute !== null ? (
                <label
                  htmlFor={`${c.key}-attribute`}
                  className="flex flex-1 flex-col gap-1 text-xs text-fg-2"
                >
                  Attribute
                  <Select
                    id={`${c.key}-attribute`}
                    aria-label={`Condition ${i + 1} attribute`}
                    value={
                      choices(c.dimension).some((a) => a.id === c.attribute) ? c.attribute : ""
                    }
                    onChange={(e) => setCond(i, { attribute: e.target.value })}
                  >
                    <option value="">
                      {choices(c.dimension).length
                        ? "Pick an attribute…"
                        : "No attribute of this kind"}
                    </option>
                    {choices(c.dimension).map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </Select>
                </label>
              ) : (
                <label
                  htmlFor={`${c.key}-values`}
                  className="flex flex-1 flex-col gap-1 text-xs text-fg-2"
                >
                  Allowed values (one per line)
                  <textarea
                    id={`${c.key}-values`}
                    aria-label={`Condition ${i + 1} values`}
                    value={c.text}
                    rows={2}
                    onChange={(e) => setCond(i, { text: e.target.value })}
                    className="min-h-14 w-full border border-line bg-surface dark:border-field px-2 py-1 font-mono text-xs"
                  />
                </label>
              )}
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label={`Remove condition ${i + 1}`}
                className="mt-5"
                onClick={() =>
                  setDraft({ ...draft, conditions: draft.conditions.filter((_, j) => j !== i) })
                }
              >
                <Trash2 />
              </Button>
            </div>
          ))}
          {draft.conditions.length < ROW_RULE_MAX_CONDITIONS && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="self-start"
              onClick={() =>
                setDraft({
                  ...draft,
                  conditions: [...draft.conditions, blank()],
                })
              }
            >
              <Plus /> Add condition
            </Button>
          )}
          {warnings.map((w) => (
            <Alert key={`${w.fact}|${w.dimension}`} tone="warning">
              Queries on {w.fact} will be refused for members of {group.name}: it can’t reach{" "}
              {w.dimension}.
            </Alert>
          ))}
        </>
      )}
      {problem && <Alert>{problem}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={save.isPending}>
          Save rule
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function PreviewAsUser({ modelId, definition }: { modelId: string; definition: ModelDefinition }) {
  const users = useQuery({ queryKey: USERS_KEY, queryFn: api.listUsers });
  const [userId, setUserId] = useState("");
  const preview = useQuery({
    queryKey: [...rowSecurityKey(modelId), "preview", userId],
    queryFn: () => api.rowPreview(modelId, userId),
    enabled: !!userId,
  });
  return (
    <section aria-label="Preview as user" className="flex flex-col gap-2">
      <h3 className="text-xs font-semibold text-fg-2">Preview as user</h3>
      <Select
        aria-label="User to preview"
        value={userId}
        onChange={(e) => setUserId(e.target.value)}
      >
        <option value="">Pick a user…</option>
        {(users.data ?? []).map((u) => (
          <option key={u.id} value={u.id}>
            {u.displayName} ({u.email})
          </option>
        ))}
      </Select>
      {preview.data && (
        <p data-testid="row-preview" className="text-xs">
          <Badge>{preview.data.scope}</Badge> {describeFilter(definition, preview.data.filter)}
          {preview.data.missingAttributes.length > 0 &&
            ` · No value for ${preview.data.missingAttributes.map((a) => a.name).join(", ")}, so rules using it don’t apply.`}
        </p>
      )}
      {preview.error && <Alert>{message(preview.error, "Couldn’t preview")}</Alert>}
    </section>
  );
}

function Editor({
  model,
  definition,
  data,
  groups,
  attributes,
}: {
  model: { id: string; name: string };
  definition: ModelDefinition;
  data: RowSecurityResponse;
  groups: Group[];
  attributes: UserAttribute[];
}) {
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState<"on" | "off" | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [pending, setPending] = useState<Overlap[] | null>(null);
  const [open, setOpen] = useState(() => new Set(data.openTables));
  const toggle = useMutation({
    mutationFn: (v: { enabled: boolean; ack?: Overlap[] }) =>
      api.setRowSecurity(model.id, {
        enabled: v.enabled,
        ...(v.ack ? { acknowledgeOverlap: v.ack } : {}),
      }),
    onSuccess: (d) => {
      qc.setQueryData(rowSecurityKey(model.id), d);
      void qc.invalidateQueries({ queryKey: ["model", model.id], exact: true });
      setConfirm(null);
      setPending(null);
    },
    onError: (e) => setPending(overlapsOf(e)),
  });
  const saveOpen = useMutation({
    // Only the tables: never resend a switch another admin may have changed since.
    mutationFn: () => api.setRowSecurity(model.id, { openTables: [...open] }),
    onSuccess: (d) => qc.setQueryData(rowSecurityKey(model.id), d),
  });
  const dimTables = definition.tables.filter((t) => t.role === "dimension");
  const ruleOf = (g: Group) => data.rules.find((r) => r.groupId === g.id);
  const openChanged =
    open.size !== data.openTables.length || data.openTables.some((k) => !open.has(k));
  return (
    <div className="flex flex-col gap-4">
      <section aria-label="Row security status" className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <Badge tone={data.enabled ? "green" : "neutral"}>{data.enabled ? "On" : "Off"}</Badge>
          <span className="text-fg-2">
            {data.enabled
              ? "Users see only rows their groups’ rules allow. Admins see everything."
              : "Everyone who can use this model sees all of its rows."}
          </span>
          <span className="flex-1" />
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              toggle.reset();
              setPending(null);
              setConfirm(data.enabled ? "off" : "on");
            }}
          >
            {data.enabled ? "Turn off…" : "Turn on…"}
          </Button>
        </div>
        {confirm && (
          <Alert
            tone="warning"
            title={confirm === "on" ? "Turn on row security?" : "Turn off row security?"}
          >
            <p>
              {confirm === "on"
                ? "Users in no group with a rule will see no rows. "
                : "Everyone who can use the model will see all of its rows. "}
              Data of runs made before this change will be visible only to admins.
            </p>
            {pending ? (
              <div className="mt-2">
                <OverlapAlert
                  overlaps={pending}
                  action={confirm === "on" ? "turn on" : "turn off"}
                  busy={toggle.isPending}
                  onAcknowledge={() => toggle.mutate({ enabled: confirm === "on", ack: pending })}
                />
              </div>
            ) : (
              <div className="mt-2 flex gap-2">
                <Button
                  size="sm"
                  disabled={toggle.isPending}
                  onClick={() => toggle.mutate({ enabled: confirm === "on" })}
                >
                  {confirm === "on" ? "Turn on" : "Turn off"}
                </Button>
                <Button size="sm" variant="outline" onClick={() => setConfirm(null)}>
                  Cancel
                </Button>
              </div>
            )}
            {toggle.error && !pending && (
              <Alert className="mt-2">
                {message(toggle.error, "Couldn’t change row security")}
              </Alert>
            )}
          </Alert>
        )}
      </section>

      <section aria-label="Row rules" className="flex flex-col gap-1.5">
        <h3 className="text-xs font-semibold text-fg-2">Rules per group</h3>
        <p className="text-xs text-fg-3">
          A user sees rows allowed by any of their groups’ rules. Rules don’t apply to admins.
        </p>
        <ul className="flex flex-col">
          {groups.map((g) => {
            const rule = ruleOf(g);
            const warn = data.warnings.filter((w) => w.groupId === g.id);
            return (
              <li key={g.id} className="flex flex-col gap-1 border-t border-line-soft py-1.5">
                <div className="flex items-center gap-2">
                  <span className="w-40 shrink-0 font-medium">{g.name}</span>
                  <span
                    className="min-w-0 flex-1 truncate text-fg-2"
                    title={ruleSummary(definition, rule, attributes)}
                  >
                    {ruleSummary(definition, rule, attributes)}
                  </span>
                  {!!rule?.invalidDimensions.length && <Badge tone="red">No longer matches</Badge>}
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`Edit rule for ${g.name}`}
                    onClick={() => setEditing(editing === g.id ? null : g.id)}
                  >
                    Edit
                  </Button>
                </div>
                {warn.map((w) => (
                  <p key={`${w.dimension}|${w.factTable}`} className="text-xs text-warn-fg">
                    Queries on {w.factTable} are refused for this group: it can’t reach{" "}
                    {definition.dimensions.find((d) => d.id === w.dimension)?.label ?? w.dimension}.
                  </p>
                ))}
                {editing === g.id && (
                  <RuleEditor
                    modelId={model.id}
                    group={g}
                    rule={rule}
                    definition={definition}
                    attributes={attributes}
                    onDone={() => setEditing(null)}
                  />
                )}
              </li>
            );
          })}
        </ul>
      </section>

      <section aria-label="Open reference tables" className="flex flex-col gap-1.5">
        <h3 className="text-xs font-semibold text-fg-2">Open reference data</h3>
        <p className="text-xs text-fg-3">
          Value lists from these tables are shown in full to users with a rule when they can’t be
          connected to it. Measures are always filtered.
        </p>
        {dimTables.length ? (
          dimTables.map((t) => (
            <label key={t.id} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={open.has(refKey(t.ref))}
                onChange={(e) => {
                  const n = new Set(open);
                  if (e.target.checked) n.add(refKey(t.ref));
                  else n.delete(refKey(t.ref));
                  setOpen(n);
                }}
                className="size-3.5 accent-[var(--color-ink)]"
              />
              {t.label}
            </label>
          ))
        ) : (
          <p className="text-xs text-fg-4">No dimension tables.</p>
        )}
        {openChanged && (
          <Button
            size="sm"
            className="self-start"
            disabled={saveOpen.isPending}
            onClick={() => saveOpen.mutate()}
          >
            Save open tables
          </Button>
        )}
        {saveOpen.error && <Alert>{message(saveOpen.error, "Couldn’t save open tables")}</Alert>}
      </section>

      <section aria-label="Overlaps" className="flex flex-col gap-1.5">
        <h3 className="text-xs font-semibold text-fg-2">Overlapping models</h3>
        {data.overlaps.pending.length > 0 && (
          <Alert tone="warning" title="Not acknowledged">
            <OverlapList overlaps={data.overlaps.pending} />
          </Alert>
        )}
        {data.overlaps.acknowledged.length > 0 ? (
          <OverlapList overlaps={data.overlaps.acknowledged} />
        ) : (
          !data.overlaps.pending.length && (
            <p className="text-xs text-fg-4">
              No other model that groups can use reads these tables.
            </p>
          )
        )}
      </section>

      <PreviewAsUser modelId={model.id} definition={definition} />
    </div>
  );
}

/** Admins: row security settings and rules of one model. */
export function RowSecurityDialog({
  model,
  definition,
  onClose,
}: {
  model: { id: string; name: string };
  definition: ModelDefinition;
  onClose: () => void;
}) {
  const q = useQuery({
    queryKey: rowSecurityKey(model.id),
    queryFn: () => api.rowSecurity(model.id),
  });
  const groups = useQuery({ queryKey: GROUPS_KEY, queryFn: api.listGroups });
  const attributes = useQuery({ queryKey: ATTRIBUTES_KEY, queryFn: api.listAttributes });
  const error = q.error ?? groups.error ?? attributes.error;
  return (
    <Dialog
      open
      wide
      onOpenChange={(o) => !o && onClose()}
      title={`Row security · ${model.name}`}
      description="Limit which rows each group sees. The server applies the rules to every query, value list, run and export of this model."
    >
      {error ? (
        <Alert>{message(error, "Couldn’t load row security")}</Alert>
      ) : q.data && groups.data && attributes.data ? (
        <Editor
          model={model}
          definition={definition}
          data={q.data}
          groups={groups.data}
          attributes={attributes.data}
        />
      ) : (
        <p className="text-fg-4">Loading…</p>
      )}
      <DialogActions>
        <Button type="button" variant="outline" onClick={onClose}>
          Close
        </Button>
      </DialogActions>
    </Dialog>
  );
}
