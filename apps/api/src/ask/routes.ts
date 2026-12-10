/** Ask your data (ask-your-data D6). */
import { type AskAvailability, AskRequestSchema } from "@quackui/shared";
import type { Handler } from "../http.ts";
import { HttpError } from "../http.ts";
import { UUID_RE } from "../sources/repo.ts";
import type { AskService } from "./service.ts";

export function askRoutes(handler: Handler, ask: AskService) {
  return {
    "/api/ask": {
      GET: handler(
        { access: "viewer" },
        async (): Promise<AskAvailability> => ({
          available: ask.available,
        }),
      ),
    },
    "/api/models/:id/ask": {
      // Up to three provider attempts: no idle timeout ends the request first.
      POST: handler({ access: "editor", body: AskRequestSchema, idleTimeout: 0 }, (ctx, body) => {
        const id = ctx.params.id ?? "";
        if (!UUID_RE.test(id)) throw new HttpError(404, "not_found", "Model not found");
        return ask.ask(ctx, id.toLowerCase(), body.question);
      }),
    },
  };
}
