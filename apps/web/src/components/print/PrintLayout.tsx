import {
  crosstabFormatters,
  cutByServer,
  type Grid,
  maskResults,
  type PartResults,
  pivot,
  sectionKey,
  tabSections,
} from "@quackui/report";
import {
  type Block,
  type BlockLayout,
  DEFAULT_TAB,
  type ExportNotice,
  isDataBlock,
  type QueryResult,
  type RenderBlockData,
  type RenderPayload,
  type ReportTab,
  type RowScope,
} from "@quackui/shared";
import { useEffect, useMemo, useState } from "react";
import { BlockResultView, blockHeading, blockTitle } from "@/components/report/BlockView";
import { ContentView, ImageReport } from "@/components/report/ContentView";
import { PeriodDates } from "@/components/report/periods";
import { MISSING_SECTIONS, omittedSections, sectionHeading } from "@/components/report/Sections";
import { cn } from "@/lib/utils";
import { PRINT_PENDING, PrintContext, type PrintMode } from "./context";
import {
  PRINT_TITLE_HEIGHT,
  PRINT_WIDTH,
  type PrintSection,
  printSections,
  tableHeight,
  textHeight,
} from "./layout";
import { crosstabSegments, PrintCrosstab } from "./PrintCrosstab";
import { PrintTable, printedRows } from "./PrintTable";
import type { PrintPayload } from "./payloads";

/** The class that marks a print layout's root: light colours, and the only thing printed. */
export const PRINT_ROOT_CLASS = "quackui-print-root";

/** "28 Nov 2026, 14:05 GMT" in the report's zone when it has one. */
export function printTime(iso: string, timeZone?: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(undefined, {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZone,
      timeZoneName: "short",
    }).format(d);
  } catch {
    return d.toISOString();
  }
}

const ROW_SCOPE_TEXT: Partial<Record<RowScope, string>> = {
  limited: "Data is limited: row security shows only the rows your groups allow.",
  none: "No data is available to you: row security gives your groups no rows of this model.",
};

function Note({ children }: { children: React.ReactNode }) {
  return <p className="px-3 py-4 text-center text-xs text-fg-3">{children}</p>;
}

/** What a block holds for paper: its results, its grid for a crosstab, or why it has none. */
type Prepared =
  | { kind: "none"; message: string }
  | { kind: "content" }
  | {
      kind: "results";
      results: Partial<Record<string, QueryResult>> & { main: QueryResult };
      grid?: Grid;
      /** In a section: the block's rows across all sections. */
      scale?: QueryResult;
    };

function prepare(
  block: Block,
  data: RenderBlockData | undefined,
  section?: { results: PartResults | undefined; scale: QueryResult | undefined },
): Prepared {
  if (!isDataBlock(block)) return { kind: "content" };
  if (!data) return { kind: "none", message: "No data for this block." };
  if (data.status === "unavailable") return { kind: "none", message: data.message };
  const own = section?.results ?? data.results;
  const main = own.main;
  if (!main) return { kind: "none", message: "No data for this block." };
  if (block.type === "chart" && block.unavailableChart)
    return { kind: "none", message: "This chart needs a newer version of QuackUI." };
  const results = maskResults({ ...own, main }, block.type === "chart" ? "chart" : "cells");
  return {
    kind: "results",
    results,
    scale: section?.scale,
    grid:
      block.type === "crosstab"
        ? pivot(block, results, { maxColumns: Number.POSITIVE_INFINITY })
        : undefined,
  };
}

/** Whether a table or crosstab needs more room than its box gives it on the page. */
function overflows(
  block: Block,
  rect: BlockLayout,
  prepared: Prepared | undefined,
  maxRows: number,
  label: (id: string) => string,
): boolean {
  if (block.type === "text") return textHeight(block.markdown, rect.w, !!block.title) > rect.h;
  if (prepared?.kind !== "results") return false;
  const main = prepared.results.main;
  if (block.type === "table") {
    const { shown, leftOut } = printedRows(Math.max(main.rows.length, main.rowCount), maxRows);
    return tableHeight(shown, 1, Number(cutByServer(block, main)) + Number(leftOut > 0)) > rect.h;
  }
  if (block.type === "crosstab" && prepared.grid) {
    const grid = prepared.grid;
    const { shown, leftOut } = printedRows(grid.rowKeys.length, maxRows);
    // Split into column segments at this width: it needs the full page width at least.
    if (crosstabSegments(block, grid, label, rect.w, shown, main.columns).length > 1) return true;
    const headers =
      block.columns.length + (block.measures.length > 1 || !block.columns.length ? 1 : 0);
    const bottom = grid.colTotal || grid.grand ? 1 : 0;
    return (
      tableHeight(shown + bottom, headers, Number(grid.incomplete) + Number(leftOut > 0)) > rect.h
    );
  }
  return false;
}

function BlockContent({
  block,
  prepared,
  label,
  maxRows,
  width,
}: {
  block: Block;
  prepared: Prepared | undefined;
  label: (id: string) => string;
  maxRows: number;
  width: number;
}) {
  if (!prepared || prepared.kind === "none")
    return <Note>{prepared?.message ?? "No data for this block."}</Note>;
  if (!isDataBlock(block)) return <ContentView block={block} />;
  if (prepared.kind === "content") return null;
  const { results, grid, scale } = prepared;
  if (block.type === "table")
    return <PrintTable block={block} result={results.main} scale={scale} maxRows={maxRows} />;
  if (block.type === "crosstab" && grid)
    return (
      <PrintCrosstab
        block={block}
        grid={grid}
        label={label}
        maxRows={maxRows}
        width={width}
        formatters={crosstabFormatters(block, scale ?? results.main, scale ? null : grid)}
        columns={results.main?.columns}
      />
    );
  // Charts draw exactly as the viewer draws them.
  return (
    <BlockResultView
      block={block}
      title={blockTitle(block, label)}
      results={results}
      label={label}
      scale={scale}
      live
    />
  );
}

function PrintHeader({
  payload,
  label,
}: {
  payload: RenderPayload;
  label: (id: string) => string;
}) {
  const zone = payload.definition.timeZone;
  const scope = payload.rowScope ? ROW_SCOPE_TEXT[payload.rowScope] : undefined;
  return (
    <header className="print-header mb-4 flex flex-col gap-2 border-b border-line pb-3">
      <h1 className="text-[20px] leading-tight font-semibold">{payload.title}</h1>
      <p className="text-xs text-fg-3">
        {payload.source === "run" ? "Run data recorded " : "Data computed "}
        <time dateTime={payload.producedAt}>{printTime(payload.producedAt, zone)}</time>
      </p>
      {payload.facts.length > 0 && (
        <dl aria-label="Report facts" className="flex flex-wrap gap-x-5 gap-y-1 text-xs">
          {payload.facts.map((f, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: facts are positional and may repeat
            <div key={i} className="flex gap-1">
              <dt className="font-semibold text-fg-2">{f.label}:</dt>
              <dd>{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
      <PeriodDates dates={payload.periods} label={label} />
      {(scope || payload.notices.length > 0) && (
        <ul aria-label="Notices" className="flex flex-col gap-0.5 text-xs text-warn-fg">
          {scope && <li>{scope}</li>}
          {payload.notices.map((n: ExportNotice, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: notices are positional
            <li key={i}>{n.message}</li>
          ))}
        </ul>
      )}
    </header>
  );
}

/** One layout of a tab's blocks on paper, in reading order. */
function PrintBlocks({
  blocks,
  payload,
  prepared,
  label,
}: {
  blocks: Block[];
  payload: RenderPayload;
  prepared: Map<string, Prepared>;
  label: (id: string) => string;
}) {
  const mode = payload.definition.layout.mode;
  const sections: PrintSection[] = useMemo(
    () =>
      printSections(blocks, mode, (b, rect) =>
        overflows(b, rect, prepared.get(b.id), payload.maxRows, label),
      ),
    [blocks, mode, prepared, payload.maxRows, label],
  );
  const box = (block: Block, width: number, height?: number) => {
    const grid = block.type === "table" || block.type === "crosstab";
    const grows = grid || block.type === "text";
    const heading = blockHeading(block, label);
    return (
      <section
        aria-label={blockTitle(block, label)}
        data-block-id={block.id}
        className={cn(
          "print-block flex flex-col bg-surface",
          isDataBlock(block) && "border border-line",
          !grows && "overflow-hidden",
        )}
        style={grows ? { minHeight: height } : { height }}
      >
        {heading !== null && (
          <h2
            className="shrink-0 px-3 pt-2.5 pb-2 text-[13px] font-semibold"
            style={{ minHeight: PRINT_TITLE_HEIGHT }}
          >
            {heading}
          </h2>
        )}
        <div className={cn("flex min-h-0 flex-1 flex-col pb-2", grid && "px-1")}>
          <BlockContent
            block={block}
            prepared={prepared.get(block.id)}
            label={label}
            maxRows={payload.maxRows}
            width={width - 10}
          />
        </div>
      </section>
    );
  };
  return (
    <div className="flex flex-col gap-4">
      {sections.map((s) =>
        s.kind === "band" ? (
          <div
            key={s.key}
            className="print-band relative"
            data-print-band
            style={{ height: s.height }}
          >
            {s.items.map(({ block, rect }) => (
              <div
                key={block.id}
                className="absolute"
                style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
              >
                {box(block, rect.w, rect.h)}
              </div>
            ))}
          </div>
        ) : (
          <div key={s.key} className="print-flow" data-print-flow>
            {box(s.block, PRINT_WIDTH)}
          </div>
        ),
      )}
    </div>
  );
}

/** A tab on paper: its blocks, or its blocks once per section as the viewer draws them. */
function PrintTab({
  tab,
  payload,
  label,
}: {
  tab: ReportTab;
  payload: RenderPayload;
  label: (id: string) => string;
}) {
  const blocks = useMemo(
    () => payload.definition.blocks.filter((b) => b.tabId === tab.id),
    [payload.definition.blocks, tab.id],
  );
  const drawn = useMemo(() => {
    const data = blocks.filter(isDataBlock);
    const ok = (b: Block) => payload.blocks[b.id]?.status === "ok";
    if (!tab.section)
      return {
        plain: new Map(blocks.map((b) => [b.id, prepare(b, payload.blocks[b.id])])),
        sections: null,
      };
    const sections = tabSections(
      tab.section,
      data.map((block) => {
        const d = payload.blocks[block.id];
        return d?.status === "ok"
          ? { block, results: d.results }
          : { block, omitted: d?.status === "unavailable" && d.omitted };
      }),
    );
    // What can't be sectioned says why once, in the first section.
    const reasons = data.filter((b) => !ok(b));
    const groups = sections.values.map((value, i) => {
      const own = i === 0 ? blocks : blocks.filter((b) => !isDataBlock(b) || ok(b));
      return {
        value,
        blocks: own,
        prepared: new Map(
          own.map((b) => [
            b.id,
            prepare(b, payload.blocks[b.id], {
              results: sections.results(b.id, value),
              scale: sections.scale(b.id),
            }),
          ]),
        ),
      };
    });
    const plain = new Map(reasons.map((b) => [b.id, prepare(b, payload.blocks[b.id])]));
    return { plain, sections, groups, reasons };
  }, [blocks, tab.section, payload.blocks]);

  if (!drawn.sections)
    return <PrintBlocks blocks={blocks} payload={payload} prepared={drawn.plain} label={label} />;
  const { sections, groups, reasons, plain } = drawn;
  const omitted = omittedSections(sections);
  return (
    <div className="flex flex-col gap-4">
      {(sections.mayBeMissing || omitted) && (
        <ul aria-label="Section notices" className="text-xs text-warn-fg">
          {sections.mayBeMissing && <li>{MISSING_SECTIONS}</li>}
          {omitted && <li>{omitted}</li>}
        </ul>
      )}
      {!groups.length && (
        <Note>No data: there are no {label(sections.section.field)} sections to show.</Note>
      )}
      {!groups.length && reasons.length > 0 && (
        <PrintBlocks blocks={reasons} payload={payload} prepared={plain} label={label} />
      )}
      {groups.map((g) => {
        const heading = sectionHeading(sections.section, g.value, label);
        return (
          <section key={sectionKey(g.value)} aria-label={heading} className="flex flex-col gap-2">
            <h2 className="print-keep border-b border-line pb-1 text-[15px] font-semibold">
              {heading}
            </h2>
            <PrintBlocks blocks={g.blocks} payload={payload} prepared={g.prepared} label={label} />
          </section>
        );
      })}
    </div>
  );
}

const NO_ASSETS: RenderPayload["assets"] = {};

const bytesOf = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

/** The payload's images as object URLs, released with the layout. Null until they are made. */
function useAssetUrls(assets: RenderPayload["assets"]): Record<string, string> | null {
  const [urls, setUrls] = useState<{ of: typeof assets; map: Record<string, string> } | null>(null);
  useEffect(() => {
    const map = Object.fromEntries(
      Object.entries(assets).map(([id, a]) => [
        id,
        URL.createObjectURL(new Blob([bytesOf(a.data)], { type: a.type })),
      ]),
    );
    setUrls({ of: assets, map });
    return () => {
      for (const url of Object.values(map)) URL.revokeObjectURL(url);
    };
  }, [assets]);
  return urls?.of === assets ? urls.map : null;
}

/**
 * A report laid out for paper, from a render payload: the header (name, data time, facts,
 * periods, notices) on the first page, then each tab on its own page, its blocks in reading
 * order. Used by Print in the app and by the render-only page the PDF renderer loads, so both
 * draw the same thing.
 */
export function PrintLayout({ payload, className }: { payload: PrintPayload; className?: string }) {
  const labels = payload.labels;
  const label = useMemo(() => (id: string) => labels[id] ?? id, [labels]);
  const def = payload.definition;
  const urls = useAssetUrls(payload.inlineImages ? NO_ASSETS : payload.assets);
  const inlined = useMemo(
    () =>
      payload.inlineImages
        ? Object.fromEntries(
            Object.entries(payload.assets).map(([id, a]) => [
              id,
              `data:${a.type};base64,${a.data}`,
            ]),
          )
        : null,
    [payload.inlineImages, payload.assets],
  );
  const mode: PrintMode = useMemo(() => ({ assets: inlined ?? urls ?? {} }), [inlined, urls]);
  const named = def.tabs.length > 1 || def.tabs[0]?.name !== DEFAULT_TAB.name;
  const waiting = !urls && !inlined && Object.keys(payload.assets).length > 0;

  return (
    <PrintContext.Provider value={mode}>
      <ImageReport.Provider value={payload.imageReport ?? null}>
        <div
          className={cn(PRINT_ROOT_CLASS, "bg-white text-fg", className)}
          style={{ width: PRINT_WIDTH }}
          data-print-layout
          {...(waiting ? PRINT_PENDING : {})}
        >
          <PrintHeader payload={payload} label={label} />
          {def.blocks.length === 0 && <Note>This report has no blocks.</Note>}
          {def.tabs.map((tab, i) => (
            <div key={tab.id} data-print-tab={tab.id} className={cn(i > 0 && "print-new-page")}>
              {named && (
                <h1 className="print-keep mb-3 text-[17px] leading-tight font-semibold">
                  {tab.name}
                </h1>
              )}
              <PrintTab tab={tab} payload={payload} label={label} />
            </div>
          ))}
        </div>
      </ImageReport.Provider>
    </PrintContext.Provider>
  );
}
