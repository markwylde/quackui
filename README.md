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

## Contributing

The best contribution you can make is telling me what isn't working. Report bugs, add screenshots,
describe the scenario you were in, and point out ideas that don't work well in practice, all on the
[GitHub Issues](https://github.com/markwylde/quackui/issues) tab. That shows me which parts of
QuackUI people use the most and most want fixed.

QuackUI does not accept pull requests. See [`CONTRIBUTING.md`](CONTRIBUTING.md) for more, including
how to build from source.
