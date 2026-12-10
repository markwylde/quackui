/**
 * Report content search (report-favourites-tags-search): the text a reader sees in a report,
 * read defensively from the stored JSON so an old, malformed or newer definition never throws.
 * Field ids, model labels and chart options are never searched.
 */
import type { ReportMatchPlace, ReportSearchMatch } from "@quackui/shared";
import { type Inline, parseMarkdown } from "./markdown.ts";

export type SearchPlace = { in: ReportMatchPlace; text: string };

const record = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const items = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.map(record).filter((x): x is Record<string, unknown> => x !== null) : [];
const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.replace(/\s+/g, " ").trim() : null;

function inlineText(nodes: Inline[]): string {
  return nodes
    .map((n) => {
      if (n.t === "text" || n.t === "code") return n.text;
      if (n.t === "break") return " ";
      return inlineText(n.children);
    })
    .join("");
}

/** A text block's words as displayed: no markup, no link addresses. */
export function markdownText(source: string): string {
  return parseMarkdown(source)
    .map((b) => (b.t === "list" ? b.items.map(inlineText).join(" ") : inlineText(b.children)))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The searchable places of a report definition, in match precedence order. */
export function reportSearchPlaces(definition: unknown): SearchPlace[] {
  const def = record(definition);
  if (!def) return [];
  const blocks = items(def.blocks);
  const out: SearchPlace[] = [];
  const add = (place: ReportMatchPlace, value: unknown) => {
    const text = str(value);
    if (text) out.push({ in: place, text });
  };
  for (const tab of items(def.tabs)) add("tab", tab.name);
  for (const b of blocks) add("title", b.title);
  for (const b of blocks)
    if (b.type === "text" && typeof b.markdown === "string") add("text", markdownText(b.markdown));
  for (const b of blocks) if (b.type === "image" && b.decorative !== true) add("image", b.alt);
  // Only header text: a column saved as a bare field id, or without a header, has nothing to show.
  for (const b of blocks)
    if (b.type === "table") for (const c of items(b.columns)) add("column", c.label);
  for (const f of items(def.filters)) add("prompt", record(f.prompt)?.label);
  for (const c of items(def.calculations)) add("calculation", c.label);
  return out;
}

export type SearchableReport = {
  name: string;
  description: string | null;
  tags: readonly string[];
  definition: unknown;
};

/** The query's words, lower-cased; none for a blank query. */
export function searchWords(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

const SNIPPET = 80;

/** The text shortened to about 80 characters around its first match of the word. */
export function snippet(text: string, word: string): string {
  if (text.length <= SNIPPET) return text;
  // Find the word in the text itself: lower-casing can change a string's length.
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const found = text.search(new RegExp(escaped, "iu"));
  const at = Math.max(0, found >= 0 ? found : text.toLowerCase().indexOf(word));
  // A word longer than the snippet starts it.
  let start = Math.max(0, at - Math.max(0, Math.floor((SNIPPET - word.length) / 2)));
  const end = Math.min(text.length, start + SNIPPET);
  start = Math.max(0, end - SNIPPET);
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

/**
 * Whether every word of the query appears somewhere in the report, and where: the name when it
 * holds every word, otherwise the first other place holding a word the name lacks. Null when the
 * report doesn't match or the query is blank.
 */
export function searchReport(query: string, report: SearchableReport): ReportSearchMatch | null {
  const words = searchWords(query);
  if (!words.length) return null;
  const places: SearchPlace[] = [
    { in: "name", text: report.name },
    ...(str(report.description)
      ? [{ in: "description" as const, text: str(report.description) as string }]
      : []),
    ...report.tags.map((t) => ({ in: "tag" as const, text: t })),
    ...reportSearchPlaces(report.definition),
  ];
  const lower = places.map((p) => p.text.toLowerCase());
  if (!words.every((w) => lower.some((t) => t.includes(w)))) return null;
  const name = report.name.toLowerCase();
  const missing = words.filter((w) => !name.includes(w));
  if (!missing.length) return { in: "name", text: snippet(report.name, words[0] as string) };
  for (let i = 1; i < places.length; i++) {
    const word = missing.find((w) => lower[i]?.includes(w));
    const place = places[i];
    if (word && place) return { in: place.in, text: snippet(place.text, word) };
  }
  return null;
}
