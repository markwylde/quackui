import {
  type BlockContext,
  type DrillState,
  type Selections,
  type SelectionTerm,
  type TabSections,
  tabSections,
} from "@quackui/report";
import {
  type Block,
  type DataBlock,
  isDataBlock,
  type ModelDefinition,
  type ReportDefinition,
  type ReportTab,
  type ResultValue,
  RUN_PARTS,
  type TabSection,
} from "@quackui/shared";
import { type ReactNode, useMemo } from "react";
import {
  BlockBody,
  BlockLoadView,
  type BlockSelection,
  blockTitle,
  type InSection,
  isSectionable,
} from "./BlockView";
import { type BlockLoad, useBlockLoads, useStable } from "./blockViews";
import { pageHeight, ReportLayoutView } from "./canvas/ReportLayout";
import { SectionList } from "./Sections";

/** A sectioned tab's sections, from its blocks' loaded results. */
export function useTabSections(
  section: TabSection,
  blocks: DataBlock[],
  loads: Map<string, BlockLoad>,
): { sections: TabSections; loading: boolean } {
  const list = blocks.flatMap((b) => {
    const load = loads.get(b.id);
    return load ? [{ id: b.id, load }] : [];
  });
  // Results only split again when one of them changes.
  const sections = useStable(
    [
      section.field,
      section.dir,
      ...list.flatMap(({ id, load }) => [
        id,
        load.q.block,
        ...RUN_PARTS.map((part) => load.state.results[part]),
      ]),
    ],
    () =>
      tabSections(
        section,
        list.map(({ load }) => ({
          block: load.q.block,
          results: load.state.status === "success" ? load.state.results : undefined,
        })),
      ),
  );
  return {
    sections,
    loading: list.some(
      ({ load }) => load.q.kind === "ready" && load.state.status === "pending" && !load.otherDay,
    ),
  };
}

type PageProps = {
  modelId: string;
  model: ModelDefinition;
  report: ReportDefinition;
  /** The tab's blocks; keep the array while they don't change. */
  blocks: Block[];
  answers?: BlockContext["answers"];
  drills: Record<string, DrillState | null>;
  onDrill: (blockId: string, next: DrillState | null) => void;
  /** Cross-filter selections; clicks in sending blocks select when `onSelect` is set. */
  selections?: Selections;
  onSelect?: (blockId: string, terms: SelectionTerm[]) => void;
  label: (id: string) => string;
  promptLabel: (id: string) => string;
  actual?: boolean;
  onFit?: (fit: number) => void;
  /** Frames a block: its box, heading and menu. `section` is null outside sections. */
  frame: (block: Block, body: ReactNode, section: number | null) => ReactNode;
  /** A text or image block's body. */
  content: (block: Block) => ReactNode;
};

/** One tab in Reading: its blocks laid out as saved, once or once per section. */
export function ReportTabPage({ tab, ...props }: PageProps & { tab: ReportTab }) {
  return tab.section ? (
    <SectionedPage {...props} section={tab.section} />
  ) : (
    <PlainPage {...props} />
  );
}

const selectionOf = (p: PageProps, blockId: string): BlockSelection | undefined => {
  const { onSelect } = p;
  return onSelect
    ? { terms: p.selections?.[blockId], onSelect: (terms) => onSelect(blockId, terms) }
    : undefined;
};

function PlainPage(p: PageProps) {
  return (
    <ReportLayoutView
      blocks={p.blocks}
      layout={p.report.layout}
      actual={p.actual}
      onFit={p.onFit}
      render={(b) =>
        p.frame(
          b,
          isDataBlock(b) ? (
            <BlockBody
              modelId={p.modelId}
              model={p.model}
              report={p.report}
              block={b}
              answers={p.answers}
              drill={p.drills[b.id] ?? null}
              onDrill={(next) => p.onDrill(b.id, next)}
              selection={selectionOf(p, b.id)}
              mode="viewer"
              label={p.label}
              promptLabel={p.promptLabel}
            />
          ) : (
            p.content(b)
          ),
          null,
        )
      }
    />
  );
}

function SectionedPage({ section, ...p }: PageProps & { section: TabSection }) {
  const data = useMemo(() => p.blocks.filter(isDataBlock), [p.blocks]);
  const loads = useBlockLoads({ ...p, blocks: data });
  const { sections, loading } = useTabSections(section, data, loads);
  const body = (b: DataBlock, at?: InSection) => (
    <BlockLoadView
      modelId={p.modelId}
      model={p.model}
      block={b}
      load={loads.get(b.id) as BlockLoad}
      drill={p.drills[b.id] ?? null}
      onDrill={(next) => p.onDrill(b.id, next)}
      selection={selectionOf(p, b.id)}
      mode="viewer"
      label={p.label}
      promptLabel={p.promptLabel}
      section={at}
    />
  );
  const reasons = data.filter((b) => !isSectionable(loads.get(b.id)));
  const draw = (value: ResultValue, i: number) => (
    <ReportLayoutView
      // A block that can't be sectioned says why once.
      blocks={i === 0 ? p.blocks : p.blocks.filter((b) => !reasons.includes(b as DataBlock))}
      layout={p.report.layout}
      actual={p.actual}
      onFit={i === 0 ? p.onFit : undefined}
      pageOf={p.blocks}
      render={(b) => p.frame(b, isDataBlock(b) ? body(b, { sections, value }) : p.content(b), i)}
    />
  );
  return (
    <SectionList
      sections={sections}
      label={p.label}
      loading={loading}
      height={pageHeight(p.blocks, p.report.layout)}
      render={draw}
      empty={
        reasons.length > 0 && (
          <ul className="flex flex-col gap-3">
            {reasons.map((b) => (
              <li key={b.id} aria-label={blockTitle(b, p.label)} className="min-h-32">
                {p.frame(b, body(b), 0)}
              </li>
            ))}
          </ul>
        )
      }
    />
  );
}
