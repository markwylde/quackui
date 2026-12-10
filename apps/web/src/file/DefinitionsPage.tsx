import {
  type Folder,
  folderPathLabel,
  type ImportPlan,
  type ImportResult,
  type PlanItem,
  parseFolderPathLabel,
} from "@quackui/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Plus, Upload, X } from "lucide-react";
import { type ChangeEvent, useMemo, useState } from "react";
import { saveFile } from "@/components/export/exports";
import { Alert } from "@/components/ui/alert";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ApiError, api } from "@/lib/api";
import { AUDIT_KEY, FOLDERS_KEY, MODELS_KEY, REPORTS_KEY, SOURCES_KEY } from "@/lib/keys";
import { cn } from "@/lib/utils";
import { FilePage } from "@/shell/ListPreview";
import { FormPanel } from "./parts";

const message = (err: unknown) => (err instanceof ApiError ? err.message : "Something went wrong");

/** A shared folder's path by id, from the folders the caller can see. */
function folderPaths(folders: Folder[]): Map<string, string[]> {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const out = new Map<string, string[]>();
  const pathOf = (id: string, depth = 0): string[] | null => {
    const known = out.get(id);
    if (known) return known;
    const f = byId.get(id);
    if (f?.kind !== "shared" || depth > 20) return null;
    const parent = f.parentId ? pathOf(f.parentId, depth + 1) : [];
    if (!parent) return null;
    const path = [...parent, f.name];
    out.set(id, path);
    return path;
  };
  for (const f of folders) pathOf(f.id);
  return out;
}

/** File › Definitions (admins): models and shared reports as a text file, out and back in. */
export function DefinitionsPage() {
  return (
    <FilePage
      title="Definitions"
      sub="Keep models and shared reports in Git and move them between environments. Connection details, permissions, schedules and images stay here."
      narrow
    >
      <ExportPanel />
      <ImportPanel />
    </FilePage>
  );
}

function ExportPanel() {
  const models = useQuery({ queryKey: MODELS_KEY, queryFn: api.listModels });
  const reports = useQuery({ queryKey: REPORTS_KEY, queryFn: api.listReports });
  const folders = useQuery({ queryKey: FOLDERS_KEY, queryFn: api.listFolders });
  const paths = useMemo(() => folderPaths(folders.data ?? []), [folders.data]);
  const shared = (reports.data ?? [])
    .filter((r) => paths.has(r.folder.id))
    .map((r) => ({ ...r, path: paths.get(r.folder.id) as string[] }));
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const allIds = [...(models.data ?? []).map((m) => m.id), ...shared.map((r) => r.id)];
  const all = allIds.length > 0 && allIds.every((id) => chosen.has(id));
  const toggle = (id: string) =>
    setChosen((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const download = useMutation({
    mutationFn: () =>
      api.exportDefinitions(
        all
          ? { all: true }
          : {
              models: (models.data ?? []).filter((m) => chosen.has(m.id)).map((m) => m.id),
              reports: shared.filter((r) => chosen.has(r.id)).map((r) => r.id),
            },
      ),
    onSuccess: saveFile,
  });
  const error = models.error ?? reports.error ?? folders.error ?? download.error;
  return (
    <FormPanel title="Export">
      <p className="text-[13px] text-fg-3">
        Choose what to download. A report brings its model along. Reports in My reports can’t be
        exported.
      </p>
      {error && <Alert>{message(error)}</Alert>}
      <label className="flex items-center gap-2 text-[13px] font-medium">
        <input
          type="checkbox"
          checked={all}
          onChange={() => setChosen(all ? new Set() : new Set(allIds))}
        />
        Select all
      </label>
      <div className="grid gap-3.5 md:grid-cols-2">
        <Picker
          title="Models"
          rows={(models.data ?? []).map((m) => ({ id: m.id, main: m.name }))}
          chosen={chosen}
          toggle={toggle}
          empty="No models yet."
        />
        <Picker
          title="Shared reports"
          rows={shared.map((r) => ({
            id: r.id,
            main: r.name,
            sub: `${folderPathLabel(r.path)} · ${r.model.name}`,
          }))}
          chosen={chosen}
          toggle={toggle}
          empty="No reports in shared folders."
        />
      </div>
      <div>
        <Button
          disabled={chosen.size === 0 || download.isPending}
          onClick={() => download.mutate()}
        >
          <Download aria-hidden />
          {download.isPending ? "Preparing…" : "Download"}
        </Button>
      </div>
    </FormPanel>
  );
}

function Picker({
  title,
  rows,
  chosen,
  toggle,
  empty,
}: {
  title: string;
  rows: { id: string; main: string; sub?: string }[];
  chosen: Set<string>;
  toggle: (id: string) => void;
  empty: string;
}) {
  return (
    <fieldset className="flex min-w-0 flex-col border border-line-soft">
      <legend className="px-1 text-xs font-medium text-fg-2">{title}</legend>
      <div className="max-h-64 overflow-y-auto">
        {rows.length === 0 && <p className="px-3 py-2.5 text-[13px] text-fg-4">{empty}</p>}
        {rows.map((r) => (
          <label
            key={r.id}
            className="flex items-start gap-2 border-t border-line-soft px-3 py-2 text-[13px] first:border-t-0 hover:bg-hover/60"
          >
            <input
              type="checkbox"
              className="mt-0.5"
              checked={chosen.has(r.id)}
              onChange={() => toggle(r.id)}
            />
            <span className="flex min-w-0 flex-col">
              <span className="truncate">{r.main}</span>
              {r.sub && <span className="truncate text-xs text-fg-3">{r.sub}</span>}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

type FolderRow = { key: number; from: string; to: string };
let rowKeys = 0;
const nextKey = () => ++rowKeys;

const ACTION: Record<PlanItem["action"], { label: string; tone: BadgeTone }> = {
  create: { label: "Create", tone: "green" },
  update: { label: "Update", tone: "blue" },
  unchanged: { label: "Unchanged", tone: "neutral" },
};

function ImportPanel() {
  const qc = useQueryClient();
  const sources = useQuery({ queryKey: SOURCES_KEY, queryFn: api.listSources });
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [sourceMap, setSourceMap] = useState<Record<string, string>>({});
  const [rows, setRows] = useState<FolderRow[]>([]);
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  /** Whether the plan shown is for the file and mappings as they are now. */
  const [current, setCurrent] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [stale, setStale] = useState(false);

  const parsedRows = rows.map((r) => ({
    from: parseFolderPathLabel(r.from),
    to: parseFolderPathLabel(r.to),
  }));
  const folderMap = parsedRows.filter((r) => r.from.length > 0 && r.to.length > 0);
  /** A row with only one side filled would be dropped silently; say so instead. */
  const halfFilled = parsedRows.some((r) => r.from.length > 0 !== r.to.length > 0);
  const body = () => ({
    bundle: file?.text ?? "",
    ...(Object.keys(sourceMap).length ? { sourceMap } : {}),
    ...(folderMap.length ? { folderMap } : {}),
  });
  /** Any edit makes the preview out of date. */
  const changed = () => {
    setCurrent(false);
    setResult(null);
    setStale(false);
    preview.reset();
    apply.reset();
  };
  const preview = useMutation({
    mutationFn: () => api.previewImport(body()),
    onSuccess: (p) => {
      setPlan(p);
      setCurrent(true);
      setStale(false);
    },
  });
  const apply = useMutation({
    mutationFn: () => api.applyImport({ ...body(), planId: plan?.planId ?? "" }),
    onSuccess: (r) => {
      setResult(r);
      setPlan(null);
      setCurrent(false);
      for (const key of [MODELS_KEY, REPORTS_KEY, FOLDERS_KEY, AUDIT_KEY])
        void qc.invalidateQueries({ queryKey: key });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === "plan_changed") {
        setCurrent(false);
        setStale(true);
      }
    },
  });

  const read = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    changed();
    setPlan(null);
    setSourceMap({});
    setFile(f ? { name: f.name, text: await f.text() } : null);
  };

  const failure = preview.error ?? (stale ? null : apply.error);
  return (
    <FormPanel title="Import">
      <p className="text-[13px] text-fg-3">
        Upload a definitions file, say where its sources and folders are here, then preview. Nothing
        changes until you import, and nothing missing from the file is deleted.
      </p>
      <div className="flex flex-wrap items-center gap-2.5">
        <label className="inline-flex">
          <span className="sr-only">Definitions file</span>
          <input
            type="file"
            accept=".json,application/json"
            onChange={(e) => void read(e)}
            className="text-[13px] file:mr-2.5 file:h-8 file:cursor-pointer file:rounded-sm file:border file:border-field file:bg-surface file:px-3 file:text-[13px] file:text-fg"
          />
        </label>
      </div>

      <section aria-label="Folder mapping" className="flex flex-col gap-2">
        <div className="flex items-center gap-2.5">
          <h3 className="text-[13px] font-semibold">Folders</h3>
          <span className="text-xs text-fg-4">
            Put reports from one folder into another here, such as /Team → /Team (staging).
          </span>
        </div>
        {rows.map((r, i) => (
          <div key={r.key} className="flex items-center gap-2">
            <Input
              aria-label={`From folder ${i + 1}`}
              placeholder="/Shared/Finance"
              value={r.from}
              onChange={(e) => {
                changed();
                setRows(rows.map((x) => (x.key === r.key ? { ...x, from: e.target.value } : x)));
              }}
            />
            <span aria-hidden className="text-fg-4">
              →
            </span>
            <Input
              aria-label={`To folder ${i + 1}`}
              placeholder="/Shared/Finance (staging)"
              value={r.to}
              onChange={(e) => {
                changed();
                setRows(rows.map((x) => (x.key === r.key ? { ...x, to: e.target.value } : x)));
              }}
            />
            <Button
              variant="ghost"
              size="icon"
              aria-label={`Remove folder mapping ${i + 1}`}
              onClick={() => {
                changed();
                setRows(rows.filter((x) => x.key !== r.key));
              }}
            >
              <X aria-hidden />
            </Button>
          </div>
        ))}
        <div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              changed();
              setRows([...rows, { key: nextKey(), from: "", to: "" }]);
            }}
          >
            <Plus aria-hidden />
            Add folder mapping
          </Button>
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          disabled={!file || halfFilled || preview.isPending}
          onClick={() => {
            setResult(null);
            apply.reset();
            preview.mutate();
          }}
        >
          {preview.isPending ? "Checking…" : "Preview"}
        </Button>
        <Button
          disabled={!plan || !current || plan.hasProblems || apply.isPending}
          onClick={() => apply.mutate()}
        >
          <Upload aria-hidden />
          {apply.isPending ? "Importing…" : "Import"}
        </Button>
        {file && <span className="text-xs text-fg-4">{file.name}</span>}
      </div>

      {halfFilled && (
        <Alert tone="warning">Each folder mapping needs both a from and a to folder.</Alert>
      )}
      {failure && <Alert>{message(failure)}</Alert>}
      {stale && (
        <Alert tone="warning" title="Changed since the preview">
          Something here changed after you previewed. Preview again to see the import as it is now.
        </Alert>
      )}
      {result && (
        <Alert tone="info" title="Imported">
          {result.counts.created} created, {result.counts.updated} updated,{" "}
          {result.counts.unchanged} unchanged
          {result.counts.foldersCreated
            ? `, ${result.counts.foldersCreated} ${result.counts.foldersCreated === 1 ? "folder" : "folders"} created`
            : ""}
          .
        </Alert>
      )}
      {plan && !current && !stale && (
        <Alert tone="info">Preview again to check your changes before importing.</Alert>
      )}
      {plan && (
        <PlanView
          plan={plan}
          current={current}
          sources={sources.data?.sources ?? []}
          sourceMap={sourceMap}
          setSource={(key, id) => {
            changed();
            const next = { ...sourceMap };
            if (id) next[key] = id;
            else delete next[key];
            setSourceMap(next);
          }}
        />
      )}
    </FormPanel>
  );
}

function PlanView({
  plan,
  current,
  sources,
  sourceMap,
  setSource,
}: {
  plan: ImportPlan;
  current: boolean;
  sources: { id: string; name: string; location: string; relativePath: string; status: string }[];
  sourceMap: Record<string, string>;
  setSource: (key: string, id: string) => void;
}) {
  return (
    <div className="flex flex-col gap-3.5">
      {!current ? null : plan.hasProblems ? (
        <Alert title="Fix these before importing">
          {plan.problems.length > 0 ? (
            <ul className="list-disc pl-4">
              {plan.problems.map((p) => (
                <li key={`${p.code}:${p.message}`}>{p.message}</li>
              ))}
            </ul>
          ) : (
            "Some items below have problems."
          )}
        </Alert>
      ) : (
        <Alert tone="info" title="Ready to import">
          Nothing has changed yet. Import applies everything below at once.
        </Alert>
      )}

      {plan.sources.length > 0 && (
        <section aria-label="Sources" className="flex flex-col gap-1.5">
          <h3 className="text-[13px] font-semibold">Sources</h3>
          {plan.sources.map((s) => (
            <div key={s.key} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2.5">
              <span className="truncate self-center font-mono text-xs" title={s.key}>
                {s.key}
              </span>
              <Select
                aria-label={`Source for ${s.key}`}
                value={sourceMap[s.key] ?? (s.matchedBy === "default" ? (s.sourceId ?? "") : "")}
                onChange={(e) => setSource(s.key, e.target.value)}
              >
                <option value="">
                  {s.matchedBy === "default" ? "Matched automatically" : "Choose a source…"}
                </option>
                {sources.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name} ({x.location}){x.status === "ready" ? "" : ` · ${x.status}`}
                  </option>
                ))}
              </Select>
            </div>
          ))}
        </section>
      )}

      {plan.folders.length > 0 && (
        <p className="text-[13px] text-fg-3">
          New folders: {plan.folders.map((f) => folderPathLabel(f.path)).join(", ")}
        </p>
      )}

      <section
        aria-label="Items"
        className={cn("flex flex-col border border-line-soft", !current && "opacity-60")}
      >
        {plan.items.map((item, n) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: items have no id, their order is fixed
            key={n}
            className="flex flex-col gap-1 border-t border-line-soft px-3 py-2 first:border-t-0"
          >
            <div className="flex items-center gap-2.5 text-[13px]">
              <Badge tone={ACTION[item.action].tone}>{ACTION[item.action].label}</Badge>
              <span className="font-medium">{item.name}</span>
              <span className="truncate text-xs text-fg-3">
                {item.kind === "model"
                  ? "Model"
                  : `Report · ${item.folder ? folderPathLabel(item.folder) : ""} · ${item.model}`}
              </span>
            </div>
            {item.problems.map((p) => (
              <p key={`${p.code}:${p.message}`} className="text-xs text-bad">
                {p.message}
              </p>
            ))}
            {item.warnings.map((w) => (
              <p key={w} className="text-xs text-warn-fg">
                {w}
              </p>
            ))}
          </div>
        ))}
      </section>
    </div>
  );
}
