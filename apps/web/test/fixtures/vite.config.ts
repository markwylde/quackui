import { mergeConfig } from "vite";
import config from "../../vite.config";

export default mergeConfig(config, {
  cacheDir: "node_modules/.vite-chart-fixtures",
  server: { hmr: false, watch: null },
  optimizeDeps: {
    include: [
      "echarts/core",
      "echarts/charts",
      "echarts/components",
      "echarts/features",
      "echarts/renderers",
    ],
  },
});
