import { z } from "zod";

export const SampleStatusSchema = z.enum(["disabled", "pending", "generating", "ready", "failed"]);
export type SampleStatus = z.infer<typeof SampleStatusSchema>;

export const HealthResponseSchema = z.object({
  status: z.enum(["ok", "error"]),
  checks: z.object({
    database: z.object({ status: z.enum(["ok", "error"]), error: z.string().optional() }),
  }),
  samples: z.object({ status: SampleStatusSchema, error: z.string().optional() }),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
