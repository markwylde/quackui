# syntax=docker/dockerfile:1
# PDF renderer: headless Chromium behind one internal endpoint (design D3). Runs as a fixed
# non-root user with Chromium's sandbox on; see docker/renderer-seccomp.json and the renderer
# service in docker-compose.yml for the container settings that needs.
FROM oven/bun:1-debian AS deps
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/api/package.json apps/api/
COPY apps/renderer/package.json apps/renderer/
COPY apps/web/package.json apps/web/
COPY packages/catalog/package.json packages/catalog/
COPY packages/config/package.json packages/config/
COPY packages/export/package.json packages/export/
COPY packages/formula/package.json packages/formula/
COPY packages/query/package.json packages/query/
COPY packages/report/package.json packages/report/
COPY packages/seed/package.json packages/seed/
COPY packages/shared/package.json packages/shared/
COPY e2e/package.json e2e/
RUN bun install --frozen-lockfile --filter '@quackui/web'

# The render page is part of the web build (apps/web/render.html), so it draws what the viewer draws.
FROM deps AS web
COPY packages/config packages/config
COPY packages/shared packages/shared
COPY packages/formula packages/formula
COPY packages/catalog packages/catalog
COPY packages/query packages/query
COPY packages/report packages/report
COPY packages/export packages/export
COPY apps/web apps/web
RUN cd apps/web && bun run build

# Only the renderer's runtime dependencies (puppeteer-core); the shared types are erased at runtime.
FROM oven/bun:1-debian AS renderer-deps
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/api/package.json apps/api/
COPY apps/renderer/package.json apps/renderer/
COPY apps/web/package.json apps/web/
COPY packages/catalog/package.json packages/catalog/
COPY packages/config/package.json packages/config/
COPY packages/export/package.json packages/export/
COPY packages/formula/package.json packages/formula/
COPY packages/query/package.json packages/query/
COPY packages/report/package.json packages/report/
COPY packages/seed/package.json packages/seed/
COPY packages/shared/package.json packages/shared/
COPY e2e/package.json e2e/
RUN bun install --frozen-lockfile --production --filter '@quackui/renderer'

FROM oven/bun:1-debian
RUN apt-get update \
  && apt-get install -y --no-install-recommends chromium fonts-dejavu-core fonts-liberation \
  && rm -rf /var/lib/apt/lists/* \
  && groupadd --system --gid 10001 renderer \
  && useradd --system --uid 10001 --gid 10001 --home-dir /tmp --shell /usr/sbin/nologin renderer \
  && mkdir -p /run/quackui-renderer
WORKDIR /app
COPY --from=renderer-deps /app/node_modules ./node_modules
COPY --from=renderer-deps /app/apps/renderer/node_modules ./apps/renderer/node_modules
COPY apps/renderer/package.json apps/renderer/tsconfig.json apps/renderer/
COPY apps/renderer/src apps/renderer/src
COPY apps/renderer/test apps/renderer/test
COPY --from=web /app/apps/web/dist ./dist
RUN chmod -R a+rX /app
ENV NODE_ENV=production HOME=/tmp PORT=3100 QUACKUI_RENDERER_DIST=/app/dist \
  QUACKUI_CHROMIUM_PATH=/usr/bin/chromium
# The token file's group is 10001 (docker/api-entrypoint.sh), so this user can read it.
USER 10001:10001
WORKDIR /app/apps/renderer
EXPOSE 3100
CMD ["bun", "src/main.ts"]
