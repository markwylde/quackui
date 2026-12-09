/**
 * Embedding routes (embed-reports). Managing apps needs an admin session (none is in the API token
 * table: creating and rotating return a secret); viewing needs only a token the app signed.
 */
import {
  CreateEmbedAppRequestSchema,
  EMBED_NOT_FOUND,
  EMBED_TOKEN_EXPIRED,
  EMBED_TOKEN_INVALID,
  EmbedViewRequestSchema,
  type ShareView,
  UpdateEmbedAppRequestSchema,
} from "@quackui/shared";
import type { SQL } from "bun";
import { type Actor, embedViewer, reportLevel, VIEW } from "../access/index.ts";
import { modelSnapshot, rowAccessFor } from "../access/rows.ts";
import { beginAttempts } from "../auth/ratelimit.ts";
import { SecretBox } from "../delivery/secrets.ts";
import { type Ctx, errors, type Handler, HttpError, json } from "../http.ts";
import { log } from "../log.ts";
import { Limiter } from "../query/service.ts";
import { linkDefinition } from "../share/links.ts";
import { UUID_RE } from "../sources/repo.ts";
import {
  appForToken,
  appNotFound,
  appOrigins,
  createApp,
  deleteApp,
  listApps,
  rotateApp,
  SECRET_FIELD,
  type TokenApp,
  updateApp,
} from "./apps.ts";
import {
  checkClaims,
  type DefinedAttribute,
  parseToken,
  resolveAttributes,
  signatureValid,
} from "./token.ts";

export const VIEWS_PER_ADDRESS = 300;
const MAX_VIEW_BODY_BYTES = 12 * 1024;
const RETRY_AFTER_S = "10";
/** How stale an app's last use may be before a view writes it again. */
const LAST_USED_EVERY = "1 minute";

/** Deciding whether a token works, before the per-address limit: all requests together. */
export const admissions = new Limiter(4, 32);

/** One answer for every token that isn't a correctly signed, well-formed one of the app. */
const invalid = () => new HttpError(401, EMBED_TOKEN_INVALID, "This embed token isn't valid");
const expired = () => new HttpError(401, EMBED_TOKEN_EXPIRED, "This embed token has expired");
const notFound = () =>
  new HttpError(404, EMBED_NOT_FOUND, "This report isn't available to this embed");
const busy = (message: string) => new HttpError(503, "embed_busy", message);

/** One box per configured key: importing a key is not free. */
let boxes: { key: Uint8Array | null; box: SecretBox } | null = null;
function boxOf(ctx: Ctx): SecretBox {
  const key = ctx.deps.config.secretKey;
  if (boxes?.key !== key) boxes = { key, box: new SecretBox(key) };
  return boxes.box;
}

function idParam(ctx: Ctx): string {
  const id = ctx.params.id ?? "";
  if (!UUID_RE.test(id)) throw appNotFound();
  return id.toLowerCase();
}

type Admitted = {
  app: TokenApp;
  group: string;
  groupName: string;
  sub: string;
  attributeNames: string[];
  principal: Actor;
  report: { id: string; name: string; model_id: string; definition: unknown; revision: number };
};

async function definedAttributes(sql: SQL): Promise<DefinedAttribute[]> {
  return sql`SELECT id, name::text AS name, kind FROM user_attributes`;
}

/** The token's app, claims and report, once the token works (D4). */
async function admit(ctx: Ctx, appId: string, token: string): Promise<Admitted> {
  const { sql } = ctx.deps;
  const parsed = parseToken(token);
  if (!parsed || String(parsed.payload.iss ?? "").toLowerCase() !== appId) throw invalid();
  const app = await appForToken(sql, appId);
  if (!app) throw invalid();
  let secret: string;
  try {
    secret = await boxOf(ctx).open(app.id, SECRET_FIELD, app.secret_sealed);
  } catch (err) {
    log.error("embedding secret can't be opened", {
      app: app.id,
      err: err instanceof HttpError ? err.code : String(err),
    });
    throw invalid();
  }
  if (!signatureValid(secret, parsed)) throw invalid();
  const checked = checkClaims(parsed.payload, Math.floor(Date.now() / 1000), app.id);
  if (!checked.ok) throw checked.reason === "expired" ? expired() : invalid();
  const claims = checked.claims;
  const group = claims.group.toLowerCase();
  if (!app.groups.includes(group)) throw notFound();
  const attributes = resolveAttributes(claims.attributes, await definedAttributes(sql));
  if (!attributes) throw invalid();
  const principal = embedViewer(
    group,
    attributes.map(({ id, kind, vals }) => ({ id, kind, vals })),
  );
  const [report]: Admitted["report"][] = await sql`
    SELECT id, name::text AS name, model_id, definition, revision FROM reports
    WHERE id = ${claims.report.toLowerCase()}`;
  if (!report || (await reportLevel(sql, principal, report.id)) < VIEW) throw notFound();
  const [g]: { name: string }[] =
    await sql`SELECT name::text AS name FROM groups WHERE id = ${group}`;
  return {
    app,
    group,
    groupName: g?.name ?? "",
    sub: claims.sub,
    attributeNames: attributes.map((a) => a.name),
    principal,
    report,
  };
}

/** The principal's access key now: it changes with the rows or columns they may read. */
async function accessKeyNow(sql: SQL, principal: Actor, modelId: string): Promise<string | null> {
  const snapshot = await modelSnapshot(sql, modelId);
  if (!snapshot) return null;
  return (await rowAccessFor(sql, principal, modelId, snapshot)).accessKey;
}

/** The view, once the token still works and may still read what was computed (D7). */
async function release(ctx: Ctx, seen: Admitted, accessKey: string, view: ShareView) {
  const { app, principal, report, group } = seen;
  await ctx.deps.sql.begin(async (tx) => {
    // Shared, so views don't wait on each other; rotating and deleting take it exclusively.
    const now = await appForToken(tx, app.id, true);
    if (!now || now.secret_version !== app.secret_version) throw invalid();
    if (!now.groups.includes(group)) throw notFound();
    if ((await reportLevel(tx, principal, report.id)) < VIEW) throw notFound();
    const [r]: { revision: number }[] =
      await tx`SELECT revision FROM reports WHERE id = ${report.id}`;
    if (!r) throw notFound();
    if (
      r.revision !== report.revision ||
      (await accessKeyNow(tx, principal, report.model_id)) !== accessKey
    )
      throw busy("What this embed may show has just changed; try again");
    await ctx.audit(tx, {
      action: "embed.view",
      target: { type: "embed_app", id: app.id, name: now.name },
      details: {
        report: report.name,
        reportId: report.id,
        group: seen.groupName,
        user: seen.sub,
        ...(seen.attributeNames.length ? { attributes: seen.attributeNames } : {}),
      },
    });
  });
  // After the views' shared locks are gone: writing under them would deadlock concurrent views.
  await ctx.deps.sql`UPDATE embed_apps SET last_used_at = now() WHERE id = ${app.id}
    AND (last_used_at IS NULL OR last_used_at < now() - ${LAST_USED_EVERY}::interval)`.catch(
    (err: unknown) =>
      log.warn("embedding app last use not saved", { app: app.id, err: String(err) }),
  );
  return view;
}

async function view(ctx: Ctx, appId: string, token: string): Promise<ShareView> {
  const { sql, exports } = ctx.deps;
  let leave: () => void;
  try {
    leave = await admissions.acquire(ctx.req.signal, 10_000);
  } catch (err) {
    if (err instanceof HttpError && err.code === "cancelled") throw err;
    throw busy("Too many embedded reports are loading; try again shortly");
  }
  let seen: Admitted;
  try {
    seen = await admit(ctx, appId, token);
  } finally {
    leave();
  }
  const views = await beginAttempts(sql, [
    { key: `embed-view:${seen.app.id}:${ctx.ip}`, limit: VIEWS_PER_ADDRESS },
  ]);
  if (views.limited) throw errors.tooMany("Too many views; try again later");
  const definition = linkDefinition(seen.report);
  if (!definition) throw notFound();
  let made: Awaited<ReturnType<typeof exports.fromShare>>;
  try {
    made = await exports.fromShare(
      seen.principal,
      {
        id: seen.report.id,
        name: seen.report.name,
        modelId: seen.report.model_id,
        definition,
      },
      {},
      ctx.req.signal,
      "embed",
    );
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) throw notFound();
    log.warn("embedded view failed", {
      app: seen.app.id,
      report: seen.report.id,
      err: err instanceof HttpError ? err.code : String(err),
    });
    throw publicFailure(err);
  }
  const shown = await release(ctx, seen, made.accessKey, made.view);
  ctx.deps.runs.usage.view(seen.report.id);
  return shown;
}

/** Why a view failed, without what the API tells people with an account. */
function publicFailure(err: unknown): unknown {
  if (!(err instanceof HttpError)) return err;
  switch (err.code) {
    case "export_busy":
    case "busy":
      return busy("Too many embedded reports are loading; try again shortly");
    case "export_timeout":
      return new HttpError(504, "embed_timeout", "The report took too long to load");
    case "share_too_large":
    case "export_too_large":
      return new HttpError(413, "embed_too_large", "The report is too large to show");
    case "cancelled":
      return err;
    default:
      return new HttpError(503, "embed_unavailable", "The report can't be shown at the moment");
  }
}

export function embedRoutes(handler: Handler) {
  return {
    "/api/embed/view": {
      POST: handler(
        {
          access: "public",
          body: EmbedViewRequestSchema,
          maxBodyBytes: MAX_VIEW_BODY_BYTES,
          idleTimeout: 0,
        },
        async (ctx, body) => {
          try {
            return await view(ctx, body.app.toLowerCase(), body.token);
          } catch (err) {
            if (err instanceof HttpError && err.status === 503)
              ctx.headers.set("retry-after", RETRY_AFTER_S);
            throw err;
          }
        },
      ),
    },

    "/api/embed/apps/:id/frame": {
      GET: handler({ access: "public" }, async (ctx) => {
        const origins = await appOrigins(ctx.deps.sql, idParam(ctx));
        if (!origins) throw appNotFound();
        return { origins };
      }),
    },

    "/api/embed/apps": {
      GET: handler({ access: "admin" }, async (ctx) => ({ apps: await listApps(ctx.deps.sql) })),
      POST: handler({ access: "admin", body: CreateEmbedAppRequestSchema }, async (ctx, body) => {
        if (!ctx.user) throw errors.unauthorized();
        const made = await createApp(ctx.deps.sql, boxOf(ctx), ctx.user, body, ctx.audit);
        return json(made, { status: 201 });
      }),
    },

    "/api/embed/apps/:id": {
      PATCH: handler({ access: "admin", body: UpdateEmbedAppRequestSchema }, async (ctx, body) => ({
        app: await updateApp(ctx.deps.sql, idParam(ctx), body, ctx.audit),
      })),
      DELETE: handler({ access: "admin" }, async (ctx) => {
        await deleteApp(ctx.deps.sql, idParam(ctx), ctx.audit);
      }),
    },

    "/api/embed/apps/:id/rotate": {
      POST: handler({ access: "admin" }, async (ctx) =>
        rotateApp(ctx.deps.sql, boxOf(ctx), idParam(ctx), ctx.audit),
      ),
    },
  };
}
