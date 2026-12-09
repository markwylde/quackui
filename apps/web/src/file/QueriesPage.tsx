import {
  DEFAULT_QUERY_WINDOW,
  QUERY_WINDOWS,
  type QueryList,
  type QueryRanking,
  type QueryRecord,
  type QueryStatusResponse,
  type QueryWindow,
} from "@quackui/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Gauge } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useSearchParams } from "react-router";
import { useDecisions } from "@/browser/decisions";
import { useFileListCommands } from "@/browser/file-list";
import { dateTime } from "@/components/runs/RunBits";
import { when } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ApiError, api } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import { queriesKey } from "@/lib/keys";
import { askToCancelQuery, duration, QUERY_ORIGIN_LABEL, QUERY_STATUS_LABEL } from "@/lib/queries";
import { useShell } from "@/shell/context";
import {
  Cell,
  type Column,
  DataGrid,
  FilePage,
  FilterSelect,
  PreviewActions,
  PreviewEmpty,
  PreviewHeader,
  PreviewRow,
  PreviewSection,
  useSelected,
} from "@/shell/ListPreview";

const LISTS: { id: QueryList; label: string }[] = [
  { id: "active", label: "Active" },
  { id: "slowest", label: "Slowest" },
  { id: "failing", label: "Failing" },
  { id: "reports", label: "Reports" },
  { id: "models", label: "Models" },
];
const WINDOW_LABEL: Record<QueryWindow, string> = {
  "24h": "Last 24 hours",
  "7d": "Last 7 days",
  "30d": "Last 30 days",
};
/** How often status and active queries refresh while shown. */
export const QUERIES_REFRESH_MS = 5000;

/** The list in the address, or Active. */
export const queryListOf = (v: string | null): QueryList =>
  LISTS.find((l) => l.id === v)?.id ?? "active";
/** The window in the address, or the default. */
export const queryWindowOf = (v: string | null): QueryWindow =>
  QUERY_WINDOWS.find((w) => w === v) ?? DEFAULT_QUERY_WINDOW;

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
const NO_REPORT = "none";
const rankKey = (r: QueryRanking) => r.id ?? NO_REPORT;

const STATUS_TONE: Record<QueryRecord["status"], BadgeTone> = {
  waiting: "neutral",
  running: "blue",
  ok: "green",
  failed: "red",
  timeout: "red",
  cancelled: "neutral",
  admin_cancelled: "amber",
  lost: "red",
};
const StatusBadge = ({ q }: { q: QueryRecord }) => (
  <Badge tone={q.cancelRequested ? "amber" : STATUS_TONE[q.status]}>
    {q.cancelRequested ? "Cancelling" : QUERY_STATUS_LABEL[q.status]}
  </Badge>
);

/** File › Queries (admins): what runs now, what is slow or failing, and where query time goes. */
export function QueriesPage() {
  const shell = useShell();
  const qc = useQueryClient();
  const decisions = useDecisions();
  const [params, setParams] = useSearchParams();
  const list = queryListOf(params.get("list"));
  const window = queryWindowOf(params.get("window"));
  const [notice, setNotice] = useState<string | null>(null);

  const status = useQuery({
    queryKey: queriesKey("status"),
    queryFn: api.queryStatus,
    refetchInterval: QUERIES_REFRESH_MS,
  });
  const active = useQuery({
    queryKey: queriesKey("active"),
    queryFn: api.activeQueries,
    enabled: list === "active",
    refetchInterval: list === "active" ? QUERIES_REFRESH_MS : false,
  });
  // Records and rankings never share a cache entry, even for the same list.
  const records = useQuery({
    queryKey: [...queriesKey(list, window), "records"],
    queryFn: () => api.queryRecords(list as "slowest" | "failing", window),
    enabled: list === "slowest" || list === "failing",
  });
  const ranking = useQuery({
    queryKey: [...queriesKey(list, window), "ranking"],
    queryFn: () => api.queryRanking(list as "reports" | "models", window),
    enabled: list === "reports" || list === "models",
  });
  const ranked = list === "reports" || list === "models";
  const current = list === "active" ? active : ranked ? ranking : records;
  const queryRows: QueryRecord[] =
    list === "active" ? (active.data?.queries ?? []) : (records.data?.queries ?? []);
  const rankRows: QueryRanking[] = ranking.data?.rows ?? [];
  const ids = ranked ? rankRows.map(rankKey) : queryRows.map((q) => q.id);
  const [selected, select] = useSelected(ids);
  useFileListCommands({ ids, selected, select, filters: {}, setFilters() {} });

  const set = (key: string, value: string) => {
    setNotice(null);
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (value) n.set(key, value);
        else n.delete(key);
        n.delete("selected");
        return n;
      },
      { replace: true },
    );
  };

  const refreshLive = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: queriesKey("active") }),
      qc.invalidateQueries({ queryKey: queriesKey("status") }),
    ]);
  const cancel = (q: QueryRecord) => {
    setNotice(null);
    void askToCancelQuery(decisions.ask, q, async () => {
      try {
        await api.cancelQuery(q.id);
      } catch (e) {
        if (!(e instanceof ApiError && e.code === "query_finished")) throw e;
        setNotice("The query already finished.");
      }
      await refreshLive();
    }).catch(() => {});
  };

  const queryColumns: Column<QueryRecord>[] = [
    {
      key: "when",
      label: list === "active" ? "Started" : "Ended",
      width: "104px",
      render: (q) => {
        const at = list === "active" ? q.queuedAt : (q.endedAt ?? q.queuedAt);
        return (
          <span className="truncate" title={dateTime(at)}>
            {when(at)}
          </span>
        );
      },
    },
    {
      key: "report",
      label: "Report",
      width: "minmax(0,2fr)",
      render: (q) => (
        <Cell strong main={q.reportName ?? "No report"} sub={QUERY_ORIGIN_LABEL[q.origin]} />
      ),
    },
    {
      key: "model",
      label: "Model",
      width: "minmax(0,1fr)",
      render: (q) => <Cell main={q.modelName} />,
    },
    {
      key: "status",
      label: "Status",
      width: "minmax(0,1fr)",
      render: (q) => <StatusBadge q={q} />,
    },
    {
      key: "wait",
      label: "Wait",
      width: "72px",
      align: "right",
      render: (q) => <Cell main={duration(q.waitMs)} />,
    },
    {
      key: "duration",
      label: list === "active" ? "So far" : "Duration",
      width: "84px",
      align: "right",
      render: (q) => <Cell main={duration(q.durationMs)} />,
    },
    ...(list === "active"
      ? [
          {
            key: "cancel",
            label: "",
            width: "84px",
            render: (q: QueryRecord) => (
              <Button
                size="sm"
                variant="outline"
                aria-label={`Cancel query of ${q.reportName ?? q.modelName}`}
                disabled={q.cancelRequested}
                onClick={(e) => {
                  e.stopPropagation();
                  cancel(q);
                }}
              >
                Cancel
              </Button>
            ),
          },
        ]
      : [
          {
            key: "rows",
            label: "Rows",
            width: "64px",
            align: "right" as const,
            render: (q: QueryRecord) => <Cell main={q.rowCount?.toLocaleString() ?? "—"} />,
          },
        ]),
  ];

  const rankColumns: Column<QueryRanking>[] = [
    {
      key: "name",
      label: list === "reports" ? "Report" : "Model",
      width: "minmax(0,2fr)",
      render: (r) => (
        <Cell
          strong
          main={r.name ?? "No report"}
          sub={list === "reports" ? (r.id ? r.modelName : "Model queries and deleted reports") : ""}
        />
      ),
    },
    {
      key: "total",
      label: "Total time",
      width: "96px",
      align: "right",
      render: (r) => <Cell main={duration(r.totalMs)} />,
    },
    {
      key: "queries",
      label: "Queries",
      width: "72px",
      align: "right",
      render: (r) => <Cell main={r.queries.toLocaleString()} />,
    },
    {
      key: "avg",
      label: "Average",
      width: "84px",
      align: "right",
      render: (r) => <Cell main={duration(r.avgMs)} />,
    },
    {
      key: "max",
      label: "Longest",
      width: "84px",
      align: "right",
      render: (r) => <Cell main={duration(r.maxMs)} />,
    },
    {
      key: "failures",
      label: "Failures",
      width: "72px",
      align: "right",
      render: (r) => <Cell main={r.failures.toLocaleString()} />,
    },
  ];

  const openRank = (r: QueryRanking) => {
    if (!r.id) return;
    shell.openDoc({ kind: list === "reports" ? "report" : "model", ref: r.id }, "read");
  };
  const chosenQuery = ranked ? null : (queryRows.find((q) => q.id === selected) ?? null);
  const chosenRank = ranked ? (rankRows.find((r) => rankKey(r) === selected) ?? null) : null;
  const noun = LISTS.find((l) => l.id === list)?.label.toLowerCase();

  return (
    <FilePage
      title="Queries"
      sub="What is running now, which queries are slow or failing, and which reports and models use the most query time. Nothing here says who ran a query."
      filters={
        <>
          <fieldset aria-label="List" className="flex">
            {LISTS.map((l) => (
              <Button
                key={l.id}
                size="sm"
                variant={list === l.id ? "primary" : "outline"}
                aria-pressed={list === l.id}
                onClick={() => set("list", l.id === "active" ? "" : l.id)}
              >
                {l.label}
              </Button>
            ))}
          </fieldset>
          {list !== "active" && (
            <FilterSelect
              label="Window"
              value={window}
              onChange={(v) => set("window", v === DEFAULT_QUERY_WINDOW ? "" : v)}
            >
              {QUERY_WINDOWS.map((w) => (
                <option key={w} value={w}>
                  {WINDOW_LABEL[w]}
                </option>
              ))}
            </FilterSelect>
          )}
        </>
      }
      preview={
        chosenQuery ? (
          <QueryPreview q={chosenQuery} onCancel={list === "active" ? cancel : undefined} />
        ) : chosenRank ? (
          <RankPreview
            r={chosenRank}
            list={list as "reports" | "models"}
            window={window}
            onOpen={chosenRank.id ? () => openRank(chosenRank) : undefined}
          />
        ) : (
          <PreviewEmpty>
            {ranked ? `Select a row to see its query time.` : "Select a query to see its SQL."}
          </PreviewEmpty>
        )
      }
    >
      <StatusStrip status={status.data} error={status.error} />
      {notice && <Alert tone="info">{notice}</Alert>}
      {current.error && <Alert>{message(current.error, "Couldn’t load queries")}</Alert>}
      {ranked ? (
        <DataGrid
          label={list === "reports" ? "Query time by report" : "Query time by model"}
          columns={rankColumns}
          rows={rankRows}
          rowKey={rankKey}
          rowLabel={(r) => r.name ?? "No report"}
          selected={selected}
          onSelect={select}
          onOpen={openRank}
          loading={current.isPending}
          empty={<Empty>No queries ended in this window.</Empty>}
        />
      ) : (
        <DataGrid
          label={`${LISTS.find((l) => l.id === list)?.label} queries`}
          columns={queryColumns}
          rows={queryRows}
          rowKey={(q) => q.id}
          rowLabel={(q) =>
            `${q.reportName ?? "No report"}, ${q.modelName}, ${QUERY_STATUS_LABEL[q.status]}`
          }
          selected={selected}
          onSelect={select}
          loading={current.isPending}
          empty={
            <Empty>
              {list === "active" ? "No queries are running." : `No ${noun} queries in this window.`}
            </Empty>
          }
        />
      )}
    </FilePage>
  );
}

const Empty = ({ children }: { children: ReactNode }) => (
  <>
    <Gauge aria-hidden className="size-6 text-fg-faint" strokeWidth={1.5} />
    <span>{children}</span>
  </>
);

function StatusStrip({
  status,
  error,
}: {
  status: QueryStatusResponse | undefined;
  error: unknown;
}) {
  if (error) return <Alert>{message(error, "Couldn’t load query status")}</Alert>;
  const item = (label: string, value: ReactNode, sub?: ReactNode) => (
    <div className="flex min-w-36 flex-col gap-0.5 border border-line bg-surface px-3 py-2">
      <dt className="text-xs text-fg-3">{label}</dt>
      <dd className="text-[13px] font-semibold text-fg">{value}</dd>
      {sub && <dd className="text-xs text-fg-3">{sub}</dd>}
    </div>
  );
  if (!status)
    return (
      <p role="status" className="text-[13px] text-fg-3">
        Loading status…
      </p>
    );
  const { slots, active, runs, cache } = status;
  return (
    <dl aria-label="Query status" className="flex flex-wrap gap-2">
      {item(
        "Slots on this instance",
        `${slots.running} of ${slots.limit} running`,
        `${slots.waiting} of ${slots.waitingLimit} waiting`,
      )}
      {item("Active, all instances", `${active.running} running`, `${active.waiting} waiting`)}
      {item(
        "Report runs",
        `${runs.running} running`,
        `${runs.queued} queued · ${runs.concurrencyPerInstance} at once per instance`,
      )}
      {cache.enabled
        ? item(
            "Result cache",
            `${cache.entries.toLocaleString()} entries · ${formatBytes(cache.bytes)} of ${formatBytes(cache.capBytes)}`,
            `${duration(cache.ttlSeconds * 1000)} TTL · ${cache.hits.toLocaleString()} hits${cache.expired ? ` · ${cache.expired} expired` : ""}`,
          )
        : item("Result cache", "Off")}
    </dl>
  );
}

function QueryPreview({ q, onCancel }: { q: QueryRecord; onCancel?: (q: QueryRecord) => void }) {
  const at = (iso: string | null) => (iso ? dateTime(iso) : "—");
  return (
    <>
      <PreviewHeader
        title={q.reportName ?? q.modelName}
        badge={<StatusBadge q={q} />}
        meta={`${q.modelName} · ${QUERY_ORIGIN_LABEL[q.origin]}`}
      />
      {onCancel && (
        <PreviewActions>
          <Button
            size="sm"
            variant="danger"
            disabled={q.cancelRequested}
            onClick={() => onCancel(q)}
          >
            Cancel query
          </Button>
        </PreviewActions>
      )}
      <PreviewSection title="Timings">
        <PreviewRow k="Queued" v={at(q.queuedAt)} />
        <PreviewRow k="Started" v={at(q.startedAt)} />
        <PreviewRow k="Ended" v={at(q.endedAt)} />
        <PreviewRow k="Waited" v={duration(q.waitMs)} />
        <PreviewRow k={q.endedAt ? "Duration" : "So far"} v={duration(q.durationMs)} />
        {q.rowCount !== null && <PreviewRow k="Rows" v={q.rowCount.toLocaleString()} />}
      </PreviewSection>
      {(q.error || q.errorCode) && (
        <PreviewSection title="Error">
          <p className="text-[12.5px] text-fg-2">
            {q.error}
            {q.errorCode && (
              <span className="text-fg-3">{q.error ? ` (${q.errorCode})` : q.errorCode}</span>
            )}
          </p>
        </PreviewSection>
      )}
      <PreviewSection title="SQL">
        <pre className="max-h-96 overflow-auto border border-line bg-surface p-2 font-mono text-[11.5px] whitespace-pre-wrap text-fg-2">
          {q.sql}
        </pre>
      </PreviewSection>
    </>
  );
}

function RankPreview({
  r,
  list,
  window,
  onOpen,
}: {
  r: QueryRanking;
  list: "reports" | "models";
  window: QueryWindow;
  onOpen?: () => void;
}) {
  return (
    <>
      <PreviewHeader
        title={r.name ?? "No report"}
        meta={list === "reports" && r.id ? r.modelName : undefined}
      />
      {onOpen && (
        <PreviewActions>
          <Button size="sm" onClick={onOpen}>
            Open
          </Button>
        </PreviewActions>
      )}
      <PreviewSection title={WINDOW_LABEL[window]}>
        <PreviewRow k="Queries" v={r.queries.toLocaleString()} />
        <PreviewRow k="Total time" v={duration(r.totalMs)} />
        <PreviewRow k="Average" v={duration(r.avgMs)} />
        <PreviewRow k="Longest" v={duration(r.maxMs)} />
        <PreviewRow k="Failures" v={r.failures.toLocaleString()} />
        <PreviewRow k="Last ran" v={r.lastRanAt ? dateTime(r.lastRanAt) : "—"} />
      </PreviewSection>
    </>
  );
}
