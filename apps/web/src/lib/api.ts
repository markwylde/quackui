import type { DeleteUserRequest } from "@quackui/shared";
import {
  type AcknowledgeOverlap,
  AggregateListSchema,
  AggregateSchema,
  type ApplyImportRequest,
  AskAvailabilitySchema,
  AskResponseSchema,
  AttributeListResponseSchema,
  AttributeResponseSchema,
  type AuditFilter,
  AuditListResponseSchema,
  AuditSettingsSchema,
  type AuthOptionsResponse,
  AuthOptionsResponseSchema,
  CHART_WRITE_VERSION,
  type ChangePasswordRequest,
  CLIENT_WRITE_FEATURES,
  ColumnPreviewResponseSchema,
  ColumnSecurityResponseSchema,
  type CreateAggregateRequest,
  type CreateAttributeRequest,
  type CreateEmbedAppRequest,
  type CreateFolderRequest,
  type CreateModelRequest,
  type CreatePostgresSourceRequest,
  type CreateReportRequest,
  type CreateShareLinkRequest,
  CreateShareLinkResponseSchema,
  type CreateTokenRequest,
  CreateTokenResponseSchema,
  type CreateUserRequest,
  type CsvSettings,
  DeliveryListResponseSchema,
  DestinationListResponseSchema,
  type DestinationRequest,
  DestinationResponseSchema,
  type DraftRequest,
  DraftResponseSchema,
  decodeExportNotices,
  defaultDefinition,
  EmbedAppListResponseSchema,
  EmbedAppResponseSchema,
  EmbedAppSecretResponseSchema,
  type EmbedViewRequest,
  EXPORT_NOTICES_HEADER,
  type ExportDefinitionsRequest,
  type ExportNotice,
  FolderGrantsResponseSchema,
  FolderListResponseSchema,
  FolderResponseSchema,
  type ForgotPasswordRequest,
  GroupDetailResponseSchema,
  GroupListResponseSchema,
  type GroupRequest,
  type HealthResponse,
  HealthResponseSchema,
  ImportPlanSchema,
  ImportResultSchema,
  type LoginRequest,
  MeResponseSchema,
  ModelDetailResponseSchema,
  ModelGrantsResponseSchema,
  ModelListResponseSchema,
  ModelUsageResponseSchema,
  ModelVersionSchema,
  type OidcLinkRequest,
  OidcLinkResponseSchema,
  PASSWORD_CHANGE_REQUIRED,
  type PreviewImportRequest,
  PrivateFolderListResponseSchema,
  type Problem,
  type PutAttributeValuesRequest,
  type PutAuditSettingsRequest,
  type PutColumnSecurityRequest,
  type PutFolderGrantsRequest,
  type PutRowRuleRequest,
  type PutRowSecurityRequest,
  type QueryBatchRequest,
  QueryBatchResponseSchema,
  QueryRankingResponseSchema,
  QueryRecordsResponseSchema,
  QueryResultSchema,
  type QuerySpecInput,
  QueryStatusSchema,
  type QueryWindow,
  type RefreshModelRequest,
  RefreshModelResponseSchema,
  type ReportExportRequest,
  type ReportImage,
  ReportImageResponseSchema,
  ReportListResponseSchema,
  ReportResponseSchema,
  ReportRevisionListSchema,
  ReportRevisionResponseSchema,
  ReportShareLinksResponseSchema,
  ReportUsageResponseSchema,
  type ResetByLinkRequest,
  RowPreviewResponseSchema,
  RowSecurityResponseSchema,
  type RunAnswers,
  type RunExportRequest,
  RunListResponseSchema,
  RunResponseSchema,
  RunResultsResponseSchema,
  type RunStatus,
  ScheduleListResponseSchema,
  SchedulePreviewResponseSchema,
  type ScheduleRequest,
  ScheduleResponseSchema,
  type SendRunRequest,
  type SetReportTagsRequest,
  ShareLinkListResponseSchema,
  type ShareSettings,
  ShareSettingsSchema,
  type ShareViewRequest,
  ShareViewSchema,
  SourceDetailResponseSchema,
  SourceListResponseSchema,
  SourceResponseSchema,
  SqlPreviewSchema,
  type TestDestinationRequest,
  TestDestinationResponseSchema,
  type TestPostgresConnectionRequest,
  TestPostgresConnectionResponseSchema,
  TokenListResponseSchema,
  type UpdateAggregateRequest,
  type UpdateAttributeRequest,
  type UpdateEmbedAppRequest,
  type UpdateFolderRequest,
  type UpdateModelRequest,
  type UpdatePostgresSourceRequest,
  type UpdateReportRequest,
  type UpdateUserRequest,
  type UploadSourceResponse,
  UploadSourceResponseSchema,
  type UsageWindow,
  type User,
  UserAttributesResponseSchema,
  type UserDeletionSummary,
  UserDeletionSummarySchema,
  UserListResponseSchema,
  UserResponseSchema,
  VersionListResponseSchema,
} from "@quackui/shared";
import type { z } from "zod";
import { browserTimeZone } from "@/components/report/periods";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }

  /** Model validation problems sent by the server, if any. */
  get problems(): Problem[] {
    const d = this.details as { problems?: Problem[] } | undefined;
    return Array.isArray(d?.problems) ? d.problems : [];
  }
}

/** Raised for any 401 so the app can send the user to the login page. */
export const UNAUTHORIZED_EVENT = "quackui:unauthorized";
/** Raised when the server says this session must change its password first. */
export const PASSWORD_CHANGE_EVENT = "quackui:password-change";

async function request<S extends z.ZodType>(
  path: string,
  schema: S | null,
  init: { method?: string; body?: unknown; silent401?: boolean; signal?: AbortSignal } = {},
): Promise<z.infer<S>> {
  const res = await fetch(path, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    credentials: "same-origin",
    headers: init.body === undefined ? undefined : { "content-type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: init.signal,
  });
  if (!res.ok) throw await responseError(res, init.silent401);
  if (!schema || res.status === 204) return undefined as z.infer<S>;
  return schema.parse(await res.json());
}

/** The `ApiError` for a failed response (`{error: {code, message, details}}`). */
async function responseError(res: Response, silent401 = false): Promise<ApiError> {
  let code = "error";
  let message = `Request failed (${res.status})`;
  let details: unknown;
  try {
    const body = (await res.json()) as {
      error?: { code?: string; message?: string; details?: unknown };
    };
    code = body.error?.code ?? code;
    message = body.error?.message ?? message;
    details = body.error?.details;
  } catch {
    // non-JSON error body
  }
  // A busy server says when to try again.
  const retry = Number(res.headers.get("retry-after"));
  if (Number.isFinite(retry) && retry > 0)
    details = { ...(typeof details === "object" && details ? details : {}), retryAfter: retry };
  if (res.status === 401 && !silent401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  if (code === PASSWORD_CHANGE_REQUIRED) window.dispatchEvent(new Event(PASSWORD_CHANGE_EVENT));
  return new ApiError(res.status, code, message, details);
}

/** A file the API produced: its bytes, the name it gave and any warnings. */
export type ExportedFile = { blob: Blob; fileName: string; notices: ExportNotice[] };

/** The file name from a `Content-Disposition` header, preferring the UTF-8 `filename*`. */
export function dispositionFileName(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(header);
  if (star?.[1]) {
    try {
      return decodeURIComponent(star[1].trim().replace(/^"|"$/g, ""));
    } catch {
      // fall through to the ASCII name
    }
  }
  const plain = /filename\s*=\s*("([^"]*)"|[^;]+)/.exec(header);
  const name = plain?.[2] ?? plain?.[1]?.trim();
  return name || fallback;
}

async function exportFile(
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<ExportedFile> {
  const res = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw await responseError(res);
  const format = (body as { format?: string }).format ?? "file";
  return {
    blob: await res.blob(),
    fileName: dispositionFileName(res.headers.get("content-disposition"), `export.${format}`),
    notices: decodeExportNotices(res.headers.get(EXPORT_NOTICES_HEADER)),
  };
}

export const MODEL_VERSION = ModelVersionSchema;

/** Where the browser goes to sign in with single sign-on, returning to `next` afterwards. */
export const ssoStartUrl = (next: string) =>
  `/api/auth/oidc/start?next=${encodeURIComponent(next)}`;

export const api = {
  health: (): Promise<HealthResponse> => request("/api/health", HealthResponseSchema),
  me: async (): Promise<User | null> => {
    try {
      return (await request("/api/auth/me", MeResponseSchema, { silent401: true })).user;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return null;
      throw e;
    }
  },
  login: async (body: LoginRequest): Promise<User> =>
    (await request("/api/auth/login", MeResponseSchema, { body, silent401: true })).user,
  logout: () => request("/api/auth/logout", null, { method: "POST" }),
  authOptions: (): Promise<AuthOptionsResponse> =>
    request("/api/auth/options", AuthOptionsResponseSchema, { silent401: true }),
  forgotPassword: (body: ForgotPasswordRequest) =>
    request("/api/auth/forgot-password", null, { body }),
  resetByLink: (body: ResetByLinkRequest) => request("/api/auth/reset-password", null, { body }),
  /** Start linking single sign-on; resolves to the provider URL to open. */
  linkSso: async (body: OidcLinkRequest): Promise<string> =>
    (await request("/api/auth/oidc/link", OidcLinkResponseSchema, { body })).url,
  changePassword: async (body: ChangePasswordRequest): Promise<User> =>
    (await request("/api/auth/password", UserResponseSchema, { body })).user,
  listUsers: async (): Promise<User[]> =>
    (await request("/api/users", UserListResponseSchema)).users,
  createUser: async (body: CreateUserRequest): Promise<User> =>
    (await request("/api/users", UserResponseSchema, { body })).user,
  updateUser: async (id: string, body: UpdateUserRequest): Promise<User> =>
    (await request(`/api/users/${id}`, UserResponseSchema, { method: "PATCH", body })).user,
  resetPassword: async (id: string, password: string): Promise<User> =>
    (await request(`/api/users/${id}/password`, UserResponseSchema, { body: { password } })).user,
  userDeletion: (id: string): Promise<UserDeletionSummary> =>
    request(`/api/users/${id}/deletion`, UserDeletionSummarySchema),
  deleteUser: (id: string, body: DeleteUserRequest) =>
    request(`/api/users/${id}`, null, { method: "DELETE", body }),

  listTokens: async () => (await request("/api/tokens", TokenListResponseSchema)).tokens,
  /** The only response holding the token itself; don't cache it. */
  createToken: (body: CreateTokenRequest) =>
    request("/api/tokens", CreateTokenResponseSchema, { body }),
  revokeToken: (id: string) => request(`/api/tokens/${id}`, null, { method: "DELETE" }),
  /** The share page's only request; it never signs anyone out. */
  viewShareLink: (body: ShareViewRequest, signal?: AbortSignal) =>
    request("/api/share/view", ShareViewSchema, { body, signal, silent401: true }),
  reportShareLinks: (reportId: string) =>
    request(`/api/reports/${reportId}/share-links`, ReportShareLinksResponseSchema),
  createShareLink: (reportId: string, body: CreateShareLinkRequest) =>
    request(`/api/reports/${reportId}/share-links`, CreateShareLinkResponseSchema, { body }),
  listShareLinks: async () =>
    (await request("/api/share-links", ShareLinkListResponseSchema)).links,
  revokeShareLink: (id: string) => request(`/api/share-links/${id}`, null, { method: "DELETE" }),
  shareSettings: () => request("/api/share-settings", ShareSettingsSchema),
  /** The embed page's only request; it never signs anyone out. */
  viewEmbed: (body: EmbedViewRequest, signal?: AbortSignal) =>
    request("/api/embed/view", ShareViewSchema, { body, signal, silent401: true }),
  embedApps: async () => (await request("/api/embed/apps", EmbedAppListResponseSchema)).apps,
  createEmbedApp: (body: CreateEmbedAppRequest) =>
    request("/api/embed/apps", EmbedAppSecretResponseSchema, { body }),
  updateEmbedApp: async (id: string, body: UpdateEmbedAppRequest) =>
    (
      await request(`/api/embed/apps/${id}`, EmbedAppResponseSchema, {
        method: "PATCH",
        body,
      })
    ).app,
  rotateEmbedApp: (id: string) =>
    request(`/api/embed/apps/${id}/rotate`, EmbedAppSecretResponseSchema, { method: "POST" }),
  deleteEmbedApp: (id: string) => request(`/api/embed/apps/${id}`, null, { method: "DELETE" }),
  saveShareSettings: (body: ShareSettings) =>
    request("/api/share-settings", ShareSettingsSchema, { method: "PUT", body }),
  listUserTokens: async (userId: string) =>
    (await request(`/api/users/${userId}/tokens`, TokenListResponseSchema)).tokens,
  revokeUserToken: (userId: string, id: string) =>
    request(`/api/users/${userId}/tokens/${id}`, null, { method: "DELETE" }),

  listSources: () => request("/api/sources", SourceListResponseSchema),
  getSource: (id: string) => request(`/api/sources/${id}`, SourceDetailResponseSchema),
  scanSources: () => request("/api/sources/scan", null, { method: "POST" }),
  deleteSource: (id: string) => request(`/api/sources/${id}`, null, { method: "DELETE" }),
  saveCsvSettings: (id: string, settings: CsvSettings) =>
    request(`/api/sources/${id}/csv-settings`, SourceResponseSchema, {
      method: "PUT",
      body: { settings },
    }),
  uploadSource,
  createPostgresSource: (body: CreatePostgresSourceRequest) =>
    request("/api/sources/postgres", UploadSourceResponseSchema, { body }),
  updatePostgresSource: (id: string, body: UpdatePostgresSourceRequest) =>
    request(`/api/sources/${id}/postgres`, UploadSourceResponseSchema, { method: "PUT", body }),
  testPostgresConnection: (body: TestPostgresConnectionRequest) =>
    request("/api/sources/postgres/test", TestPostgresConnectionResponseSchema, { body }),

  draftModel: (body: DraftRequest) => request("/api/models/draft", DraftResponseSchema, { body }),
  refreshModel: (body: RefreshModelRequest) =>
    request("/api/models/refresh", RefreshModelResponseSchema, { body }),
  listModels: async () => (await request("/api/models", ModelListResponseSchema)).models,
  getModel: (id: string) => request(`/api/models/${id}`, ModelDetailResponseSchema),
  askAvailability: () => request("/api/ask", AskAvailabilitySchema),
  ask: (modelId: string, question: string, signal?: AbortSignal) =>
    request(`/api/models/${modelId}/ask`, AskResponseSchema, { body: { question }, signal }),
  modelVersions: async (id: string) =>
    (await request(`/api/models/${id}/versions`, VersionListResponseSchema)).versions,
  // Saves declare what this client understands, so it can't drop calculations it can't show.
  createModel: (body: CreateModelRequest) =>
    request("/api/models", ModelDetailResponseSchema, {
      body: { writeFeatures: CLIENT_WRITE_FEATURES, ...body },
    }),
  updateModel: (id: string, body: UpdateModelRequest) =>
    request(`/api/models/${id}`, ModelDetailResponseSchema, {
      method: "PUT",
      body: { writeFeatures: CLIENT_WRITE_FEATURES, ...body },
    }),
  deleteModel: (id: string) => request(`/api/models/${id}`, null, { method: "DELETE" }),

  runQuery: (
    modelId: string,
    spec: QuerySpecInput,
    opts: { cache?: "use" | "refresh"; signal?: AbortSignal; reportId?: string } = {},
  ) =>
    request(`/api/models/${modelId}/query`, QueryResultSchema, {
      // The report the query is for, so File › Queries can attribute it (admin-slow-queries).
      body: {
        spec,
        cache: opts.cache ?? "use",
        ...(opts.reportId ? { reportId: opts.reportId } : {}),
      },
      signal: opts.signal,
    }),
  runQueryBatch: (modelId: string, body: QueryBatchRequest, signal: AbortSignal) =>
    request(`/api/models/${modelId}/query/batch`, QueryBatchResponseSchema, { body, signal }),
  listReports: async () => (await request("/api/reports", ReportListResponseSchema)).reports,
  /** Reports directly in one folder. */
  listFolderReports: async (folderId: string) =>
    (
      await request(
        `/api/reports?folderId=${encodeURIComponent(folderId)}`,
        ReportListResponseSchema,
      )
    ).reports,
  /** Reports whose name, description, tags or contents hold every word, with where they matched. */
  searchReports: async (q: string, opts: { folderId?: string; signal?: AbortSignal } = {}) => {
    const params = new URLSearchParams({ q });
    if (opts.folderId) params.set("folderId", opts.folderId);
    return (
      await request(`/api/reports?${params}`, ReportListResponseSchema, { signal: opts.signal })
    ).reports;
  },
  /** Replaces a report's tags; they are not part of its revisions. */
  setReportTags: async (id: string, tags: string[], expected?: string[]) =>
    (
      await request(`/api/reports/${id}/tags`, ReportResponseSchema, {
        method: "PUT",
        body: { tags, ...(expected && { expected }) } satisfies SetReportTagsRequest,
      })
    ).report,
  /** Marks or unmarks a report as the caller's favourite. */
  setFavourite: async (id: string, favourite: boolean) => {
    await request(`/api/reports/${id}/favourite`, null, { method: favourite ? "PUT" : "DELETE" });
  },
  getReport: async (id: string) =>
    (await request(`/api/reports/${id}`, ReportResponseSchema)).report,
  /** One of a report's uploaded images, as bytes. */
  reportImage: async (reportId: string, imageId: string): Promise<Blob> => {
    const res = await fetch(
      `/api/reports/${encodeURIComponent(reportId)}/images/${encodeURIComponent(imageId)}`,
      { credentials: "same-origin" },
    );
    if (!res.ok) throw await responseError(res);
    return res.blob();
  },
  /** Stores an image in a report, for its image blocks. */
  uploadReportImage: async (reportId: string, file: Blob): Promise<ReportImage> => {
    const body = new FormData();
    body.append("file", file);
    const res = await fetch(`/api/reports/${encodeURIComponent(reportId)}/images`, {
      method: "POST",
      credentials: "same-origin",
      body,
    });
    if (!res.ok) throw await responseError(res);
    return ReportImageResponseSchema.parse(await res.json()).image;
  },
  createReport: async (body: CreateReportRequest) =>
    (
      await request("/api/reports", ReportResponseSchema, {
        body: {
          // A new report resolves periods in the editor's own zone until they change it.
          definition: { ...defaultDefinition(), timeZone: browserTimeZone() },
          ...body,
          chartWriteVersion: CHART_WRITE_VERSION,
          writeFeatures: CLIENT_WRITE_FEATURES,
        },
      })
    ).report,
  updateReport: async (id: string, body: UpdateReportRequest) =>
    (
      await request(`/api/reports/${id}`, ReportResponseSchema, {
        method: "PUT",
        body: {
          ...body,
          chartWriteVersion: CHART_WRITE_VERSION,
          writeFeatures: CLIENT_WRITE_FEATURES,
        },
      })
    ).report,
  deleteReport: (id: string) => request(`/api/reports/${id}`, null, { method: "DELETE" }),
  /** Without a folder, the copy goes to the original's folder if editable, else My reports. */
  duplicateReport: async (id: string, folderId?: string) =>
    (
      await request(`/api/reports/${id}/duplicate`, ReportResponseSchema, {
        method: "POST",
        ...(folderId ? { body: { folderId } } : {}),
      })
    ).report,
  reportRevisions: (id: string) =>
    request(`/api/reports/${id}/revisions`, ReportRevisionListSchema),
  reportRevision: async (id: string, revision: number) =>
    (await request(`/api/reports/${id}/revisions/${revision}`, ReportRevisionResponseSchema))
      .revision,
  /** Saves a kept revision as a new one, given the current revision the caller saw. */
  restoreReportRevision: async (id: string, revision: number, baseRevision: number) =>
    (
      await request(`/api/reports/${id}/revisions/${revision}/restore`, ReportResponseSchema, {
        body: { baseRevision },
      })
    ).report,
  moveReport: async (id: string, folderId: string) =>
    (await request(`/api/reports/${id}/move`, ReportResponseSchema, { body: { folderId } })).report,

  listFolders: async () => (await request("/api/folders", FolderListResponseSchema)).folders,
  listPrivateFolders: async () =>
    (await request("/api/folders/private", PrivateFolderListResponseSchema)).folders,
  getFolder: async (id: string) =>
    (await request(`/api/folders/${id}`, FolderResponseSchema)).folder,
  createFolder: async (body: CreateFolderRequest) =>
    (await request("/api/folders", FolderResponseSchema, { body })).folder,
  updateFolder: async (id: string, body: UpdateFolderRequest) =>
    (await request(`/api/folders/${id}`, FolderResponseSchema, { method: "PATCH", body })).folder,
  deleteFolder: (id: string) => request(`/api/folders/${id}`, null, { method: "DELETE" }),
  folderGrants: (id: string) => request(`/api/folders/${id}/grants`, FolderGrantsResponseSchema),
  setFolderGrants: (id: string, body: PutFolderGrantsRequest) =>
    request(`/api/folders/${id}/grants`, FolderGrantsResponseSchema, { method: "PUT", body }),
  modelGrants: async (id: string) =>
    (await request(`/api/models/${id}/grants`, ModelGrantsResponseSchema)).grants,
  setModelGrants: async (id: string, groupIds: string[], acknowledgeOverlap?: AcknowledgeOverlap) =>
    (
      await request(`/api/models/${id}/grants`, ModelGrantsResponseSchema, {
        method: "PUT",
        body: { groupIds, ...(acknowledgeOverlap ? { acknowledgeOverlap } : {}) },
      })
    ).grants,
  listAggregates: async (modelId: string) =>
    (await request(`/api/models/${modelId}/aggregates`, AggregateListSchema)).aggregates,
  createAggregate: (
    modelId: string,
    body: Omit<CreateAggregateRequest, "enabled" | "autoRefresh"> &
      Partial<Pick<CreateAggregateRequest, "enabled" | "autoRefresh">>,
  ) => request(`/api/models/${modelId}/aggregates`, AggregateSchema, { body }),
  updateAggregate: (modelId: string, id: string, body: UpdateAggregateRequest) =>
    request(`/api/models/${modelId}/aggregates/${id}`, AggregateSchema, { method: "PUT", body }),
  deleteAggregate: (modelId: string, id: string) =>
    request(`/api/models/${modelId}/aggregates/${id}`, null, { method: "DELETE" }),
  refreshAggregate: (modelId: string, id: string) =>
    request(`/api/models/${modelId}/aggregates/${id}/refresh`, AggregateSchema, { method: "POST" }),
  rowSecurity: (id: string) => request(`/api/models/${id}/row-security`, RowSecurityResponseSchema),
  setRowSecurity: (id: string, body: PutRowSecurityRequest) =>
    request(`/api/models/${id}/row-security`, RowSecurityResponseSchema, { method: "PUT", body }),
  setRowRule: (id: string, groupId: string, body: PutRowRuleRequest) =>
    request(`/api/models/${id}/row-rules/${groupId}`, RowSecurityResponseSchema, {
      method: "PUT",
      body,
    }),
  deleteRowRule: (id: string, groupId: string) =>
    request(`/api/models/${id}/row-rules/${groupId}`, RowSecurityResponseSchema, {
      method: "DELETE",
    }),
  rowPreview: (id: string, userId: string) =>
    request(
      `/api/models/${id}/row-security/preview?userId=${encodeURIComponent(userId)}`,
      RowPreviewResponseSchema,
    ),
  columnSecurity: (sourceId: string) =>
    request(`/api/sources/${sourceId}/column-security`, ColumnSecurityResponseSchema),
  setColumnSecurity: (sourceId: string, body: PutColumnSecurityRequest) =>
    request(`/api/sources/${sourceId}/column-security`, ColumnSecurityResponseSchema, {
      method: "PUT",
      body,
    }),
  columnPreview: (sourceId: string, userId: string) =>
    request(
      `/api/sources/${sourceId}/column-security/preview?userId=${encodeURIComponent(userId)}`,
      ColumnPreviewResponseSchema,
    ),

  listGroups: async () => (await request("/api/groups", GroupListResponseSchema)).groups,
  getGroup: (id: string) => request(`/api/groups/${id}`, GroupDetailResponseSchema),
  createGroup: async (body: GroupRequest) =>
    (await request("/api/groups", GroupDetailResponseSchema.pick({ group: true }), { body })).group,
  renameGroup: async (id: string, body: GroupRequest) =>
    (
      await request(`/api/groups/${id}`, GroupDetailResponseSchema.pick({ group: true }), {
        method: "PATCH",
        body,
      })
    ).group,
  deleteGroup: (id: string) => request(`/api/groups/${id}`, null, { method: "DELETE" }),
  addGroupMember: (id: string, userId: string) =>
    request(`/api/groups/${id}/members`, GroupDetailResponseSchema, { body: { userId } }),
  removeGroupMember: (id: string, userId: string) =>
    request(`/api/groups/${id}/members/${userId}`, GroupDetailResponseSchema, {
      method: "DELETE",
    }),

  listAttributes: async () =>
    (await request("/api/attributes", AttributeListResponseSchema)).attributes,
  createAttribute: async (body: CreateAttributeRequest) =>
    (await request("/api/attributes", AttributeResponseSchema, { body })).attribute,
  updateAttribute: async (id: string, body: UpdateAttributeRequest) =>
    (await request(`/api/attributes/${id}`, AttributeResponseSchema, { method: "PATCH", body }))
      .attribute,
  deleteAttribute: (id: string) => request(`/api/attributes/${id}`, null, { method: "DELETE" }),
  userAttributes: async (userId: string) =>
    (await request(`/api/users/${userId}/attributes`, UserAttributesResponseSchema)).attributes,
  setUserAttribute: async (userId: string, attributeId: string, body: PutAttributeValuesRequest) =>
    (
      await request(
        `/api/users/${userId}/attributes/${attributeId}`,
        UserAttributesResponseSchema,
        {
          method: "PUT",
          body,
        },
      )
    ).attributes,

  previewQuery: (modelId: string, spec: QuerySpecInput) =>
    request(`/api/models/${modelId}/query/sql`, SqlPreviewSchema, { body: { spec } }),

  startRun: async (reportId: string, answers: RunAnswers) =>
    (await request(`/api/reports/${reportId}/runs`, RunResponseSchema, { body: { answers } })).run,
  listRuns: (
    q: { reportId?: string; status?: RunStatus; before?: string; limit?: number } = {},
  ) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== "") p.set(k, String(v));
    const qs = p.toString();
    return request(`/api/runs${qs ? `?${qs}` : ""}`, RunListResponseSchema);
  },
  getRun: async (id: string) => (await request(`/api/runs/${id}`, RunResponseSchema)).run,
  getRunResults: async (id: string) =>
    (await request(`/api/runs/${id}/results`, RunResultsResponseSchema)).results,
  /** A live report's data as a file (unsaved edits, prompt answers and drill included). */
  exportReport: (id: string, body: ReportExportRequest, signal?: AbortSignal) =>
    exportFile(`/api/reports/${id}/export`, body, signal),
  /** A finished run's stored results as a file. */
  exportRun: (id: string, body: RunExportRequest, signal?: AbortSignal) =>
    exportFile(`/api/runs/${id}/export`, body, signal),
  cancelRun: async (id: string) =>
    (await request(`/api/runs/${id}/cancel`, RunResponseSchema, { method: "POST" })).run,

  /** A report's schedules, and whether its model has row security. */
  listSchedules: (reportId: string) =>
    request(`/api/reports/${reportId}/schedules`, ScheduleListResponseSchema),
  createSchedule: async (reportId: string, body: ScheduleRequest) =>
    (await request(`/api/reports/${reportId}/schedules`, ScheduleResponseSchema, { body }))
      .schedule,
  updateSchedule: async (id: string, body: ScheduleRequest) =>
    (await request(`/api/schedules/${id}`, ScheduleResponseSchema, { method: "PUT", body }))
      .schedule,
  deleteSchedule: (id: string) => request(`/api/schedules/${id}`, null, { method: "DELETE" }),

  /** Audit entries, newest first, after the cursor `before`. */
  listAudit: (q: AuditFilter & { before?: string; limit?: number } = {}) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== "") p.set(k, String(v));
    const qs = p.toString();
    return request(`/api/audit${qs ? `?${qs}` : ""}`, AuditListResponseSchema);
  },
  /** Models and shared reports as a definitions bundle (models-reports-as-code). */
  exportDefinitions: (body: ExportDefinitionsRequest) =>
    exportFile("/api/definitions/export", body),
  /** Checks a bundle against this environment; changes nothing. */
  previewImport: (body: PreviewImportRequest) =>
    request("/api/definitions/import/preview", ImportPlanSchema, { method: "POST", body }),
  /** Applies a previewed bundle. */
  applyImport: (body: ApplyImportRequest) =>
    request("/api/definitions/import", ImportResultSchema, { method: "POST", body }),
  /** Every matching entry as CSV. */
  exportAudit: (filter: AuditFilter, signal?: AbortSignal) =>
    exportFile("/api/audit/export", filter, signal),
  auditSettings: () => request("/api/audit/settings", AuditSettingsSchema),
  saveAuditSettings: (body: PutAuditSettingsRequest) =>
    request("/api/audit/settings", AuditSettingsSchema, { method: "PUT", body }),

  /** Counts one view of a report, once its tab is first shown (report-usage-statistics). */
  recordView: (id: string) =>
    request(`/api/reports/${id}/views`, null, { method: "POST", silent401: true }),
  /** Admins: every report's views, runs and last use in the window. */
  reportUsage: (days: UsageWindow) =>
    request(`/api/usage/reports?days=${days}`, ReportUsageResponseSchema),
  /** Admins: every model's queries, its reports' use and last use in the window. */
  modelUsage: (days: UsageWindow) =>
    request(`/api/usage/models?days=${days}`, ModelUsageResponseSchema),

  /** Admins: query slots, active queries, runs and the result cache (admin-slow-queries). */
  queryStatus: () => request("/api/queries/status", QueryStatusSchema),
  /** Admins: queries waiting or running now, oldest first. */
  activeQueries: () => request("/api/queries/active", QueryRecordsResponseSchema),
  /** Admins: the slowest or failing queries that ended in the window. */
  queryRecords: (list: "slowest" | "failing", window: QueryWindow) =>
    request(`/api/queries/${list}?window=${window}`, QueryRecordsResponseSchema),
  /** Admins: reports or models ranked by query time in the window. */
  queryRanking: (list: "reports" | "models", window: QueryWindow) =>
    request(`/api/queries/${list}?window=${window}`, QueryRankingResponseSchema),
  /** Admins: stops a waiting or running query; 409 `query_finished` once it has ended. */
  cancelQuery: (id: string) =>
    request(`/api/queries/${encodeURIComponent(id)}/cancel`, null, { method: "POST" }),

  /** Everything but secrets for admins; names, types and whether enabled for editors. */
  listDestinations: () => request("/api/destinations", DestinationListResponseSchema),
  createDestination: async (body: DestinationRequest) =>
    (await request("/api/destinations", DestinationResponseSchema, { body })).destination,
  updateDestination: async (id: string, body: DestinationRequest) =>
    (await request(`/api/destinations/${id}`, DestinationResponseSchema, { method: "PUT", body }))
      .destination,
  deleteDestination: (id: string) => request(`/api/destinations/${id}`, null, { method: "DELETE" }),
  setAccountEmail: async (id: string, enabled: boolean) =>
    (
      await request(`/api/destinations/${id}/account-email`, DestinationResponseSchema, {
        method: "PUT",
        body: { enabled },
      })
    ).destination,
  testDestination: (id: string, body: TestDestinationRequest) =>
    request(`/api/destinations/${id}/test`, TestDestinationResponseSchema, { body }),
  listDeliveries: async (runId: string) =>
    (await request(`/api/runs/${runId}/deliveries`, DeliveryListResponseSchema)).deliveries,
  sendRun: async (runId: string, body: SendRunRequest) =>
    (await request(`/api/runs/${runId}/deliveries`, DeliveryListResponseSchema, { body }))
      .deliveries,
  retryDelivery: async (id: string) =>
    (await request(`/api/deliveries/${id}/retry`, DeliveryListResponseSchema, { method: "POST" }))
      .deliveries,
  previewSchedule: async (cron: string, timezone: string) =>
    (
      await request("/api/schedules/preview", SchedulePreviewResponseSchema, {
        body: { cron, timezone },
      })
    ).next,
};

/** Raw-body upload with progress (fetch has no upload progress events). */
export function uploadSource(
  file: File,
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<UploadSourceResponse> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/sources/upload?name=${encodeURIComponent(file.name)}`);
    xhr.withCredentials = true;
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const abort = () => xhr.abort();
    signal?.addEventListener("abort", abort);
    xhr.onloadend = () => signal?.removeEventListener("abort", abort);
    xhr.onabort = () => reject(new ApiError(0, "aborted", "Upload cancelled"));
    xhr.setRequestHeader("content-type", "application/octet-stream");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(e.loaded / e.total);
    };
    xhr.onerror = () => reject(new ApiError(0, "network", "Upload failed: network error"));
    xhr.onload = () => {
      let body: {
        source?: unknown;
        error?: { code?: string; message?: string; details?: unknown };
      } = {};
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        // not JSON
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        const parsed = UploadSourceResponseSchema.safeParse(body);
        if (parsed.success) resolve(parsed.data);
        else
          reject(new ApiError(xhr.status, "upload_response", "Couldn’t read the upload response"));
        return;
      }
      if (xhr.status === 401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
      const message =
        body.error?.message ??
        (xhr.status === 413
          ? "That file is larger than the upload limit"
          : `Upload failed (${xhr.status})`);
      reject(new ApiError(xhr.status, body.error?.code ?? "error", message, body.error?.details));
    };
    xhr.send(file);
  });
}
