# QuackUI

Self-hosted reporting on DuckDB. Point it at DuckDB files, build a model,
then drag fields onto a page to make tables, crosstabs and charts.

![The report builder](docs/report-builder.png)

## Run it

You only need Docker.

```sh
git clone https://github.com/markwylde/quackui.git
cd quackui
docker compose up
```

Open <http://localhost:8080> and sign in as `admin@quackui.local` / `quackui-admin`. Sample retail
and web analytics databases are generated on first boot, so you can start building reports straight
away.

Put your own `.duckdb` files in `./data`. Settings are in [`.env.example`](.env.example).

## Development

See [`AGENTS.md`](AGENTS.md).

## Issues and pull requests

We don't accept pull requests. If you want something fixed or added, open an issue.
