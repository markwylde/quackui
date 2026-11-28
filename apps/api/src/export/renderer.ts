import { readFile } from "node:fs/promises";
import type { RenderPayload } from "@quackui/shared";
import type { ExportConfig } from "../config.ts";
import { HttpError } from "../http.ts";
import { log } from "../log.ts";

/** Draws a PDF from a render payload; the PDF renderer service in production. */
export type PdfRenderer = (
  payload: RenderPayload,
  opts: { signal: AbortSignal; timeoutMs: number },
) => Promise<Uint8Array>;

const unavailable = () =>
  new HttpError(
    503,
    "renderer_unavailable",
    "PDF export is temporarily unavailable; Excel and CSV export still work",
  );

async function tokenOf(config: ExportConfig): Promise<string | null> {
  if (config.rendererToken) return config.rendererToken;
  try {
    return (await readFile(config.rendererTokenFile, "utf8")).trim() || null;
  } catch {
    return null;
  }
}

/** The internal renderer service over HTTP (design D3). It never calls back into the API. */
export function httpRenderer(config: ExportConfig): PdfRenderer {
  return async (payload, { signal, timeoutMs }) => {
    const token = await tokenOf(config);
    if (!token) {
      log.warn("pdf renderer token is missing");
      throw unavailable();
    }
    let res: Response;
    try {
      res = await fetch(`${config.rendererUrl}/render`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "x-quackui-timeout-ms": String(Math.max(1000, Math.floor(timeoutMs))),
        },
        body: JSON.stringify(payload),
        // Never follow the renderer elsewhere: a redirect is treated as unavailable.
        redirect: "manual",
        signal,
      });
    } catch (err) {
      if (signal.aborted) throw err;
      log.warn("pdf renderer unreachable", { err: String(err) });
      throw unavailable();
    }
    if (res.ok) {
      const length = Number(res.headers.get("content-length"));
      if (length > config.maxBytes) {
        void res.body?.cancel();
        throw tooLarge(config.maxBytes);
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.byteLength > config.maxBytes) throw tooLarge(config.maxBytes);
      return bytes;
    }
    const body = (await res.json().catch(() => null)) as {
      error?: { code?: string; message?: string };
    } | null;
    const code = body?.error?.code;
    if (res.status === 504 || code === "render_timeout")
      throw new HttpError(504, "export_timeout", "The export took too long and was stopped");
    if (res.status === 413)
      throw new HttpError(413, "export_too_large", "The report is too large to draw as a PDF");
    if (res.status === 422 || code === "render_failed") {
      log.error("pdf renderer failed", { message: body?.error?.message });
      throw new HttpError(500, "render_failed", "The PDF could not be drawn");
    }
    log.warn("pdf renderer refused a job", { status: res.status, code });
    throw unavailable();
  };
}

export const tooLarge = (limitBytes: number) =>
  new HttpError(
    413,
    "export_too_large",
    `The file would be larger than ${Math.round(limitBytes / 1024 / 1024)} MB; add filters or export one block`,
    { limitBytes },
  );
