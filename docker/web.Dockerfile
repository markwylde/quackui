# syntax=docker/dockerfile:1
FROM oven/bun:1-debian AS deps
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/api/package.json apps/api/
COPY apps/renderer/package.json apps/renderer/
COPY apps/web/package.json apps/web/
COPY packages/catalog/package.json packages/catalog/
COPY packages/query/package.json packages/query/
COPY packages/report/package.json packages/report/
COPY packages/config/package.json packages/config/
COPY packages/export/package.json packages/export/
COPY packages/seed/package.json packages/seed/
COPY packages/shared/package.json packages/shared/
COPY packages/formula/package.json packages/formula/
RUN bun install --frozen-lockfile --filter '@quackui/web'

FROM deps AS build
COPY packages/config packages/config
COPY packages/shared packages/shared
COPY packages/formula packages/formula
COPY packages/catalog packages/catalog
COPY packages/query packages/query
COPY packages/report packages/report
COPY packages/export packages/export
COPY apps/web apps/web
RUN cd apps/web && bun run build && chmod -R a+rX dist server.ts forwarded.ts headers.ts

FROM oven/bun:1-debian
WORKDIR /app
COPY --from=build /app/apps/web/dist ./dist
COPY --from=build /app/apps/web/server.ts /app/apps/web/forwarded.ts /app/apps/web/headers.ts ./
ENV NODE_ENV=production PORT=8080 STATIC_DIR=/app/dist API_URL=http://api:3000
USER bun
EXPOSE 8080
CMD ["bun", "server.ts"]
