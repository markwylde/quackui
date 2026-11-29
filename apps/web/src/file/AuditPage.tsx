import {
  AUDIT_ACTIONS,
  AUDIT_KINDS,
  AUDIT_OUTCOMES,
  AUDIT_RETENTION_MAX_DAYS,
  AUDIT_RETENTION_MIN_DAYS,
  type AuditEntry,
  type AuditFilter,
  type AuditKind,
  type AuditOutcome,
  auditKindOf,
  shortensRetention,
} from "@quackui/shared";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ScrollText } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { z } from "zod";
import { useFileListCommands } from "@/browser/file-list";
import { saveFile } from "@/components/export/exports";
import { dateTime } from "@/components/runs/RunBits";
import { when } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/input";
import { ApiError, api } from "@/lib/api";
import {
  ACTION_LABEL,
  actionLabel,
  actorLabel,
  dayStart,
  entryDetails,
  fieldLabel,
  isDay,
  KIND_LABEL,
  retentionText,
} from "@/lib/audit";
import { AUDIT_KEY, AUDIT_SETTINGS_KEY, USERS_KEY } from "@/lib/keys";
import {
  Cell,
  type Column,
  DataGrid,
  FilePage,
  FilterInput,
  FilterSelect,
  PreviewEmpty,
  PreviewHeader,
  PreviewSection,
  useSelected,
} from "@/shell/ListPreview";

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
const RESULT_LABEL: Record<AuditOutcome, string> = { success: "Succeeded", failure: "Failed" };
const oneOf = <T extends string>(values: readonly T[], v: string | null): T | "" =>
  values.find((x) => x === v) ?? "";

/** The search text, once typing pauses. */
function useSettled(value: string, ms = 300) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (value === settled) return;
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, settled, ms]);
  return settled;
}

/** File › Audit log (admins): who signed in, changed, exported or sent what. */
export function AuditPage() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  // The search text may hold personal data, so it stays out of the address and history.
  const [query, setQuery] = useState("");
  const q = useSettled(query.trim());
  const kind: AuditKind | "" = oneOf(AUDIT_KINDS, params.get("kind"));
  const outcome: AuditOutcome | "" = oneOf(AUDIT_OUTCOMES, params.get("outcome"));
  // An action this version doesn't know may still be asked for by address.
  const action = (params.get("action") ?? "").slice(0, 100);
  const person = params.get("person") ?? "";
  const actorId = z.uuid().safeParse(person).success ? person : "";
  const from = isDay(params.get("from") ?? "") ? (params.get("from") as string) : "";
  const to = isDay(params.get("to") ?? "") ? (params.get("to") as string) : "";
  const filter: AuditFilter = {
    kind: kind || undefined,
    action: action || undefined,
    outcome: outcome || undefined,
    actorId: actorId || undefined,
    from: from ? dayStart(from) : undefined,
    to: to ? dayStart(to, 1) : undefined,
    q: q || undefined,
  };
  const users = useQuery({ queryKey: USERS_KEY, queryFn: api.listUsers });
  const settings = useQuery({ queryKey: AUDIT_SETTINGS_KEY, queryFn: api.auditSettings });
  const list = useInfiniteQuery({
    queryKey: [...AUDIT_KEY, filter],
    queryFn: ({ pageParam }) => api.listAudit({ ...filter, before: pageParam ?? undefined }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
  });
  const rows = list.data?.pages.flatMap((p) => p.entries) ?? [];
  const [selected, select] = useSelected(rows.map((r) => r.id));
  const current = rows.find((r) => r.id === selected) ?? null;

  const update = (values: Record<string, string | undefined>) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        for (const [key, value] of Object.entries(values)) {
          if (value === undefined) continue;
          if (value) n.set(key, value);
          else n.delete(key);
        }
        n.delete("selected");
        return n;
      },
      { replace: true },
    );
  useFileListCommands({
    ids: rows.map((r) => r.id),
    selected,
    select,
    filters: { query, kind, action, outcome, actorId, from, to },
    more: list.hasNextPage ? () => list.fetchNextPage() : undefined,
    setFilters(input) {
      if (input.query !== undefined) setQuery(input.query);
      const { kind, action, outcome, actorId, from, to } = input;
      update({ kind, action, outcome, person: actorId, from, to });
    },
  });

  const exporting = useRef<AbortController | null>(null);
  useEffect(() => () => exporting.current?.abort(), []);
  const exportLog = useMutation({
    mutationFn: () => {
      exporting.current = new AbortController();
      // What the box says now, even if the list hasn't caught up with it.
      return api.exportAudit({ ...filter, q: query.trim() || undefined }, exporting.current.signal);
    },
    onSuccess: (file) => {
      saveFile(file);
      // The export is an entry itself.
      qc.invalidateQueries({ queryKey: AUDIT_KEY });
    },
  });
  const [editing, setEditing] = useState(false);
  const filtered = !!(kind || action || outcome || actorId || from || to || q);

  const columns: Column<AuditEntry>[] = [
    {
      key: "at",
      label: "When",
      width: "minmax(0,0.9fr)",
      render: (e) => (
        <span className="truncate" title={dateTime(e.at)}>
          {when(e.at)}
        </span>
      ),
    },
    {
      key: "actor",
      label: "Who",
      width: "minmax(0,1.2fr)",
      render: (e) => <Cell main={actorLabel(e)} sub={e.actor.email} />,
    },
    {
      key: "action",
      label: "What",
      width: "minmax(0,1.1fr)",
      render: (e) => <Cell strong main={actionLabel(e)} />,
    },
    {
      key: "item",
      label: "Item",
      width: "minmax(0,1.4fr)",
      render: (e) => <Cell main={e.target.name ?? "—"} />,
    },
    {
      key: "result",
      label: "Result",
      width: "92px",
      render: (e) => (
        <span>
          <ResultBadge outcome={e.outcome} />
        </span>
      ),
    },
  ];

  return (
    <FilePage
      title="Audit log"
      sub={`Who signed in, changed access or content, exported data or had it delivered.${
        settings.data ? ` Entries are kept ${keptFor(settings.data.retentionDays)}.` : ""
      }`}
      actions={
        <>
          <Button
            variant="outline"
            size="sm"
            disabled={!settings.data}
            onClick={() => setEditing(true)}
          >
            Retention…
          </Button>
          <Button size="sm" disabled={exportLog.isPending} onClick={() => exportLog.mutate()}>
            {exportLog.isPending ? "Exporting…" : "Export CSV"}
          </Button>
        </>
      }
      filters={
        <>
          <FilterInput
            label="Search the audit log"
            placeholder="Search people and items"
            value={query}
            onChange={setQuery}
          />
          <FilterSelect
            label="Kind"
            value={kind}
            onChange={(v) =>
              update({ kind: v, ...(v && auditKindOf(action) !== v && { action: "" }) })
            }
          >
            <option value="">Everything</option>
            {AUDIT_KINDS.map((k) => (
              <option key={k} value={k}>
                {KIND_LABEL[k]}
              </option>
            ))}
          </FilterSelect>
          <FilterSelect label="Action" value={action} onChange={(v) => update({ action: v })}>
            <option value="">Any</option>
            {action && !auditKindOf(action) && <option value={action}>{action}</option>}
            {AUDIT_KINDS.filter((k) => !kind || k === kind || k === auditKindOf(action)).map(
              (k) => (
                <optgroup key={k} label={KIND_LABEL[k]}>
                  {AUDIT_ACTIONS[k].map((a) => (
                    <option key={a} value={a}>
                      {ACTION_LABEL[a]}
                    </option>
                  ))}
                </optgroup>
              ),
            )}
          </FilterSelect>
          <FilterSelect label="Person" value={actorId} onChange={(v) => update({ person: v })}>
            <option value="">Anyone</option>
            {actorId && !users.data?.some((u) => u.id === actorId) && (
              <option value={actorId}>Someone else</option>
            )}
            {users.data?.map((u) => (
              <option key={u.id} value={u.id}>
                {u.displayName} ({u.email})
              </option>
            ))}
          </FilterSelect>
          <FilterSelect label="Result" value={outcome} onChange={(v) => update({ outcome: v })}>
            <option value="">Any</option>
            {AUDIT_OUTCOMES.map((o) => (
              <option key={o} value={o}>
                {RESULT_LABEL[o]}
              </option>
            ))}
          </FilterSelect>
          <FilterDay label="From" value={from} onChange={(v) => update({ from: v })} />
          <FilterDay label="To" value={to} onChange={(v) => update({ to: v })} />
        </>
      }
      preview={
        current ? (
          <EntryPreview entry={current} />
        ) : (
          <PreviewEmpty>Select an entry to see what changed.</PreviewEmpty>
        )
      }
    >
      {list.error && <Alert>{message(list.error, "Couldn’t load the audit log")}</Alert>}
      {exportLog.error && exportLog.error.name !== "AbortError" && (
        <Alert>{message(exportLog.error, "The export failed")}</Alert>
      )}
      <DataGrid
        label="Audit log"
        columns={columns}
        rows={rows}
        rowKey={(e) => e.id}
        rowLabel={(e) =>
          `${actionLabel(e)}${e.target.name ? ` ${e.target.name}` : ""}, ${actorLabel(e)}, ${dateTime(e.at)}`
        }
        selected={selected}
        onSelect={select}
        loading={list.isPending}
        empty={
          filtered ? (
            "No entries match these filters."
          ) : (
            <>
              <ScrollText aria-hidden className="size-6 text-fg-faint" strokeWidth={1.5} />
              <span>Nothing has been recorded yet.</span>
            </>
          )
        }
        footer={
          list.hasNextPage && (
            <div className="flex justify-center border-t border-line-soft py-2.5">
              <Button
                variant="outline"
                size="sm"
                onClick={() => void list.fetchNextPage()}
                disabled={list.isFetchingNextPage}
              >
                {list.isFetchingNextPage ? "Loading…" : "Load more"}
              </Button>
            </div>
          )
        }
      />
      {editing && settings.data && (
        <RetentionDialog current={settings.data.retentionDays} onClose={() => setEditing(false)} />
      )}
    </FilePage>
  );
}

const keptFor = (days: number | null) => (days === null ? "forever" : `for ${retentionText(days)}`);

function ResultBadge({ outcome }: { outcome: AuditOutcome }) {
  return <Badge tone={outcome === "success" ? "green" : "red"}>{RESULT_LABEL[outcome]}</Badge>;
}

/** A date filter, 30px tall like the others. */
function FilterDay({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <label className="flex items-center gap-1.5 text-fg-2">
      {label}
      <input
        type="date"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-[30px] border border-field bg-surface px-1.5 text-[13px] text-fg focus:border-fg-4 focus:outline-2 focus:outline-offset-0 focus:outline-accent/60"
      />
    </label>
  );
}

/** A named detail whose value may be long. */
function Detail({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-[12.5px]">
      <span className="shrink-0 text-fg">{k}</span>
      <span className="min-w-0 text-right break-words text-fg-3">{v}</span>
    </div>
  );
}

function EntryPreview({ entry: e }: { entry: AuditEntry }) {
  const { changes, rest } = entryDetails(e.details);
  return (
    <>
      <PreviewHeader
        title={actionLabel(e)}
        badge={<ResultBadge outcome={e.outcome} />}
        meta={e.target.name ?? undefined}
      />
      {changes.length > 0 && (
        <PreviewSection title="Changes">
          {changes.map((c) => (
            <div key={c.field} className="flex flex-col gap-0.5 text-[12.5px]">
              <span className="text-fg">{fieldLabel(c.field)}</span>
              <span className="break-words text-fg-3">
                {c.from} <span aria-hidden>→</span>
                <span className="sr-only">to</span> <span className="text-fg">{c.to}</span>
              </span>
              {c.unchanged && <span className="text-fg-4">{c.unchanged}</span>}
            </div>
          ))}
        </PreviewSection>
      )}
      <PreviewSection title="Who and when">
        <Detail k="Who" v={actorLabel(e)} />
        {e.actor.email && <Detail k="Email" v={e.actor.email} />}
        <Detail k="When" v={dateTime(e.at)} />
        {e.ip && <Detail k="IP address" v={e.ip} />}
      </PreviewSection>
      {(e.target.type || e.target.name) && (
        <PreviewSection title="Item">
          {e.target.type && <Detail k="Type" v={fieldLabel(e.target.type)} />}
          {e.target.name && <Detail k="Name" v={e.target.name} />}
          {e.target.id && <Detail k="Id" v={e.target.id} />}
        </PreviewSection>
      )}
      {rest.length > 0 && (
        <PreviewSection title="Details">
          {rest.map((d) => (
            <Detail key={d.field} k={fieldLabel(d.field)} v={d.value} />
          ))}
        </PreviewSection>
      )}
    </>
  );
}

/** How long entries are kept. Keeping them for less asks again before saving. */
function RetentionDialog({ current, onClose }: { current: number | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [forever, setForever] = useState(current === null);
  const [days, setDays] = useState(String(current ?? 365));
  const [confirming, setConfirming] = useState(false);
  // The value the admin is looking at; a 409 replaces it.
  const [seen, setSeen] = useState(current);
  const n = Number(days);
  const value = forever ? null : n;
  const valid =
    forever ||
    (Number.isInteger(n) && n >= AUDIT_RETENTION_MIN_DAYS && n <= AUDIT_RETENTION_MAX_DAYS);
  const save = useMutation({
    mutationFn: () => api.saveAuditSettings({ retentionDays: value, expected: seen }),
    onSuccess: (s) => {
      qc.setQueryData(AUDIT_SETTINGS_KEY, s);
      qc.invalidateQueries({ queryKey: AUDIT_KEY });
      onClose();
    },
    onError: (err) => {
      setConfirming(false);
      if (!(err instanceof ApiError) || err.code !== "retention_changed") return;
      const now = (err.details as { retentionDays?: number | null } | undefined)?.retentionDays;
      if (now === undefined) return;
      qc.setQueryData(AUDIT_SETTINGS_KEY, { retentionDays: now });
      setSeen(now);
      setForever(now === null);
      if (now !== null) setDays(String(now));
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid || save.isPending) return;
    if (!confirming && shortensRetention(seen, value)) {
      save.reset();
      setConfirming(true);
    } else save.mutate();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !save.isPending && onClose()}
      title={confirming ? "Delete older entries?" : "Audit log retention"}
      description={
        confirming
          ? `Entries older than ${retentionText(value)} will be deleted for good, within the hour and from then on. This can’t be undone.`
          : "How long entries are kept before they are deleted."
      }
    >
      <form onSubmit={submit} className="flex flex-col gap-3.5">
        {save.error && <Alert>{message(save.error, "Couldn’t save")}</Alert>}
        {!confirming && (
          <>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={forever}
                onChange={(e) => setForever(e.target.checked)}
              />
              Keep entries forever
            </label>
            {!forever && (
              <Field
                label="Days to keep entries"
                id="audit-days"
                hint={`From ${AUDIT_RETENTION_MIN_DAYS} to ${AUDIT_RETENTION_MAX_DAYS.toLocaleString()} days`}
              >
                <Input
                  id="audit-days"
                  type="number"
                  min={AUDIT_RETENTION_MIN_DAYS}
                  max={AUDIT_RETENTION_MAX_DAYS}
                  step={1}
                  required
                  value={days}
                  onChange={(e) => setDays(e.target.value)}
                />
              </Field>
            )}
          </>
        )}
        <DialogActions>
          <Button
            type="button"
            variant="outline"
            disabled={save.isPending}
            onClick={() => (confirming ? setConfirming(false) : onClose())}
          >
            {confirming ? "Back" : "Cancel"}
          </Button>
          <Button
            type="submit"
            variant={confirming ? "danger" : "primary"}
            disabled={!valid || save.isPending}
          >
            {confirming ? "Delete older entries" : "Save"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
