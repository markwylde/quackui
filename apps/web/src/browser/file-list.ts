import { AUDIT_OUTCOMES, AuditKindSchema, RunStatusSchema } from "@quackui/shared";
import { flushSync } from "react-dom";
import { z } from "zod";
import { isDay } from "@/lib/audit";
import { commandBinding, commandsFor } from "./binding";
import { CommandError, noInput } from "./commands";

type Filters = {
  query?: string;
  modelId?: string;
  /** File › Reports: the selected folder, or "" for all reports. */
  folderId?: string;
  reportId?: string;
  status?: z.output<typeof RunStatusSchema> | "";
  /** File › Audit log: its kind, action, result, person and days. */
  kind?: z.output<typeof AuditKindSchema> | "";
  action?: string;
  outcome?: (typeof AUDIT_OUTCOMES)[number] | "";
  actorId?: string;
  from?: string;
  to?: string;
};
const day = z.string().refine(isDay, "Use a day as YYYY-MM-DD").or(z.literal(""));
const list = commandBinding<{
  ids: string[];
  selected: string | null;
  select: (id: string) => void;
  filters: Filters;
  setFilters: (filters: Filters) => void;
  more?: () => Promise<unknown>;
}>();
export const useFileListCommands = list.useBinding;
export const getFileList = list.get;
const define = commandsFor(list);
define(
  "workspace.listState",
  noInput,
  "Inspect the visible File list",
  "Filters, record IDs and selection",
  "Reads records in their displayed order",
  {},
  ({ ids, selected, filters, more }) => ({ ids, selected, filters, hasMore: !!more }),
);
define(
  "workspace.filterList",
  z.strictObject({
    query: z.string().optional(),
    modelId: z.uuid().or(z.literal("")).optional(),
    folderId: z
      .uuid()
      .or(z.literal(""))
      .optional()
      .describe('File › Reports: show one folder\'s reports, or "" for all'),
    reportId: z.uuid().or(z.literal("")).optional(),
    status: RunStatusSchema.or(z.literal("")).optional(),
    kind: AuditKindSchema.or(z.literal("")).optional().describe("File › Audit log"),
    action: z.string().max(100).optional().describe("File › Audit log"),
    outcome: z.enum(AUDIT_OUTCOMES).or(z.literal("")).optional().describe("File › Audit log"),
    actorId: z.uuid().or(z.literal("")).optional().describe("File › Audit log: a person"),
    from: day.optional().describe("File › Audit log: first day, YYYY-MM-DD"),
    to: day.optional().describe("File › Audit log: last day, YYYY-MM-DD"),
  }),
  "Filter the visible File list",
  "Current filter values",
  "Updates the list and its preview",
  { query: "sales" },
  (context, patch) => {
    if (Object.keys(patch).some((key) => !(key in context.filters)))
      throw new CommandError("invalid_input", "Use filters supported by the current File list.");
    flushSync(() => context.setFilters(patch));
    return { ...context.filters, ...patch };
  },
);
define(
  "workspace.loadMore",
  noInput,
  "Load the next page of the current list",
  "Loaded status",
  "Appends more visible rows when a page is available",
  {},
  async ({ more }) => {
    if (!more) return { loaded: false };
    await more();
    return { loaded: true };
  },
);
