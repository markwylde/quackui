import type { RenderPayload } from "@quackui/shared";
import { log } from "./log.ts";
import { RenderError, type Renderer } from "./render.ts";
import { bearerMatches, readToken, type TokenSource } from "./token.ts";

export const TIMEOUT_HEADER = "x-quackui-timeout-ms";

export type ServerOptions = {
  renderer: Renderer;
  token: TokenSource;
  maxBodyBytes: number;
  /** Upper bound and default for a job's time, in milliseconds. */
  maxTimeoutMs: number;
};

type ErrorCode =
  | "unauthorized"
  | "renderer_not_ready"
  | "payload_too_large"
  | "bad_request"
  | "not_found"
  | "render_timeout"
  | "render_failed";

const STATUS: Record<ErrorCode, number> = {
  unauthorized: 401,
  renderer_not_ready: 503,
  payload_too_large: 413,
  bad_request: 400,
  not_found: 404,
  render_timeout: 504,
  render_failed: 422,
};

function fail(code: ErrorCode, message: string): Response {
  return Response.json({ error: { code, message } }, { status: STATUS[code] });
}

export function jobTimeout(header: string | null, maxMs: number): number {
  const n = header && /^\d+$/.test(header.trim()) ? Number(header.trim()) : Number.NaN;
  return Number.isFinite(n) && n > 0 ? Math.min(n, maxMs) : maxMs;
}

/** Reads at most `limit` bytes; null when the body is larger. */
async function readLimited(req: Request, limit: number): Promise<Uint8Array | null> {
  const declared = Number(req.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(declared) && declared > limit) return null;
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

function isPayload(value: unknown): value is RenderPayload {
  if (!value || typeof value !== "object") return false;
  const p = value as Record<string, unknown>;
  return (
    typeof p.title === "string" &&
    typeof p.producedAt === "string" &&
    !!p.definition &&
    typeof p.definition === "object" &&
    !!p.blocks &&
    typeof p.blocks === "object"
  );
}

export function createHandler(options: ServerOptions): (req: Request) => Promise<Response> {
  return async (req) => {
    const { pathname } = new URL(req.url);
    if (pathname === "/healthz" && req.method === "GET") {
      const token = (await readToken(options.token)) !== null;
      const reason = options.renderer.notReadyReason();
      return Response.json({ ok: true, token, page: reason === null });
    }
    if (pathname !== "/render") return fail("not_found", "not found");
    if (req.method !== "POST") return fail("not_found", "use POST");

    const token = await readToken(options.token);
    if (token === null) return fail("renderer_not_ready", "the renderer has no token yet");
    if (!bearerMatches(req.headers.get("authorization"), token))
      return fail("unauthorized", "missing or wrong renderer token");

    const notReady = options.renderer.notReadyReason();
    if (notReady) return fail("renderer_not_ready", notReady);

    const body = await readLimited(req, options.maxBodyBytes);
    if (body === null)
      return fail("payload_too_large", `the job is larger than ${options.maxBodyBytes} bytes`);
    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder().decode(body));
    } catch {
      return fail("bad_request", "the body is not JSON");
    }
    if (!isPayload(payload)) return fail("bad_request", "the body is not a render payload");

    const timeoutMs = jobTimeout(req.headers.get(TIMEOUT_HEADER), options.maxTimeoutMs);
    const started = performance.now();
    try {
      const pdf = await options.renderer.render({ payload, timeoutMs, signal: req.signal });
      log("info", "rendered", {
        ms: Math.round(performance.now() - started),
        bytes: pdf.byteLength,
      });
      return new Response(pdf, {
        headers: { "content-type": "application/pdf", "cache-control": "no-store" },
      });
    } catch (err) {
      const e = err instanceof RenderError ? err : new RenderError("render_failed", String(err));
      log(e.code === "render_failed" ? "info" : "warn", "render did not finish", {
        code: e.code,
        ms: Math.round(performance.now() - started),
      });
      // An aborted request has nobody left to answer; the status is only for the log.
      if (e.code === "aborted") return fail("render_failed", e.message);
      return fail(e.code, e.message);
    }
  };
}
