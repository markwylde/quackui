import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./feasibility",
  reporter: "list",
  use: { browserName: "chromium", baseURL: "http://127.0.0.1:15173" },
  webServer: {
    command:
      "node node_modules/vite/bin/vite.js --config test/fixtures/vite.config.ts --host 127.0.0.1 --port 15173 --strictPort",
    cwd: "../apps/web",
    url: "http://127.0.0.1:15173/test/fixtures/chart-routing/",
  },
});
