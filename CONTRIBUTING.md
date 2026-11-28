# Contributing

QuackUI is my personal project, and it does not accept pull requests.

## Reporting issues

Open an issue on the [GitHub Issues](https://github.com/markwylde/quackui/issues) tab. The most
useful reports include:

- what you did, what you expected and what happened instead;
- screenshots;
- the scenario you were in: your data, your report, your browser;
- ideas that sound good but don't work well in practice.

## Building from source

Everything runs in Docker, so you don't need Bun, Node or Postgres on your machine.

```sh
git clone https://github.com/markwylde/quackui.git
cd quackui
docker compose up -d --build
```

For development with hot reload (Vite on :8080, API on :3000):

```sh
scripts/bun.sh install
docker compose -f docker-compose.yml -f compose.dev.yml up
```

Checks:

```sh
scripts/bun.sh run typecheck   # TypeScript
scripts/bun.sh run lint        # Biome
scripts/test.sh                # unit and integration tests
scripts/e2e.sh                 # Playwright browser tests on an isolated stack
```

[`AGENTS.md`](AGENTS.md) covers the repo layout and conventions.
