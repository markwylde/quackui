import { copyFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { ensureSamples } from "@quackui/seed";
import type { ModelDefinition } from "@quackui/shared";
import { ADMIN, readJson, settlePasswords, startApp, type TestApp } from "./harness.ts";

let generated: Promise<string> | null = null;

/** Small samples, generated once per test process. */
export function sampleFiles(): Promise<string> {
  generated ??= (async () => {
    const dir = mkdtempSync(join(tmpdir(), "quackui-api-samples-"));
    await ensureSamples({ dir, scale: "small" });
    return dir;
  })();
  return generated;
}

export async function makeDb(path: string, statements: string[]): Promise<void> {
  const db = await DuckDBInstance.create(path);
  const con = await db.connect();
  try {
    for (const s of statements) await con.run(s);
  } finally {
    con.closeSync();
    db.closeSync();
  }
}

export type SourcesApp = TestApp & { dataDir: string; uploadsDir: string; admin: string };

/** An app whose data folder holds copies of the samples under samples/. */
export async function startSourcesApp(
  env: Record<string, string> = {},
  withSamples = true,
  opts: Parameters<typeof startApp>[1] = {},
): Promise<SourcesApp> {
  const root = mkdtempSync(join(tmpdir(), "quackui-api-data-"));
  const dataDir = join(root, "data");
  const uploadsDir = join(root, "uploads");
  mkdirSync(join(dataDir, "samples"), { recursive: true });
  mkdirSync(uploadsDir, { recursive: true });
  if (withSamples) {
    const src = await sampleFiles();
    for (const f of ["retail.duckdb", "web_analytics.duckdb"])
      copyFileSync(join(src, f), join(dataDir, "samples", f));
  }
  const app = await startApp(
    {
      QUACKUI_DATA_DIR: dataDir,
      QUACKUI_UPLOADS_DIR: uploadsDir,
      ...env,
    },
    opts,
  );
  const admin = (await app.login(ADMIN.email, ADMIN.password)).cookie ?? "";
  return Object.assign(app, { dataDir, uploadsDir, admin });
}

export async function createUser(
  app: SourcesApp,
  role: "viewer" | "editor" | "admin",
): Promise<string> {
  const email = `${role}-${crypto.randomUUID().slice(0, 8)}@x.io`;
  const r = await app.req("/api/users", {
    json: { email, displayName: `A ${role}`, role, password: "password-123" },
    cookie: app.admin,
  });
  if (r.status !== 201) throw new Error(`create user: ${r.status}`);
  await settlePasswords(app.sql);
  return (await app.login(email, "password-123")).cookie ?? "";
}

// biome-ignore lint/suspicious/noExplicitAny: test helper
export async function listSources(app: SourcesApp): Promise<any[]> {
  return (await readJson(await app.req("/api/sources", { cookie: app.admin }))).sources;
}

export async function sourceByPath(app: SourcesApp, relativePath: string) {
  const s = (await listSources(app)).find((x) => x.relativePath === relativePath);
  if (!s) throw new Error(`no source ${relativePath}`);
  return s;
}

export function reviewAll(def: ModelDefinition): ModelDefinition {
  const mark = <X extends { inference?: { reviewed: boolean } }>(xs: X[]) =>
    xs.map((x) => (x.inference ? { ...x, inference: { ...x.inference, reviewed: true } } : x));
  return {
    tables: mark(def.tables),
    dimensions: mark(def.dimensions),
    measures: mark(def.measures),
    joins: mark(def.joins),
    hierarchies: mark(def.hierarchies),
  };
}

export async function upload(
  app: SourcesApp,
  name: string,
  body: RequestInit["body"],
  cookie = app.admin,
): Promise<Response> {
  return app.req(`/api/sources/upload?name=${encodeURIComponent(name)}`, {
    method: "POST",
    body,
    cookie,
    headers: { "content-type": "application/octet-stream" },
  });
}

/** The built-in Everyone group's id. */
export async function everyoneId(app: SourcesApp): Promise<string> {
  const { groups } = await readJson(await app.req("/api/groups", { cookie: app.admin }));
  return groups.find((g: { builtin: boolean }) => g.builtin).id;
}

/** Lets every user use a model (new models are usable only by admins). */
export async function shareModel(app: SourcesApp, modelId: string): Promise<void> {
  const r = await app.req(`/api/models/${modelId}/grants`, {
    method: "PUT",
    json: { groupIds: [await everyoneId(app)] },
    cookie: app.admin,
  });
  if (r.status !== 200) throw new Error(`share model: ${r.status}`);
}

/** A top-level folder that Everyone may view or edit. */
export async function sharedFolder(
  app: SourcesApp,
  name = "Team",
  level: "view" | "edit" = "edit",
): Promise<string> {
  const r = await app.req("/api/folders", { json: { name }, cookie: app.admin });
  if (r.status !== 201) throw new Error(`create folder: ${r.status}`);
  const id = (await readJson(r)).folder.id as string;
  const g = await app.req(`/api/folders/${id}/grants`, {
    method: "PUT",
    json: { grants: [{ groupId: await everyoneId(app), level }] },
    cookie: app.admin,
  });
  if (g.status !== 200) throw new Error(`grant folder: ${g.status}`);
  return id;
}
