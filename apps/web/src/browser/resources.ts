import { compareRevisions } from "@quackui/report";
import {
  AccountEmailRequestSchema,
  AttributeResponseSchema,
  AUDIT_PAGE_MAX,
  AuditFilterSchema,
  AuditListResponseSchema,
  AuditRetentionSchema,
  AuditSettingsSchema,
  ColumnPreviewResponseSchema,
  ColumnSecurityResponseSchema,
  CreateAttributeRequestSchema,
  CreateFolderRequestSchema,
  CreatePostgresSourceRequestSchema,
  CreateReportRequestSchema,
  DEFAULT_QUERY_WINDOW,
  DEFAULT_USAGE_WINDOW,
  DeliverySchema,
  DestinationRequestSchema,
  DestinationSchema,
  DraftRequestSchema,
  EmbedAppSchema,
  FolderGrantsResponseSchema,
  FolderSchema,
  GroupRequestSchema,
  MAX_REPORT_SEARCH,
  ModelSummarySchema,
  ModelUsageResponseSchema,
  PutAttributeValuesRequestSchema,
  PutColumnSecurityRequestSchema,
  PutFolderGrantsRequestSchema,
  PutModelGrantsRequestSchema,
  PutRowRuleRequestSchema,
  PutRowSecurityRequestSchema,
  QUERY_LISTS,
  QUERY_WINDOWS,
  QueryRankingResponseSchema,
  QueryRecordsResponseSchema,
  QueryStatusSchema,
  ReportDetailSchema,
  ReportRevisionListSchema,
  ReportSummarySchema,
  ReportTagsSchema,
  ReportUsageResponseSchema,
  RowPreviewResponseSchema,
  RowSecurityResponseSchema,
  RunAnswersSchema,
  RunStatusSchema,
  SchedulePreviewRequestSchema,
  ScheduleRequestSchema,
  SendRunRequestSchema,
  ShareLinkSchema,
  ShareSettingsSchema,
  SourceSchema,
  shortensRetention,
  TestDestinationRequestSchema,
  TestDestinationResponseSchema,
  TestPostgresConnectionRequestSchema,
  TestPostgresConnectionResponseSchema,
  UpdateAttributeRequestSchema,
  UpdateEmbedAppRequestSchema,
  UpdatePostgresSourceRequestSchema,
  USAGE_WINDOWS,
  type UsageWindow,
  UserAttributeSchema,
  UserAttributeValuesSchema,
} from "@quackui/shared";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { saveFile } from "@/components/export/exports";
import { refreshReport } from "@/components/report/organise";
import {
  hasUnsavedEdits,
  restoreRevision,
  revisionFieldLabel,
  UNSAVED_RESTORE,
} from "@/components/report/versions";
import { SETTING_CONFIRM } from "@/components/share/share";
import { DELETE_DETAIL as EMBED_DELETE_DETAIL } from "@/file/EmbeddingPage";
import { ApiError, api } from "@/lib/api";
import { retentionText } from "@/lib/audit";
import { localId } from "@/lib/id";
import {
  ATTRIBUTES_KEY,
  AUDIT_KEY,
  AUDIT_SETTINGS_KEY,
  columnSecurityKey,
  DESTINATIONS_KEY,
  destinationsChanged,
  EMBED_APPS_KEY,
  FOLDERS_KEY,
  folderGrantsKey,
  GROUPS_KEY,
  groupKey,
  MODELS_KEY,
  modelGrantsKey,
  QUERIES_KEY,
  REPORTS_KEY,
  RUNS_KEY,
  reportKey,
  rowPreviews,
  rowSecurityKey,
  SHARE_LINKS_KEY,
  SHARE_SETTINGS_KEY,
  SOURCES_KEY,
  schedulesKey,
  userAttributesKey,
} from "@/lib/keys";
import { askToCancelQuery } from "@/lib/queries";
import { commandBinding, commandsFor } from "./binding";
import { CommandError, noInput } from "./commands";
import { askToDelete } from "./decisions";
import { documentNotes, openedDocument } from "./report-help";
import { getBrowserWorkspace, openBrowserDocument } from "./workspace";

const resources = commandBinding<{ qc: QueryClient }>();
export function useResourceCommands() {
  resources.useBinding({ qc: useQueryClient() });
}

const define = commandsFor(resources);
const user = () => getBrowserWorkspace()?.shell.user;
const admin = { role: "admin", user } as const;
const editor = { role: "editor", user } as const;
const id = z.uuid();
const exampleId = "00000000-0000-4000-8000-000000000001";
const source = z.strictObject({ sourceId: id });
const model = z.strictObject({ modelId: id });
const report = z.strictObject({ reportId: id });
const run = z.strictObject({ runId: id });
const schedule = report.extend({ scheduleId: id });
const folder = z.strictObject({ folderId: id });
const group = z.strictObject({ groupId: id });
const folderIdNote =
  "folderId is the folder to put the report in: one you can edit, from folders.list. Without it the report goes to your My reports, which only you and admins can see.";

function requireWorkspace() {
  const value = getBrowserWorkspace();
  if (!value) throw new CommandError("context_unavailable", "The workspace ended.");
  return value;
}

function confirmDeletion(
  target: string,
  title: string,
  detail: string,
  action: () => Promise<unknown>,
) {
  const { decisions } = requireWorkspace();
  return decisions.run(async (prompt) => {
    const choice = await askToDelete(prompt, target, title, detail, "Delete");
    if (choice === "cancel") return { deleted: false };
    await action();
    return { deleted: true };
  });
}

async function changed<T>(qc: QueryClient, key: readonly unknown[], action: Promise<T>) {
  const value = await action;
  await (key === DESTINATIONS_KEY
    ? destinationsChanged(qc)
    : qc.invalidateQueries({ queryKey: key }));
  return value;
}

define(
  "sources.list",
  noInput,
  "List data sources",
  "Sources and scan status",
  "Reads sources",
  {},
  () => api.listSources(),
);
define(
  "sources.inspect",
  source,
  "Inspect a source",
  "Source and its catalog",
  "Reads the catalog",
  { sourceId: exampleId },
  (_, { sourceId }) => api.getSource(sourceId),
);
define(
  "sources.scan",
  noInput,
  "Rescan the data folder",
  "Scan accepted",
  "Starts source discovery",
  {},
  async ({ qc }) => {
    await changed(qc, SOURCES_KEY, api.scanSources());
    await qc.invalidateQueries({ queryKey: ["source"] });
    return { accepted: true };
  },
  admin,
);
define(
  "sources.upload",
  z.strictObject({
    file: z
      .file()
      .describe(
        "Browser File containing DuckDB, Parquet or CSV data (CSV files must end in .csv or .tsv)",
      ),
  }),
  "Upload a DuckDB, Parquet or CSV file",
  "New source and intake status",
  "Uploads the file and starts introspection",
  'new File([duckdbBytes], "orders.duckdb") as the file input',
  async ({ qc }, { file }) => {
    const { source, scanWarning } = await changed(qc, SOURCES_KEY, api.uploadSource(file));
    const current = getBrowserWorkspace();
    if (current?.route.type === "file" && current.route.page === "sources") {
      const params = new URLSearchParams(current.search);
      params.set("selected", source.id);
      await current.shell.openFile("sources", `?${params}`);
    }
    return { ...source, ...(scanWarning ? { scanWarning } : {}) };
  },
  admin,
);
/** A refusal never repeats the password, even if the server quoted it. */
async function keepingPassword<T>(password: string | undefined, action: () => Promise<T>) {
  try {
    return await action();
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    const leaks = !!password && error.message.includes(password);
    throw new CommandError(
      error.code,
      leaks ? "The Postgres source could not be saved." : error.message,
      // Details carry the failure's category; never when the message gave the password away.
      leaks ? undefined : error.details,
    );
  }
}
const postgresNotes = [
  "Connects first: details that don't connect are refused with a category (auth_failed, host_not_found, timeout, …).",
  "Needs QUACKUI_SECRET_KEY. The password is encrypted and never returned.",
  "On update, leave password out to keep the stored one, unless the host, port, database or username changes or TLS is weakened.",
];
define(
  "sources.postgres.create",
  CreatePostgresSourceRequestSchema,
  "Add a Postgres database as a live source",
  {
    description: "New source (pending until read) and any scan warning",
    schema: SourceSchema,
    relatedCommands: ["sources.postgres.test", "sources.inspect", "models.draft"],
    notes: postgresNotes,
  },
  "Connects, saves the source with its password encrypted and starts introspection",
  {
    name: "Shop",
    connection: { host: "db.example.com", database: "shop", username: "reader" },
    password: "example-password",
  },
  ({ qc }, input) =>
    keepingPassword(input.password, async () => {
      const { source, scanWarning } = await changed(
        qc,
        SOURCES_KEY,
        api.createPostgresSource(input),
      );
      return { ...source, ...(scanWarning ? { scanWarning } : {}) };
    }),
  admin,
);
define(
  "sources.postgres.update",
  source.extend(UpdatePostgresSourceRequestSchema.shape),
  "Change a Postgres source's name, connection or schemas",
  {
    description: "Source, pending until read again",
    schema: SourceSchema,
    relatedCommands: ["sources.postgres.test", "sources.inspect"],
    notes: postgresNotes,
  },
  "Connects, saves the new details and reads the database again",
  {
    sourceId: exampleId,
    name: "Shop",
    connection: {
      host: "db.example.com",
      database: "shop",
      username: "reader",
      schemas: ["sales"],
    },
  },
  ({ qc }, { sourceId, ...body }) =>
    keepingPassword(body.password, async () => {
      const { source: s, scanWarning } = await changed(
        qc,
        SOURCES_KEY,
        api.updatePostgresSource(sourceId, body),
      );
      await qc.invalidateQueries({ queryKey: ["source", sourceId] });
      return { ...s, ...(scanWarning ? { scanWarning } : {}) };
    }),
  admin,
);
define(
  "sources.postgres.test",
  TestPostgresConnectionRequestSchema,
  "Test Postgres connection details",
  {
    description: "Tables the role can read, or a failure category",
    schema: TestPostgresConnectionResponseSchema,
    relatedCommands: ["sources.postgres.create", "sources.postgres.update"],
    notes: [
      "Give sourceId and leave password out to test with a saved source's stored password (same re-entry rules as update).",
    ],
  },
  "Connects and lists readable tables; saves nothing",
  {
    connection: { host: "db.example.com", database: "shop", username: "reader" },
    password: "example-password",
  },
  (_, input) => keepingPassword(input.password, () => api.testPostgresConnection(input)),
  admin,
);
define(
  "sources.delete",
  source,
  "Delete an uploaded or Postgres source",
  "Pending decision",
  "Deletes the source after confirmation: an upload's file, or a Postgres source's connection and stored password (the database is untouched)",
  { sourceId: exampleId },
  ({ qc }, { sourceId }) =>
    confirmDeletion(
      `source:${sourceId}`,
      "Delete source?",
      "The uploaded file, or the Postgres connection and its stored password, will be removed.",
      async () => {
        await changed(qc, SOURCES_KEY, api.deleteSource(sourceId));
        requireWorkspace().shell.dropDoc({ kind: "source", ref: sourceId });
      },
    ),
  admin,
);

define(
  "models.list",
  noInput,
  "List semantic models",
  {
    description: "Model summaries",
    schema: z.array(ModelSummarySchema),
    relatedCommands: ["reports.create", "models.inspect"],
    notes: ["Use a model's id as modelId in reports.create."],
  },
  "Reads models",
  {},
  () => api.listModels(),
);
define(
  "models.inspect",
  model,
  "Inspect a semantic model",
  "Model and current version",
  "Reads a model",
  { modelId: exampleId },
  (_, { modelId }) => api.getModel(modelId),
);
define(
  "models.versions",
  model,
  "List semantic model versions",
  "Model versions",
  "Reads version history",
  { modelId: exampleId },
  (_, { modelId }) => api.modelVersions(modelId),
);
define(
  "models.draft",
  DraftRequestSchema.extend({ name: z.string().trim().min(1).max(200) }),
  "Infer and open a model draft",
  "Document ID and evicted clean tabs",
  "Creates a live unsaved draft",
  { name: "Sales", sources: [{ sourceId: exampleId, alias: "sales" }] },
  async (_, { name, sources }) => {
    const draft = await api.draftModel({ sources });
    return openBrowserDocument("modelDraft", localId(), "edit", {
      name,
      description: "",
      sources: draft.sources,
      definition: draft.definition,
      stamps: draft.stamps,
      review: draft.review,
    });
  },
  admin,
);
define(
  "models.delete",
  model,
  "Delete a semantic model",
  "Pending decision",
  "Deletes an unused model after confirmation",
  { modelId: exampleId },
  ({ qc }, { modelId }) =>
    confirmDeletion(
      `model:${modelId}`,
      "Delete model?",
      "The model and its versions will be removed.",
      async () => {
        await changed(qc, MODELS_KEY, api.deleteModel(modelId));
        requireWorkspace().shell.dropDoc({ kind: "model", ref: modelId });
      },
    ),
  admin,
);

define(
  "reports.list",
  z.strictObject({
    folderId: id.optional().describe("Only reports directly in this folder"),
    q: z
      .string()
      .max(MAX_REPORT_SEARCH)
      .optional()
      .describe("Only reports whose name, description, tags or contents hold every word"),
  }),
  "List reports",
  {
    description: "Report summaries the caller can view, each with its folder and permission",
    schema: z.array(ReportSummarySchema),
    relatedCommands: ["folders.list", "reports.move", "reports.setFavourite", "reports.setTags"],
    notes: [
      'permission is "edit" when you may change, move or delete the report; "view" when you may only open and run it.',
      "tags are shared; favourite is the caller's own. With q, match names where each report matched.",
    ],
  },
  "Reads reports",
  {},
  (_, { folderId, q }) =>
    q?.trim()
      ? api.searchReports(q, { folderId })
      : folderId
        ? api.listFolderReports(folderId)
        : api.listReports(),
);
define(
  "reports.inspect",
  report,
  "Inspect a saved report",
  {
    description: "Report definition and revision",
    schema: ReportDetailSchema,
    notes: documentNotes,
  },
  "Reads a saved report",
  { reportId: exampleId },
  (_, { reportId }) => api.getReport(reportId),
);
define(
  "reports.create",
  CreateReportRequestSchema.omit({
    definition: true,
    chartWriteVersion: true,
    writeFeatures: true,
  }).extend({
    folderId: id.optional().describe("Folder to create it in; My reports when left out"),
  }),
  "Create a report",
  {
    description: "Saved report and ready editor",
    schema: z.object({ report: ReportDetailSchema, document: openedDocument }),
    relatedCommands: ["models.list", "folders.list", "reports.fields", "reports.applyEdits"],
    notes: [...documentNotes, folderIdNote],
  },
  "Persists a blank report and opens it for editing",
  { name: "Sales", modelId: exampleId },
  async ({ qc }, input) => {
    const report = await changed(qc, REPORTS_KEY, api.createReport(input));
    await qc.invalidateQueries({ queryKey: FOLDERS_KEY });
    return { report, document: await openBrowserDocument("report", report.id, "edit") };
  },
  editor,
);
define(
  "reports.duplicate",
  report.extend({
    folderId: id
      .optional()
      .describe("Folder for the copy; the original's folder if you can edit it, else My reports"),
  }),
  "Duplicate a report",
  {
    description: "Saved report and ready editor",
    schema: z.object({ report: ReportDetailSchema, document: openedDocument }),
    relatedCommands: ["models.list", "folders.list", "reports.fields", "reports.applyEdits"],
    notes: [
      ...documentNotes,
      "Needs view of the original and edit on the folder the copy goes to.",
    ],
  },
  "Copies the saved report and opens the copy",
  { reportId: exampleId },
  async ({ qc }, { reportId, folderId }) => {
    const report = await changed(qc, REPORTS_KEY, api.duplicateReport(reportId, folderId));
    await qc.invalidateQueries({ queryKey: FOLDERS_KEY });
    return { report, document: await openBrowserDocument("report", report.id, "edit") };
  },
  editor,
);
define(
  "reports.move",
  report.extend({ folderId: id }),
  "Move a report to another folder",
  {
    description: "The moved report",
    schema: ReportDetailSchema,
    relatedCommands: ["folders.list", "reports.list"],
    notes: [
      "Needs edit on the report and on the target folder. The report keeps its id, revision, schedules and runs; who can open them follows the new folder at once.",
    ],
  },
  "Moves the report, changing who can see it",
  { reportId: exampleId, folderId: exampleId },
  async ({ qc }, { reportId, folderId }) => {
    const moved = await api.moveReport(reportId, folderId);
    qc.setQueryData(reportKey(reportId), moved);
    await qc.invalidateQueries({ queryKey: REPORTS_KEY });
    await qc.invalidateQueries({ queryKey: FOLDERS_KEY });
    return moved;
  },
  editor,
);
define(
  "reports.setFavourite",
  report.extend({ favourite: z.boolean() }),
  "Star or unstar a report",
  {
    description: "The report's favourite state for the person",
    schema: z.object({ reportId: z.uuid(), favourite: z.boolean() }),
    relatedCommands: ["reports.list", "workspace.filterList"],
    notes: ["Favourites are personal. Needs view of the report."],
  },
  "Changes the person's favourites",
  { reportId: exampleId, favourite: true },
  async ({ qc }, { reportId, favourite }) => {
    await api.setFavourite(reportId, favourite);
    await refreshReport(qc, reportId);
    return { reportId, favourite };
  },
);
define(
  "reports.setTags",
  report.extend({ tags: ReportTagsSchema }),
  "Replace a report's tags",
  {
    description: "The report's tags after the change",
    schema: z.object({ reportId: z.uuid(), tags: z.array(z.string()) }),
    relatedCommands: ["reports.list", "workspace.filterList"],
    notes: [
      "Needs edit on the report. At most 10 tags of 1–32 characters; repeats ignoring case are dropped. Tags don't change the revision.",
    ],
  },
  "Changes the report's tags for everyone",
  { reportId: exampleId, tags: ["Finance"] },
  async ({ qc }, { reportId, tags }) => {
    const saved = await api.setReportTags(reportId, tags);
    qc.setQueryData(reportKey(reportId), saved);
    await refreshReport(qc, reportId);
    return { reportId, tags: saved.tags };
  },
  editor,
);
define(
  "reports.delete",
  report,
  "Delete a report",
  "Pending decision",
  "Deletes the report, runs and schedules after confirmation",
  { reportId: exampleId },
  ({ qc }, { reportId }) =>
    confirmDeletion(
      `report:${reportId}`,
      "Delete report?",
      "Its runs and schedules will also be removed.",
      async () => {
        await changed(qc, REPORTS_KEY, api.deleteReport(reportId));
        await qc.invalidateQueries({ queryKey: RUNS_KEY });
        await qc.invalidateQueries({ queryKey: schedulesKey(reportId) });
        requireWorkspace().shell.dropDoc({ kind: "report", ref: reportId });
      },
    ),
  editor,
);

define(
  "runs.list",
  z.strictObject({
    reportId: id.optional(),
    status: RunStatusSchema.optional(),
    before: z.string().optional(),
    limit: z.number().int().positive().max(100).optional(),
  }),
  "List runs",
  "Page of run summaries and its next cursor",
  "Reads run history",
  {},
  (_, input) => api.listRuns(input),
);
define(
  "runs.inspect",
  run,
  "Inspect a run",
  "Status, revision, model version, answers and diagnostics",
  "Reads run details",
  { runId: exampleId },
  (_, { runId }) => api.getRun(runId),
);
define(
  "runs.results",
  run,
  "Read run results",
  "Recorded block results",
  "Reads the saved run snapshot",
  { runId: exampleId },
  (_, { runId }) => api.getRunResults(runId),
);
define(
  "runs.start",
  report.extend({ answers: RunAnswersSchema.default({}) }),
  "Start a report run",
  "Queued run with its ID",
  "Runs the saved report and opens the run tab",
  { reportId: exampleId },
  async ({ qc }, { reportId, answers }) => {
    const run = await changed(qc, RUNS_KEY, api.startRun(reportId, answers));
    return { run, document: await openBrowserDocument("run", run.id, "read") };
  },
);
define(
  "runs.cancel",
  run,
  "Cancel a run",
  "Updated run status",
  "Requests cancellation",
  { runId: exampleId },
  async ({ qc }, { runId }) => {
    const run = await api.cancelRun(runId);
    qc.setQueryData([...RUNS_KEY, "detail", runId], run);
    await qc.invalidateQueries({ queryKey: RUNS_KEY });
    return run;
  },
);

define(
  "schedules.list",
  report,
  "List schedules for a report",
  "Schedules and next run times",
  "Reads schedules",
  { reportId: exampleId },
  async (_, { reportId }) => (await api.listSchedules(reportId)).schedules,
);
define(
  "schedules.preview",
  SchedulePreviewRequestSchema,
  "Preview a schedule",
  "Next run times",
  "Computes upcoming times without saving",
  { cron: "0 7 * * *", timezone: "UTC" },
  (_, { cron, timezone }) => api.previewSchedule(cron, timezone),
  editor,
);
const exampleSchedule = { name: "Morning", cron: "0 7 * * *", timezone: "UTC" };
define(
  "schedules.create",
  report.extend({ schedule: ScheduleRequestSchema }),
  "Schedule a report",
  "Saved schedule",
  "Creates a recurring run of the saved report",
  { reportId: exampleId, schedule: exampleSchedule },
  ({ qc }, { reportId, schedule }) =>
    changed(qc, schedulesKey(reportId), api.createSchedule(reportId, schedule)),
  editor,
);
define(
  "schedules.update",
  schedule.extend({ schedule: ScheduleRequestSchema }),
  "Update a report schedule",
  "Saved schedule",
  "Replaces schedule settings",
  { reportId: exampleId, scheduleId: exampleId, schedule: exampleSchedule },
  async ({ qc }, { reportId, scheduleId, schedule }) => {
    await findSchedule(reportId, scheduleId);
    return changed(qc, schedulesKey(reportId), api.updateSchedule(scheduleId, schedule));
  },
  editor,
);

async function findSchedule(reportId: string, scheduleId: string) {
  const schedule = (await api.listSchedules(reportId)).schedules.find(
    (value) => value.id === scheduleId,
  );
  if (!schedule) throw new CommandError("not_found", "Schedule does not belong to this report.");
  return schedule;
}
define(
  "schedules.setEnabled",
  schedule.extend({ enabled: z.boolean() }),
  "Enable or disable a schedule",
  "Saved schedule",
  "Changes whether the schedule fires",
  { reportId: exampleId, scheduleId: exampleId, enabled: false },
  async ({ qc }, { reportId, scheduleId, enabled }) => {
    const { name, cron, timezone, answers } = await findSchedule(reportId, scheduleId);
    return changed(
      qc,
      schedulesKey(reportId),
      api.updateSchedule(scheduleId, { name, cron, timezone, answers, enabled }),
    );
  },
  editor,
);
define(
  "schedules.delete",
  schedule,
  "Delete a schedule",
  "Pending decision",
  "Stops future runs after confirmation",
  { reportId: exampleId, scheduleId: exampleId },
  async ({ qc }, { reportId, scheduleId }) => {
    const schedule = await findSchedule(reportId, scheduleId);
    return confirmDeletion(
      `schedule:${scheduleId}`,
      `Delete ${schedule.name}?`,
      "Past runs are kept.",
      () => changed(qc, schedulesKey(reportId), api.deleteSchedule(scheduleId)),
    );
  },
  editor,
);

define(
  "folders.list",
  noInput,
  "List folders",
  {
    description: "Every folder you can see, with your access to each",
    schema: z.array(FolderSchema),
    relatedCommands: ["reports.list", "reports.create", "reports.move", "folders.create"],
    notes: [
      "parentId is null at the top, and also when you can't see the parent. Your My reports is the private folder with no parent.",
      "canCreate: you may add a subfolder. canManage: you may rename or delete it. permission edit: you may put reports in it.",
    ],
  },
  "Reads folders",
  {},
  () => api.listFolders(),
);
define(
  "folders.listPrivate",
  noInput,
  "List every user's My reports",
  "Private root folders with owners and report counts, including disabled users",
  "Reads private folders",
  {},
  () => api.listPrivateFolders(),
  admin,
);
define(
  "folders.create",
  CreateFolderRequestSchema.extend({
    parentId: id
      .nullable()
      .optional()
      .describe("Folder to create it in; leave out for a top-level shared folder (admins only)"),
  }),
  "Create a folder",
  {
    description: "The new folder",
    schema: FolderSchema,
    notes: [
      "Needs canCreate on the parent. Sibling names are unique ignoring case; trees are at most 10 levels deep.",
    ],
  },
  "Creates a folder",
  { name: "Q1", parentId: exampleId },
  ({ qc }, input) => changed(qc, FOLDERS_KEY, api.createFolder(input)),
  editor,
);
define(
  "folders.update",
  folder.extend({
    name: z.string().trim().min(1).max(200).optional(),
    parentId: id.nullable().optional().describe("Admins only: move a shared folder"),
  }),
  "Rename or move a folder",
  "The updated folder",
  "Renames the folder or (admins) moves it with everything inside",
  { folderId: exampleId, name: "Q1 2026" },
  async ({ qc }, { folderId, ...patch }) => {
    if (patch.name === undefined && patch.parentId === undefined)
      throw new CommandError("invalid_input", "Provide name or parentId.");
    const updated = await changed(qc, FOLDERS_KEY, api.updateFolder(folderId, patch));
    await qc.invalidateQueries({ queryKey: REPORTS_KEY });
    return updated;
  },
  editor,
);
define(
  "folders.delete",
  folder,
  "Delete an empty folder",
  "Pending decision",
  "Deletes the folder after confirmation; folder_not_empty if it holds anything",
  { folderId: exampleId },
  ({ qc }, { folderId }) =>
    confirmDeletion(
      `folder:${folderId}`,
      "Delete folder?",
      "Only an empty folder can be deleted.",
      () => changed(qc, FOLDERS_KEY, api.deleteFolder(folderId)),
    ),
  editor,
);
define(
  "folders.grants",
  folder,
  "Read a folder's permissions",
  {
    description: "Grants on this folder and those inherited from folders above it",
    schema: FolderGrantsResponseSchema,
  },
  "Reads grants",
  { folderId: exampleId },
  (_, { folderId }) => api.folderGrants(folderId),
  admin,
);
define(
  "folders.setGrants",
  folder.extend(PutFolderGrantsRequestSchema.shape),
  "Replace a folder's permissions",
  {
    description: "Grants on this folder and those inherited",
    schema: FolderGrantsResponseSchema,
    relatedCommands: ["groups.list", "folders.grants"],
    notes: [
      "Replaces the folder's own grants; inherited grants are changed on the folder they come from. Shared folders only.",
    ],
  },
  "Changes who can view and edit the folder and everything inside it",
  { folderId: exampleId, grants: [{ groupId: exampleId, level: "view" }] },
  async ({ qc }, { folderId, grants }) => {
    const result = await changed(
      qc,
      folderGrantsKey(folderId),
      api.setFolderGrants(folderId, { grants }),
    );
    await qc.invalidateQueries({ queryKey: FOLDERS_KEY });
    await qc.invalidateQueries({ queryKey: REPORTS_KEY });
    return result;
  },
  admin,
);
define(
  "models.grants",
  model,
  "Read who can use a model",
  "Groups with use of the model; empty means only admins",
  "Reads grants",
  { modelId: exampleId },
  (_, { modelId }) => api.modelGrants(modelId),
  admin,
);
define(
  "models.setGrants",
  model.extend(PutModelGrantsRequestSchema.shape),
  "Replace who can use a model",
  "Groups with use of the model",
  "Changes who can see and query the model and its reports",
  { modelId: exampleId, groupIds: [exampleId] },
  async ({ qc }, { modelId, groupIds, acknowledgeOverlap }) => {
    const result = await changed(
      qc,
      modelGrantsKey(modelId),
      api.setModelGrants(modelId, groupIds, acknowledgeOverlap),
    );
    await qc.invalidateQueries({ queryKey: MODELS_KEY });
    return result;
  },
  admin,
);
const rowSecurityResult = {
  description: "Row security of the model: on or off, rules per group, open tables, overlaps",
  schema: RowSecurityResponseSchema,
  relatedCommands: ["groups.list", "models.rowSecurity"],
};
define(
  "models.rowSecurity",
  model,
  "Read a model's row security",
  rowSecurityResult,
  "Reads row security settings and rules",
  { modelId: exampleId },
  (_, { modelId }) => api.rowSecurity(modelId),
  admin,
);
define(
  "models.setRowSecurity",
  model.extend(PutRowSecurityRequestSchema.shape),
  "Turn row security on or off, or set open tables",
  {
    ...rowSecurityResult,
    notes: [
      "row_security_overlap lists models that read the same tables; send that list back as acknowledgeOverlap to go ahead.",
      "Any change hides earlier runs' data from everyone but admins.",
    ],
  },
  "Changes which rows non-admins see in every query of the model",
  { modelId: exampleId, enabled: true },
  async ({ qc }, { modelId, ...body }) => {
    const result = await api.setRowSecurity(modelId, body);
    qc.setQueryData(rowSecurityKey(modelId), result);
    await qc.invalidateQueries({ queryKey: ["model", modelId], exact: true });
    return result;
  },
  admin,
);
define(
  "models.setRowRule",
  model.extend({ groupId: id, rule: PutRowRuleRequestSchema }),
  "Give a group a row rule on a model",
  rowSecurityResult,
  "Sets the group's rule: unrestricted, or allowed values or user attributes of model dimensions",
  {
    modelId: exampleId,
    groupId: exampleId,
    rule: { conditions: [{ dimension: "d:retail.main.dim_store.country", values: ["Germany"] }] },
  },
  async ({ qc }, { modelId, groupId, rule }) => {
    const result = await api.setRowRule(modelId, groupId, rule);
    qc.setQueryData(rowSecurityKey(modelId), result);
    return result;
  },
  admin,
);
define(
  "models.deleteRowRule",
  model.extend({ groupId: id }),
  "Remove a group's row rule",
  rowSecurityResult,
  "Removes the rule: members then see rows only through their other groups",
  { modelId: exampleId, groupId: exampleId },
  async ({ qc }, { modelId, groupId }) => {
    const result = await api.deleteRowRule(modelId, groupId);
    qc.setQueryData(rowSecurityKey(modelId), result);
    return result;
  },
  admin,
);
define(
  "models.previewRowAccess",
  model.extend({ userId: id }),
  "Preview a user's rows of a model",
  { description: "The user's scope and effective row filter", schema: RowPreviewResponseSchema },
  "Reads the user's effective row filter",
  { modelId: exampleId, userId: exampleId },
  (_, { modelId, userId }) => api.rowPreview(modelId, userId),
  admin,
);
const columnSecurityResult = {
  description:
    "The source's protected columns with their grants, whether the column still exists, and the models reading its table",
  schema: ColumnSecurityResponseSchema,
  relatedCommands: ["groups.list", "sources.columnSecurity"],
};
define(
  "sources.columnSecurity",
  source,
  "Read a source's column security",
  columnSecurityResult,
  "Reads protected columns and grants",
  { sourceId: exampleId },
  (_, { sourceId }) => api.columnSecurity(sourceId),
  admin,
);
define(
  "sources.setColumnSecurity",
  source.extend(PutColumnSecurityRequestSchema.shape),
  "Protect a source column, or change who may read it",
  {
    ...columnSecurityResult,
    notes: [
      "grants replaces the column's whole list: full shows values, masked shows •••, no grant hides the column; null removes the protection.",
      "Any change hides earlier runs' data from everyone but admins.",
    ],
  },
  "Changes which columns non-admins see in every model over the source",
  {
    sourceId: exampleId,
    schema: "main",
    table: "dim_customer",
    column: "email",
    grants: [{ groupId: exampleId, level: "masked" }],
  },
  async ({ qc }, { sourceId, ...body }) => {
    const result = await api.setColumnSecurity(sourceId, body);
    qc.setQueryData(columnSecurityKey(sourceId), result);
    await qc.invalidateQueries({ queryKey: [...columnSecurityKey(sourceId), "preview"] });
    return result;
  },
  admin,
);
define(
  "sources.previewColumnAccess",
  source.extend({ userId: id }),
  "Preview a user's columns of a source",
  {
    description: "The columns hidden from the user and masked for them",
    schema: ColumnPreviewResponseSchema,
  },
  "Reads the user's effective column access",
  { sourceId: exampleId, userId: exampleId },
  (_, { sourceId, userId }) => api.columnPreview(sourceId, userId),
  admin,
);

define(
  "groups.list",
  noInput,
  "List groups",
  "Groups with member counts; Everyone is built in and matches every user",
  "Reads groups",
  {},
  () => api.listGroups(),
  admin,
);
define(
  "groups.inspect",
  group,
  "Inspect a group",
  "The group and its members",
  "Reads members",
  { groupId: exampleId },
  (_, { groupId }) => api.getGroup(groupId),
  admin,
);
define(
  "groups.create",
  GroupRequestSchema,
  "Create a group",
  "The new group",
  "Creates a group with no members",
  { name: "Finance" },
  ({ qc }, input) => changed(qc, GROUPS_KEY, api.createGroup(input)),
  admin,
);
define(
  "groups.rename",
  group.extend(GroupRequestSchema.shape),
  "Rename a group",
  "The renamed group",
  "Renames the group; Everyone can't be renamed",
  { groupId: exampleId, name: "Finance team" },
  ({ qc }, { groupId, name }) => changed(qc, GROUPS_KEY, api.renameGroup(groupId, { name })),
  admin,
);
define(
  "groups.delete",
  group,
  "Delete a group",
  "Pending decision",
  "Deletes the group, its memberships and grants after confirmation",
  { groupId: exampleId },
  ({ qc }, { groupId }) =>
    confirmDeletion(
      `group:${groupId}`,
      "Delete group?",
      "Members keep their accounts but lose access they had only through this group.",
      async () => {
        await changed(qc, GROUPS_KEY, api.deleteGroup(groupId));
        await qc.invalidateQueries({ queryKey: FOLDERS_KEY });
      },
    ),
  admin,
);
define(
  "groups.addMember",
  group.extend({ userId: id }),
  "Add a user to a group",
  "The group and its members",
  "Gives the user the group's access at their next request",
  { groupId: exampleId, userId: exampleId },
  async ({ qc }, { groupId, userId }) => {
    const detail = await api.addGroupMember(groupId, userId);
    qc.setQueryData(groupKey(groupId), detail);
    await qc.invalidateQueries({ queryKey: GROUPS_KEY, exact: true });
    return detail;
  },
  admin,
);
define(
  "groups.removeMember",
  group.extend({ userId: id }),
  "Remove a user from a group",
  "The group and its members",
  "Takes away access the user had only through this group",
  { groupId: exampleId, userId: exampleId },
  async ({ qc }, { groupId, userId }) => {
    const detail = await api.removeGroupMember(groupId, userId);
    qc.setQueryData(groupKey(groupId), detail);
    await qc.invalidateQueries({ queryKey: GROUPS_KEY, exact: true });
    return detail;
  },
  admin,
);

const attribute = z.strictObject({ attributeId: id });
const attributeNotes = {
  relatedCommands: ["attributes.list", "users.attributes", "models.setRowRule"],
};
define(
  "attributes.list",
  noInput,
  "List user attributes",
  {
    ...attributeNotes,
    description:
      "Attributes with their kind, claim, how many users have values and models using them",
    schema: z.array(UserAttributeSchema),
  },
  "Reads attributes",
  {},
  () => api.listAttributes(),
  admin,
);
define(
  "attributes.create",
  CreateAttributeRequestSchema,
  "Create a user attribute",
  { ...attributeNotes, description: "The new attribute", schema: UserAttributeSchema },
  "Creates an attribute without values; with a claim, single sign-on sets them",
  { name: "Region", kind: "text" },
  ({ qc }, input) => changed(qc, ATTRIBUTES_KEY, api.createAttribute(input)),
  admin,
);
define(
  "attributes.update",
  attribute.extend(UpdateAttributeRequestSchema.shape),
  "Rename or remap a user attribute",
  {
    ...attributeNotes,
    description: "Whether it was saved, or a pending decision when the claim changes",
    schema: z.object({ saved: z.boolean() }),
    notes: ["Changing the claim, or removing it with null, removes every user's values at once."],
  },
  "Renames it, or changes the claim its values come from after confirmation",
  { attributeId: exampleId, name: "Sales region" },
  async ({ qc }, { attributeId, ...body }) => {
    const save = async () => {
      await changed(qc, ATTRIBUTES_KEY, api.updateAttribute(attributeId, body));
      await qc.invalidateQueries({ queryKey: ["users"] });
      await qc.invalidateQueries(rowPreviews);
      return { saved: true };
    };
    const current = (await api.listAttributes()).find((a) => a.id === attributeId);
    if (!current || body.claim === undefined || body.claim === current.claim) return save();
    const { decisions } = requireWorkspace();
    return decisions.run(async (prompt) => {
      const choice = await askToDelete(
        prompt,
        `attribute:${attributeId}`,
        `Change where ${current.name} comes from?`,
        "Every user's values of it are removed now.",
        "Change and remove values",
      );
      return choice === "cancel" ? { saved: false } : save();
    });
  },
  admin,
);
define(
  "attributes.delete",
  attribute,
  "Delete a user attribute",
  "Pending decision",
  "Deletes the attribute and every user's values after confirmation; refused while a rule uses it",
  { attributeId: exampleId },
  ({ qc }, { attributeId }) =>
    confirmDeletion(
      `attribute:${attributeId}`,
      "Delete attribute?",
      "Every user's values of it are deleted too.",
      () => changed(qc, ATTRIBUTES_KEY, api.deleteAttribute(attributeId)),
    ),
  admin,
);
const userAttributeResult = {
  ...attributeNotes,
  description: "Every attribute with the user's values",
  schema: z.array(UserAttributeValuesSchema),
};
define(
  "users.attributes",
  z.strictObject({ userId: id }),
  "Read a user's attribute values",
  userAttributeResult,
  "Reads attribute values",
  { userId: exampleId },
  (_, { userId }) => api.userAttributes(userId),
  admin,
);
define(
  "users.setAttribute",
  z.strictObject({ userId: id, attributeId: id, ...PutAttributeValuesRequestSchema.shape }),
  "Set a user's values of an attribute",
  {
    ...userAttributeResult,
    notes: ["An empty list removes them, which is all a mapped attribute allows."],
  },
  "Changes which rows attribute rules show the user from their next request",
  { userId: exampleId, attributeId: exampleId, values: ["UK"] },
  async ({ qc }, { userId, attributeId, values }) => {
    const result = await api.setUserAttribute(userId, attributeId, { values });
    qc.setQueryData(userAttributesKey(userId), result);
    await qc.invalidateQueries({ queryKey: ATTRIBUTES_KEY });
    await qc.invalidateQueries(rowPreviews);
    return result;
  },
  admin,
);

const destination = z.strictObject({ destinationId: id });
const destinationResult = {
  description: "Destinations, which secrets are set (never their values) and missing settings",
  relatedCommands: ["destinations.create", "schedules.update", "runs.send"],
};
/** A refusal could repeat what was sent: its details go, and so does a message holding a secret. */
async function keepingSecrets<T>(
  body: z.output<typeof DestinationRequestSchema>,
  action: () => Promise<T>,
) {
  try {
    return await action();
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    const secrets =
      body.type === "email"
        ? [body.password]
        : body.type === "slack"
          ? [body.token]
          : [body.address, body.signingSecret];
    throw new CommandError(
      error.code,
      secrets.some((v) => v && error.message.includes(v))
        ? "The destination could not be saved."
        : error.message,
    );
  }
}
define(
  "destinations.list",
  noInput,
  "List delivery destinations",
  {
    ...destinationResult,
    schema: z.object({
      destinations: z.array(DestinationSchema),
      missingSettings: z.array(z.string()),
    }),
    notes: ["Editors get names, types and whether enabled; admins also get settings."],
  },
  "Reads destinations",
  {},
  () => api.listDestinations(),
  editor,
);
define(
  "destinations.create",
  DestinationRequestSchema,
  "Add a delivery destination",
  { ...destinationResult, schema: DestinationSchema },
  "Saves the destination with its secrets encrypted",
  {
    type: "webhook",
    name: "Ops",
    address: "https://example.com/hook",
    signingSecret: "example-signing-secret",
  },
  ({ qc }, input) =>
    keepingSecrets(input, () => changed(qc, DESTINATIONS_KEY, api.createDestination(input))),
  admin,
);
define(
  "destinations.update",
  destination.extend({ destination: DestinationRequestSchema }),
  "Change a delivery destination",
  {
    ...destinationResult,
    schema: DestinationSchema,
    notes: [
      "Secrets left out are kept. A changed server, port, username or address, or weaker TLS, needs them again (secrets_required).",
      "Any change cancels what is still unsent through it.",
    ],
  },
  "Saves the destination; set enabled to false to stop sending",
  {
    destinationId: exampleId,
    destination: { type: "slack", name: "Team", enabled: false },
  },
  ({ qc }, { destinationId, destination: body }) =>
    keepingSecrets(body, () =>
      changed(qc, DESTINATIONS_KEY, api.updateDestination(destinationId, body)),
    ),
  admin,
);
define(
  "destinations.setAccountEmail",
  destination.extend(AccountEmailRequestSchema.shape),
  "Choose the destination for account email",
  {
    ...destinationResult,
    schema: DestinationSchema,
    notes: ["Only one email destination can be chosen; choosing another replaces it."],
  },
  "Password reset links are sent through it, or no longer offered if enabled is false",
  { destinationId: exampleId, enabled: true },
  ({ qc }, { destinationId, enabled }) =>
    changed(qc, DESTINATIONS_KEY, api.setAccountEmail(destinationId, enabled)),
  admin,
);
define(
  "destinations.test",
  destination.extend(TestDestinationRequestSchema.shape),
  "Send a test message",
  {
    description: "Whether it was sent, or a failure category",
    schema: TestDestinationResponseSchema,
    notes: ["Email needs a recipient and Slack a channel; a webhook needs neither."],
  },
  "Sends a message with no report data",
  { destinationId: exampleId, recipient: "user@example.com" },
  (_, { destinationId, ...body }) => api.testDestination(destinationId, body),
  admin,
);
define(
  "destinations.delete",
  destination,
  "Delete a delivery destination",
  "Pending decision",
  "Deletes the destination after confirmation; destination_in_use if schedules use it",
  { destinationId: exampleId },
  ({ qc }, { destinationId }) =>
    confirmDeletion(
      `destination:${destinationId}`,
      "Delete destination?",
      "Its secrets are removed. A destination that schedules use can only be disabled.",
      () => changed(qc, DESTINATIONS_KEY, api.deleteDestination(destinationId)),
    ),
  admin,
);

const auditFilter = z.strictObject(AuditFilterSchema.shape);
define(
  "audit.list",
  auditFilter.extend({
    before: z.string().min(1).max(100).optional(),
    limit: z.number().int().min(1).max(AUDIT_PAGE_MAX).optional(),
  }),
  "List audit entries",
  {
    description: "Entries, newest first, and a cursor when more exist",
    schema: AuditListResponseSchema,
    notes: [
      "Pass next as before for the following page. to is exclusive; from and to are instants.",
      "q matches people's names and emails and item names, literally and ignoring case.",
    ],
    relatedCommands: ["audit.export", "workspace.filterList"],
  },
  "Reads audit entries",
  { kind: "sign_in", outcome: "failure" },
  (_, input) => api.listAudit(input),
  admin,
);
define(
  "audit.export",
  auditFilter,
  "Export audit entries as CSV",
  {
    description: "The downloaded file's name, size and type",
    schema: z.object({ fileName: z.string(), bytes: z.number(), contentType: z.string() }),
    notes: ["audit_export_too_large: narrow the filters. The export is recorded as an entry."],
  },
  "Downloads every matching entry",
  { kind: "access", from: "2026-01-01T00:00:00Z" },
  async ({ qc }, input) => {
    const file = await api.exportAudit(input);
    saveFile(file);
    await qc.invalidateQueries({ queryKey: AUDIT_KEY });
    return { fileName: file.fileName, bytes: file.blob.size, contentType: file.blob.type };
  },
  admin,
);
const usageWindow = z.strictObject({
  days: z
    .union(
      USAGE_WINDOWS.map((w) => z.literal(w)) as [
        z.ZodLiteral<UsageWindow>,
        ...z.ZodLiteral<UsageWindow>[],
      ],
    )
    .optional()
    .describe("Days, today included (UTC): 7, 30, 90 or 365; 30 when omitted"),
});
define(
  "usage.reports",
  usageWindow,
  "List report usage",
  {
    description:
      "Every report's views, runs and last-used times in the window, and whether it is unused",
    schema: ReportUsageResponseSchema,
    notes: [
      "Unused: no views or runs in the window, and created before it began.",
      "Views and queries count from recordingSince; counts never say who.",
    ],
    relatedCommands: ["usage.models", "workspace.openFile"],
  },
  "Reads usage counts",
  { days: 90 },
  (_, input) => api.reportUsage(input.days ?? DEFAULT_USAGE_WINDOW),
  admin,
);
define(
  "usage.models",
  usageWindow,
  "List model usage",
  {
    description:
      "Every model's queries, its reports' views and runs, last use, and whether it is unused",
    schema: ModelUsageResponseSchema,
    notes: ["Unused: no queries and no use of its reports in the window, and created before it."],
    relatedCommands: ["usage.reports", "workspace.openFile"],
  },
  "Reads usage counts",
  { days: 30 },
  (_, input) => api.modelUsage(input.days ?? DEFAULT_USAGE_WINDOW),
  admin,
);
define(
  "queries.status",
  noInput,
  "Read query status",
  {
    description:
      "Query slots on the instance that answered, active queries on all instances, report runs and the result cache",
    schema: QueryStatusSchema,
    relatedCommands: ["queries.list", "workspace.openFile"],
  },
  "Reads query status",
  {},
  () => api.queryStatus(),
  admin,
);
define(
  "queries.list",
  z.strictObject({
    list: z.enum(QUERY_LISTS).describe("active, slowest, failing, reports or models"),
    window: z
      .enum(QUERY_WINDOWS)
      .optional()
      .describe("24h, 7d or 30d; 7d when omitted; ignored for active"),
  }),
  "List queries or query time",
  {
    description:
      "Active queries, the slowest or failing ones in the window with their SQL, or reports or models ranked by query time",
    schema: z.union([QueryRecordsResponseSchema, QueryRankingResponseSchema]),
    notes: [
      "Failing: failed, timed out or lost. Lost queries have no duration.",
      "The reports ranking has one row with no id for queries without a report.",
      "Records never say who ran a query.",
    ],
    relatedCommands: ["queries.status", "queries.cancel", "workspace.openFile"],
  },
  "Reads query records",
  { list: "slowest", window: "24h" },
  (_, input) => {
    const window = input.window ?? DEFAULT_QUERY_WINDOW;
    switch (input.list) {
      case "active":
        return api.activeQueries();
      case "slowest":
      case "failing":
        return api.queryRecords(input.list, window);
      default:
        return api.queryRanking(input.list, window);
    }
  },
  admin,
);
define(
  "queries.cancel",
  z.strictObject({ id: id.describe("Query id, from queries.list") }),
  "Cancel a query",
  {
    description: "Whether it was cancelled",
    schema: z.object({ cancelled: z.boolean() }),
    notes: [
      "Asks for confirmation first, as File › Queries does.",
      "query_finished: the query ended before the cancel.",
    ],
    relatedCommands: ["queries.list"],
  },
  "Stops a waiting or running query after confirmation",
  { id: exampleId },
  async ({ qc }, { id: queryId }) => {
    // Names it when it is listed; the server alone decides whether it has ended (the list is capped).
    const active = await api.activeQueries();
    const q = active.queries.find((x) => x.id === queryId.toLowerCase()) ?? {
      id: queryId,
      modelName: null,
      reportName: null,
    };
    const { decisions } = requireWorkspace();
    return decisions.run(async (prompt) => {
      const choice = await askToCancelQuery(prompt, q);
      if (choice === "cancel") return { cancelled: false };
      try {
        await api.cancelQuery(queryId);
      } catch (e) {
        if (e instanceof ApiError && e.code === "query_finished")
          throw new CommandError("query_finished", "The query already finished.");
        throw e;
      } finally {
        await qc.invalidateQueries({ queryKey: QUERIES_KEY });
      }
      return { cancelled: true };
    });
  },
  admin,
);
define(
  "audit.settings",
  noInput,
  "Read audit log retention",
  { description: "Days entries are kept; null is forever", schema: AuditSettingsSchema },
  "Reads the setting",
  {},
  () => api.auditSettings(),
  admin,
);
define(
  "audit.setRetention",
  z.strictObject({ retentionDays: AuditRetentionSchema }),
  "Set audit log retention",
  "Whether it was saved and the days kept (null is forever), or a pending decision when entries would be kept for less",
  "Saves the setting; entries older than it are deleted for good",
  { retentionDays: 365 },
  async ({ qc }, { retentionDays }) => {
    const { retentionDays: expected } = await api.auditSettings();
    const save = async () => {
      try {
        const saved = await api.saveAuditSettings({ retentionDays, expected });
        qc.setQueryData(AUDIT_SETTINGS_KEY, saved);
        return { saved: true, ...saved };
      } finally {
        await qc.invalidateQueries({ queryKey: AUDIT_KEY });
        await qc.invalidateQueries({ queryKey: AUDIT_SETTINGS_KEY });
      }
    };
    if (!shortensRetention(expected, retentionDays)) return save();
    const { decisions } = requireWorkspace();
    return decisions.run(async (prompt) => {
      const choice = await askToDelete(
        prompt,
        "audit-retention",
        "Delete older entries?",
        `Entries older than ${retentionText(retentionDays)} will be deleted for good, within the hour and from then on. This can’t be undone.`,
        "Delete older entries",
      );
      return choice === "cancel" ? { saved: false, retentionDays: expected } : save();
    });
  },
  admin,
);

const revision = report.extend({ revision: z.number().int().min(1) });
define(
  "reports.revisions",
  report,
  "List a report's kept revisions",
  {
    description:
      "Revisions newest first, with author, time and which is current, and how many are kept",
    schema: ReportRevisionListSchema,
    relatedCommands: ["reports.compareRevision", "reports.restoreRevision"],
  },
  "Reads the history of a report you can edit",
  { reportId: exampleId },
  (_ctx, { reportId }) => api.reportRevisions(reportId),
  editor,
);
define(
  "reports.compareRevision",
  revision,
  "Compare a revision with the current one",
  {
    description:
      "What changed since that revision: name, tabs, blocks, filters, prompts, calculations and settings",
    schema: z.object({
      revision: z.number().int(),
      currentRevision: z.number().int(),
      changes: z.array(
        z.object({
          kind: z.enum(["added", "removed", "changed"]),
          area: z.string(),
          label: z.string(),
          detail: z.string().optional(),
        }),
      ),
    }),
    relatedCommands: ["reports.revisions", "reports.restoreRevision"],
  },
  "Reads both revisions",
  { reportId: exampleId, revision: 2 },
  async (_ctx, { reportId, revision: n }) => {
    const [past, current] = await Promise.all([
      api.reportRevision(reportId, n),
      api.getReport(reportId),
    ]);
    const model = await api.getModel(current.model.id);
    return {
      revision: n,
      currentRevision: current.revision,
      changes: compareRevisions(
        past,
        current,
        revisionFieldLabel(model.version.definition, past.definition, current.definition),
      ),
    };
  },
  editor,
);
define(
  "reports.restoreRevision",
  revision,
  "Restore a kept revision",
  {
    description:
      "Whether it was restored and the report at its new revision, or a pending decision",
    schema: z.object({ restored: z.boolean(), report: ReportDetailSchema.optional() }),
    relatedCommands: ["reports.revisions", "reports.compareRevision"],
    notes: [
      "Saves that revision's name, description and definition as a new revision, after the user confirms; the current one stays in the history.",
      "Fails with unsaved_changes while the report is open with unsaved edits.",
    ],
  },
  "Saves the revision as the report's new current revision",
  { reportId: exampleId, revision: 2 },
  async ({ qc }, { reportId, revision: n }) => {
    const { ws, decisions } = requireWorkspace();
    if (hasUnsavedEdits(ws, reportId)) throw new CommandError("unsaved_changes", UNSAVED_RESTORE);
    const current = await api.getReport(reportId);
    return decisions.run(async (prompt) => {
      const choice = await prompt({
        target: `report-revision:${reportId}`,
        title: `Restore revision ${n}?`,
        detail: `It is saved as revision ${current.revision + 1}. Revision ${current.revision} stays in the history.`,
        choices: [
          { id: "cancel", label: "Cancel" },
          { id: "restore", label: "Restore" },
        ],
      });
      if (choice === "cancel") return { restored: false };
      if (hasUnsavedEdits(ws, reportId)) throw new CommandError("unsaved_changes", UNSAVED_RESTORE);
      return { restored: true, report: await restoreRevision(qc, reportId, n, current.revision) };
    });
  },
  editor,
);

// Any script in the page can call commands, so none creates a share link or returns an address.
const shareLinksResult = {
  description:
    "Links with name, group (null when you aren't in it), creator, expiry, last view and whether each works; never their addresses",
  schema: z.array(ShareLinkSchema),
  relatedCommands: ["reports.revokeShareLink", "shareLinks.settings"],
};
define(
  "reports.shareLinks",
  report,
  "List a report's share links",
  shareLinksResult,
  "Reads the links of a report you can edit",
  { reportId: exampleId },
  async (_ctx, { reportId }) => (await api.reportShareLinks(reportId)).links,
  editor,
);
define(
  "reports.revokeShareLink",
  z.strictObject({ shareLinkId: id }),
  "Revoke a share link",
  "No value",
  "The link stops working at once, for everyone who has it",
  { shareLinkId: exampleId },
  async ({ qc }, { shareLinkId }) => {
    try {
      await api.revokeShareLink(shareLinkId);
    } finally {
      await qc.invalidateQueries({ queryKey: SHARE_LINKS_KEY });
    }
  },
  editor,
);
define(
  "shareLinks.list",
  noInput,
  "List all share links",
  shareLinksResult,
  "Reads every report's links",
  {},
  () => api.listShareLinks(),
  admin,
);
define(
  "shareLinks.settings",
  noInput,
  "Read whether share links are on",
  { description: "Whether share links are on", schema: ShareSettingsSchema },
  "Reads the setting",
  {},
  () => api.shareSettings(),
);
define(
  "shareLinks.setSettings",
  ShareSettingsSchema.strict(),
  "Turn share links on or off",
  "Whether it was saved and the setting, or a pending decision",
  "Turning them off stops every link; turning them on lets editors show data to anyone with a link",
  { enabled: false },
  async ({ qc }, { enabled }) => {
    const now = await api.shareSettings();
    if (now.enabled === enabled) return { saved: false, ...now };
    const { title, detail, label } = SETTING_CONFIRM[enabled ? "on" : "off"];
    const { decisions } = requireWorkspace();
    return decisions.run(async (prompt) => {
      const choice = await askToDelete(prompt, "share-settings", title, detail, label);
      if (choice === "cancel") return { saved: false, ...now };
      try {
        const saved = await api.saveShareSettings({ enabled });
        qc.setQueryData(SHARE_SETTINGS_KEY, saved);
        return { saved: true, ...saved };
      } finally {
        await qc.invalidateQueries({ queryKey: SHARE_LINKS_KEY });
      }
    });
  },
  admin,
);

// Any script in the page can call commands, so none creates an app, rotates its secret or returns one.
const embedAppsResult = {
  description:
    "Embedding apps with name, allowed origins, groups and last use; never their secrets",
  schema: z.array(EmbedAppSchema),
  relatedCommands: ["embedding.update", "embedding.delete"],
};
define(
  "embedding.list",
  noInput,
  "List embedding apps",
  embedAppsResult,
  "Reads every embedding app",
  {},
  () => api.embedApps(),
  admin,
);
define(
  "embedding.update",
  z.strictObject({ appId: id }).extend(UpdateEmbedAppRequestSchema.shape),
  "Change an embedding app's name, allowed origins or groups",
  { description: "The app as saved", schema: EmbedAppSchema },
  "Changes which sites may frame its reports, and which groups its tokens may use, from the next view",
  { appId: exampleId, origins: ["https://portal.example.com"] },
  async ({ qc }, { appId, ...body }) => {
    try {
      return await api.updateEmbedApp(appId, body);
    } finally {
      await qc.invalidateQueries({ queryKey: EMBED_APPS_KEY });
    }
  },
  admin,
);
define(
  "embedding.delete",
  z.strictObject({ appId: id }),
  "Delete an embedding app",
  "Whether it was deleted, or a pending decision",
  "Every embed of the app stops at once",
  { appId: exampleId },
  async ({ qc }, { appId }) => {
    const apps = await api.embedApps();
    const app = apps.find((a) => a.id === appId.toLowerCase());
    if (!app) throw new CommandError("not_found", "No embedding app has this id.");
    const { decisions } = requireWorkspace();
    return decisions.run(async (prompt) => {
      const choice = await askToDelete(
        prompt,
        `embed-app:${app.id}`,
        `Delete ${app.name}?`,
        EMBED_DELETE_DETAIL,
        "Delete app",
      );
      if (choice === "cancel") return { deleted: false };
      try {
        await api.deleteEmbedApp(app.id);
        return { deleted: true };
      } finally {
        await qc.invalidateQueries({ queryKey: EMBED_APPS_KEY });
      }
    });
  },
  admin,
);

const deliveriesResult = {
  description: "The run's deliveries: target, status, reason and attempts",
  schema: z.array(DeliverySchema),
  relatedCommands: ["runs.send", "runs.deliveries", "runs.retryDelivery"],
};
const deliveriesKey = (runId: string) => [...RUNS_KEY, "detail", runId, "deliveries"] as const;
define(
  "runs.send",
  run.extend({ delivery: SendRunRequestSchema }),
  "Send a run",
  {
    ...deliveriesResult,
    notes: ["Files use your access. Recipients who may not read the run get a link only."],
  },
  "Queues the run's message to each target",
  { runId: exampleId, delivery: { destinationId: exampleId, recipients: ["user@example.com"] } },
  ({ qc }, { runId, delivery }) => changed(qc, deliveriesKey(runId), api.sendRun(runId, delivery)),
  editor,
);
define(
  "runs.deliveries",
  run,
  "Read a run's delivery history",
  deliveriesResult,
  "Reads delivery history",
  { runId: exampleId },
  (_, { runId }) => api.listDeliveries(runId),
  editor,
);
define(
  "runs.retryDelivery",
  run.extend({ deliveryId: id }),
  "Retry a failed delivery",
  deliveriesResult,
  "Queues the delivery again; every check runs again",
  { runId: exampleId, deliveryId: exampleId },
  async ({ qc }, { runId, deliveryId }) => {
    if (!(await api.listDeliveries(runId)).some((d) => d.id === deliveryId))
      throw new CommandError("not_found", "The delivery isn't one of this run's.");
    return changed(qc, deliveriesKey(runId), api.retryDelivery(deliveryId));
  },
  editor,
);
