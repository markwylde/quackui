import type { RenderPayload } from "@quackui/shared";
import { Component, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { PrintLayout } from "@/components/print/PrintLayout";
import { waitForPrintReady } from "@/components/print/ready";

declare global {
  interface Window {
    /**
     * Draws a report for the PDF renderer. Resolves once the page is ready to print (fonts
     * loaded, every chart drawn, two more frames); rejects with an Error if it can't be drawn.
     */
    quackuiRender?: (payload: RenderPayload, opts?: { timeoutMs?: number }) => Promise<void>;
  }
}

/** How long a render may take before it is given up (the renderer has its own limit too). */
export const RENDER_TIMEOUT_MS = 60_000;

class RenderBoundary extends Component<
  { children: ReactNode; onError: (error: Error) => void },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    this.props.onError(error instanceof Error ? error : new Error(String(error)));
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function checkPayload(payload: unknown): asserts payload is RenderPayload {
  const p = payload as Partial<RenderPayload> | null;
  if (
    !p ||
    typeof p !== "object" ||
    typeof p.title !== "string" ||
    typeof p.producedAt !== "string" ||
    !Array.isArray(p.definition?.blocks) ||
    !Array.isArray(p.definition?.tabs) ||
    !p.definition?.layout ||
    typeof p.blocks !== "object" ||
    typeof p.labels !== "object" ||
    !Array.isArray(p.facts) ||
    !Array.isArray(p.periods) ||
    !Array.isArray(p.notices) ||
    typeof p.maxRows !== "number" ||
    typeof p.assets !== "object"
  )
    throw new Error("Invalid render payload");
}

/**
 * Exposes `quackuiRender` on a render-only page. The page makes no network requests of its own:
 * everything it draws comes in the payload, and its code, styles and font are bundled with it.
 */
export function installRender(win: Window, container: HTMLElement, timeoutMs = RENDER_TIMEOUT_MS) {
  let root: Root | null = null;
  win.quackuiRender = async (payload: RenderPayload, opts?: { timeoutMs?: number }) => {
    checkPayload(payload);
    root?.unmount();
    root = createRoot(container);
    const current = root;
    let fail: (error: Error) => void = () => {};
    const failed = new Promise<never>((_, reject) => {
      fail = reject;
    });
    flushSync(() =>
      current.render(
        <RenderBoundary onError={(e) => fail(e)}>
          <PrintLayout payload={payload} />
        </RenderBoundary>,
      ),
    );
    await Promise.race([
      waitForPrintReady(container, { timeoutMs: opts?.timeoutMs ?? timeoutMs }),
      failed,
    ]);
    if (!container.querySelector("[data-print-layout]"))
      throw new Error("The report could not be drawn");
  };
}
