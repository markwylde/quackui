import type { Calculation, Measure } from "@quackui/shared";
import { useQuery } from "@tanstack/react-query";
import {
  Columns3,
  FilePlus2,
  Layers,
  PanelLeft,
  PanelRight,
  Pencil,
  Rows3,
  ShieldCheck,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { hasRole } from "@/auth";
import { useDocumentReady } from "@/browser/document-ready";
import { ColumnSecurityDialog } from "@/components/access/ColumnSecurityDialog";
import { ModelPermissionsDialog } from "@/components/access/dialogs";
import { RowSecurityDialog } from "@/components/access/RowSecurityDialog";
import { AggregatesDialog } from "@/components/model/AggregatesDialog";
import { CalculationEditor } from "@/components/model/CalculationEditor";
import { FieldTree } from "@/components/model/FieldTree";
import { ColumnScopeNotice, RowScopeNotice } from "@/components/rows/notices";
import { ModelStatusBadge, plural, shortDate } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { CHANGE_REASON, OnlyAdmins, useModelUsage } from "@/file/ModelsPage";
import { api } from "@/lib/api";
import { timeAgo } from "@/lib/format";
import { useShell } from "@/shell/context";
import {
  DocBody,
  DocError,
  DocHeader,
  DocLoading,
  DocPanel,
  DocTable,
  GONE,
  useDocTitle,
  useForgetWhenGone,
} from "@/shell/DocFrame";
import { PaneEmpty, PaneItem, PaneSection, PaneSlot } from "@/shell/Pane";
import { DocRibbon, type ModeControl, type RibbonTab } from "@/shell/Ribbon";
import { Status } from "@/shell/Status";
import { useDoc } from "@/shell/slots";
import { useWorkspace, useWorkspaceState } from "@/shell/workspace";
import { ModelEditor } from "./ModelEditor";
import { draftFromVersion } from "./modelSession";

function adds(m: Measure): string {
  if (m.additivity.kind === "additive") return "Adds up";
  if (m.additivity.kind === "non_additive") return "Doesn’t add up";
  return "Except over time";
}

/** A saved model: its fields as reports see them (Reading), or the review editor (Editing). */
export function ModelDocument() {
  const doc = useDoc();
  const shell = useShell();
  const ws = useWorkspace();
  // Deleted or no longer usable: show not found and drop what it showed.
  const [gone, setGone] = useState(false);
  const q = useQuery({
    queryKey: ["model", doc.ref],
    queryFn: () => api.getModel(doc.ref),
    enabled: !gone,
  });
  useForgetWhenGone(
    setGone,
    [q.error],
    [
      ["model", doc.ref],
      ["model", doc.ref, "versions"],
    ],
  );
  useDocTitle(q.data?.model.name);
  const isAdmin = hasRole(shell.user, "admin");
  const mode: ModeControl = {
    mode: doc.mode,
    canEdit: isAdmin,
    onChange: (m) => shell.setMode(doc.id, m),
  };
  const initial = q.data ? draftFromVersion(q.data) : null;
  const saved = useCallback(() => shell.setMode(doc.id, "read"), [shell, doc.id]);
  useEffect(() => {
    if (doc.mode === "read" && ws.find(doc.id)?.data) ws.setData(doc.id, undefined);
  }, [doc.id, doc.mode, ws]);

  useDocumentReady(!!initial, q.error);
  if (gone || (q.error && !q.data))
    return (
      <DocError error={q.error ?? GONE} what="model" onClose={() => void shell.closeDoc(doc.id)} />
    );
  if (!q.data || !initial) return <DocLoading what="model" />;
  if (doc.mode === "edit" && isAdmin)
    return <ModelEditor initial={initial} onSaved={saved} mode={mode} />;
  return <ModelReading mode={mode} />;
}

function ModelReading({ mode }: { mode: ModeControl }) {
  const doc = useDoc();
  const shell = useShell();
  const ws = useWorkspace();
  const panes = useWorkspaceState((s) => s.panes);
  const q = useQuery({ queryKey: ["model", doc.ref], queryFn: () => api.getModel(doc.ref) });
  const versions = useQuery({
    queryKey: ["model", doc.ref, "versions"],
    queryFn: () => api.modelVersions(doc.ref),
  });
  const usage = useModelUsage();
  const isAdmin = hasRole(shell.user, "admin");
  const isEditor = hasRole(shell.user, "editor");
  const [permissions, setPermissions] = useState(false);
  const [viewing, setViewing] = useState<Calculation | null>(null);
  const [rowSecurity, setRowSecurity] = useState(false);
  const [columnSecurity, setColumnSecurity] = useState(false);
  const [aggregates, setAggregates] = useState(false);
  if (!q.data) return null;
  const { model, version, changes, problems } = q.data;
  const def = version.definition;
  const problemMap = new Map(
    problems.flatMap((p) => (p.itemId ? [[p.itemId, p.message] as const] : [])),
  );
  const reports = usage.byModel.get(model.id) ?? [];
  const label = (id: string) => def.dimensions.find((d) => d.id === id)?.label ?? id;

  const tabs: RibbonTab[] = [
    {
      id: "home",
      label: "Home",
      groups: [
        {
          label: "Model",
          commands: [
            {
              id: "model.edit",
              label: model.status === "needs_review" ? "Review changes" : "Edit model",
              icon: Pencil,
              disabled: isAdmin ? null : "Only admins edit models",
              run: () => shell.setMode(doc.id, "edit"),
            },
            {
              id: "model.report",
              label: "New report",
              icon: FilePlus2,
              disabled: isEditor ? null : "Editors and admins create reports",
              run: () => shell.openFile("new", `?kind=report&model=${model.id}`),
              keywords: "on this model",
            },
            ...(isAdmin
              ? [
                  {
                    id: "model.permissions",
                    label: "Permissions",
                    icon: ShieldCheck,
                    run: () => setPermissions(true),
                    keywords: "grant use groups access",
                  },
                  {
                    id: "model.rowSecurity",
                    label: "Row security",
                    icon: Rows3,
                    run: () => setRowSecurity(true),
                    keywords: "row level security rules restrict rows groups",
                  },
                  {
                    id: "model.columnSecurity",
                    label: "Column security",
                    icon: Columns3,
                    run: () => setColumnSecurity(true),
                    keywords: "column level security protect mask hide fields groups",
                  },
                  {
                    id: "model.aggregates",
                    label: "Aggregates",
                    icon: Layers,
                    run: () => setAggregates(true),
                    keywords: "pre-aggregated summary tables rollups speed performance cache",
                  },
                ]
              : []),
          ],
        },
        {
          label: "Show",
          commands: [
            {
              id: "model.fields",
              label: "Fields pane",
              icon: PanelLeft,
              pressed: !panes.left.hidden,
              run: () => ws.setPane("left", { hidden: !panes.left.hidden }),
            },
            {
              id: "model.details",
              label: "Details pane",
              icon: PanelRight,
              pressed: !panes.right.hidden,
              run: () => ws.setPane("right", { hidden: !panes.right.hidden }),
            },
          ],
        },
      ],
    },
  ];

  return (
    <>
      {viewing && (
        <CalculationEditor
          model={def}
          scope="model"
          initial={viewing}
          readOnly
          onSave={() => undefined}
          onClose={() => setViewing(null)}
        />
      )}
      <DocRibbon tabs={tabs} mode={mode} />
      <PaneSlot
        side="left"
        tabs={[
          {
            id: "fields",
            label: "Fields",
            count: def.dimensions.length + def.measures.length + (def.calculations?.length ?? 0),
            content: (
              <FieldTree
                definition={def}
                sources={version.sources}
                problems={problemMap}
                onCalculation={setViewing}
              />
            ),
          },
        ]}
      />
      <PaneSlot
        side="right"
        tabs={[
          {
            id: "details",
            label: "Details",
            content: (
              <div>
                <PaneSection title="SOURCES">
                  <div className="-mx-3">
                    {version.sources.map((s) => (
                      <PaneItem
                        key={s.alias}
                        label={<span className="font-mono">{s.sourceName}</span>}
                        trail={`as ${s.alias}`}
                        onClick={() => shell.openDoc({ kind: "source", ref: s.sourceId }, "read")}
                      />
                    ))}
                  </div>
                </PaneSection>
                <PaneSection title="USED BY">
                  {reports.length ? (
                    <div className="-mx-3">
                      {reports.map((r) => (
                        <PaneItem
                          key={r.id}
                          label={r.name}
                          trail="report"
                          onClick={() => shell.openDoc({ kind: "report", ref: r.id }, "read")}
                        />
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-fg-4">
                      {usage.ready ? "No reports yet." : "Loading…"}
                    </p>
                  )}
                </PaneSection>
                <PaneSection title="VERSIONS">
                  {versions.data?.length ? (
                    <ul aria-label="Version history" className="-mx-3 text-xs">
                      {versions.data.map((v) => (
                        <li
                          key={v.version}
                          className="flex h-7 items-center justify-between gap-2 px-3"
                        >
                          <span
                            className={
                              v.version === model.currentVersion ? "font-semibold" : undefined
                            }
                          >
                            v{v.version}
                            {v.version === model.currentVersion ? " · current" : ""}
                          </span>
                          <span className="text-[11px] text-fg-4">
                            {shortDate(v.createdAt)}
                            {v.createdBy ? ` · ${v.createdBy}` : ""}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <PaneEmpty>Loading…</PaneEmpty>
                  )}
                </PaneSection>
              </div>
            ),
          },
        ]}
      />
      <Status
        items={[
          {
            text: model.status === "ok" ? "OK" : "Needs review",
            tone: model.status === "ok" ? "ok" : "warn",
          },
          { text: `v${model.currentVersion}` },
          {
            text: `${def.dimensions.length} dimensions · ${def.measures.length} measures · ${def.hierarchies.length} hierarchies`,
          },
          !isAdmin && { text: "View only" },
        ]}
      />
      <DocBody>
        <DocHeader
          title={model.name}
          badge={<ModelStatusBadge status={model.status} />}
          meta={`v${model.currentVersion} · saved ${timeAgo(model.updatedAt)} · ${plural(reports.length, "report")} use it`}
        />
        {model.description && <p className="-mt-1.5 text-fg-2">{model.description}</p>}
        {isAdmin && model.grantCount === 0 && <OnlyAdmins />}
        <RowScopeNotice scope={q.data.rowScope} />
        <ColumnScopeNotice limited={!!q.data.columnScope} />
        {permissions && (
          <ModelPermissionsDialog model={model} onClose={() => setPermissions(false)} />
        )}
        {rowSecurity && (
          <RowSecurityDialog model={model} definition={def} onClose={() => setRowSecurity(false)} />
        )}
        {aggregates && (
          <AggregatesDialog model={model} definition={def} onClose={() => setAggregates(false)} />
        )}
        {columnSecurity && (
          <ColumnSecurityDialog
            model={model}
            version={version}
            onClose={() => setColumnSecurity(false)}
          />
        )}
        {model.status === "needs_review" && (
          <Alert tone="warning" title="This model needs review">
            {changes.map((c) => `Source “${c.alias}”: ${CHANGE_REASON[c.reason]}.`).join(" ")}{" "}
            {problems.map((p) => p.message).join(" ")}{" "}
            {isAdmin
              ? "Review changes and save a new version to clear this."
              : "An admin needs to review it."}
          </Alert>
        )}
        <DocPanel
          title="Measures"
          action={
            <span className="text-xs text-fg-3">
              {def.measures.length} · how each one aggregates is fixed by the model
            </span>
          }
        >
          {def.measures.length ? (
            <DocTable
              head={[
                { label: "Measure" },
                { label: "Aggregate" },
                { label: "Adds up?" },
                { label: "From" },
              ]}
              label="Measures"
            >
              {def.measures.map((m) => (
                <tr key={m.id} className={problemMap.has(m.id) ? "bg-bad-bg" : undefined}>
                  <td className="font-medium">{m.label}</td>
                  <td className="text-fg-2">{m.aggregation}</td>
                  <td className="text-fg-2">{adds(m)}</td>
                  <td className="font-mono text-xs text-fg-3">
                    {m.column === null ? `${m.table.table} (rows)` : `${m.table.table}.${m.column}`}
                  </td>
                </tr>
              ))}
            </DocTable>
          ) : (
            <p className="px-3.5 py-3 text-fg-3">No measures.</p>
          )}
        </DocPanel>
        <DocPanel
          title="Hierarchies"
          action={
            <span className="text-xs text-fg-3">
              drag a level into a report, then click to drill
            </span>
          }
        >
          {def.hierarchies.length ? (
            <ul className="flex flex-col">
              {def.hierarchies.map((h) => (
                <li
                  key={h.id}
                  className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-line-soft px-3.5 py-[9px] first:border-t-0"
                >
                  <span className="min-w-40 font-medium">{h.label}</span>
                  {h.levels.map((l, i) => (
                    <span key={l} className="flex items-center gap-2 text-fg-2">
                      {i > 0 && (
                        <span aria-hidden className="text-fg-faint">
                          ›
                        </span>
                      )}
                      {label(l)}
                    </span>
                  ))}
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-3.5 py-3 text-fg-3">No hierarchies.</p>
          )}
        </DocPanel>
        <DocPanel title="Joins">
          {def.joins.length ? (
            <DocTable head={[{ label: "From" }, { label: "To" }]} label="Joins">
              {def.joins.map((j) => (
                <tr key={j.id}>
                  <td className="font-mono text-xs">
                    {j.from.table.alias}.{j.from.table.table}({j.from.columns.join(", ")})
                  </td>
                  <td className="font-mono text-xs">
                    {j.to.table.alias}.{j.to.table.table}({j.to.columns.join(", ")})
                  </td>
                </tr>
              ))}
            </DocTable>
          ) : (
            <p className="px-3.5 py-3 text-fg-3">No joins.</p>
          )}
        </DocPanel>
      </DocBody>
    </>
  );
}
