import { createHash } from "node:crypto";
import type { Catalog } from "@quackui/shared";

/** sha256 over the catalog's structure only: no comments, row counts or statistics. */
export function fingerprint(catalog: Catalog): string {
  const tables = [...catalog.tables]
    .sort((a, b) => cmp(`${a.schema}.${a.name}`, `${b.schema}.${b.name}`))
    .map((t) => ({
      s: t.schema,
      n: t.name,
      c: t.columns.map((c) => [c.name, c.type, c.nullable]),
      pk: t.primaryKey,
      u: t.uniqueKeys.map((u) => u.join(",")).sort(cmp),
      fk: t.foreignKeys
        .map(
          (f) => `${f.columns.join(",")}>${f.refSchema}.${f.refTable}(${f.refColumns.join(",")})`,
        )
        .sort(cmp),
    }));
  return createHash("sha256").update(JSON.stringify(tables)).digest("hex");
}

function cmp(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}
