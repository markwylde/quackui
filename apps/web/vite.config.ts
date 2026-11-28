import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { FORWARDING_HEADERS, forwardingHeaders } from "./forwarded.ts";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: {
    port: 5173,
    proxy: {
      // Same contract as the production proxy (server.ts): Host preserved, client-sent forwarding
      // headers dropped, X-Forwarded-* set from the connection Vite actually received.
      "/api": {
        target: process.env.API_URL ?? "http://localhost:3000",
        changeOrigin: false,
        xfwd: false,
        configure(proxy) {
          proxy.on("proxyReq", (proxyReq, req) => {
            for (const h of FORWARDING_HEADERS) proxyReq.removeHeader(h);
            const proto = "encrypted" in req.socket && req.socket.encrypted ? "https" : "http";
            const fwd = forwardingHeaders(
              req.socket.remoteAddress ?? "",
              proto,
              req.headers.host ?? "",
            );
            for (const [k, v] of Object.entries(fwd)) proxyReq.setHeader(k, v);
          });
        },
      },
    },
  },
});
