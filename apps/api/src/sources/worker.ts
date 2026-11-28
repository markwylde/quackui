import { introspect, probe } from "@quackui/catalog";

declare const self: Worker;

export type WorkerRequest = { op: "introspect" | "probe"; path: string; roots: string[] };
export type WorkerReply = { ok: true; result: unknown } | { ok: false; error: string };

self.onmessage = async (ev: MessageEvent) => {
  const { op, path, roots } = ev.data as WorkerRequest;
  try {
    const result =
      op === "probe" ? await probe(path, { roots }) : await introspect(path, { roots });
    postMessage({ ok: true, result } satisfies WorkerReply);
  } catch (err) {
    postMessage({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    } satisfies WorkerReply);
  }
};
