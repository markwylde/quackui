import type { ExportFormat } from "@quackui/shared";

/** File-name text: no path, control or reserved characters, at most 120 characters. */
export function cleanName(text: string): string {
  const cleaned = text
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are invalid
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+|\.+$/g, "");
  return [...cleaned].slice(0, 120).join("").trim() || "export";
}

/** "Report - Block.csv", with "-incomplete" when the data is cut. */
export function exportFileName(
  report: string,
  format: ExportFormat,
  opts: { block?: string; incomplete?: boolean } = {},
): string {
  const parts = [cleanName(report), ...(opts.block ? [cleanName(opts.block)] : [])];
  return `${parts.join(" - ")}${opts.incomplete ? "-incomplete" : ""}.${format}`;
}

/** Content-Disposition with an ASCII fallback and the UTF-8 name (RFC 6266). */
export function contentDisposition(fileName: string): string {
  const ascii = fileName
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7e]/g, "_")
    .replace(/[";]/g, "_");
  const encoded = encodeURIComponent(fileName).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export const MEDIA_TYPES: Record<ExportFormat, string> = {
  csv: "text/csv; charset=utf-8",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pdf: "application/pdf",
};
