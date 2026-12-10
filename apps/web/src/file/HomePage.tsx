import { isActiveRun } from "@quackui/shared";
import { useQuery } from "@tanstack/react-query";
import {
  Boxes,
  Database,
  FileBarChart2,
  FilePlus2,
  Loader2,
  Sparkles,
  Star,
  TriangleAlert,
} from "lucide-react";
import { Link } from "react-router";
import { hasRole } from "@/auth";
import { RUN_STATUS_LABEL, RUN_STATUS_TONE, triggerText } from "@/components/runs/RunBits";
import { when } from "@/components/status";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import {
  ASK_KEY,
  MODELS_KEY,
  REPORTS_KEY,
  RUNS_KEY,
  SOURCES_KEY,
  sourcesPollInterval,
} from "@/lib/keys";
import { cn } from "@/lib/utils";
import { useShell } from "@/shell/context";
import { DOCS } from "@/shell/documents";
import { FilePage } from "@/shell/ListPreview";
import { useWorkspace, useWorkspaceState } from "@/shell/workspace";
import { Dot, Panel, PanelEmpty, PanelFoot, PanelRow, StartCard } from "./parts";

/** How many favourite reports File › Home lists before linking to the rest. */
const HOME_FAVOURITES = 8;
const TONE_DOT = { green: "ok", amber: "warn", red: "bad", blue: "info" } as const;

function greeting(now = new Date()) {
  const h = now.getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

export function HomePage() {
  const shell = useShell();
  const ws = useWorkspace();
  const { user } = shell;
  const recent = useWorkspaceState((s) => s.recent);
  const openCount = useWorkspaceState((s) => s.docs.length);
  const last = openCount === 0 ? ws.lastSession() : null;
  const health = useQuery({ queryKey: ["health"], queryFn: api.health });
  const reports = useQuery({ queryKey: REPORTS_KEY, queryFn: api.listReports });
  const favourites = (reports.data ?? [])
    .filter((r) => r.favourite)
    .sort((a, b) => a.name.localeCompare(b.name));
  const models = useQuery({ queryKey: MODELS_KEY, queryFn: api.listModels });
  const sources = useQuery({
    queryKey: SOURCES_KEY,
    queryFn: api.listSources,
    refetchInterval: (q) => sourcesPollInterval(q.state.data),
  });
  const runs = useQuery({
    queryKey: [...RUNS_KEY, "home"],
    queryFn: () => api.listRuns({ limit: 4 }),
    refetchInterval: (q) => (q.state.data?.runs.some((r) => isActiveRun(r.status)) ? 2000 : false),
  });

  const reopen = () => {
    const active = ws.restoreLast();
    const doc = active ? ws.find(active) : null;
    if (doc) shell.openDoc(doc, doc.mode);
  };

  const attention = [
    ...(models.data ?? [])
      .filter((m) => m.status === "needs_review")
      .map((m) => ({
        key: `m:${m.id}`,
        to: `/models?selected=${m.id}`,
        tone: "warn" as const,
        main: `${m.name} model needs review`,
        sub: "A source it uses has changed",
      })),
    ...(sources.data?.sources ?? [])
      .filter((s) => s.status === "missing" || s.status === "error")
      .map((s) => ({
        key: `s:${s.id}`,
        to: `/sources?selected=${s.id}`,
        tone: "bad" as const,
        main: s.status === "missing" ? `${s.name} is missing` : `${s.name} couldn’t be read`,
        sub: s.status === "missing" ? "No longer in the data folder" : (s.error ?? "Unknown error"),
      })),
  ];

  const samples = health.data?.samples;
  const preparing = samples?.status === "pending" || samples?.status === "generating";
  const firstRun = reports.isSuccess && reports.data.length === 0;
  const isEditor = hasRole(user, "editor");
  const isAdmin = hasRole(user, "admin");
  const hasModel = (models.data?.length ?? 0) > 0;
  const askable = useQuery({
    queryKey: ASK_KEY,
    queryFn: api.askAvailability,
    enabled: isEditor,
  });
  const canAsk = isEditor && askable.data?.available === true;

  return (
    <FilePage
      title={firstRun ? "Welcome to QuackUI" : `${greeting()}, ${user.displayName}`}
      sub={
        firstRun
          ? "Reports are built on models, and models on DuckDB, Parquet or CSV sources."
          : "Start something new, or pick up where you left off."
      }
    >
      {(preparing || samples?.status === "failed") && (
        <section
          aria-label="Sample data"
          className="flex max-w-3xl flex-col gap-2 border border-line bg-surface px-5 py-4"
        >
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            {preparing ? (
              <Loader2 aria-hidden className="size-4 animate-spin text-info" />
            ) : (
              <TriangleAlert aria-hidden className="size-4 text-bad" />
            )}
            {preparing ? "Preparing sample data" : "Sample data couldn’t be prepared"}
          </h2>
          <p className={preparing ? "text-fg-3" : "text-bad"}>
            {preparing
              ? "We’re generating sample DuckDB files so you have something to explore. You can keep working; a Retail model and a Sales overview report appear when they’re ready."
              : (samples?.error ?? "Something went wrong while generating the samples.")}
          </p>
        </section>
      )}

      {isEditor && (
        <div
          className={cn(
            "grid grid-cols-1 gap-3.5",
            canAsk && isAdmin ? "md:grid-cols-2 xl:grid-cols-4" : "lg:grid-cols-3",
          )}
        >
          <StartCard
            to="/new?kind=report"
            icon={FilePlus2}
            title="New report"
            body="Pick a model, name it, start dragging fields"
          />
          {canAsk && (
            <StartCard
              to="/new?kind=ask"
              icon={Sparkles}
              title="Ask your data"
              body="Describe what you want to see; get a draft report"
            />
          )}
          {isAdmin && (
            <StartCard
              to="/new?kind=model"
              icon={Boxes}
              title="New model"
              body="Drafted for you from one or more sources"
            />
          )}
          {isAdmin && (
            <StartCard
              to="/sources"
              icon={Database}
              title="Add a data file"
              body="Upload, or rescan the data folder"
            />
          )}
        </div>
      )}

      <div className="grid grid-cols-1 items-start gap-3.5 lg:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-3.5 lg:col-span-2">
          <Panel
            title="Recent"
            labelledBy="home-recent"
            action={
              last && (
                <Button variant="outline" size="sm" onClick={reopen}>
                  Reopen last session ({last.docs.length}{" "}
                  {last.docs.length === 1 ? "document" : "documents"})
                </Button>
              )
            }
          >
            {recent.length === 0 && (
              <PanelEmpty>
                {firstRun && !hasModel
                  ? "Nothing opened yet. Once a model exists you can start a report, or open the sample Sales overview."
                  : "Documents you open appear here."}
              </PanelEmpty>
            )}
            {recent.slice(0, 6).map((r) => {
              const Icon = DOCS[r.kind].icon;
              return (
                <PanelRow
                  key={`${r.kind}:${r.ref}`}
                  onClick={() => shell.openDoc(r)}
                  lead={<Icon aria-hidden className="size-[17px] text-fg-2" strokeWidth={1.6} />}
                  main={<strong className="font-semibold">{r.title}</strong>}
                  sub={DOCS[r.kind].noun}
                  trail={when(r.at)}
                />
              );
            })}
            <PanelFoot>
              <Link to="/reports" className="text-accent-deep hover:underline">
                All reports →
              </Link>
            </PanelFoot>
          </Panel>
          <Panel title="Favourites" labelledBy="home-favourites">
            {reports.isSuccess && favourites.length === 0 && (
              <PanelEmpty>Star a report in File › Reports to keep it here.</PanelEmpty>
            )}
            {favourites.slice(0, HOME_FAVOURITES).map((r) => (
              <PanelRow
                key={r.id}
                onClick={() => shell.openDoc({ kind: "report", ref: r.id }, "read")}
                lead={
                  <Star
                    aria-hidden
                    className="size-[17px] fill-current text-accent-deep"
                    strokeWidth={1.6}
                  />
                }
                main={<strong className="font-semibold">{r.name}</strong>}
                sub={r.model.name}
              />
            ))}
            {favourites.length > HOME_FAVOURITES && (
              <PanelFoot>
                <Link to="/reports?favourites=1" className="text-accent-deep hover:underline">
                  All favourites →
                </Link>
              </PanelFoot>
            )}
          </Panel>
        </div>

        <div className="flex min-w-0 flex-col gap-3.5">
          <Panel title="Needs attention" labelledBy="home-attention">
            {attention.length === 0 && <PanelEmpty>Everything is in order.</PanelEmpty>}
            {attention.map((a) => (
              <PanelRow
                key={a.key}
                to={a.to}
                lead={<Dot tone={a.tone} />}
                main={a.main}
                sub={a.sub}
              />
            ))}
          </Panel>
          <Panel title="Recent runs" labelledBy="home-runs">
            {runs.data?.runs.length === 0 && (
              <PanelEmpty>No runs yet. Open a report and choose Run now.</PanelEmpty>
            )}
            {runs.data?.runs.map((r) => (
              <PanelRow
                key={r.id}
                onClick={() => shell.openDoc({ kind: "run", ref: r.id }, "read")}
                lead={
                  <Dot
                    tone={TONE_DOT[RUN_STATUS_TONE[r.status] as keyof typeof TONE_DOT] ?? "neutral"}
                  />
                }
                main={`${r.report.name} · ${RUN_STATUS_LABEL[r.status]}`}
                sub={`${triggerText(r)} · ${when(r.queuedAt)}`}
              />
            ))}
            {!!runs.data?.runs.length && (
              <PanelFoot>
                <Link to="/runs" className="text-accent-deep hover:underline">
                  All runs →
                </Link>
              </PanelFoot>
            )}
          </Panel>
        </div>
      </div>
      {firstRun && !isEditor && (
        <p className="flex items-center gap-2 text-fg-3">
          <FileBarChart2 aria-hidden className="size-4" />
          No reports have been shared yet. An editor can create one.
        </p>
      )}
    </FilePage>
  );
}
