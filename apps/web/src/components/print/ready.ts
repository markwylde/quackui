/** Elements that mean the layout hasn't finished drawing yet. */
const PENDING = "[data-print-pending], [data-chart-state='drawing']";

const nextFrame = () =>
  new Promise<void>((resolve) => {
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => resolve());
    else setTimeout(resolve, 16);
  });

/** What is still drawing inside a print layout, if anything. */
export function pendingParts(root: ParentNode): Element[] {
  return [...root.querySelectorAll(PENDING)];
}

/**
 * Resolves when a print layout is ready for paper: fonts loaded, nothing loading, every chart
 * finished drawing (`data-chart-state` set from ECharts' `finished` event), then two more
 * animation frames so the last paint lands. Rejects if that takes longer than `timeoutMs`.
 */
export async function waitForPrintReady(
  root: ParentNode,
  { timeoutMs = 30_000, signal }: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const fonts = typeof document !== "undefined" ? document.fonts?.ready : undefined;
  if (fonts) await fonts;
  for (;;) {
    if (signal?.aborted) throw new Error("Printing was cancelled");
    await nextFrame();
    if (!pendingParts(root).length) {
      await nextFrame();
      await nextFrame();
      // Still settled after the extra frames: nothing started drawing late.
      if (!pendingParts(root).length) return;
    }
    if (Date.now() > deadline) {
      const charts = root.querySelectorAll("[data-chart-state='drawing']").length;
      throw new Error(
        charts
          ? `${charts === 1 ? "A chart" : `${charts} charts`} didn’t finish drawing in time`
          : "The report didn’t finish loading in time",
      );
    }
  }
}
