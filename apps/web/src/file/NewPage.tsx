import { defaultAlias, uniqueAlias } from "@quackui/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Folder } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { hasRole } from "@/auth";
import { useFolders } from "@/components/access/dialogs";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ApiError, api } from "@/lib/api";
import { myRoot, targetFolders } from "@/lib/folders";
import { localId } from "@/lib/id";
import { ASK_KEY, FOLDERS_KEY, MODELS_KEY, REPORTS_KEY, SOURCES_KEY } from "@/lib/keys";
import { buildSourceTree } from "@/lib/source-tree";
import { cn } from "@/lib/utils";
import { useShell } from "@/shell/context";
import { FilePage } from "@/shell/ListPreview";
import { AskPanel } from "./AskPanel";
import { FormPanel } from "./parts";

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** File › New: a report from a model, or (admins) a model drafted from sources. */
export function NewPage() {
  const { user } = useShell();
  const [params] = useSearchParams();
  const kind = params.get("kind");
  const focus = kind === "model" ? "model" : kind === "ask" ? "ask" : "report";
  const isAdmin = hasRole(user, "admin");
  const askable = useQuery({ queryKey: ASK_KEY, queryFn: api.askAvailability });
  return (
    <FilePage
      title="New"
      sub="A report starts from a model. A model starts from one or more sources."
    >
      <div className="flex flex-wrap items-start gap-3.5">
        {askable.data?.available && (
          <AskPanel autoFocus={focus === "ask"} initialModel={params.get("model") ?? ""} />
        )}
        <NewReport
          autoFocus={focus === "report"}
          initialModel={params.get("model") ?? ""}
          initialFolder={params.get("folder") ?? ""}
        />
        {isAdmin && <NewModel autoFocus={focus === "model"} initialSource={params.get("source")} />}
      </div>
    </FilePage>
  );
}

function NewReport({
  autoFocus,
  initialModel,
  initialFolder,
}: {
  autoFocus: boolean;
  initialModel: string;
  initialFolder: string;
}) {
  const shell = useShell();
  const qc = useQueryClient();
  const models = useQuery({ queryKey: MODELS_KEY, queryFn: api.listModels });
  const folders = useFolders();
  const [name, setName] = useState("");
  const [modelId, setModelId] = useState(initialModel);
  const [folderId, setFolderId] = useState(initialFolder);
  const chosen =
    (models.data?.some((m) => m.id === modelId) ? modelId : models.data?.[0]?.id) ?? "";
  // Folders the user can create reports in; My reports unless they picked another.
  const options = targetFolders(folders.data ?? [], shell.user);
  const folder = options.some((f) => f.id === folderId)
    ? folderId
    : (myRoot(folders.data, shell.user)?.id ?? options[0]?.id ?? "");
  const create = useMutation({
    // Without a folder the server files it in My reports.
    mutationFn: () =>
      api.createReport({
        name: name.trim(),
        modelId: chosen,
        ...(folder ? { folderId: folder } : {}),
      }),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: REPORTS_KEY });
      await qc.invalidateQueries({ queryKey: FOLDERS_KEY });
      shell.openDoc({ kind: "report", ref: r.id }, "edit");
    },
  });
  const noModels = models.isSuccess && models.data.length === 0;
  return (
    <FormPanel title="Report" className="flex-[1_1_380px]">
      <form
        className="flex flex-col gap-3.5"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <Field label="Model" id="new-report-model">
          <Select
            id="new-report-model"
            value={chosen}
            onChange={(e) => setModelId(e.target.value)}
            disabled={noModels}
            required
          >
            {noModels && <option value="">No models yet</option>}
            {models.data?.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} (v{m.currentVersion}){m.status === "needs_review" ? " · needs review" : ""}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="Folder"
          id="new-report-folder"
          hint="Who can open it follows the folder. My reports is yours alone (and admins’)."
        >
          <Select
            id="new-report-folder"
            value={folder}
            onChange={(e) => setFolderId(e.target.value)}
            disabled={options.length === 0}
          >
            {options.length === 0 && (
              <option value="">{folders.isPending ? "Loading folders…" : "My reports"}</option>
            )}
            {options.map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Name" id="new-report-name">
          <Input
            id="new-report-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Category performance"
            maxLength={200}
            required
            autoFocus={autoFocus}
          />
        </Field>
        <p className="text-fg-3">
          {noModels
            ? "Reports are built on a model. Create a model first."
            : "Opens in Editing on an empty page. Free-form or grid is on the Layout tab."}
        </p>
        {create.error && <Alert>{message(create.error, "Couldn’t create the report")}</Alert>}
        <div>
          <Button
            type="submit"
            disabled={!name.trim() || !chosen || folders.isPending || create.isPending}
          >
            {create.isPending ? "Creating…" : "Create report"}
          </Button>
        </div>
      </form>
    </FormPanel>
  );
}

function NewModel({
  autoFocus,
  initialSource,
}: {
  autoFocus: boolean;
  initialSource: string | null;
}) {
  const shell = useShell();
  const sources = useQuery({ queryKey: SOURCES_KEY, queryFn: api.listSources });
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<Record<string, string>>({});
  // Arriving from a source's "New model from this source", tick that source once it loads.
  const preset = useRef(initialSource);
  useEffect(() => {
    const s = sources.data?.sources.find((x) => x.id === preset.current && x.status === "ready");
    if (!s) return;
    preset.current = null;
    setPicked({ [s.id]: defaultAlias(s.name) });
  }, [sources.data]);
  const draft = useMutation({
    mutationFn: () =>
      api.draftModel({
        sources: Object.entries(picked).map(([sourceId, alias]) => ({ sourceId, alias })),
      }),
    onSuccess: (d) => {
      const ref = localId();
      shell.openDoc({ kind: "modelDraft", ref }, "edit", {
        data: { ...d, name: name.trim(), description: "" },
      });
    },
  });
  const all = sources.data?.sources ?? [];
  // The same folders as File › Sources, always open: headings only.
  const rows = useMemo(
    () => buildSourceTree(sources.data?.sources ?? [], { collapsed: new Set() }).rows,
    [sources.data?.sources],
  );
  const toggle = (id: string, fileName: string) =>
    setPicked((p) => {
      const n = { ...p };
      if (id in n) delete n[id];
      else n[id] = uniqueAlias(defaultAlias(fileName), new Set(Object.values(n)));
      return n;
    });
  const count = Object.keys(picked).length;
  return (
    <FormPanel title="Model" badge={<Badge>Admins only</Badge>} className="flex-[1_1_380px]">
      <form
        className="flex flex-col gap-3.5"
        onSubmit={(e) => {
          e.preventDefault();
          draft.mutate();
        }}
      >
        <Field label="Name" id="new-model-name">
          <Input
            id="new-model-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Web analytics"
            maxLength={200}
            required
            autoFocus={autoFocus}
          />
        </Field>
        <fieldset className="flex flex-col gap-2">
          <legend className="pb-1 text-xs font-medium text-fg-2">Sources and their aliases</legend>
          {sources.isPending && <p className="text-fg-4">Loading sources…</p>}
          {sources.isSuccess && all.length === 0 && (
            <p className="text-fg-3">
              No sources yet. Add a DuckDB, Parquet or CSV file from Sources.
            </p>
          )}
          {rows.map((row) => {
            if (row.kind === "folder")
              return (
                <h4
                  key={row.id}
                  className="flex min-h-6 items-center gap-1.5 font-mono text-xs font-normal text-fg-3"
                  style={{ paddingLeft: row.depth * 16 }}
                >
                  <Folder aria-hidden className="size-3.5 shrink-0" strokeWidth={1.75} />
                  {row.name}/
                </h4>
              );
            const s = row.source;
            const ready = s.status === "ready";
            const on = s.id in picked;
            return (
              <div
                key={s.id}
                className={cn(
                  "grid min-h-7 grid-cols-[22px_minmax(0,1fr)_150px] items-center gap-2",
                  !ready && "text-fg-4",
                )}
                style={{ paddingLeft: row.depth * 16 }}
              >
                <input
                  id={`src-${s.id}`}
                  type="checkbox"
                  checked={on}
                  disabled={!ready}
                  onChange={() => toggle(s.id, s.name)}
                  className="size-3.5 accent-[var(--color-ink)]"
                />
                <label htmlFor={`src-${s.id}`} className="truncate font-mono text-xs">
                  {s.name}
                  {!ready && ` · ${s.status === "pending" ? "reading" : s.status}`}
                </label>
                {on ? (
                  <Input
                    aria-label={`Alias for ${s.name}`}
                    className="h-7 font-mono text-xs"
                    value={picked[s.id]}
                    onChange={(e) => setPicked({ ...picked, [s.id]: e.target.value })}
                  />
                ) : (
                  <span />
                )}
              </div>
            );
          })}
        </fieldset>
        <p className="text-fg-3">
          QuackUI drafts tables, joins, measures and hierarchies from the sources. You check
          anything it’s unsure of, then save.
        </p>
        {draft.error && <Alert>{message(draft.error, "Couldn’t draft a model")}</Alert>}
        <div>
          <Button type="submit" disabled={!name.trim() || count === 0 || draft.isPending}>
            {draft.isPending ? "Drafting…" : "Draft model"}
          </Button>
        </div>
      </form>
    </FormPanel>
  );
}
