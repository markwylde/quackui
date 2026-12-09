import {
  type FileFormat,
  introspect,
  introspectPostgres,
  PostgresError,
  type PostgresTarget,
  postgresStructure,
  probe,
  probePostgres,
  scrub,
  structure,
  UnknownSchemas,
} from "@quackui/catalog";
import type { CsvSettings } from "@quackui/shared";

declare const self: Worker;

const OPS = { introspect, probe, structure };
const POSTGRES_OPS = {
  introspect: introspectPostgres,
  probe: probePostgres,
  structure: postgresStructure,
};

export type WorkerRequest =
  | {
      op: keyof typeof OPS;
      kind?: "file";
      path: string;
      roots: string[];
      /** The registered name's format; CSV must be named. */
      format?: FileFormat;
      settings?: CsvSettings;
    }
  | { op: keyof typeof OPS; kind: "postgres"; target: PostgresTarget };

export type WorkerReply =
  | { ok: true; result: unknown }
  | {
      ok: false;
      error: string;
      /** Postgres only: the failure's category; `error` is then its fixed sentence. */
      category?: string;
      /** Postgres only: schemas the database doesn't have. */
      unknownSchemas?: string[];
    };

self.onmessage = async (ev: MessageEvent) => {
  const req = ev.data as WorkerRequest;
  try {
    const result =
      req.kind === "postgres"
        ? await POSTGRES_OPS[req.op](req.target)
        : await OPS[req.op](req.path, {
            roots: req.roots,
            ...(req.format ? { format: req.format } : {}),
            ...(req.settings ? { settings: req.settings } : {}),
          });
    postMessage({ ok: true, result } satisfies WorkerReply);
  } catch (err) {
    if (req.kind === "postgres") {
      // Never the raw text: it can echo the connection string, password included.
      const reply: WorkerReply =
        err instanceof UnknownSchemas
          ? {
              ok: false,
              error: err.message,
              category: "unknown_schema",
              unknownSchemas: err.schemas,
            }
          : err instanceof PostgresError
            ? { ok: false, error: err.message, category: err.category }
            : {
                ok: false,
                error: scrub("The database could not be read", [req.target.password]),
                category: "unavailable",
              };
      postMessage(reply);
      return;
    }
    postMessage({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    } satisfies WorkerReply);
  }
};
