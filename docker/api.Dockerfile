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
RUN bun install --frozen-lockfile --filter '@quackui/api'

FROM deps AS app
COPY packages/config packages/config
COPY packages/shared packages/shared
COPY packages/formula packages/formula
COPY packages/catalog packages/catalog
COPY packages/query packages/query
COPY packages/report packages/report
COPY packages/export packages/export
COPY packages/seed packages/seed
COPY apps/api apps/api
COPY docker/api-entrypoint.sh /usr/local/bin/api-entrypoint
# DuckDB's postgres extension for Postgres sources, installed now so nothing is downloaded at run
# time; the query sandbox loads it from here (base image already carries ca-certificates).
ENV QUACKUI_DUCKDB_EXTENSION_DIR=/opt/quackui/duckdb-extensions
RUN HOME=/tmp bun packages/catalog/scripts/install-extensions.ts && chmod -R a+rX /opt/quackui
# Host checkouts may be private (0700); the unprivileged runtime user must still read the app.
RUN chmod 0755 /usr/local/bin/api-entrypoint && chmod -R a+rX /app

ENV NODE_ENV=production HOME=/tmp PORT=3000
EXPOSE 3000
# Starts as root only to prepare /data/samples, /uploads and the renderer token, then drops to QUACKUI_UID:QUACKUI_GID.
ENTRYPOINT ["api-entrypoint"]
CMD ["bun", "apps/api/src/main.ts"]
