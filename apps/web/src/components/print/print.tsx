import type { RenderPayload } from "@quackui/shared";
import { useCallback, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { PRINT_ROOT_CLASS, PrintLayout } from "./PrintLayout";
import { waitForPrintReady } from "./ready";

let active: Promise<void> | null = null;

/**
 * Prints a report in this tab: mounts the print layout beside the app (off screen), waits for it
 * to finish drawing, opens the browser's print dialog, then takes the layout away again. While
 * it is mounted the print stylesheet shows only the layout.
 */
export function printReport(
  payload: RenderPayload,
  opts: { print?: () => void; timeoutMs?: number } = {},
): Promise<void> {
  if (active) return active;
  const container = document.createElement("div");
  container.className = `${PRINT_ROOT_CLASS} quackui-print-offscreen`;
  container.setAttribute("aria-hidden", "true");
  document.body.append(container);
  const root = createRoot(container);
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    window.removeEventListener("afterprint", cleanup);
    root.unmount();
    container.remove();
  };
  const job = (async () => {
    try {
      flushSync(() => root.render(<PrintLayout payload={payload} />));
      await waitForPrintReady(container, { timeoutMs: opts.timeoutMs });
      window.addEventListener("afterprint", cleanup);
      (opts.print ?? (() => window.print()))();
      // Browsers whose print() returns before the dialog closes still fire afterprint; this
      // only catches one that doesn't.
      setTimeout(cleanup, 60_000);
    } catch (error) {
      cleanup();
      throw error;
    }
  })().finally(() => {
    active = null;
  });
  active = job;
  return job;
}

/** Print for a document: what to print, and whether it is being prepared or failed. */
export function usePrint() {
  const [state, setState] = useState<{ preparing: boolean; error: string | null }>({
    preparing: false,
    error: null,
  });
  const print = useCallback(async (payload: () => RenderPayload) => {
    setState({ preparing: true, error: null });
    try {
      await printReport(payload());
      setState({ preparing: false, error: null });
    } catch (error) {
      const message = error instanceof Error ? error.message : "The printout couldn’t be prepared";
      setState({ preparing: false, error: message });
      throw error;
    }
  }, []);
  const clear = useCallback(() => setState((s) => ({ ...s, error: null })), []);
  return { ...state, print, clear };
}
