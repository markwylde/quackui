import { z } from "zod";

export const reportRenderingResult = z.discriminatedUnion("state", [
  z.object({ state: z.literal("not_rendered") }),
  z.object({
    state: z.literal("ready"),
    viewport: z.object({ width: z.number(), height: z.number() }),
    content: z.object({ width: z.number(), height: z.number() }),
    overflow: z.object({ horizontal: z.boolean(), vertical: z.boolean() }),
    renderedRows: z.number(),
    fullyVisibleRows: z.number(),
  }),
]);

export function inspectTableRendering(
  block: HTMLElement | undefined,
): z.output<typeof reportRenderingResult> {
  const scroll = block?.querySelector<HTMLElement>("[data-report-table-viewport]");
  const table = scroll?.querySelector("table");
  if (!scroll || !table || !scroll.clientHeight) return { state: "not_rendered" };
  const clip = scroll.getBoundingClientRect();
  const header = table.tHead?.getBoundingClientRect();
  const top = Math.max(clip.top, header?.bottom ?? clip.top);
  const rows = [...table.tBodies].flatMap((body) => Array.from(body.rows));
  return {
    state: "ready",
    viewport: { width: scroll.clientWidth, height: scroll.clientHeight },
    content: { width: scroll.scrollWidth, height: scroll.scrollHeight },
    overflow: {
      horizontal: scroll.scrollWidth > scroll.clientWidth,
      vertical: scroll.scrollHeight > scroll.clientHeight,
    },
    renderedRows: rows.length,
    fullyVisibleRows: rows.filter((row) => {
      const rect = row.getBoundingClientRect();
      return rect.top >= top - 0.5 && rect.bottom <= clip.bottom + 0.5;
    }).length,
  };
}
