import { introspect, probe, structure } from "@quackui/catalog";

declare const self: Worker;

const OPS = { introspect, probe, structure };

export type WorkerRequest = { op: keyof typeof OPS; path: string; roots: string[] };
export type WorkerReply = { ok: true; result: unknown } | { ok: false; error: string };

self.onmessage = async (ev: MessageEvent) => {
  const { op, path, roots } = ev.data as WorkerRequest;
  try {
    const result = await OPS[op](path, { roots });
    postMessage({ ok: true, result } satisfies WorkerReply);
  } catch (err) {
    postMessage({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    } satisfies WorkerReply);
  }
};
