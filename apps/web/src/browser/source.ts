import type { WireCatalogTable as CatalogTable } from "@quackui/shared";
import { flushSync } from "react-dom";
import { z } from "zod";
import { commandBinding, commandsFor } from "./binding";
import { CommandError } from "./commands";
import { getBrowserWorkspace } from "./workspace";

const source = commandBinding<{
  docId: string;
  tables: CatalogTable[];
  select: (table: CatalogTable) => void;
} | null>();
export const useSourceCommands = source.useBinding;
const define = commandsFor({ get: () => source.get() ?? undefined });

define(
  "sources.selectTable",
  z.strictObject({ docId: z.string(), schema: z.string(), table: z.string() }),
  "Select a table in the source catalog",
  "Selected table",
  "Changes the source document preview",
  { docId: "source:source-id", schema: "main", table: "orders" },
  (context, { docId, schema, table }) => {
    const workspace = getBrowserWorkspace();
    if (
      context.docId !== docId ||
      workspace?.ws.get().active !== docId ||
      workspace.route.type !== "doc"
    )
      throw new CommandError("target_changed", "Activate the source document first.");
    const target = context.tables.find((entry) => entry.schema === schema && entry.name === table);
    if (!target) throw new CommandError("not_found", "The table is not in this catalog.");
    flushSync(() => context.select(target));
    return target;
  },
);
