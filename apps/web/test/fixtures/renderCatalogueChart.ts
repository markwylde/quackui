import { chartData, resolveChartMap } from "@quackui/report";
import { type ChartBlock, isLegacyChartType, type QueryResult } from "@quackui/shared";
import { init, registerMap } from "echarts/core";
import { legacyOption } from "../../src/components/report/charts/legacyOptions";
import "../../src/components/report/charts/EChartsPlot";
import { templatePlot } from "../../src/components/report/charts/templateOptions";

/** Render the same semantic adapter and module registry used by the application. */
export async function renderCatalogueChart(block: ChartBlock, result: QueryResult) {
  const plot = init(null, undefined, { renderer: "svg", ssr: true, width: 640, height: 400 });
  try {
    if (isLegacyChartType(block.chart)) {
      plot.setOption(legacyOption(block.chart, chartData(block, result), false));
    } else {
      const asset = block.chartConfig?.asset;
      const map = asset ? await resolveChartMap(asset) : undefined;
      if (map) registerMap(map.id, map.geometry);
      const template = templatePlot(block, result, map);
      if (!template.defaults || !template.rows.length)
        throw new Error(`Chart ${block.chart} produced no marks: ${template.warnings.join("; ")}`);
      plot.setOption({ ...template.defaults, animation: false });
    }
    return plot.renderToSVGString();
  } finally {
    plot.dispose();
  }
}
