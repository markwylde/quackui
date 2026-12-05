import { introspect, probe, type SourceFormat, structure } from "@quackui/catalog";
import type { CsvSettings } from "@quackui/shared";

declare const self: Worker;

const OPS = { introspect, probe, structure };

export type WorkerRequest = {
  op: keyof typeof OPS;
  path: string;
  roots: string[];
  /** The registered name's format; CSV must be named. */
  format?: SourceFormat;
  settings?: CsvSettings;
};
export type WorkerReply = { ok: true; result: unknown } | { ok: false; error: string };

self.onmessage = async (ev: MessageEvent) => {
  const { op, path, roots, format, settings } = ev.data as WorkerRequest;
  try {
    const result = await OPS[op](path, {
      roots,
      ...(format ? { format } : {}),
      ...(settings ? { settings } : {}),
    });
    postMessage({ ok: true, result } satisfies WorkerReply);
  } catch (err) {
    postMessage({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    } satisfies WorkerReply);
  }
};
