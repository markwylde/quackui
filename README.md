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

### Row security

Admins can limit which rows of a model each group sees: open the model and choose **Row security**
on the ribbon. While it is on, every query, value list, preview, run and export of that model is
filtered on the server; admins are not restricted.

- **Rules are allow-lists.** A group's rule is either **unrestricted** or a list of conditions, each
  "this dimension is one of these values". A row must match every condition of a rule; a user sees
  the rows allowed by any of their groups' rules. Empty values never match. There are no
  exclusions, ranges or rules based on user attributes.
- **No rule means no rows.** Turning security on with no rules hides every row from non-admins.
- **Queries that can't be filtered are refused**, not answered with fewer rows: a block whose
  fact table has no join path to a rule's dimension fails with `row_security_unreachable`, and a
  rule whose dimension the model no longer has (or now reads from another column) fails with
  `row_security_invalid` until an admin fixes it. Saving a model that removes or rebinds a rule
  dimension asks for confirmation first.
- **Value lists** for dimensions show only values on rows you may see. A dimension table marked
  **open reference data** is listed in full when it can't be connected to your rule; measures are
  always filtered.
- **Run history** is shown only to people whose data access matches the run's (and to admins).
  Changing a model's row security, or a user's groups, hides the data of earlier runs from them;
  **Run now** shows the report with their own data. Schedules run with their owner's access.
- **Changes apply on the next request.** A browser tab that already loaded value lists or previews
  may keep showing them for a few minutes after a user's access is narrowed; signing out clears
  them, and every new query is filtered with the current rules.
- **Source statistics** (row counts, column statistics) of tables a secured model reads are
  hidden from non-admins.
- **Overlaps.** Row security protects only queries through the secured model. When another model
  that groups can use reads the same table of the same source, QuackUI asks an admin to
  acknowledge the overlap before turning security on, granting use or saving the model. A copy of
  the same data in another DuckDB file or source is **not** detected.
- **Not covered:** column-level security or masking, protection from admins or anyone with access
  to the DuckDB files, and inference from aggregates over the rows you may see.

Row security adds a database migration. Rolling QuackUI back to a version without it would show
every row to everyone who can use a secured model: before any rollback, remove model use from
restricted groups, and back up Postgres before upgrading.

## Development

See [`AGENTS.md`](AGENTS.md).

## Contributing

The best contribution you can make is telling me what isn't working. Report bugs, add screenshots,
describe the scenario you were in, and point out ideas that don't work well in practice, all on the
[GitHub Issues](https://github.com/markwylde/quackui/issues) tab. That shows me which parts of
QuackUI people use the most and most want fixed.

QuackUI does not accept pull requests. See [`CONTRIBUTING.md`](CONTRIBUTING.md) for more, including
how to build from source.
