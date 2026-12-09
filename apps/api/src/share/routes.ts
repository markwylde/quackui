/**
 * Share link routes. Managing needs a session (none is in the API token table: a link outlives
 * the credential that made it); viewing needs only the link.
 */
import {
  CreateShareLinkRequestSchema,
  SHARE_PASSWORD_REQUIRED,
  SHARE_PASSWORD_WRONG,
  ShareSettingsSchema,
  type ShareView,
  ShareViewRequestSchema,
} from "@quackui/shared";
import { isAdmin, linkViewer, requireReport } from "../access/index.ts";
import { verifyPassword } from "../auth/password.ts";
import { beginAttempts, forgiveAttempt } from "../auth/ratelimit.ts";
import { type Ctx, errors, type Handler, HttpError, json, type SessionUser } from "../http.ts";
import { log } from "../log.ts";
import { Limiter } from "../query/service.ts";
import { UUID_RE } from "../sources/repo.ts";
import {
  createLink,
  LinkChecks,
  type LinkRow,
  linkAnswers,
  linkBySecret,
  linkDefinition,
  linkReport,
  listLinks,
  lockLink,
  passwordChecks,
  revokeLink,
  setShareEnabled,
  shareEnabled,
  shareGroups,
  viewerKey,
} from "./links.ts";

export const PASSWORD_FAILURES_PER_ADDRESS = 10;
export const PASSWORD_FAILURES_PER_LINK = 100;
export const VIEWS_PER_ADDRESS = 60;
const MAX_VIEW_BODY_BYTES = 4 * 1024;
const RETRY_AFTER_S = "10";

/** Deciding whether links work, before any limit of one link's: all requests together. */
export const admissions = new Limiter(4, 32);

const CANT_SHARE = "Only people who can edit this report can share it";

function idParam(ctx: Ctx, what: string): string {
  const id = ctx.params.id ?? "";
  if (!UUID_RE.test(id)) throw errors.notFound(`${what} not found`);
  return id.toLowerCase();
}

/** The one answer for a link that is unknown, expired, revoked or stopped. */
const noLink = () => new HttpError(404, "share_link_not_found", "This link doesn't work");

const busy = (message: string) => new HttpError(503, "share_busy", message);

const tooMany = () => errors.tooMany("Too many attempts; try again later");

function me(ctx: Ctx): SessionUser {
  if (!ctx.user) throw errors.unauthorized();
  return ctx.user;
}

async function checkPassword(ctx: Ctx, link: LinkRow, password: string | undefined) {
  if (link.password_hash === null) return;
  if (password === undefined)
    throw new HttpError(403, SHARE_PASSWORD_REQUIRED, "This link needs a password");
  const { sql } = ctx.deps;
  const attempt = await beginAttempts(sql, [
    { key: `share:${link.id}:${ctx.ip}`, limit: PASSWORD_FAILURES_PER_ADDRESS },
    { key: `share:${link.id}`, limit: PASSWORD_FAILURES_PER_LINK },
  ]);
  if (attempt.limited) throw tooMany();
  let right: boolean;
  try {
    const release = await passwordChecks.acquire(ctx.req.signal, 10_000);
    try {
      right = await verifyPassword(password, link.password_hash);
    } finally {
      release();
    }
  } catch (err) {
    // Nothing was checked, so it isn't a failure.
    await forgiveAttempt(sql, attempt);
    if (err instanceof HttpError && err.code !== "cancelled")
      throw busy("Too many people are opening links; try again shortly");
    throw err;
  }
  if (right) return forgiveAttempt(sql, attempt);
  await ctx
    .audit(sql, {
      action: "share.view",
      outcome: "failure",
      target: { type: "share_link", id: link.id, name: link.name },
      details: { report: link.report_name, reportId: link.report_id, reason: "wrong_password" },
    })
    // The refusal stands even if its entry can't be stored.
    .catch((err) => log.error("share link refusal not recorded", { err: String(err) }));
  throw new HttpError(403, SHARE_PASSWORD_WRONG, "That isn't the password");
}

/** The view, once the link still works and may still read what was computed (D7). */
async function release(ctx: Ctx, seen: LinkRow, accessKey: string, view: ShareView) {
  const { id } = seen;
  await ctx.deps.sql.begin(async (tx) => {
    const link = await lockLink(tx, id);
    if (!link || link.expired || (await new LinkChecks(tx).stopped(link))) throw noLink();
    // An edit meanwhile may have taken something off the report.
    if (link.revision !== seen.revision || (await viewerKey(tx, link)) !== accessKey)
      throw busy("What this link may show has just changed; try again");
    await tx`UPDATE share_links SET last_viewed_at = now() WHERE id = ${id}`;
    await ctx.audit(tx, {
      action: "share.view",
      target: { type: "share_link", id, name: link.name },
      details: { report: link.report_name, reportId: link.report_id },
    });
  });
  return view;
}

/** The link, if it works. Bounded, as it comes before every limit that needs to know the link. */
async function admit(ctx: Ctx, secret: string): Promise<LinkRow> {
  const { sql } = ctx.deps;
  let leave: () => void;
  try {
    leave = await admissions.acquire(ctx.req.signal, 10_000);
  } catch (err) {
    if (err instanceof HttpError && err.code === "cancelled") throw err;
    throw busy("Too many people are opening links; try again shortly");
  }
  try {
    const link = await linkBySecret(sql, secret);
    if (!link || link.expired || (await new LinkChecks(sql).stopped(link))) throw noLink();
    return link;
  } finally {
    leave();
  }
}

async function view(ctx: Ctx, secret: string, password: string | undefined): Promise<ShareView> {
  const { sql, exports } = ctx.deps;
  const link = await admit(ctx, secret);
  await checkPassword(ctx, link, password);
  const views = await beginAttempts(sql, [
    { key: `share-view:${link.id}:${ctx.ip}`, limit: VIEWS_PER_ADDRESS },
  ]);
  if (views.limited) throw tooMany();
  const definition = linkDefinition(link);
  if (!definition) throw noLink();
  let made: Awaited<ReturnType<typeof exports.fromShare>>;
  try {
    made = await exports.fromShare(
      linkViewer(link.group_id),
      {
        id: link.report_id,
        name: link.report_name,
        modelId: link.model_id,
        definition,
      },
      linkAnswers(link),
      ctx.req.signal,
    );
  } catch (err) {
    // Access lost since the first check looks like any link that doesn't work.
    if (err instanceof HttpError && (err.status === 404 || err.code === "invalid_answer"))
      throw noLink();
    log.warn("share view failed", {
      link: link.id,
      report: link.report_id,
      err: err instanceof HttpError ? err.code : String(err),
    });
    throw publicFailure(err);
  }
  const shown = await release(ctx, link, made.accessKey, made.view);
  ctx.deps.runs.usage.view(link.report_id);
  return shown;
}

/** Why a view failed, without what the API tells people with an account. */
function publicFailure(err: unknown): unknown {
  if (!(err instanceof HttpError)) return err;
  switch (err.code) {
    case "export_busy":
    case "busy":
      return busy("Too many people are opening links; try again shortly");
    case "export_timeout":
      return new HttpError(504, "share_timeout", "The report took too long to load");
    case "share_too_large":
    case "export_too_large":
      return new HttpError(413, "share_too_large", "The report is too large to show");
    case "cancelled":
      return err;
    default:
      // A changed source, a model to review: people with access see the reason in QuackUI.
      return new HttpError(503, "share_unavailable", "The report can't be shown at the moment");
  }
}

export function shareRoutes(handler: Handler) {
  return {
    "/api/share/view": {
      POST: handler(
        {
          access: "public",
          body: ShareViewRequestSchema,
          maxBodyBytes: MAX_VIEW_BODY_BYTES,
          idleTimeout: 0,
        },
        async (ctx, body) => {
          try {
            return await view(ctx, body.secret, body.password);
          } catch (err) {
            if (err instanceof HttpError && err.status === 503)
              ctx.headers.set("retry-after", RETRY_AFTER_S);
            throw err;
          }
        },
      ),
    },

    "/api/reports/:id/share-links": {
      GET: handler({ access: "viewer" }, async (ctx) => {
        const { sql } = ctx.deps;
        const a = me(ctx);
        const report = await requireReport(sql, a, idParam(ctx, "Report"), "edit", CANT_SHARE);
        return {
          enabled: await shareEnabled(sql),
          links: await listLinks(sql, a, report.id),
          groups: await shareGroups(sql, a, report.model_id),
        };
      }),
      POST: handler({ access: "viewer", body: CreateShareLinkRequestSchema }, async (ctx, body) => {
        const { sql } = ctx.deps;
        const a = me(ctx);
        const report = await requireReport(sql, a, idParam(ctx, "Report"), "edit", CANT_SHARE);
        const made = await createLink(
          sql,
          a,
          { id: report.id, modelId: report.model_id },
          body,
          ctx.audit,
        );
        return json(made, { status: 201 });
      }),
    },

    "/api/share-links": {
      GET: handler({ access: "admin" }, async (ctx) => ({
        links: await listLinks(ctx.deps.sql, me(ctx)),
      })),
    },

    "/api/share-links/:id": {
      DELETE: handler({ access: "viewer" }, async (ctx) => {
        const { sql } = ctx.deps;
        const a = me(ctx);
        const id = idParam(ctx, "Share link");
        const gone = () => errors.notFound("Share link not found");
        const report = await linkReport(sql, id);
        if (!report) throw gone();
        if (!isAdmin(a)) {
          try {
            await requireReport(sql, a, report, "edit", CANT_SHARE);
          } catch (err) {
            // A hidden report's link looks like an unknown one.
            if (err instanceof HttpError && err.status === 404) throw gone();
            throw err;
          }
        }
        if (!(await revokeLink(sql, id, ctx.audit))) throw gone();
      }),
    },

    "/api/share-settings": {
      GET: handler({ access: "viewer" }, async (ctx) => ({
        enabled: await shareEnabled(ctx.deps.sql),
      })),
      PUT: handler({ access: "admin", body: ShareSettingsSchema }, async (ctx, body) => {
        await setShareEnabled(ctx.deps.sql, body.enabled, ctx.audit);
        return { enabled: body.enabled };
      }),
    },
  };
}
