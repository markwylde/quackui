import type { Config } from "./config.ts";
import type { SampleState } from "./http.ts";
import { log } from "./log.ts";

export type SamplesController = { state: () => SampleState; done: Promise<void> };

export type SamplesOptions = {
  /** Process-owned lock held for the duration of generation (the API passes a Postgres one). */
  acquireLock?: () => Promise<() => Promise<void>>;
};

/** Generate samples in a Worker so the API keeps serving while it runs. */
export function startSamples(config: Config, opts: SamplesOptions = {}): SamplesController {
  let state: SampleState = { status: config.samplesEnabled ? "pending" : "disabled" };
  if (!config.samplesEnabled) return { state: () => state, done: Promise.resolve() };

  state = { status: "generating" };
  const done = (async () => {
    let release: (() => Promise<void>) | undefined;
    try {
      release = await opts.acquireLock?.();
      state = await runWorker(config, release ? "external" : "file");
    } catch (err) {
      state = { status: "failed", error: err instanceof Error ? err.message : String(err) };
    } finally {
      await release?.().catch(() => {});
    }
    if (state.status === "ready") return;
    log.error("sample generation failed", { error: state.error });
  })();
  return { state: () => state, done };
}

function runWorker(config: Config, lock: "file" | "external"): Promise<SampleState> {
  return new Promise<SampleState>((resolve) => {
    const worker = new Worker(new URL("./samples-worker.ts", import.meta.url).href);
    const finish = (s: SampleState) => {
      worker.terminate();
      resolve(s);
    };
    worker.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as
        | { type: "done"; regenerated: boolean; ms: number }
        | { type: "error"; error: string };
      if (msg.type === "done") {
        log.info("sample data ready", { regenerated: msg.regenerated, ms: msg.ms });
        finish({ status: "ready" });
      } else {
        finish({ status: "failed", error: msg.error });
      }
    };
    worker.onerror = (ev) => finish({ status: "failed", error: String(ev.message ?? ev) });
    worker.postMessage({ dir: `${config.dataDir}/samples`, scale: config.sampleScale, lock });
  });
}
