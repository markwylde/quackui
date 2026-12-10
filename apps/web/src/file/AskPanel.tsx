import { type AskResponse, isDataBlock, MAX_ASK_QUESTION } from "@quackui/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useFolders } from "@/components/access/dialogs";
import { BlockBody } from "@/components/report/BlockView";
import { useLabels } from "@/components/report/hooks";
import { browserTimeZone } from "@/components/report/periods";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, fieldClass, Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ApiError, api } from "@/lib/api";
import { myRoot, targetFolders } from "@/lib/folders";
import { FOLDERS_KEY, MODELS_KEY, REPORTS_KEY } from "@/lib/keys";
import { cn } from "@/lib/utils";
import { useShell } from "@/shell/context";
import { FormPanel } from "./parts";

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** Problems the server listed for an invalid answer, as text. */
function problemsOf(e: unknown): string[] {
  if (!(e instanceof ApiError) || e.code !== "ai_invalid") return [];
  const d = e.details as { problems?: { message: string }[] } | undefined;
  return (d?.problems ?? []).map((p) => p.message);
}

/** File › New › Ask your data (ask-your-data D7): a question in, a draft report out. */
export function AskPanel({
  autoFocus,
  initialModel,
}: {
  autoFocus: boolean;
  initialModel: string;
}) {
  const models = useQuery({ queryKey: MODELS_KEY, queryFn: api.listModels });
  const [modelId, setModelId] = useState(initialModel);
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<{ modelId: string; data: AskResponse; n: number } | null>(
    null,
  );
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  // Only the latest question's reply is shown; a cancelled or replaced one is ignored.
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);
  const chosen =
    (models.data?.some((m) => m.id === modelId) ? modelId : models.data?.[0]?.id) ?? "";
  const noModels = models.isSuccess && models.data.length === 0;

  const ask = async () => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    setError(null);
    try {
      const data = await api.ask(chosen, question.trim(), controller.signal);
      if (current.current !== controller) return;
      // A fresh answer view each time, even for an identical answer.
      setAnswer((a) => ({ modelId: chosen, data, n: (a?.n ?? 0) + 1 }));
    } catch (e) {
      if (current.current !== controller || controller.signal.aborted) return;
      setError(e);
    } finally {
      if (current.current === controller) {
        current.current = null;
        setBusy(false);
      }
    }
  };
  const cancel = () => {
    current.current?.abort();
    current.current = null;
    setBusy(false);
  };

  return (
    <FormPanel title="Ask your data" className="flex-[1_1_100%]">
      <form
        className="flex flex-col gap-3.5"
        aria-busy={busy}
        onSubmit={(e) => {
          e.preventDefault();
          void ask();
        }}
      >
        <div className="grid gap-3.5 md:grid-cols-[minmax(0,240px)_minmax(0,1fr)]">
          <Field label="Ask about" id="ask-model">
            <Select
              id="ask-model"
              value={chosen}
              onChange={(e) => setModelId(e.target.value)}
              disabled={noModels || busy}
              required
            >
              {noModels && <option value="">No models yet</option>}
              {models.data?.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Question"
            id="ask-question"
            hint="Only field names and descriptions are sent to the AI provider, never your data."
          >
            <textarea
              id="ask-question"
              rows={2}
              value={question}
              maxLength={MAX_ASK_QUESTION}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && question.trim() && chosen && !busy) {
                  e.preventDefault();
                  void ask();
                }
              }}
              placeholder="e.g. Revenue by category over the last 3 months"
              // biome-ignore lint/a11y/noAutofocus: File › New › Ask your data focuses the question
              autoFocus={autoFocus}
              className={cn(fieldClass, "h-auto resize-y py-1.5")}
            />
          </Field>
        </div>
        <div className="flex items-center gap-2">
          <Button type="submit" disabled={!question.trim() || !chosen || busy}>
            {busy ? (
              <>
                <Loader2 aria-hidden className="size-3.5 animate-spin" /> Asking…
              </>
            ) : (
              <>
                <Sparkles aria-hidden className="size-3.5" /> Ask
              </>
            )}
          </Button>
          {busy && (
            <Button type="button" variant="outline" onClick={cancel}>
              Cancel
            </Button>
          )}
          {busy && (
            <span role="status" className="text-fg-3">
              Working out which fields answer it…
            </span>
          )}
        </div>
        {error !== null && !busy && (
          <Alert>
            <span>{message(error, "Couldn’t answer that question")}</span>
            {problemsOf(error).length > 0 && (
              <ul className="mt-1 list-disc pl-4">
                {problemsOf(error).map((p, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list of messages
                  <li key={i}>{p}</li>
                ))}
              </ul>
            )}
          </Alert>
        )}
      </form>
      {answer && <Answer key={answer.n} modelId={answer.modelId} data={answer.data} />}
    </FormPanel>
  );
}

const ROLE_LABEL = { dimension: "Dimension", measure: "Measure" } as const;

function Answer({ modelId, data }: { modelId: string; data: AskResponse }) {
  const shell = useShell();
  const qc = useQueryClient();
  const model = useQuery({ queryKey: ["model", modelId], queryFn: () => api.getModel(modelId) });
  // The answer was checked against a version this cached model may be older than: fetch again.
  const behind = model.data !== undefined && model.data.model.currentVersion < data.modelVersion;
  const { refetch } = model;
  useEffect(() => {
    if (behind) void refetch();
  }, [behind, refetch]);
  // The preview resolves periods in the asker's zone, as the created report will.
  const report = useMemo(
    () => ({ ...data.definition, timeZone: browserTimeZone() }),
    [data.definition],
  );
  const def = model.data?.version.definition;
  const { label, promptLabel } = useLabels(def, data.definition);
  const block = data.definition.blocks.find(isDataBlock);
  const folders = useFolders();
  const options = targetFolders(folders.data ?? [], shell.user);
  const [folderId, setFolderId] = useState("");
  const folder = options.some((f) => f.id === folderId)
    ? folderId
    : (myRoot(folders.data, shell.user)?.id ?? options[0]?.id ?? "");
  const [name, setName] = useState(data.title);
  const create = useMutation({
    mutationFn: () =>
      api.createReport({
        name: name.trim(),
        modelId,
        ...(folder ? { folderId: folder } : {}),
        // Periods resolve in the asker's own zone, as for any new report.
        definition: report,
      }),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: REPORTS_KEY });
      await qc.invalidateQueries({ queryKey: FOLDERS_KEY });
      shell.openDoc({ kind: "report", ref: r.id }, "edit");
    },
  });
  // Newer than the answer: the model changed after it was checked.
  const changed = model.data !== undefined && model.data.model.currentVersion > data.modelVersion;
  const { interpretation: it } = data;

  return (
    <section
      aria-label="Answer"
      className="mt-4 grid gap-4 border-t border-line pt-4 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]"
    >
      <div className="flex min-w-0 flex-col gap-3">
        <div>
          <h3 className="text-sm font-semibold">{data.title}</h3>
          {data.explanation && <p className="text-fg-3">{data.explanation}</p>}
        </div>
        <dl className="flex flex-col gap-2 text-[12.5px]">
          <div>
            <dt className="text-xs font-medium text-fg-3">Shown as</dt>
            <dd>{it.visual}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-fg-3">Fields</dt>
            <dd>
              <ul aria-label="Fields">
                {it.fields.map((f) => (
                  <li key={f.id}>
                    {f.label} <span className="text-fg-4">· {ROLE_LABEL[f.role]}</span>
                  </li>
                ))}
              </ul>
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-fg-3">Filters</dt>
            <dd>
              {it.filters.length === 0 ? (
                <span className="text-fg-4">None</span>
              ) : (
                <ul aria-label="Filters">
                  {it.filters.map((f, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list of descriptions
                    <li key={i}>{f}</li>
                  ))}
                </ul>
              )}
            </dd>
          </div>
          {it.calculations.length > 0 && (
            <div>
              <dt className="text-xs font-medium text-fg-3">Calculations</dt>
              <dd>
                <ul aria-label="Calculations">
                  {it.calculations.map((c) => (
                    <li key={c.id}>
                      {c.label} <span className="text-fg-4">· {ROLE_LABEL[c.role]}</span>
                      <code className="block font-mono text-xs text-fg-2">{c.formula}</code>
                    </li>
                  ))}
                </ul>
              </dd>
            </div>
          )}
        </dl>
        <form
          className="flex flex-col gap-3 border-t border-line pt-3"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <Field label="Report name" id="ask-name">
            <Input
              id="ask-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={200}
              required
            />
          </Field>
          <Field label="Folder" id="ask-folder">
            <Select
              id="ask-folder"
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
          {create.error && <Alert>{message(create.error, "Couldn’t create the report")}</Alert>}
          <div>
            <Button type="submit" disabled={!name.trim() || folders.isPending || create.isPending}>
              {create.isPending ? "Creating…" : "Create report"}
            </Button>
          </div>
        </form>
      </div>
      <div className="flex min-h-[280px] min-w-0 flex-col border border-line bg-surface">
        {changed && (
          <Alert tone="warning">The model changed since this answer; ask again to be sure.</Alert>
        )}
        {model.error && <Alert>{message(model.error, "Couldn’t load the model")}</Alert>}
        {def && block && !behind ? (
          <section className="flex min-h-0 flex-1 flex-col p-2" aria-label="Preview">
            <BlockBody
              modelId={modelId}
              model={def}
              report={report}
              block={block}
              mode="viewer"
              label={label}
              promptLabel={promptLabel}
            />
          </section>
        ) : (
          !model.error && <p className="p-4 text-fg-4">Loading preview…</p>
        )}
      </div>
    </section>
  );
}
