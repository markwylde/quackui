/**
 * The Markdown subset of text blocks, parsed into a tree that is drawn as elements. There is no
 * HTML path: anything outside the subset, tags and images included, is literal text.
 */
export type Inline =
  | { t: "text"; text: string }
  | { t: "strong" | "em"; children: Inline[] }
  | { t: "code"; text: string }
  | { t: "break" }
  | { t: "link"; href: string; children: Inline[] };

export type MarkdownBlock =
  | { t: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; children: Inline[] }
  | { t: "paragraph"; children: Inline[] }
  | { t: "list"; ordered: boolean; start: number; items: Inline[][] };

const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const BULLET = /^ {0,3}[-*+][ \t]+(.*)$/;
const NUMBERED = /^ {0,3}(\d{1,9})[.)][ \t]+(.*)$/;
const MAX_DEPTH = 8;

/** The address when a link may be followed (`http`, `https` or `mailto`), else null. */
export function safeHref(raw: string): string | null {
  const href = raw.trim();
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters can hide a scheme
  if (!href || /[\u0000- \u007f-\u009f\\]/.test(href)) return null;
  if (!/^(?:https?:\/\/|mailto:)/i.test(href)) return null;
  try {
    const url = new URL(href);
    return ["http:", "https:", "mailto:"].includes(url.protocol) ? href : null;
  } catch {
    return null;
  }
}

/** Index of the matching `)` of a link address starting at `from`; balanced, one line. */
function closeParen(s: string, from: number): number {
  let depth = 1;
  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (c === "\n" || c === " ") return -1;
    if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i;
  }
  return -1;
}

/** Index of the `]` closing a label opened before `from`. */
function closeBracket(s: string, from: number): number {
  let depth = 1;
  for (let i = from; i < s.length; i++) {
    if (s[i] === "\\") i++;
    else if (s[i] === "[") depth++;
    else if (s[i] === "]" && --depth === 0) return i;
  }
  return -1;
}

const isSpace = (c: string | undefined) => c === undefined || /\s/.test(c);
const isWord = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c);

export function parseInline(s: string, depth = 0, inLink = false): Inline[] {
  const out: Inline[] = [];
  let text = "";
  const flush = () => {
    if (text) out.push({ t: "text", text });
    text = "";
  };
  for (let i = 0; i < s.length; ) {
    const c = s[i] as string;
    if (c === "\\" && /[\\`*_[\]()#+\-.!]/.test(s[i + 1] ?? "")) {
      text += s[i + 1];
      i += 2;
      continue;
    }
    if (c === "\n") {
      flush();
      out.push({ t: "break" });
      i++;
      continue;
    }
    if (c === "`") {
      const end = s.indexOf("`", i + 1);
      if (end > i + 1) {
        flush();
        out.push({ t: "code", text: s.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    if (depth < MAX_DEPTH && (c === "*" || c === "_")) {
      const mark = s.startsWith(c + c, i) ? c + c : c;
      const opens =
        !isSpace(s[i + mark.length]) &&
        (c === "*" || !isWord(s[i - 1])) &&
        s[i + mark.length] !== c;
      let end = opens ? s.indexOf(mark, i + mark.length) : -1;
      while (
        end > 0 &&
        (isSpace(s[end - 1]) ||
          s[end - 1] === "\\" ||
          // A lone marker isn't one half of a double one.
          (mark.length === 1 && (s[end + 1] === c || s[end - 1] === c)) ||
          (c === "_" && isWord(s[end + mark.length])))
      )
        end = s.indexOf(mark, end + 1);
      if (end > i + mark.length) {
        flush();
        out.push({
          t: mark.length === 2 ? "strong" : "em",
          children: parseInline(s.slice(i + mark.length, end), depth + 1, inLink),
        });
        i = end + mark.length;
        continue;
      }
      // Unmatched: the whole marker is literal.
      text += mark;
      i += mark.length;
      continue;
    }
    // An image is never drawn: `![` is literal, and so is the link that would follow it.
    if (c === "!" && s[i + 1] === "[") {
      const close = closeBracket(s, i + 2);
      const end = close > 0 && s[close + 1] === "(" ? closeParen(s, close + 2) : -1;
      const to = end > 0 ? end + 1 : i + 2;
      text += s.slice(i, to);
      i = to;
      continue;
    }
    if (c === "[" && !inLink && depth < MAX_DEPTH) {
      const close = closeBracket(s, i + 1);
      const end = close > 0 && s[close + 1] === "(" ? closeParen(s, close + 2) : -1;
      if (end > 0) {
        const href = safeHref(s.slice(close + 2, end));
        if (href) {
          flush();
          out.push({
            t: "link",
            href,
            children: parseInline(s.slice(i + 1, close), depth + 1, true),
          });
        } else text += s.slice(i, end + 1);
        i = end + 1;
        continue;
      }
    }
    text += c;
    i++;
  }
  flush();
  return out;
}

export function parseMarkdown(source: string): MarkdownBlock[] {
  const out: MarkdownBlock[] = [];
  let paragraph: string[] = [];
  let list: { ordered: boolean; start: number; items: string[] } | null = null;
  const end = () => {
    if (paragraph.length) out.push({ t: "paragraph", children: parseInline(paragraph.join("\n")) });
    paragraph = [];
    if (list) out.push({ ...list, t: "list", items: list.items.map((x) => parseInline(x)) });
    list = null;
  };
  for (const line of source.replace(/\r\n?/g, "\n").split("\n")) {
    if (!line.trim()) {
      end();
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      end();
      out.push({
        t: "heading",
        level: (heading[1] as string).length as 1,
        children: parseInline(heading[2] as string),
      });
      continue;
    }
    const bullet = BULLET.exec(line);
    const numbered = bullet ? null : NUMBERED.exec(line);
    if (bullet || numbered) {
      const ordered = !!numbered;
      const item = (bullet ? bullet[1] : numbered?.[2]) as string;
      const open = list as { ordered: boolean; start: number; items: string[] } | null;
      if (open && open.ordered === ordered) open.items.push(item);
      else {
        end();
        list = { ordered, start: numbered ? Number(numbered[1]) : 1, items: [item] };
      }
      continue;
    }
    const open = list as { items: string[] } | null;
    // An indented line continues the item above it.
    if (open && /^\s{2,}/.test(line)) {
      open.items[open.items.length - 1] += `\n${line.trim()}`;
      continue;
    }
    if (open) end();
    paragraph.push(line.trim());
  }
  end();
  return out;
}
