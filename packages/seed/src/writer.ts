import type { DuckDBAppender, DuckDBConnection } from "@duckdb/node-api";
import {
  commentSql,
  createTableSql,
  publishFromStagingSql,
  stagingTableSql,
  type Table,
} from "./schema.ts";

type Cell = number | string | boolean | null;
type Kind = "int" | "double" | "varchar" | "bool";

function kindOf(stagingType: string): Kind {
  const t = stagingType.toUpperCase();
  if (t === "INTEGER" || t === "SMALLINT") return "int";
  if (t === "DOUBLE") return "double";
  if (t === "BOOLEAN") return "bool";
  if (t === "VARCHAR") return "varchar";
  throw new Error(`Unsupported staging type ${stagingType}`);
}

/** Appends rows to an unconstrained staging table; `publish` moves them into the real table. */
export class TableWriter {
  private kinds: Kind[];
  private appender!: DuckDBAppender;
  rows = 0;

  private constructor(
    private readonly con: DuckDBConnection,
    readonly table: Table,
  ) {
    this.kinds = table.columns.map((c) => kindOf(c.staging ?? c.type));
  }

  static async open(con: DuckDBConnection, table: Table): Promise<TableWriter> {
    const w = new TableWriter(con, table);
    await con.run(stagingTableSql(table));
    w.appender = await con.createAppender(`stg_${table.name}`, "main", "temp");
    return w;
  }

  row(...cells: Cell[]) {
    const a = this.appender;
    for (let i = 0; i < cells.length; i++) {
      const v = cells[i];
      if (v === null || v === undefined) {
        a.appendNull();
        continue;
      }
      switch (this.kinds[i]) {
        case "int":
          a.appendInteger(v as number);
          break;
        case "double":
          a.appendDouble(v as number);
          break;
        case "bool":
          a.appendBoolean(v as boolean);
          break;
        default:
          a.appendVarchar(v as string);
      }
    }
    a.endRow();
    this.rows++;
  }

  async publish() {
    this.appender.closeSync();
    await this.con.run(publishFromStagingSql(this.table));
    await this.con.run(`DROP TABLE stg_${this.table.name}`);
  }
}

export async function createTables(con: DuckDBConnection, tables: Table[]) {
  for (const t of tables) {
    await con.run(createTableSql(t));
    for (const c of commentSql(t)) await con.run(c);
  }
}
