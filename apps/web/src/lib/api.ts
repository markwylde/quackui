import {
  CHART_WRITE_VERSION,
  type ChangePasswordRequest,
  CLIENT_WRITE_FEATURES,
  type CreateModelRequest,
  type CreateReportRequest,
  type CreateUserRequest,
  type DraftRequest,
  DraftResponseSchema,
  defaultDefinition,
  type HealthResponse,
  HealthResponseSchema,
  type LoginRequest,
  MeResponseSchema,
  ModelDetailResponseSchema,
  ModelListResponseSchema,
  ModelVersionSchema,
  type Problem,
  type QueryBatchRequest,
  QueryBatchResponseSchema,
  QueryResultSchema,
  type QuerySpecInput,
  type RefreshModelRequest,
  RefreshModelResponseSchema,
  ReportListResponseSchema,
  ReportResponseSchema,
  type RunAnswers,
  RunListResponseSchema,
  RunResponseSchema,
  RunResultsResponseSchema,
  type RunStatus,
  ScheduleListResponseSchema,
  SchedulePreviewResponseSchema,
  type ScheduleRequest,
  ScheduleResponseSchema,
  SourceDetailResponseSchema,
  SourceListResponseSchema,
  SqlPreviewSchema,
  type UpdateModelRequest,
  type UpdateReportRequest,
  type UpdateUserRequest,
  type UploadSourceResponse,
  UploadSourceResponseSchema,
  type User,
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
  if (!res.ok) {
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
    if (res.status === 401 && !init.silent401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    throw new ApiError(res.status, code, message, details);
  }
  if (!schema || res.status === 204) return undefined as z.infer<S>;
  return schema.parse(await res.json());
}

export const MODEL_VERSION = ModelVersionSchema;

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

  listSources: () => request("/api/sources", SourceListResponseSchema),
  getSource: (id: string) => request(`/api/sources/${id}`, SourceDetailResponseSchema),
  scanSources: () => request("/api/sources/scan", null, { method: "POST" }),
  deleteSource: (id: string) => request(`/api/sources/${id}`, null, { method: "DELETE" }),
  uploadSource,

  draftModel: (body: DraftRequest) => request("/api/models/draft", DraftResponseSchema, { body }),
  refreshModel: (body: RefreshModelRequest) =>
    request("/api/models/refresh", RefreshModelResponseSchema, { body }),
  listModels: async () => (await request("/api/models", ModelListResponseSchema)).models,
  getModel: (id: string) => request(`/api/models/${id}`, ModelDetailResponseSchema),
  modelVersions: async (id: string) =>
    (await request(`/api/models/${id}/versions`, VersionListResponseSchema)).versions,
  createModel: (body: CreateModelRequest) =>
    request("/api/models", ModelDetailResponseSchema, { body }),
  updateModel: (id: string, body: UpdateModelRequest) =>
    request(`/api/models/${id}`, ModelDetailResponseSchema, { method: "PUT", body }),
  deleteModel: (id: string) => request(`/api/models/${id}`, null, { method: "DELETE" }),

  runQuery: (
    modelId: string,
    spec: QuerySpecInput,
    opts: { cache?: "use" | "refresh"; signal?: AbortSignal } = {},
  ) =>
    request(`/api/models/${modelId}/query`, QueryResultSchema, {
      body: { spec, cache: opts.cache ?? "use" },
      signal: opts.signal,
    }),
  runQueryBatch: (modelId: string, body: QueryBatchRequest, signal: AbortSignal) =>
    request(`/api/models/${modelId}/query/batch`, QueryBatchResponseSchema, { body, signal }),
  listReports: async () => (await request("/api/reports", ReportListResponseSchema)).reports,
  getReport: async (id: string) =>
    (await request(`/api/reports/${id}`, ReportResponseSchema)).report,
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
  duplicateReport: async (id: string) =>
    (await request(`/api/reports/${id}/duplicate`, ReportResponseSchema, { method: "POST" }))
      .report,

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
  cancelRun: async (id: string) =>
    (await request(`/api/runs/${id}/cancel`, RunResponseSchema, { method: "POST" })).run,

  listSchedules: async (reportId: string) =>
    (await request(`/api/reports/${reportId}/schedules`, ScheduleListResponseSchema)).schedules,
  createSchedule: async (reportId: string, body: ScheduleRequest) =>
    (await request(`/api/reports/${reportId}/schedules`, ScheduleResponseSchema, { body }))
      .schedule,
  updateSchedule: async (id: string, body: ScheduleRequest) =>
    (await request(`/api/schedules/${id}`, ScheduleResponseSchema, { method: "PUT", body }))
      .schedule,
  deleteSchedule: (id: string) => request(`/api/schedules/${id}`, null, { method: "DELETE" }),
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
