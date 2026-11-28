import { crosstabFormatters, cutByServer, type Grid, pivot } from "@quackui/report";
import type {
  Block,
  BlockLayout,
  ExportNotice,
  QueryResult,
  RenderBlockData,
  RenderPayload,
  RowScope,
} from "@quackui/shared";
import { useMemo } from "react";
import { BlockResultView, blockTitle } from "@/components/report/BlockView";
import { PeriodDates } from "@/components/report/periods";
import { cn } from "@/lib/utils";
import { PrintContext, type PrintMode } from "./context";
import {
  PRINT_TITLE_HEIGHT,
  PRINT_WIDTH,
  type PrintSection,
  printSections,
  tableHeight,
} from "./layout";
import { crosstabSegments, PrintCrosstab } from "./PrintCrosstab";
import { PrintTable, printedRows } from "./PrintTable";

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
  | {
      kind: "results";
      results: Partial<Record<string, QueryResult>> & { main: QueryResult };
      grid?: Grid;
    };

function prepare(block: Block, data: RenderBlockData | undefined): Prepared {
  if (!data) return { kind: "none", message: "No data for this block." };
  if (data.status === "unavailable") return { kind: "none", message: data.message };
  const main = data.results.main;
  if (!main) return { kind: "none", message: "No data for this block." };
  if (block.type === "chart" && block.unavailableChart)
    return { kind: "none", message: "This chart needs a newer version of QuackUI." };
  const results = { ...data.results, main };
  return {
    kind: "results",
    results,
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
    if (crosstabSegments(block, grid, label, rect.w, shown).length > 1) return true;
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
  const { results, grid } = prepared;
  if (block.type === "table")
    return <PrintTable block={block} result={results.main} maxRows={maxRows} />;
  if (block.type === "crosstab" && grid)
    return (
      <PrintCrosstab
        block={block}
        grid={grid}
        label={label}
        maxRows={maxRows}
        width={width}
        formatters={crosstabFormatters(block, results.main, grid)}
      />
    );
  // Charts draw exactly as the viewer draws them.
  return (
    <BlockResultView
      block={block}
      title={blockTitle(block, label)}
      results={results}
      label={label}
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

/**
 * A report laid out for paper, from a render payload: the header (name, data time, facts,
 * periods, notices) on the first page, then the blocks in reading order. Used by Print in the
 * app and by the render-only page the PDF renderer loads, so both draw the same thing.
 */
export function PrintLayout({
  payload,
  className,
}: {
  payload: RenderPayload;
  className?: string;
}) {
  const labels = payload.labels;
  const label = useMemo(() => (id: string) => labels[id] ?? id, [labels]);
  const def = payload.definition;
  const prepared = useMemo(
    () => new Map(def.blocks.map((b) => [b.id, prepare(b, payload.blocks[b.id])])),
    [def.blocks, payload.blocks],
  );
  const sections: PrintSection[] = useMemo(
    () =>
      printSections(def.blocks, def.layout.mode, (b, rect) =>
        overflows(b, rect, prepared.get(b.id), payload.maxRows, label),
      ),
    [def.blocks, def.layout.mode, prepared, payload.maxRows, label],
  );
  const mode: PrintMode = useMemo(
    () => ({
      assets: Object.fromEntries(
        Object.entries(payload.assets).map(([id, a]) => [id, `data:${a.type};base64,${a.data}`]),
      ),
    }),
    [payload.assets],
  );

  const box = (block: Block, width: number, height?: number) => {
    const grid = block.type !== "chart";
    return (
      <section
        aria-label={blockTitle(block, label)}
        data-block-id={block.id}
        className={cn(
          "print-block flex flex-col border border-line bg-surface",
          !grid && "overflow-hidden",
        )}
        style={grid ? { minHeight: height } : { height }}
      >
        <h2
          className="shrink-0 px-3 pt-2.5 pb-2 text-[13px] font-semibold"
          style={{ minHeight: PRINT_TITLE_HEIGHT }}
        >
          {blockTitle(block, label)}
        </h2>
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
    <PrintContext.Provider value={mode}>
      <div
        className={cn(PRINT_ROOT_CLASS, "bg-white text-fg", className)}
        style={{ width: PRINT_WIDTH }}
        data-print-layout
      >
        <PrintHeader payload={payload} label={label} />
        {def.blocks.length === 0 && <Note>This report has no blocks.</Note>}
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
      </div>
    </PrintContext.Provider>
  );
}
