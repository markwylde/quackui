import type { HealthResponse } from "@quackui/shared";
import { type Handler, json } from "./http.ts";

export function healthRoutes(handler: Handler) {
  return {
    "/api/health": {
      GET: handler({ access: "public" }, async (ctx) => {
        let database: HealthResponse["checks"]["database"] = { status: "ok" };
        try {
          await Promise.race([
            ctx.deps.sql`SELECT 1`,
            Bun.sleep(3000).then(() => {
              throw new Error("timeout");
            }),
          ]);
        } catch (err) {
          database = { status: "error", error: err instanceof Error ? err.message : String(err) };
        }
        const ok = database.status === "ok";
        const body: HealthResponse = {
          status: ok ? "ok" : "error",
          checks: { database },
          samples: ctx.deps.samples(),
        };
        return json(body, { status: ok ? 200 : 503 });
      }),
    },
  };
}
