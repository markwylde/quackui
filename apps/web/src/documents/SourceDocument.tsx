import { type WireCatalogTable as CatalogTable, type ColumnStats, tableKey } from "@quackui/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Boxes, KeyRound, Link2, PanelLeft, RefreshCw, Table2 } from "lucide-react";
import { useState } from "react";
import { hasRole } from "@/auth";
import { askToDelete, useDecisions } from "@/browser/decisions";
import { useSourceCommands } from "@/browser/source";
import { CsvSettingsPanel } from "@/components/sources/CsvSettingsPanel";
import {
  connectionLine,
  PostgresSourceDialog,
  SSL_MODE_LABEL,
} from "@/components/sources/PostgresSourceDialog";
import { plural, SOURCE_STATUS, SourceStatusBadge, sourceWhere } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ApiError, api } from "@/lib/api";
import { FORMAT_LABEL } from "@/lib/csv-settings";
import { formatBytes, formatCount, timeAgo } from "@/lib/format";
import { SOURCES_KEY } from "@/lib/keys";
import { useShell } from "@/shell/context";
import {
  DocBody,
  DocError,
  DocHeader,
  DocLoading,
  DocPanel,
  DocTable,
  useDocTitle,
} from "@/shell/DocFrame";
import { PaneEmpty, PaneItem, PaneSlot } from "@/shell/Pane";
import { DocRibbon, type RibbonTab } from "@/shell/Ribbon";
import { Status } from "@/shell/Status";
import { useDoc } from "@/shell/slots";
import { useWorkspace, useWorkspaceState } from "@/shell/workspace";

const statValue = (v: ColumnStats["min"]) => (v === null || v === undefined ? "—" : String(v));
const tableName = (t: CatalogTable) => (t.schema === "main" ? t.name : `${t.schema}.${t.name}`);

/** A source: its tables on the left, the selected table's columns, keys and statistics. */
export function SourceDocument() {
  const doc = useDoc();
  const shell = useShell();
  const ws = useWorkspace();
  const qc = useQueryClient();
  const isAdmin = hasRole(shell.user, "admin");
  const q = useQuery({ queryKey: ["source", doc.ref], queryFn: () => api.getSource(doc.ref) });
  const scan = useMutation({
    mutationFn: api.scanSources,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: SOURCES_KEY });
      qc.invalidateQueries({ queryKey: ["source", doc.ref] });
    },
  });
  const leftHidden = useWorkspaceState((s) => s.panes.left.hidden);
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [scanWarning, setScanWarning] = useState<string | null>(null);
  const decisions = useDecisions();
  const del = useMutation({
    mutationFn: () => api.deleteSource(doc.ref),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: SOURCES_KEY });
      shell.dropDoc({ kind: "source", ref: doc.ref });
    },
  });
  const askDelete = (name: string) => {
    del.reset();
    void askToDelete(
      decisions.ask,
      `source:${doc.ref}`,
      `Delete ${name}?`,
      "Its connection and stored password are removed; the database itself is untouched.",
      "Delete source",
      () => del.mutateAsync(),
    ).catch(() => {});
  };
  useDocTitle(q.data?.source.name);

  const source = q.data?.source;
  const tables = q.data?.catalog?.tables ?? [];
  const key = (t: CatalogTable) => tableKey(t.schema, t.name);
  const current = tables.find((t) => key(t) === selected) ?? tables[0];
  useSourceCommands(
    doc.active ? { docId: doc.id, tables, select: (table) => setSelected(key(table)) } : null,
  );
  const ready = source?.status === "ready";

  const tabs: RibbonTab[] = [
    {
      id: "home",
      label: "Home",
      groups: [
        {
          label: "Source",
          commands: [
            {
              id: "src.model",
              label: "New model",
              icon: Boxes,
              disabled: !isAdmin
                ? "Only admins create models"
                : !ready
                  ? "The source isn’t ready"
                  : null,
              run: () => shell.openFile("new", `?kind=model&source=${doc.ref}`),
              keywords: "from this source",
            },
            {
              id: "src.rescan",
              label: "Rescan",
              icon: RefreshCw,
              disabled: !isAdmin
                ? "Only admins rescan sources"
                : scan.isPending
                  ? "Scanning…"
                  : null,
              run: () => scan.mutate(),
            },
          ],
        },
        {
          label: "Show",
          commands: [
            {
              id: "src.tables",
              label: "Tables pane",
              icon: PanelLeft,
              pressed: !leftHidden,
              run: () => ws.setPane("left", { hidden: !leftHidden }),
            },
          ],
        },
      ],
    },
  ];

  const content = () => {
    if (q.error)
      return <DocError error={q.error} what="source" onClose={() => void shell.closeDoc(doc.id)} />;
    if (!source) return <DocLoading what="source" />;
    const referencedBy = current
      ? tables.filter((t) =>
          t.foreignKeys.some((f) => f.refTable === current.name && f.refSchema === current.schema),
        )
      : [];
    const stats = current ? (q.data?.stats?.columns[key(current)] ?? {}) : {};
    return (
      <DocBody>
        <DocHeader
          title={source.name}
          badge={<SourceStatusBadge source={source} />}
          meta={[
            FORMAT_LABEL[source.format],
            sourceWhere(source),
            source.location === "postgres" ? null : formatBytes(source.sizeBytes),
            `read ${timeAgo(source.introspectedAt)}`,
          ]
            .filter(Boolean)
            .join(" · ")}
        />
        {q.data?.postgres && (
          <DocPanel
            title="Connection"
            action={
              isAdmin && (
                <span className="flex gap-2">
                  <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
                    Edit
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-bad"
                    onClick={() => askDelete(source.name)}
                  >
                    Delete
                  </Button>
                </span>
              )
            }
          >
            <dl className="grid grid-cols-[8rem_1fr] gap-x-4 gap-y-1 px-4 py-3 text-[13px]">
              <dt className="text-fg-3">Server</dt>
              <dd className="font-mono text-xs">{connectionLine(q.data.postgres)}</dd>
              <dt className="text-fg-3">TLS</dt>
              <dd>{SSL_MODE_LABEL[q.data.postgres.sslMode]}</dd>
              <dt className="text-fg-3">Schemas</dt>
              <dd>{q.data.postgres.schemas.length ? q.data.postgres.schemas.join(", ") : "All"}</dd>
              <dt className="text-fg-3">Password</dt>
              <dd>{q.data.postgres.passwordSet ? "Set" : "Not set"}</dd>
            </dl>
          </DocPanel>
        )}
        {editing && q.data?.postgres && (
          <PostgresSourceDialog
            source={source}
            connection={q.data.postgres}
            onClose={() => setEditing(false)}
            onSaved={(_, warning) => setScanWarning(warning ?? null)}
          />
        )}
        {scanWarning && <Alert>{scanWarning}</Alert>}
        {del.error && (
          <Alert>
            {del.error instanceof ApiError ? del.error.message : "Couldn’t delete the source"}
          </Alert>
        )}
        {source.error && <Alert>{source.error}</Alert>}
        {scan.error && (
          <Alert>{scan.error instanceof ApiError ? scan.error.message : "Rescan failed"}</Alert>
        )}
        {!!q.data?.withheldStats?.length && (
          <p className="text-xs text-fg-3">
            Row counts and column statistics are hidden for tables that a row-secured model reads.
          </p>
        )}
        {!q.data?.catalog && !source.error && (
          <p className="text-fg-3">
            {source.location === "postgres"
              ? "This database hasn’t been read yet."
              : "This file hasn’t been read yet."}
          </p>
        )}
        {q.data?.csv && (
          <CsvSettingsPanel
            sourceId={source.id}
            settings={q.data.csv.settings}
            dialect={q.data.csv.dialect}
            canEdit={isAdmin}
          />
        )}
        {current && (
          <DocPanel
            title={<span className="font-mono text-[13px]">{tableName(current)}</span>}
            action={
              <span className="text-xs text-fg-3">
                {current.rowCount === undefined
                  ? "Row count hidden"
                  : `${formatCount(current.rowCount)} rows`}{" "}
                · {current.columns.length} columns
              </span>
            }
          >
            {current.comment && (
              <p className="border-b border-line-soft px-3.5 py-2.5 text-fg-2">{current.comment}</p>
            )}
            <DocTable
              label={`Columns of ${tableName(current)}`}
              head={[
                { label: "Column" },
                { label: "Type" },
                { label: "Keys" },
                { label: "≈ Distinct", align: "right" },
                { label: "Range" },
              ]}
            >
              {current.columns.map((c) => {
                const fk = current.foreignKeys.find((f) => f.columns.includes(c.name));
                const unique = current.uniqueKeys.some((u) => u.length === 1 && u[0] === c.name);
                const s = stats[c.name];
                return (
                  <tr key={c.name}>
                    <td>
                      <div className="font-mono text-[13px]">{c.name}</div>
                      {c.comment && <div className="mt-0.5 text-xs text-fg-3">{c.comment}</div>}
                    </td>
                    <td className="font-mono text-xs text-fg-2">
                      {c.type}
                      {!c.nullable && <span className="ml-1.5 text-fg-4">not null</span>}
                      {!c.supported && (
                        <div className="mt-1">
                          <Badge>not modelled</Badge>
                        </div>
                      )}
                    </td>
                    <td>
                      <div className="flex flex-wrap gap-1">
                        {current.primaryKey?.includes(c.name) && (
                          <Badge tone="duck">
                            <KeyRound aria-hidden className="size-3" /> PK
                          </Badge>
                        )}
                        {unique && <Badge tone="blue">UQ</Badge>}
                        {fk && (
                          <Badge tone="green">
                            <Link2 aria-hidden className="size-3" /> {fk.refTable}.
                            {fk.refColumns.join(", ")}
                          </Badge>
                        )}
                      </div>
                    </td>
                    <td className="text-right text-fg-2">{formatCount(s?.approxDistinct)}</td>
                    <td className="text-xs text-fg-3">
                      {s ? `${statValue(s.min)} … ${statValue(s.max)}` : "—"}
                    </td>
                  </tr>
                );
              })}
            </DocTable>
          </DocPanel>
        )}
        {current && (current.foreignKeys.length > 0 || referencedBy.length > 0) && (
          <DocPanel title="Relationships">
            <ul className="flex flex-col gap-1 px-3.5 py-2.5 text-fg-2">
              {current.foreignKeys.map((f) => (
                <li key={f.columns.join()} className="font-mono text-xs">
                  {current.name}.{f.columns.join(", ")} → {f.refTable}.{f.refColumns.join(", ")}
                </li>
              ))}
              {referencedBy.map((t) => (
                <li key={key(t)}>
                  Referenced by{" "}
                  <button
                    type="button"
                    className="font-mono text-xs underline underline-offset-2"
                    onClick={() => setSelected(key(t))}
                  >
                    {tableName(t)}
                  </button>
                </li>
              ))}
            </ul>
          </DocPanel>
        )}
      </DocBody>
    );
  };

  return (
    <>
      <DocRibbon tabs={tabs} />
      <PaneSlot
        side="left"
        tabs={[
          {
            id: "tables",
            label: "Tables",
            count: tables.length,
            content: tables.length ? (
              <div className="py-1">
                {tables.map((t) => (
                  <PaneItem
                    key={key(t)}
                    selected={current ? key(current) === key(t) : false}
                    onClick={() => setSelected(key(t))}
                    icon={<Table2 />}
                    label={<span className="font-mono">{tableName(t)}</span>}
                    trail={t.rowCount === undefined ? "—" : formatCount(t.rowCount)}
                  />
                ))}
              </div>
            ) : (
              <PaneEmpty>{q.isPending ? "Loading…" : "No tables."}</PaneEmpty>
            ),
          },
        ]}
      />
      <Status
        items={
          source
            ? [
                {
                  text: SOURCE_STATUS[source.status].label,
                  tone: ready ? "ok" : source.status === "pending" ? "busy" : "bad",
                },
                { text: plural(tables.length, "table") },
                ...(source.location === "postgres"
                  ? []
                  : [{ text: formatBytes(source.sizeBytes) }]),
              ]
            : []
        }
      />
      {content()}
    </>
  );
}
