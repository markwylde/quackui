import { SCALE_SCHEMES, type ScaleScheme, TONES, type Tone } from "@quackui/shared";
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
    /** Rendered cells that a highlight rule or colour scale styles. */
    formatting: z.array(
      z.object({
        row: z.number(),
        column: z.number(),
        field: z.string().optional(),
        text: z.string(),
        ruleId: z.string().optional(),
        tone: z.enum(TONES).optional(),
        scale: z.object({ scheme: z.enum(SCALE_SCHEMES), step: z.number() }).optional(),
      }),
    ),
  }),
]);

/** A cell's own text, without the note added for assistive technology. */
function cellText(cell: HTMLElement): string {
  const copy = cell.cloneNode(true) as HTMLElement;
  for (const note of copy.querySelectorAll(".sr-only")) note.remove();
  return (copy.textContent ?? "").trim();
}

export function inspectTableRendering(
  block: HTMLElement | undefined,
): z.output<typeof reportRenderingResult> {
  const scroll = block?.querySelector<HTMLElement>("[data-report-table-viewport]");
  const table = scroll?.querySelector("table");
  if (!scroll || !table || !scroll.clientHeight) return { state: "not_rendered" };
  const clip = scroll.getBoundingClientRect();
  const header = table.tHead?.getBoundingClientRect();
  const top = Math.max(clip.top, header?.bottom ?? clip.top);
  const rows = [...table.querySelectorAll<HTMLTableRowElement>("tbody > tr")];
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
    formatting: rows.flatMap((row, r) => {
      let next = 0;
      return [...row.querySelectorAll<HTMLTableCellElement>("th, td")].flatMap((cell) => {
        const c = next;
        next += cell.colSpan || 1;
        const { rule, tone, scale, step, field, cf } = cell.dataset;
        if (cf === undefined) return [];
        return [
          {
            row: r,
            column: c,
            ...(field ? { field } : {}),
            text: cellText(cell),
            ...(rule ? { ruleId: rule, tone: tone as Tone } : {}),
            ...(scale ? { scale: { scheme: scale as ScaleScheme, step: Number(step) } } : {}),
          },
        ];
      });
    }),
  };
}
