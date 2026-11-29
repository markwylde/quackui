import type {
  ColumnLevel,
  ColumnProtection,
  ColumnSecurityResponse,
  Group,
  ModelDefinition,
  SourceColumn,
  TableRef,
} from "@quackui/shared";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { ApiError, api } from "@/lib/api";
import { columnSecurityKey, GROUPS_KEY, USERS_KEY } from "@/lib/keys";

type Binding = { alias: string; sourceId: string };
type Version = { definition: ModelDefinition; sources: Binding[] };

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
const columnId = (c: SourceColumn) => JSON.stringify([c.schema, c.table, c.column]);
const tableName = (c: { schema: string; table: string }) =>
  c.schema === "main" ? c.table : `${c.schema}.${c.table}`;

/** Labels of the dimensions and measures that read a column. */
export function fieldsOf(def: ModelDefinition, alias: string, c: SourceColumn): string[] {
  const reads = (t: TableRef, column: string | null) =>
    t.alias === alias && t.schema === c.schema && t.table === c.table && column === c.column;
  return [
    ...def.dimensions.filter((d) => reads(d.table, d.column)),
    ...def.measures.filter((m) => reads(m.table, m.column)),
  ].map((f) => f.label);
}

/** Unprotected columns joined to a protected one: they hold the same values. */
export function joinPartners(
  version: Version,
  sourceId: string,
  c: SourceColumn,
  isProtected: (sourceId: string, c: SourceColumn) => boolean,
): string[] {
  const sourceOf = (alias: string) => version.sources.find((s) => s.alias === alias)?.sourceId;
  const out = new Set<string>();
  for (const j of version.definition.joins)
    for (const [own, other] of [
      [j.from, j.to],
      [j.to, j.from],
    ] as const) {
      if (sourceOf(own.table.alias) !== sourceId) continue;
      if (own.table.schema !== c.schema || own.table.table !== c.table) continue;
      const i = own.columns.indexOf(c.column);
      const column = other.columns[i];
      const otherSource = sourceOf(other.table.alias);
      if (i < 0 || column === undefined || otherSource === undefined) continue;
      const partner = { schema: other.table.schema, table: other.table.table, column };
      if (!isProtected(otherSource, partner)) out.add(`${tableName(partner)}.${column}`);
    }
  return [...out];
}

const summary = (p: ColumnProtection | undefined) =>
  !p
    ? "Not protected"
    : p.grants.length
      ? p.grants.map((g) => `${g.groupName}: ${g.level}`).join(", ")
      : "Hidden from everyone but admins";

function GrantEditor({
  sourceId,
  column,
  protection,
  revision,
  groups,
  onDone,
}: {
  sourceId: string;
  column: SourceColumn;
  protection: ColumnProtection | undefined;
  revision: number | undefined;
  groups: Group[];
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const [levels, setLevels] = useState<Record<string, ColumnLevel | undefined>>(() =>
    Object.fromEntries((protection?.grants ?? []).map((g) => [g.groupId, g.level])),
  );
  // As it was when the form opened: what the person is editing.
  const [expectedRevision] = useState(revision);
  const save = useMutation({
    mutationFn: (grants: { groupId: string; level: ColumnLevel }[] | null) =>
      api.setColumnSecurity(sourceId, {
        schema: column.schema,
        table: column.table,
        column: column.column,
        grants,
        ...(expectedRevision === undefined ? {} : { expectedRevision }),
      }),
    onSuccess: (data) => {
      qc.setQueryData(columnSecurityKey(sourceId), data);
      void qc.invalidateQueries({ queryKey: [...columnSecurityKey(sourceId), "preview"] });
      onDone();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === "stale_revision")
        void qc.invalidateQueries({ queryKey: columnSecurityKey(sourceId), exact: true });
    },
  });
  const name = `${tableName(column)}.${column.column}`;
  return (
    <form
      aria-label={`Access to ${name}`}
      className="flex flex-col gap-2 border border-line bg-canvas p-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(
          groups.flatMap((g) => {
            const level = levels[g.id];
            return level ? [{ groupId: g.id, level }] : [];
          }),
        );
      }}
    >
      <p className="text-xs text-fg-3">
        A user gets the highest level of their groups. Without one the column is hidden. Admins
        always see it.
      </p>
      {groups.map((g) => (
        <label key={g.id} htmlFor={`${name}-${g.id}`} className="flex items-center gap-2">
          <span className="w-40 shrink-0 font-medium">{g.name}</span>
          <Select
            id={`${name}-${g.id}`}
            aria-label={`Access of ${g.name}`}
            value={levels[g.id] ?? ""}
            onChange={(e) =>
              setLevels({ ...levels, [g.id]: (e.target.value || undefined) as ColumnLevel })
            }
          >
            <option value="">No access (hidden)</option>
            <option value="masked">Masked (•••)</option>
            <option value="full">Full</option>
          </Select>
        </label>
      ))}
      <p className="text-xs text-warn-fg">
        Saving hides the data of earlier runs of models over this source from everyone but admins.
      </p>
      {save.error && <Alert>{message(save.error, "Couldn’t save the column’s access")}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={save.isPending}>
          {protection ? "Save access" : "Protect column"}
        </Button>
        {protection && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={save.isPending}
            onClick={() => save.mutate(null)}
          >
            Remove protection
          </Button>
        )}
        <Button type="button" size="sm" variant="outline" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function PreviewAsUser({ sources }: { sources: Binding[] }) {
  const users = useQuery({ queryKey: USERS_KEY, queryFn: api.listUsers });
  const [userId, setUserId] = useState("");
  const previews = useQueries({
    queries: sources.map((s) => ({
      queryKey: [...columnSecurityKey(s.sourceId), "preview", userId],
      queryFn: () => api.columnPreview(s.sourceId, userId),
      enabled: !!userId,
      // Grants may have changed since the last look.
      staleTime: 0,
    })),
  });
  const error = previews.find((p) => p.error)?.error;
  const ready = !!userId && previews.every((p) => p.data);
  const names = (level: "hidden" | "masked") =>
    previews
      .flatMap((p) => p.data?.[level] ?? [])
      .map((c) => `${tableName(c)}.${c.column}`)
      .join(", ") || "none";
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
      {ready && (
        <dl data-testid="column-preview" className="grid grid-cols-[auto_1fr] gap-x-3 text-xs">
          <dt>Hidden</dt>
          <dd className="font-mono">{names("hidden")}</dd>
          <dt>Masked</dt>
          <dd className="font-mono">{names("masked")}</dd>
        </dl>
      )}
      {error && <Alert>{message(error, "Couldn’t preview")}</Alert>}
    </section>
  );
}

function Editor({
  model,
  version,
  bindings,
  security,
  columns,
  groups,
}: {
  model: { name: string };
  version: Version;
  /** Each source once, under its first alias. */
  bindings: Binding[];
  security: Map<string, ColumnSecurityResponse>;
  columns: Map<string, SourceColumn[]>;
  groups: Group[];
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const protectionOf = (sourceId: string, c: SourceColumn) =>
    security.get(sourceId)?.protections.find((p) => columnId(p) === columnId(c));
  const aliasesOf = (sourceId: string) =>
    version.sources.filter((s) => s.sourceId === sourceId).map((s) => s.alias);
  const needle = search.trim().toLowerCase();
  return (
    <div className="flex flex-col gap-4">
      <Alert tone="info">
        A protection covers the column in every model over the source. Views and copies of a column
        aren’t traced: protect those too.
      </Alert>
      <input
        aria-label="Search columns"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Search columns or fields"
        className="h-8 border border-line bg-surface dark:border-field px-2"
      />
      {bindings.map(({ sourceId, alias }) => {
        const known = columns.get(sourceId) ?? [];
        // Missing columns, and protected ones of tables this model doesn't read, stay manageable.
        const extra = (security.get(sourceId)?.protections ?? []).filter(
          (p) => !known.some((c) => columnId(c) === columnId(p)),
        );
        const rows = [...known, ...extra].flatMap((c) => {
          const fields = aliasesOf(sourceId).flatMap((a) => fieldsOf(version.definition, a, c));
          const text = `${tableName(c)}.${c.column} ${fields.join(" ")}`.toLowerCase();
          return text.includes(needle) ? [{ c, fields: [...new Set(fields)] }] : [];
        });
        return (
          <section key={sourceId} aria-label={`Columns of ${alias}`}>
            <h3 className="text-xs font-semibold text-fg-2">
              {security.get(sourceId)?.sourceName ?? alias}
            </h3>
            <ul className="flex flex-col">
              {rows.map(({ c, fields }) => {
                const p = protectionOf(sourceId, c);
                const key = `${sourceId}|${columnId(c)}`;
                const name = `${tableName(c)}.${c.column}`;
                const others = (p?.models ?? []).filter((m) => m !== model.name);
                const partners = p
                  ? joinPartners(version, sourceId, c, (s, x) => !!protectionOf(s, x))
                  : [];
                return (
                  <li key={key} className="flex flex-col gap-1 border-t border-line-soft py-1.5">
                    <div className="flex items-center gap-2">
                      <span className="w-60 shrink-0 truncate font-mono text-xs" title={name}>
                        {name}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-fg-2">
                        {fields.length ? fields.join(", ") : "No fields"}
                      </span>
                      <span className="max-w-60 truncate text-xs text-fg-3" title={summary(p)}>
                        {summary(p)}
                      </span>
                      {p && <Badge tone="green">Protected</Badge>}
                      {p?.missing && <Badge tone="red">Column missing</Badge>}
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={`${p ? "Edit" : "Protect"} ${name}`}
                        onClick={() => setEditing(editing === key ? null : key)}
                      >
                        {p ? "Edit" : "Protect"}
                      </Button>
                    </div>
                    {p?.missing && (
                      <p className="text-xs text-warn-fg">
                        The source no longer has this column, so models over it can’t be saved. If
                        it was renamed, protect the new column; then remove this protection.
                      </p>
                    )}
                    {partners.length > 0 && (
                      <p className="text-xs text-warn-fg">
                        {partners.join(", ")} {partners.length === 1 ? "is" : "are"} joined to it
                        and {partners.length === 1 ? "holds" : "hold"} the same values, unprotected.
                      </p>
                    )}
                    {others.length > 0 && (
                      <p className="text-xs text-fg-3">Also affects: {others.join(", ")}</p>
                    )}
                    {editing === key && (
                      <GrantEditor
                        sourceId={sourceId}
                        column={c}
                        protection={p}
                        revision={security.get(sourceId)?.policyRevision}
                        groups={groups}
                        onDone={() => setEditing(null)}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      <PreviewAsUser sources={bindings} />
    </div>
  );
}

/** Admins: which columns of a model's sources are protected, and who may read them. */
export function ColumnSecurityDialog({
  model,
  version,
  onClose,
}: {
  model: { name: string };
  version: Version;
  onClose: () => void;
}) {
  const bindings = version.sources.filter(
    (s, i, all) => all.findIndex((x) => x.sourceId === s.sourceId) === i,
  );
  const groups = useQuery({ queryKey: GROUPS_KEY, queryFn: api.listGroups });
  const security = useQueries({
    queries: bindings.map((b) => ({
      queryKey: columnSecurityKey(b.sourceId),
      queryFn: () => api.columnSecurity(b.sourceId),
    })),
  });
  const details = useQueries({
    queries: bindings.map((b) => ({
      queryKey: ["source", b.sourceId],
      queryFn: () => api.getSource(b.sourceId),
    })),
  });
  const error = [groups, ...security, ...details].find((q) => q.error)?.error;
  const ready = groups.data && [...security, ...details].every((q) => q.data);
  const used = (sourceId: string, schema: string, table: string) =>
    version.definition.tables.some(
      (t) =>
        t.role !== "ignored" &&
        t.ref.schema === schema &&
        t.ref.table === table &&
        version.sources.some((s) => s.alias === t.ref.alias && s.sourceId === sourceId),
    );
  return (
    <Dialog
      open
      wide
      onOpenChange={(o) => !o && onClose()}
      title={`Column security · ${model.name}`}
      description="Hide or mask columns per group. The server applies it to every query, formula, value list, run and export."
    >
      {error ? (
        <Alert>{message(error, "Couldn’t load column security")}</Alert>
      ) : ready && groups.data ? (
        <Editor
          model={model}
          version={version}
          bindings={bindings}
          security={
            new Map(
              security.flatMap((q, i) =>
                q.data ? [[(bindings[i] as Binding).sourceId, q.data] as const] : [],
              ),
            )
          }
          columns={
            new Map(
              details.map((q, i) => {
                const { sourceId } = bindings[i] as Binding;
                return [
                  sourceId,
                  (q.data?.catalog?.tables ?? [])
                    .filter((t) => used(sourceId, t.schema, t.name))
                    .flatMap((t) =>
                      t.columns.map((c) => ({ schema: t.schema, table: t.name, column: c.name })),
                    ),
                ] as const;
              }),
            )
          }
          groups={groups.data}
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
