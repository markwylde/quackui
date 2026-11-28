import { createContext, useContext } from "react";

/**
 * Set while a report is drawn for paper (Print and the PDF page). Charts then draw in light
 * colours with animation off and without their on-screen controls, and record when they are done
 * (`data-chart-state` on the plot host) so the page knows when it is ready to print.
 */
export type PrintMode = {
  /** Asset id to a `data:` URL, for content that shows images or files. */
  assets: Record<string, string>;
};

export const PrintContext = createContext<PrintMode | null>(null);

/** True while drawing for paper. */
export const usePrinting = () => useContext(PrintContext) !== null;

/** The `data:` URL of an asset in the print payload, if it was sent. */
export function usePrintAsset(id: string): string | undefined {
  return useContext(PrintContext)?.assets[id];
}

/** Marks an element that is still loading; the page isn't ready while one is on it. */
export const PRINT_PENDING = { "data-print-pending": "" } as const;
