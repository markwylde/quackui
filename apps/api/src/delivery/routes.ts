import {
  AccountEmailRequestSchema,
  DestinationRequestSchema,
  SendRunRequestSchema,
  scopeAllows,
  TestDestinationRequestSchema,
} from "@quackui/shared";
import type { SQL } from "bun";
import { type Actor, EDIT, isAdmin, NONE, reportLevel } from "../access/index.ts";
import { canViewRunData, type RunAccessRow } from "../access/rows.ts";
import { type Ctx, errors, type Handler, json } from "../http.ts";
import { UUID_RE } from "../sources/repo.ts";

function idParam(params: Record<string, string>, what: string): string {
  const id = params.id ?? "";
  if (!UUID_RE.test(id)) throw errors.notFound(`${what} not found`);
  return id.toLowerCase();
}

const actor = (ctx: Ctx): Actor => ctx.user as Actor;

/** A run the caller can see (404), edit the folder of and read the results of (403). */
async function requireSendable(sql: SQL, a: Actor, id: string, what = "Run"): Promise<void> {
  const [r]: RunAccessRow[] = await sql`
    SELECT id, report_id, model_id, access_key FROM report_runs WHERE id = ${id}`;
  const lvl = r ? await reportLevel(sql, a, r.report_id) : NONE;
  if (!r || lvl === NONE) throw errors.notFound(`${what} not found`);
  if (lvl < EDIT) throw errors.forbidden("You can't send this report's runs");
  if (!(await canViewRunData(sql, a, r)))
    throw errors.forbidden("You can't read this run's results");
}

export function deliveryRoutes(handler: Handler) {
  return {
    "/api/destinations": {
      GET: handler({ access: "editor" }, async (ctx) =>
        // Settings are for admins, and for their tokens only with the admin scope.
        ctx.deps.destinations.list(
          isAdmin(actor(ctx)) && scopeAllows(ctx.tokenScopes, "admin:read"),
        ),
      ),
      POST: handler({ access: "admin", body: DestinationRequestSchema }, async (ctx, body) =>
        json(
          { destination: await ctx.deps.destinations.create(body, actor(ctx).id, ctx.audit) },
          { status: 201 },
        ),
      ),
    },

    "/api/destinations/:id": {
      PUT: handler({ access: "admin", body: DestinationRequestSchema }, async (ctx, body) => ({
        destination: await ctx.deps.destinations.update(
          idParam(ctx.params, "Destination"),
          body,
          actor(ctx).id,
          ctx.audit,
        ),
      })),
      DELETE: handler({ access: "admin" }, async (ctx) => {
        await ctx.deps.destinations.remove(idParam(ctx.params, "Destination"), ctx.audit);
      }),
    },

    "/api/destinations/:id/test": {
      POST: handler({ access: "admin", body: TestDestinationRequestSchema }, async (ctx, body) =>
        ctx.deps.destinations.test(idParam(ctx.params, "Destination"), body, ctx.audit),
      ),
    },

    "/api/destinations/:id/account-email": {
      PUT: handler({ access: "admin", body: AccountEmailRequestSchema }, async (ctx, body) => ({
        destination: await ctx.deps.destinations.setAccountEmail(
          idParam(ctx.params, "Destination"),
          body.enabled,
          ctx.audit,
        ),
      })),
    },

    "/api/runs/:id/deliveries": {
      GET: handler({ access: "editor" }, async (ctx) => {
        const id = idParam(ctx.params, "Run");
        await requireSendable(ctx.deps.sql, actor(ctx), id);
        return { deliveries: await ctx.deps.deliveries.list(id) };
      }),
      POST: handler({ access: "editor", body: SendRunRequestSchema }, async (ctx, body) => {
        const id = idParam(ctx.params, "Run");
        await requireSendable(ctx.deps.sql, actor(ctx), id);
        const user = ctx.user as NonNullable<typeof ctx.user>;
        await ctx.deps.deliveries.sendRun(
          id,
          body,
          { id: user.id, name: user.displayName },
          ctx.audit,
        );
        return json({ deliveries: await ctx.deps.deliveries.list(id) }, { status: 202 });
      }),
    },

    "/api/deliveries/:id/retry": {
      POST: handler({ access: "editor" }, async (ctx) => {
        const id = idParam(ctx.params, "Delivery");
        const { sql, deliveries } = ctx.deps;
        const [d]: { run_id: string }[] = await sql`
          SELECT run_id FROM deliveries WHERE id = ${id}`;
        if (!d) throw errors.notFound("Delivery not found");
        await requireSendable(sql, actor(ctx), d.run_id, "Delivery");
        await deliveries.retry(id, ctx.audit);
        return { deliveries: await deliveries.list(d.run_id) };
      }),
    },
  };
}
