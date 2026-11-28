import {
  type Block,
  type DataBlock,
  isDataBlock,
  type ResultValue,
  type TabSection,
} from "@quackui/shared";
import { useMemo } from "react";
import { BlockLoadView, blockHeading, blockTitle, isSectionable } from "../BlockView";
import { type BlockLoad, useBlockLoads } from "../blockViews";
import { ContentFrame, ContentView } from "../ContentView";
import { useTabSections } from "../ReportTabPage";
import { SectionList } from "../Sections";
import { Canvas, type CanvasApi } from "./Canvas";
import { pageHeight, ReportLayoutView } from "./ReportLayout";

/**
 * The editor's page of a sectioned tab: the layout is edited in the first section, and the other
 * sections show it. With no sections the canvas is there without data.
 */
export function SectionedCanvas({ api, section }: { api: CanvasApi; section: TabSection }) {
  // Queried as last settled, like the canvas.
  const shown = useMemo(
    () => api.shown.blocks.filter((b): b is DataBlock => isDataBlock(b) && b.tabId === api.tabId),
    [api.shown.blocks, api.tabId],
  );
  const loads = useBlockLoads({
    modelId: api.modelId,
    model: api.model,
    report: api.shown,
    blocks: shown,
  });
  const settled = api.shown.tabs.find((t) => t.id === api.tabId)?.section ?? section;
  const { sections, loading } = useTabSections(settled, shown, loads);
  const draw = (value: ResultValue) => (
    <ReportLayoutView
      blocks={api.blocks.filter((b) => !isDataBlock(b) || isSectionable(loads.get(b.id)))}
      pageOf={api.blocks}
      layout={api.def.layout}
      actual
      render={(b: Block) => {
        if (!isDataBlock(b))
          return (
            <ContentFrame block={b}>
              <ContentView block={b} />
            </ContentFrame>
          );
        return (
          <section
            aria-label={blockTitle(b, api.label)}
            className="flex h-full flex-col overflow-hidden rounded-md border border-stone-200 bg-white"
          >
            <h3 className="shrink-0 px-2 py-1 text-xs font-semibold">
              {blockHeading(b, api.label)}
            </h3>
            <div className="flex min-h-0 flex-1 flex-col overflow-auto">
              <BlockLoadView
                modelId={api.modelId}
                model={api.model}
                block={b}
                load={loads.get(b.id) as BlockLoad}
                mode="builder"
                label={api.label}
                promptLabel={api.promptLabel}
                section={{ sections, value }}
              />
            </div>
          </section>
        );
      }}
    />
  );
  return (
    <SectionList
      sections={sections}
      label={api.label}
      loading={loading}
      height={pageHeight(api.blocks, api.def.layout) * api.scale}
      first={(value) => <Canvas api={{ ...api, section: { loads, at: { sections, value } } }} />}
      render={(value) => (
        <div
          className="overflow-hidden"
          style={{ height: pageHeight(api.blocks, api.def.layout) * api.scale }}
        >
          <div style={{ transform: `scale(${api.scale})`, transformOrigin: "0 0", width: 1120 }}>
            {draw(value)}
          </div>
        </div>
      )}
    />
  );
}
