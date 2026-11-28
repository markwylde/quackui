import { z } from "zod";

/** Sent with enable, grant and model save to acknowledge the overlap list a 409 named (D11). */
export const AcknowledgeOverlapSchema = z
  .array(
    z.object({
      securedModelId: z.uuid(),
      otherModelId: z.uuid(),
      sourceId: z.uuid(),
      schema: z.string(),
      table: z.string(),
    }),
  )
  .max(1000);
export type AcknowledgeOverlap = z.infer<typeof AcknowledgeOverlapSchema>;
