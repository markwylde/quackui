/** Print geometry: a 1120px-wide page scaled to A4 landscape's printable width. */
export const PAGE_WIDTH_PX = 1120;
export const MARGIN_MM = { top: 14, right: 10, bottom: 12, left: 10 } as const;
const A4_LANDSCAPE_WIDTH_MM = 297;
const PX_PER_MM = 96 / 25.4;
export const PRINT_SCALE =
  Math.floor(
    (((A4_LANDSCAPE_WIDTH_MM - MARGIN_MM.left - MARGIN_MM.right) * PX_PER_MM) / PAGE_WIDTH_PX) *
      1000,
  ) / 1000;

export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** "2026-11-28 18:14 UTC" from an ISO time; anything unparsable is shown as given. */
export function formatDataTime(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  return `${new Date(t).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

// Header and footer templates render outside the page, with no page CSS and a tiny default font.
const BAR =
  "width:100%;box-sizing:border-box;padding:0 10mm;display:flex;justify-content:space-between;" +
  "gap:8mm;font-family:Inter,'Inter Variable',DejaVu Sans,sans-serif;font-size:8px;color:#555;";

export function headerTemplate(title: string, producedAt: string): string {
  const name = escapeHtml(title.slice(0, 300));
  const time = escapeHtml(formatDataTime(producedAt.slice(0, 100)));
  return (
    `<div style="${BAR}"><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">` +
    `${name}</span><span style="white-space:nowrap;">Data as of ${time}</span></div>`
  );
}

export function footerTemplate(): string {
  return (
    `<div style="${BAR}justify-content:flex-end;">` +
    `<span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>`
  );
}
