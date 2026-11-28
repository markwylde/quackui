/** Declarative table definitions: DDL, comments and staging tables are all derived from these. */
export type Column = {
  name: string;
  type: string;
  comment: string;
  /** Type used in the unconstrained staging table the appender writes to. */
  staging?: string;
  /** SQL expression converting the staging column to the final type (default: CAST). */
  convert?: string;
  notNull?: boolean;
  references?: { table: string; column: string };
};

export type Table = {
  name: string;
  comment: string;
  columns: Column[];
  primaryKey: string[];
};

export function createTableSql(t: Table): string {
  const cols = t.columns.map((c) => {
    let s = `  ${c.name} ${c.type}`;
    if (c.notNull || t.primaryKey.includes(c.name)) s += " NOT NULL";
    if (c.references) s += ` REFERENCES ${c.references.table}(${c.references.column})`;
    return s;
  });
  cols.push(`  PRIMARY KEY (${t.primaryKey.join(", ")})`);
  return `CREATE TABLE ${t.name} (\n${cols.join(",\n")}\n)`;
}

export function stagingTableSql(t: Table): string {
  const cols = t.columns.map((c) => `  ${c.name} ${c.staging ?? c.type}`);
  return `CREATE TEMP TABLE stg_${t.name} (\n${cols.join(",\n")}\n)`;
}

export function publishFromStagingSql(t: Table): string {
  const exprs = t.columns.map((c) =>
    c.convert ? `${c.convert} AS ${c.name}` : `CAST(${c.name} AS ${c.type})`,
  );
  return `INSERT INTO ${t.name} SELECT ${exprs.join(", ")} FROM stg_${t.name} ORDER BY ${t.primaryKey.join(", ")}`;
}

const q = (s: string) => `'${s.replaceAll("'", "''")}'`;

export function commentSql(t: Table): string[] {
  return [
    `COMMENT ON TABLE ${t.name} IS ${q(t.comment)}`,
    ...t.columns.map((c) => `COMMENT ON COLUMN ${t.name}.${c.name} IS ${q(c.comment)}`),
  ];
}
