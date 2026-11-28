import { type Inline, type MarkdownBlock, parseMarkdown } from "@quackui/report";
import type { ContentBlock, ImageBlock } from "@quackui/shared";
import { ImageOff } from "lucide-react";
import { createContext, Fragment, type ReactNode, useContext, useMemo, useState } from "react";
import { PRINT_PENDING, usePrintAsset, usePrinting } from "@/components/print/context";

/** The report whose images the blocks below show. */
export const ImageReport = createContext<string | null>(null);

export const imageUrl = (reportId: string, imageId: string) =>
  `/api/reports/${encodeURIComponent(reportId)}/images/${encodeURIComponent(imageId)}`;

function inline(nodes: Inline[]): ReactNode {
  return nodes.map((n, i) => {
    // biome-ignore lint/suspicious/noArrayIndexKey: parsed text is positional
    return <Fragment key={i}>{inlineNode(n)}</Fragment>;
  });
}

function inlineNode(n: Inline): ReactNode {
  switch (n.t) {
    case "text":
      return n.text;
    case "strong":
      return <strong>{inline(n.children)}</strong>;
    case "em":
      return <em>{inline(n.children)}</em>;
    case "code":
      return (
        <code className="rounded-sm bg-canvas px-1 py-px font-mono text-[0.92em]">{n.text}</code>
      );
    case "break":
      return <br />;
    case "link":
      return (
        <a
          href={n.href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-accent-deep underline underline-offset-2"
        >
          {inline(n.children)}
        </a>
      );
  }
}

const HEADING = [
  "text-[22px] leading-tight font-semibold",
  "text-[18px] leading-tight font-semibold",
  "text-[15px] leading-snug font-semibold",
  "text-[13px] font-semibold",
  "text-[13px] font-semibold",
  "text-[13px] font-semibold",
];

function block(b: MarkdownBlock): ReactNode {
  switch (b.t) {
    case "heading": {
      // Below the document's own headings, so the page keeps one outline.
      const Tag = `h${Math.min(6, b.level + 2)}` as "h3";
      return <Tag className={HEADING[b.level - 1]}>{inline(b.children)}</Tag>;
    }
    case "paragraph":
      return <p>{inline(b.children)}</p>;
    case "list": {
      const items = b.items.map((item, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: parsed text is positional
        <li key={i}>{inline(item)}</li>
      ));
      return b.ordered ? (
        <ol start={b.start} className="list-decimal pl-6">
          {items}
        </ol>
      ) : (
        <ul className="list-disc pl-6">{items}</ul>
      );
    }
  }
}

/** Markdown as React elements: HTML in it stays literal text. */
export function Markdown({ text }: { text: string }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return (
    <div data-markdown className="flex flex-col gap-2 text-[13px] leading-relaxed break-words">
      {blocks.map((b, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: parsed text is positional
        <Fragment key={i}>{block(b)}</Fragment>
      ))}
    </div>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <p className="px-3 py-6 text-center text-sm text-stone-500">{children}</p>;
}

function ImageView({ block: b }: { block: ImageBlock }) {
  const report = useContext(ImageReport);
  const printing = usePrinting();
  const asset = usePrintAsset(b.imageId ?? "");
  // Print in the app has no inline assets; the PDF renderer has nothing else.
  const src = asset ?? (report && b.imageId ? imageUrl(report, b.imageId) : undefined);
  const [done, setDone] = useState<{ src: string; ok: boolean } | null>(null);
  if (!b.imageId) return <Note>Not set up yet.</Note>;
  const settled = done?.src === src ? done : null;
  if (!src || settled?.ok === false)
    return (
      <p className="flex items-center justify-center gap-2 px-3 py-6 text-sm text-stone-500">
        <ImageOff aria-hidden className="size-4" />
        {b.alt && !b.decorative ? b.alt : "This image isn’t available."}
      </p>
    );
  return (
    <img
      src={src}
      alt={b.decorative ? "" : b.alt}
      draggable={false}
      onLoad={() => setDone({ src, ok: true })}
      onError={() => setDone({ src, ok: false })}
      {...(printing && !settled ? PRINT_PENDING : {})}
      className="h-full min-h-0 w-full"
      style={{ objectFit: b.fit }}
    />
  );
}

/** A text or image block. It never runs a query. */
export function ContentView({ block: b }: { block: ContentBlock }) {
  if (b.type === "image") return <ImageView block={b} />;
  return b.markdown.trim() ? (
    <div className="px-3 py-2">
      <Markdown text={b.markdown} />
    </div>
  ) : (
    <Note>Not set up yet.</Note>
  );
}

/** A text or image block's box in Reading and in runs: no border, its title only if it has one. */
export function ContentFrame({ block: b, children }: { block: ContentBlock; children: ReactNode }) {
  return (
    <section
      aria-label={b.title ?? (b.type === "text" ? "Text" : undefined)}
      data-content={b.type}
      className="flex h-full flex-col overflow-hidden bg-surface"
    >
      {b.title && (
        <h2 className="shrink-0 px-3 pt-2.5 pb-2 text-[13px] font-semibold">{b.title}</h2>
      )}
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: long text scrolls with the keyboard */}
      <div className="min-h-0 flex-1 overflow-auto" tabIndex={b.type === "text" ? 0 : undefined}>
        {children}
      </div>
    </section>
  );
}
