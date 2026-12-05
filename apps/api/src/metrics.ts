/**
 * Prometheus metrics (design D1 of add-prometheus-metrics): a small registry with fixed label
 * names, rendered in the text exposition format. Every family is declared here so the label sets
 * can be reviewed in one place; label values must come from small fixed sets, never from IDs,
 * names, paths or error text.
 */

type Value = number;
type Sample = { labels: Record<string, string>; value: Value; suffix?: string };

/** One family as rendered: what collectors return for values read at scrape time. */
export type Snapshot = {
  name: string;
  help: string;
  type: "counter" | "gauge" | "histogram";
  samples: Sample[];
};

type Family = { snapshot(): Snapshot };

const families: Family[] = [];
const collectors = new Map<string, () => Snapshot[]>();

const keyOf = (names: readonly string[], labels: Record<string, string>) =>
  JSON.stringify(names.map((n) => labels[n] ?? ""));

class Counter<L extends string = never> implements Family {
  private values = new Map<string, { labels: Record<string, string>; value: number }>();
  constructor(
    readonly name: string,
    readonly help: string,
    readonly labelNames: readonly L[] = [],
  ) {
    families.push(this);
  }
  inc(labels: Record<L, string>, n = 1): void {
    if (n <= 0) return;
    const key = keyOf(this.labelNames, labels);
    const cur = this.values.get(key);
    if (cur) cur.value += n;
    else this.values.set(key, { labels: { ...labels }, value: n });
  }
  /** The current value for one label set (0 when never incremented). */
  get(labels: Record<L, string>): number {
    return this.values.get(keyOf(this.labelNames, labels))?.value ?? 0;
  }
  snapshot(): Snapshot {
    return {
      name: this.name,
      help: this.help,
      type: "counter",
      samples: [...this.values.values()].map((v) => ({ labels: v.labels, value: v.value })),
    };
  }
}

class Gauge<L extends string = never> implements Family {
  private values = new Map<string, { labels: Record<string, string>; value: number }>();
  constructor(
    readonly name: string,
    readonly help: string,
    readonly labelNames: readonly L[] = [],
  ) {
    families.push(this);
  }
  set(labels: Record<L, string>, value: number): void {
    const key = keyOf(this.labelNames, labels);
    this.values.set(key, { labels: { ...labels }, value });
  }
  inc(labels: Record<L, string>, n = 1): void {
    const key = keyOf(this.labelNames, labels);
    const cur = this.values.get(key);
    if (cur) cur.value += n;
    else this.values.set(key, { labels: { ...labels }, value: n });
  }
  dec(labels: Record<L, string>, n = 1): void {
    this.inc(labels, -n);
  }
  get(labels: Record<L, string>): number {
    return this.values.get(keyOf(this.labelNames, labels))?.value ?? 0;
  }
  snapshot(): Snapshot {
    return {
      name: this.name,
      help: this.help,
      type: "gauge",
      samples: [...this.values.values()].map((v) => ({ labels: v.labels, value: v.value })),
    };
  }
}

type Series = { labels: Record<string, string>; counts: number[]; sum: number; count: number };

class Histogram<L extends string = never> implements Family {
  private series = new Map<string, Series>();
  constructor(
    readonly name: string,
    readonly help: string,
    readonly labelNames: readonly L[],
    readonly buckets: readonly number[],
  ) {
    families.push(this);
  }
  observe(labels: Record<L, string>, value: number): void {
    const key = keyOf(this.labelNames, labels);
    let s = this.series.get(key);
    if (!s) {
      s = { labels: { ...labels }, counts: this.buckets.map(() => 0), sum: 0, count: 0 };
      this.series.set(key, s);
    }
    for (let i = 0; i < this.buckets.length; i++)
      if (value <= (this.buckets[i] as number)) s.counts[i] = (s.counts[i] ?? 0) + 1;
    s.sum += value;
    s.count++;
  }
  /** Observations recorded for one label set. */
  count(labels: Record<L, string>): number {
    return this.series.get(keyOf(this.labelNames, labels))?.count ?? 0;
  }
  snapshot(): Snapshot {
    const samples: Sample[] = [];
    for (const s of this.series.values()) {
      this.buckets.forEach((le, i) => {
        samples.push({
          labels: { ...s.labels, le: formatValue(le) },
          value: s.counts[i] ?? 0,
          suffix: "_bucket",
        });
      });
      samples.push({ labels: { ...s.labels, le: "+Inf" }, value: s.count, suffix: "_bucket" });
      samples.push({ labels: s.labels, value: s.sum, suffix: "_sum" });
      samples.push({ labels: s.labels, value: s.count, suffix: "_count" });
    }
    return { name: this.name, help: this.help, type: "histogram", samples };
  }
}

export const formatValue = (v: number): string =>
  Number.isNaN(v) ? "NaN" : v === Infinity ? "+Inf" : v === -Infinity ? "-Inf" : String(v);

const escapeLabel = (v: string) =>
  v.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n");
const escapeHelp = (v: string) => v.replaceAll("\\", "\\\\").replaceAll("\n", "\\n");

export function renderSnapshots(snapshots: Snapshot[]): string {
  const out: string[] = [];
  for (const f of snapshots) {
    out.push(`# HELP ${f.name} ${escapeHelp(f.help)}`, `# TYPE ${f.name} ${f.type}`);
    for (const s of f.samples) {
      const entries = Object.entries(s.labels);
      const labels = entries.length
        ? `{${entries.map(([k, v]) => `${k}="${escapeLabel(v)}"`).join(",")}}`
        : "";
      out.push(`${f.name}${s.suffix ?? ""}${labels} ${formatValue(s.value)}`);
    }
  }
  return `${out.join("\n")}\n`;
}

/**
 * Registers a collector that reports values at scrape time. A collector registered again under
 * the same key replaces the previous one (services are created once per process, but tests create
 * many).
 */
export function registerCollector(key: string, collect: () => Snapshot[]): void {
  collectors.set(key, collect);
}

const startedAt = Date.now() / 1000 - process.uptime();

function processSnapshots(): Snapshot[] {
  const cpu = process.cpuUsage();
  const mem = process.memoryUsage();
  const one = (name: string, help: string, type: "counter" | "gauge", value: number): Snapshot => ({
    name,
    help,
    type,
    samples: [{ labels: {}, value }],
  });
  return [
    one(
      "process_cpu_seconds_total",
      "Total user and system CPU time spent in seconds.",
      "counter",
      (cpu.user + cpu.system) / 1e6,
    ),
    one("process_resident_memory_bytes", "Resident memory size in bytes.", "gauge", mem.rss),
    one("process_heap_bytes", "JavaScript heap in use, in bytes.", "gauge", mem.heapUsed),
    one(
      "process_start_time_seconds",
      "Start time of the process since unix epoch in seconds.",
      "gauge",
      Math.round(startedAt),
    ),
  ];
}

/** Every family in the text exposition format, plus `extra` families read at scrape time. */
export function renderMetrics(extra: Snapshot[] = []): string {
  const snapshots = [
    ...processSnapshots(),
    ...families.map((f) => f.snapshot()),
    ...[...collectors.values()].flatMap((c) => c()),
    ...extra,
  ];
  return renderSnapshots(snapshots);
}

export const METRICS_CONTENT_TYPE = "text/plain; version=0.0.4; charset=utf-8";

// ---------------------------------------------------------------------------------------------
// Families. Allowed label values are listed with each one.

const HTTP_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60];
const QUERY_BUCKETS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120];
const RUN_BUCKETS = [0.5, 1, 5, 10, 30, 60, 300, 900, 1800, 3600];

export const HTTP_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);

/** method: a standard method or "other"; route: a registered route pattern or "unmatched". */
export const httpRequests = new Counter(
  "quackui_http_requests_total",
  "API requests by method, route pattern and response status.",
  ["method", "route", "status"] as const,
);
export const httpDuration = new Histogram(
  "quackui_http_request_duration_seconds",
  "Time until an API response starts (a streamed body may take longer), by method and route pattern.",
  ["method", "route"] as const,
  HTTP_BUCKETS,
);
export const httpInFlight = new Gauge(
  "quackui_http_requests_in_flight",
  "API requests being handled.",
);

export type QueryOutcome =
  | "ok"
  | "timeout"
  | "cancelled"
  | "busy"
  | "too_large"
  | "out_of_memory"
  | "source_not_ready"
  | "error";

export const queryExecutions = new Counter(
  "quackui_query_executions_total",
  "DuckDB query executions by outcome.",
  ["outcome"] as const,
);
export const queryDuration = new Histogram(
  "quackui_query_duration_seconds",
  "DuckDB query execution time from obtaining a query slot, by outcome.",
  ["outcome"] as const,
  QUERY_BUCKETS,
);
export const queryQueueWait = new Histogram(
  "quackui_query_queue_wait_seconds",
  "Time queries waited for a query slot.",
  [],
  QUERY_BUCKETS,
);

/** result: "hit" | "miss". */
export const cacheRequests = new Counter(
  "quackui_query_cache_requests_total",
  "Result-cache lookups by single-query requests (batched report queries bypass the cache).",
  ["result"] as const,
);
export const cacheWrites = new Counter(
  "quackui_query_cache_writes_total",
  "Query results stored in the result cache.",
);
/** reason: "expired" | "trimmed". */
export const cacheEvictions = new Counter(
  "quackui_query_cache_evictions_total",
  "Result-cache entries removed by the purge job, by reason.",
  ["reason"] as const,
);

export type RunTrigger = "manual" | "schedule";
export type RunEndStatus = "succeeded" | "partial" | "failed" | "cancelled" | "skipped";

export const runsFinished = new Counter(
  "quackui_report_runs_total",
  "Report runs that reached a final state, by trigger and status.",
  ["trigger", "status"] as const,
);
export const runDuration = new Histogram(
  "quackui_report_run_duration_seconds",
  "Duration of report runs that started, by trigger and final status.",
  ["trigger", "status"] as const,
  RUN_BUCKETS,
);

const RUN_STATUSES = new Set<string>(["succeeded", "partial", "failed", "cancelled", "skipped"]);

/** Records a run reaching a final state; `durationMs` is null for runs that never started. */
export function recordRunEnd(
  trigger: string,
  status: string,
  durationMs: number | null = null,
): void {
  if (!RUN_STATUSES.has(status)) return;
  const labels = { trigger: trigger === "schedule" ? "schedule" : "manual", status };
  runsFinished.inc(labels);
  if (durationMs !== null && Number.isFinite(durationMs))
    runDuration.observe(labels, Math.max(0, durationMs) / 1000);
}

export type DeliveryOutcome = "delivered" | "retry" | "failed" | "cancelled";
const DESTINATION_TYPES = new Set(["email", "slack", "webhook"]);

export const deliveryAttempts = new Counter(
  "quackui_delivery_attempts_total",
  "Delivery attempt outcomes by destination type.",
  ["type", "outcome"] as const,
);

export function recordDeliveryAttempt(type: string, outcome: DeliveryOutcome): void {
  deliveryAttempts.inc({ type: DESTINATION_TYPES.has(type) ? type : "other", outcome });
}
