import { ensureSamples, type Scale } from "@quackui/seed";

declare const self: Worker;

self.onmessage = async (ev: MessageEvent) => {
  const { dir, scale, lock } = ev.data as { dir: string; scale: Scale; lock: "file" | "external" };
  const started = performance.now();
  try {
    const result = await ensureSamples({ dir, scale, lock });
    postMessage({
      type: "done",
      regenerated: result.regenerated,
      ms: Math.round(performance.now() - started),
    });
  } catch (err) {
    postMessage({ type: "error", error: err instanceof Error ? err.message : String(err) });
  }
};
