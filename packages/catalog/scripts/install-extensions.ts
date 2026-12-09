/**
 * Install the DuckDB extensions QuackUI loads (Postgres) into QUACKUI_DUCKDB_EXTENSION_DIR, or the
 * repo's `.duckdb-extensions/`. Runs at image build and before tests; needs the network once.
 */
import { extensionDir, hasPostgresExtension, installPostgresExtension } from "../src/postgres.ts";

const dir = extensionDir();
if (hasPostgresExtension(dir)) console.log(`DuckDB postgres extension already in ${dir}`);
else {
  await installPostgresExtension(dir);
  console.log(`Installed the DuckDB postgres extension into ${dir}`);
}
