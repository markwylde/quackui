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

## Who sees what

- **Roles** set the most a user can do: viewers read and run, editors also build and change
  reports, admins manage everything (including models, users and groups) and see every report.
- **Folders** hold reports. Admins grant groups **view** or **edit** on a folder, and its subfolders
  inherit the grant. Every user also has a private **My reports**; a report created without a
  folder goes there, and moving it to a shared folder publishes it.
- **Models** are usable only by admins until an admin grants groups **use**. Seeing a report needs
  view on its folder and use of its model; changing it needs the editor role and edit as well.
  Users see only the sources behind models they can use, and only the runs of reports they can see.
- **Everyone** is a built-in group that every user is in.
- **Schedules** run as their **owner**, whoever last saved them. If the owner is disabled or can no
  longer edit the report, the schedule's runs fail with `owner_unavailable` until someone who can
  edit it saves it again.

Upgrading keeps today's access: existing reports move to a **Shared** folder that Everyone can edit,
and Everyone can use existing models. Report names become unique per folder and model. Back up Postgres first;
the upgrade can't be undone. Re-save any schedule the Schedules tab flags.

## Development

See [`AGENTS.md`](AGENTS.md).

## Contributing

The best contribution you can make is telling me what isn't working. Report bugs, add screenshots,
describe the scenario you were in, and point out ideas that don't work well in practice, all on the
[GitHub Issues](https://github.com/markwylde/quackui/issues) tab. That shows me which parts of
QuackUI people use the most and most want fixed.

QuackUI does not accept pull requests. See [`CONTRIBUTING.md`](CONTRIBUTING.md) for more, including
how to build from source.
