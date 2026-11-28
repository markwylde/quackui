import type { RenderPayload } from "@quackui/shared";
import puppeteer, { type Browser, type BrowserContext, type HTTPRequest } from "puppeteer-core";
import { log } from "./log.ts";
import { RENDER_PAGE, StaticFiles } from "./static.ts";
import {
  footerTemplate,
  headerTemplate,
  MARGIN_MM,
  PAGE_WIDTH_PX,
  PRINT_SCALE,
} from "./template.ts";

declare global {
  interface Window {
    quackuiRender?: (payload: RenderPayload, opts?: { timeoutMs?: number }) => Promise<unknown>;
  }
}

/** The page is served from this made-up origin; nothing else is ever fetched. */
export const RENDER_ORIGIN = "http://render.quackui.internal";

export type RenderErrorCode = "renderer_not_ready" | "render_timeout" | "render_failed" | "aborted";

export class RenderError extends Error {
  constructor(
    readonly code: RenderErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export type RenderJob = { payload: RenderPayload; timeoutMs: number; signal: AbortSignal };

export interface Renderer {
  /** Null when jobs can run, else why not. */
  notReadyReason(): string | null;
  render(job: RenderJob): Promise<Uint8Array<ArrayBuffer>>;
  close(): Promise<void>;
}

export type BlockedRequest = { url: string; resourceType: string };

export type ChromiumOptions = {
  executablePath: string;
  /** The web build (holds render.html and its assets). */
  distDir: string;
  concurrency: number;
  onBlocked?: (request: BlockedRequest) => void;
};

// Belt and braces behind request interception: anything that slipped past it (a WebSocket, say)
// still has no DNS and no route out. The sandbox stays on; never add --no-sandbox here.
const CHROMIUM_ARGS = [
  "--headless=new",
  "--disable-gpu",
  "--font-render-hinting=none",
  "--host-resolver-rules=MAP * ~NOTFOUND",
  "--proxy-server=http://127.0.0.1:9",
  "--proxy-bypass-list=<-loopback>",
  "--webrtc-ip-handling-policy=disable_non_proxied_udp",
  "--force-webrtc-ip-handling-policy",
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-domain-reliability",
  "--disable-breakpad",
  "--no-first-run",
  "--no-default-browser-check",
  "--mute-audio",
];

/** A counting semaphore whose waiters give up when their job is aborted. */
class Slots {
  #free: number;
  readonly #waiting: Array<() => void> = [];

  constructor(size: number) {
    this.#free = Math.max(1, size);
  }

  acquire(signal: AbortSignal): Promise<() => void> {
    const release = () => {
      const next = this.#waiting.shift();
      if (next) next();
      else this.#free++;
    };
    if (this.#free > 0) {
      this.#free--;
      return Promise.resolve(once(release));
    }
    return new Promise((resolve, reject) => {
      const grant = () => {
        signal.removeEventListener("abort", onAbort);
        resolve(once(release));
      };
      const onAbort = () => {
        const i = this.#waiting.indexOf(grant);
        if (i >= 0) this.#waiting.splice(i, 1);
        reject(signal.reason);
      };
      if (signal.aborted) return onAbort();
      this.#waiting.push(grant);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }
}

function once(fn: () => void): () => void {
  let done = false;
  return () => {
    if (!done) {
      done = true;
      fn();
    }
  };
}

export class ChromiumRenderer implements Renderer {
  readonly #files: StaticFiles;
  readonly #slots: Slots;
  #browser: Promise<Browser> | null = null;

  constructor(readonly options: ChromiumOptions) {
    if (CHROMIUM_ARGS.some((a) => a.includes("no-sandbox")))
      throw new Error("sandbox must stay on");
    this.#files = new StaticFiles(options.distDir);
    this.#slots = new Slots(options.concurrency);
  }

  notReadyReason(): string | null {
    if (!this.#files.has(RENDER_PAGE))
      return `the render page is missing (${this.options.distDir}${RENDER_PAGE})`;
    return null;
  }

  #launch(): Promise<Browser> {
    if (!this.#browser) {
      const launching = puppeteer
        .launch({
          executablePath: this.options.executablePath,
          headless: true,
          pipe: true,
          args: CHROMIUM_ARGS,
          handleSIGINT: false,
          handleSIGTERM: false,
          handleSIGHUP: false,
        })
        .then((browser) => {
          browser.on("disconnected", () => {
            if (this.#browser === launching) this.#browser = null;
            log("warn", "chromium disconnected");
          });
          log("info", "chromium started");
          return browser;
        });
      launching.catch(() => {
        if (this.#browser === launching) this.#browser = null;
      });
      this.#browser = launching;
    }
    return this.#browser;
  }

  async render({ payload, timeoutMs, signal }: RenderJob): Promise<Uint8Array<ArrayBuffer>> {
    const reason = this.notReadyReason();
    if (reason) throw new RenderError("renderer_not_ready", reason);

    const started = Date.now();
    // One signal for both ways a job ends early: the deadline or the client going away.
    const job = new AbortController();
    const timer = setTimeout(
      () =>
        job.abort(new RenderError("render_timeout", `rendering took longer than ${timeoutMs} ms`)),
      timeoutMs,
    );
    const onClientAbort = () => job.abort(new RenderError("aborted", "the request was aborted"));
    if (signal.aborted) onClientAbort();
    else signal.addEventListener("abort", onClientAbort, { once: true });

    let context: BrowserContext | null = null;
    const closeContext = () => {
      const c = context;
      context = null;
      if (c) void c.close().catch(() => {});
    };
    const stopped = new Promise<never>((_, reject) => {
      const fail = () => {
        closeContext();
        reject(job.signal.reason);
      };
      if (job.signal.aborted) fail();
      else job.signal.addEventListener("abort", fail, { once: true });
    });
    stopped.catch(() => {});

    let release: (() => void) | null = null;
    try {
      release = await Promise.race([this.#slots.acquire(job.signal), stopped]);
      const browser = await Promise.race([this.#launch(), stopped]);
      return await Promise.race([
        this.#print(browser, payload, (c) => (context = c), job.signal, started + timeoutMs),
        stopped,
      ]);
    } catch (err) {
      if (err instanceof RenderError) throw err;
      if (job.signal.aborted && job.signal.reason instanceof RenderError) throw job.signal.reason;
      throw new RenderError("render_failed", errorMessage(err));
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onClientAbort);
      closeContext();
      release?.();
    }
  }

  async #print(
    browser: Browser,
    payload: RenderPayload,
    keep: (c: BrowserContext) => void,
    signal: AbortSignal,
    deadline: number,
  ): Promise<Uint8Array<ArrayBuffer>> {
    const context = await browser.createBrowserContext();
    if (signal.aborted) {
      // Cancelled while the context was being made: the job's cleanup has already run.
      await context.close().catch(() => {});
      throw signal.reason;
    }
    keep(context);
    const page = await context.newPage();
    page.setDefaultTimeout(0);
    await page.setRequestInterception(true);
    page.on("request", (request) => void this.#route(request));
    page.on("pageerror", (err) => log("debug", "render page error", { error: errorMessage(err) }));
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
    await page.setViewport({ width: PAGE_WIDTH_PX, height: 1400 });
    await page.goto(`${RENDER_ORIGIN}${RENDER_PAGE}`, { waitUntil: "load" });
    await page.waitForFunction(() => typeof window.quackuiRender === "function", { polling: 50 });
    try {
      // The page waits for drawing until the job's own deadline, not a fixed time of its own.
      const timeoutMs = Math.max(1000, deadline - Date.now());
      await page.evaluate(
        async (p, ms) => {
          const draw = window.quackuiRender;
          if (!draw) throw new Error("the render page is not ready");
          await draw(p, { timeoutMs: ms });
        },
        payload,
        timeoutMs,
      );
    } catch (err) {
      if (signal.aborted) throw signal.reason;
      throw new RenderError("render_failed", errorMessage(err));
    }
    const pdf = await page.pdf({
      format: "A4",
      landscape: true,
      printBackground: true,
      scale: PRINT_SCALE,
      margin: {
        top: `${MARGIN_MM.top}mm`,
        right: `${MARGIN_MM.right}mm`,
        bottom: `${MARGIN_MM.bottom}mm`,
        left: `${MARGIN_MM.left}mm`,
      },
      displayHeaderFooter: true,
      headerTemplate: headerTemplate(payload.title, payload.producedAt),
      footerTemplate: footerTemplate(),
      timeout: 0,
    });
    return new Uint8Array(pdf);
  }

  async #route(request: HTTPRequest): Promise<void> {
    const url = request.url();
    try {
      if (url.startsWith("data:") || url.startsWith("blob:")) return await request.continue();
      const parsed = URL.canParse(url) ? new URL(url) : null;
      const file = parsed?.origin === RENDER_ORIGIN ? this.#files.lookup(parsed.pathname) : null;
      if (file) {
        const body = Bun.file(file);
        return await request.respond({
          status: 200,
          contentType: body.type,
          headers: { "cache-control": "no-store" },
          body: Buffer.from(await body.arrayBuffer()),
        });
      }
      const blocked = { url: url.slice(0, 500), resourceType: request.resourceType() };
      // A file the build doesn't have (the browser's own favicon probe) is routine; anything
      // aimed elsewhere is worth a warning.
      log(parsed?.origin === RENDER_ORIGIN ? "debug" : "warn", "blocked request", blocked);
      this.options.onBlocked?.(blocked);
      await request.abort("blockedbyclient");
    } catch {
      // The page or its context closed while the request was pending.
    }
  }

  async close(): Promise<void> {
    const browser = this.#browser;
    this.#browser = null;
    if (browser) await (await browser.catch(() => null))?.close();
  }
}

export function errorMessage(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  return text.slice(0, 1000) || "rendering failed";
}
