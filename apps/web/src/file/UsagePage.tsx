import {
  DEFAULT_USAGE_WINDOW,
  type ModelUsage,
  type ReportUsage,
  USAGE_WINDOWS,
  type UsageWindow,
} from "@quackui/shared";
import { useQuery } from "@tanstack/react-query";
import { Activity } from "lucide-react";
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { useFileListCommands } from "@/browser/file-list";
import { dateTime } from "@/components/runs/RunBits";
import { when } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ApiError, api } from "@/lib/api";
import { folderPath } from "@/lib/folders";
import { FOLDERS_KEY, usageKey } from "@/lib/keys";
import { useShell } from "@/shell/context";
import {
  Cell,
  type Column,
  DataGrid,
  FilePage,
  FilterInput,
  FilterSelect,
  type GridSort,
  PreviewActions,
  PreviewEmpty,
  PreviewHeader,
  PreviewRow,
  PreviewSection,
  useSelected,
} from "@/shell/ListPreview";

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

export type UsageList = "reports" | "models";

/** The window in the address, or the default. */
export const usageWindowOf = (v: string | null): UsageWindow =>
  USAGE_WINDOWS.find((w) => String(w) === v) ?? DEFAULT_USAGE_WINDOW;

/** Never-used dates sort as the oldest. */
const time = (iso: string | null) => (iso ? Date.parse(iso) : Number.NEGATIVE_INFINITY);

type Row = (ReportUsage | ModelUsage) & { folder?: string };

const lastUsed = (r: Row): string | null => {
  if ("lastUsedAt" in r) return r.lastUsedAt;
  const a = time(r.lastViewedAt);
  const b = time(r.lastRunAt);
  return a >= b ? r.lastViewedAt : r.lastRunAt;
};

/** The value a column sorts by. */
function sortValue(r: Row, key: string): number | string {
  switch (key) {
    case "name":
      return r.name.toLocaleLowerCase();
    case "model":
      return "modelName" in r ? r.modelName.toLocaleLowerCase() : "";
    case "views":
    case "runs":
      return r[key];
    case "queries":
    case "reports":
      return key in r ? (r as ModelUsage)[key] : 0;
    case "lastViewed":
      return "lastViewedAt" in r ? time(r.lastViewedAt) : 0;
    case "lastRun":
      return "lastRunAt" in r ? time(r.lastRunAt) : 0;
    default:
      return time(lastUsed(r));
  }
}

export function sortRows<T extends Row>(rows: T[], sort: GridSort): T[] {
  const sign = sort.dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = sortValue(a, sort.key);
    const y = sortValue(b, sort.key);
    const c = x < y ? -1 : x > y ? 1 : 0;
    return c * sign || a.name.localeCompare(b.name);
  });
}

const DEFAULT_SORT: GridSort = { key: "lastUsed", dir: "asc" };
const fromDay = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, {
    dateStyle: "medium",
    timeZone: "UTC",
  });

/** File › Usage (admins): which reports and models are used, how often and when last. */
export function UsagePage() {
  const shell = useShell();
  const [params, setParams] = useSearchParams();
  const days = usageWindowOf(params.get("days"));
  const list: UsageList = params.get("list") === "models" ? "models" : "reports";
  const unusedOnly = params.get("unused") === "1";
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<GridSort>(DEFAULT_SORT);
  // Each list has its own columns: a new list starts in the default order, however it changed.
  const [sortedList, setSortedList] = useState(list);
  if (sortedList !== list) {
    setSortedList(list);
    setSort(DEFAULT_SORT);
  }

  const reports = useQuery({
    queryKey: usageKey("reports", days),
    queryFn: () => api.reportUsage(days),
    enabled: list === "reports",
  });
  const models = useQuery({
    queryKey: usageKey("models", days),
    queryFn: () => api.modelUsage(days),
    enabled: list === "models",
  });
  const folders = useQuery({ queryKey: FOLDERS_KEY, queryFn: api.listFolders });
  const current = list === "reports" ? reports : models;
  const data = current.data;

  const all: Row[] = useMemo(() => {
    if (list === "reports")
      return (reports.data?.reports ?? []).map((r) => ({
        ...r,
        folder: folders.data ? (folderPath(r.folderId, folders.data, shell.user) ?? "") : "",
      }));
    return models.data?.models ?? [];
  }, [list, reports.data, models.data, folders.data, shell.user]);
  const rows = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    const shown = all.filter(
      (r) => (!unusedOnly || r.unused) && (!q || r.name.toLocaleLowerCase().includes(q)),
    );
    return sortRows(shown, sort);
  }, [all, query, unusedOnly, sort]);
  const unusedCount = all.filter((r) => r.unused).length;

  const [selected, select] = useSelected(rows.map((r) => r.id));
  const chosen = rows.find((r) => r.id === selected) ?? null;
  const set = (key: string, value: string) =>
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
  const open = (r: Row) =>
    shell.openDoc({ kind: list === "reports" ? "report" : "model", ref: r.id }, "read");
  useFileListCommands({
    ids: rows.map((r) => r.id),
    selected,
    select,
    filters: { query },
    setFilters(input) {
      if (input.query !== undefined) setQuery(input.query);
    },
  });

  const onSort = (key: string) =>
    setSort((s) =>
      s.key === key
        ? { key, dir: s.dir === "asc" ? "desc" : "asc" }
        : // Counts read best most-used first; names and dates from the start.
          { key, dir: ["views", "runs", "queries", "reports"].includes(key) ? "desc" : "asc" },
    );

  // The badge sits under the name, beside the folder, so names keep their width.
  const nameSub = (r: Row, folder?: string | null) =>
    r.unused ? (
      <span className="flex items-center gap-1.5">
        <Badge tone="amber">Unused</Badge>
        {folder && <span className="truncate">{folder}</span>}
      </span>
    ) : (
      folder
    );
  const num = (n: number) => n.toLocaleString();
  const date = (iso: string | null) => (
    <span className="truncate" title={iso ? dateTime(iso) : "Never"}>
      {iso ? when(iso) : "Never"}
    </span>
  );
  const columns: Column<Row>[] =
    list === "reports"
      ? [
          {
            key: "name",
            label: "Report",
            width: "minmax(0,2fr)",
            sortable: true,
            render: (r) => <Cell strong main={r.name} sub={nameSub(r, r.folder)} />,
          },
          {
            key: "model",
            label: "Model",
            width: "minmax(0,1fr)",
            sortable: true,
            render: (r) => <Cell main={"modelName" in r ? r.modelName : ""} />,
          },
          {
            key: "views",
            label: "Views",
            width: "64px",
            align: "right",
            sortable: true,
            render: (r) => <Cell main={num(r.views)} />,
          },
          {
            key: "runs",
            label: "Runs",
            width: "64px",
            align: "right",
            sortable: true,
            render: (r) => <Cell main={num(r.runs)} />,
          },
          {
            key: "lastViewed",
            label: "Last viewed",
            width: "112px",
            sortable: true,
            render: (r) => date("lastViewedAt" in r ? r.lastViewedAt : null),
          },
          {
            key: "lastRun",
            label: "Last run",
            width: "112px",
            sortable: true,
            render: (r) => date("lastRunAt" in r ? r.lastRunAt : null),
          },
        ]
      : [
          {
            key: "name",
            label: "Model",
            width: "minmax(0,1.6fr)",
            sortable: true,
            render: (r) => <Cell strong main={r.name} sub={nameSub(r)} />,
          },
          {
            key: "reports",
            label: "Reports",
            width: "72px",
            align: "right",
            sortable: true,
            render: (r) => <Cell main={num((r as ModelUsage).reports)} />,
          },
          {
            key: "views",
            label: "Views",
            width: "64px",
            align: "right",
            sortable: true,
            render: (r) => <Cell main={num(r.views)} />,
          },
          {
            key: "runs",
            label: "Runs",
            width: "64px",
            align: "right",
            sortable: true,
            render: (r) => <Cell main={num(r.runs)} />,
          },
          {
            key: "queries",
            label: "Queries",
            width: "72px",
            align: "right",
            sortable: true,
            render: (r) => <Cell main={num((r as ModelUsage).queries)} />,
          },
          {
            key: "lastUsed",
            label: "Last used",
            width: "112px",
            sortable: true,
            render: (r) => date(lastUsed(r)),
          },
        ];

  const recent = data && Date.parse(data.recordingSince) > Date.parse(`${data.from}T00:00:00Z`);
  const noun = list === "reports" ? "report" : "model";

  return (
    <FilePage
      title="Usage"
      sub="How often each report and model was used, and when last. Counts are anonymous: they never say who."
      filters={
        <>
          <fieldset aria-label="List" className="flex">
            {(["reports", "models"] as const).map((l) => (
              <Button
                key={l}
                size="sm"
                variant={list === l ? "primary" : "outline"}
                aria-pressed={list === l}
                onClick={() => set("list", l === "reports" ? "" : l)}
              >
                {l === "reports" ? "Reports" : "Models"}
              </Button>
            ))}
          </fieldset>
          <FilterSelect
            label="Window"
            value={String(days)}
            onChange={(v) => set("days", v === String(DEFAULT_USAGE_WINDOW) ? "" : v)}
          >
            {USAGE_WINDOWS.map((w) => (
              <option key={w} value={w}>
                Last {w} days (UTC)
              </option>
            ))}
          </FilterSelect>
          <FilterInput label="Search by name" value={query} onChange={setQuery} />
          <label className="flex items-center gap-1.5 text-fg-2">
            <input
              type="checkbox"
              checked={unusedOnly}
              onChange={(e) => set("unused", e.target.checked ? "1" : "")}
            />
            Unused only{data ? ` (${unusedCount})` : ""}
          </label>
        </>
      }
      preview={
        chosen ? (
          <UsagePreview row={chosen} list={list} days={days} onOpen={() => open(chosen)} />
        ) : (
          <PreviewEmpty>Select a {noun} to see how it was used.</PreviewEmpty>
        )
      }
    >
      {current.error && <Alert>{message(current.error, "Couldn’t load usage")}</Alert>}
      {recent && data && (
        <p role="note" className="text-[13px] text-fg-3">
          Views and queries are counted since {dateTime(data.recordingSince)}, so this window covers
          less than {days} days of them.
        </p>
      )}
      <DataGrid
        label={list === "reports" ? "Report usage" : "Model usage"}
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        rowLabel={(r) => `${r.name}${r.unused ? ", unused" : ""}`}
        selected={selected}
        onSelect={select}
        onOpen={open}
        loading={current.isPending}
        sort={sort}
        onSort={onSort}
        empty={
          query.trim() || unusedOnly ? (
            `No ${noun}s match these filters.`
          ) : (
            <>
              <Activity aria-hidden className="size-6 text-fg-faint" strokeWidth={1.5} />
              <span>No {noun}s yet.</span>
            </>
          )
        }
      />
      {data && (
        <p className="text-xs text-fg-4">
          Window starts {fromDay(data.from)} (UTC). Unused: no use in the window, and created before
          it began.
        </p>
      )}
    </FilePage>
  );
}

function UsagePreview({
  row,
  list,
  days,
  onOpen,
}: {
  row: Row;
  list: UsageList;
  days: UsageWindow;
  onOpen: () => void;
}) {
  const r = row as Row & Partial<ReportUsage> & Partial<ModelUsage>;
  const at = (iso: string | null | undefined) => (iso ? dateTime(iso) : "Never");
  return (
    <>
      <PreviewHeader
        title={row.name}
        badge={row.unused ? { label: "Unused", tone: "amber" } : undefined}
        meta={
          list === "reports" ? [r.modelName, row.folder].filter(Boolean).join(" · ") : undefined
        }
      />
      <PreviewActions>
        <Button size="sm" onClick={onOpen}>
          Open
        </Button>
      </PreviewActions>
      <PreviewSection title={`Last ${days} days`}>
        {list === "models" && <PreviewRow k="Reports" v={(r.reports ?? 0).toLocaleString()} />}
        <PreviewRow k="Views" v={row.views.toLocaleString()} />
        <PreviewRow k="Runs" v={row.runs.toLocaleString()} />
        {list === "models" && <PreviewRow k="Queries" v={(r.queries ?? 0).toLocaleString()} />}
      </PreviewSection>
      <PreviewSection title="Last used">
        {list === "reports" ? (
          <>
            <PreviewRow k="Viewed" v={at(r.lastViewedAt)} />
            <PreviewRow k="Run" v={at(r.lastRunAt)} />
          </>
        ) : (
          <PreviewRow k="Used" v={at(r.lastUsedAt)} />
        )}
        <PreviewRow k="Created" v={at(row.createdAt)} />
      </PreviewSection>
    </>
  );
}
