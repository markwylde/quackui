/**
 * AI providers for Ask your data (ask-your-data D4). Each turns a system prompt and a short
 * conversation into a plan, or throws `ProviderError` with a fixed, key-free message.
 */
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { type AskPlan, AskPlanSchema } from "@quackui/shared";
import { z } from "zod";
import type { AiConfig } from "../config.ts";
import { log } from "../log.ts";

export type ChatMessage = { role: "user" | "assistant"; content: string };
export type PlanRequest = { system: string; messages: ChatMessage[] };

export interface AskProvider {
  plan(request: PlanRequest, signal: AbortSignal): Promise<AskPlan>;
}

export type ProviderFailure = "timeout" | "refused" | "declined" | "bad_answer" | "busy" | "error";

const MESSAGES: Record<ProviderFailure, string> = {
  timeout: "The AI provider did not answer in time",
  refused: "The AI provider refused the request; check the API key and model",
  declined: "The AI provider declined to answer this question",
  bad_answer: "The AI provider's answer wasn't a usable plan",
  busy: "The AI provider is busy; try again shortly",
  error: "The AI provider could not be reached or failed",
};

export class ProviderError extends Error {
  constructor(readonly kind: ProviderFailure) {
    super(MESSAGES[kind]);
  }
}

/** Rethrows the caller's abort as-is so a cancelled question isn't reported as a failure. */
function checkAbort(signal: AbortSignal) {
  if (signal.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
}

/**
 * Logs a provider failure: the status at warn, the detail at debug only, with the key cut out in
 * case the provider echoes it back.
 */
function failureLogger(provider: string, apiKey: string | null) {
  return (status: number | undefined, detail: unknown) => {
    log.warn("ai provider failed", { provider, status });
    let text = String(detail).slice(0, 2000);
    if (apiKey) text = text.split(apiKey).join("[redacted]");
    log.debug("ai provider failure detail", { provider, detail: text });
  };
}

export function anthropicProvider(config: AiConfig): AskProvider {
  const logFailure = failureLogger("anthropic", config.apiKey);
  const client = new Anthropic({
    apiKey: config.apiKey ?? undefined,
    ...(config.baseUrl ? { baseURL: config.baseUrl } : {}),
    maxRetries: 0,
    timeout: config.timeoutMs,
  });
  // The SDK's helper makes the schema fit structured outputs; parsing stays ours, so a refusal
  // is seen before the text is read.
  const { type, schema } = zodOutputFormat(AskPlanSchema);
  return {
    async plan({ system, messages }, signal) {
      let res: Anthropic.Message;
      try {
        res = await client.messages.create(
          {
            model: config.model,
            max_tokens: 16000,
            system,
            messages,
            output_config: { format: { type, schema } },
          },
          { signal },
        );
      } catch (err) {
        checkAbort(signal);
        if (err instanceof Anthropic.APIConnectionTimeoutError) throw new ProviderError("timeout");
        if (err instanceof Anthropic.RateLimitError) throw new ProviderError("busy");
        if (err instanceof Anthropic.APIError) {
          logFailure(err.status, err.message);
          const refused = [400, 401, 403, 404].includes(err.status ?? 0);
          throw new ProviderError(refused ? "refused" : "error");
        }
        logFailure(undefined, err);
        throw new ProviderError("error");
      }
      if (res.stop_reason === "refusal") throw new ProviderError("declined");
      const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
      const plan = parsePlan(text);
      if (!plan) {
        logFailure(undefined, text);
        throw new ProviderError("bad_answer");
      }
      return plan;
    },
  };
}

const OpenAiResponseSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullable().optional(),
          refusal: z.string().nullable().optional(),
        }),
      }),
    )
    .min(1),
});

/** Any OpenAI-compatible chat completions server: OpenAI, Ollama, vLLM, LM Studio, gateways. */
export function openAiProvider(config: AiConfig, fetcher: typeof fetch = fetch): AskProvider {
  const logFailure = failureLogger("openai", config.apiKey);
  const url = `${config.baseUrl ?? "https://api.openai.com/v1"}/chat/completions`;
  const schema = z.toJSONSchema(AskPlanSchema);
  return {
    async plan({ system, messages }, signal) {
      const timeout = AbortSignal.timeout(config.timeoutMs);
      let res: Response;
      try {
        res = await fetcher(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}),
          },
          body: JSON.stringify({
            model: config.model,
            messages: [{ role: "system", content: system }, ...messages],
            response_format: { type: "json_schema", json_schema: { name: "ask_plan", schema } },
          }),
          signal: AbortSignal.any([signal, timeout]),
        });
      } catch (err) {
        checkAbort(signal);
        if (timeout.aborted) throw new ProviderError("timeout");
        logFailure(undefined, err);
        throw new ProviderError("error");
      }
      let text: string;
      try {
        text = await res.text();
      } catch {
        checkAbort(signal);
        throw new ProviderError(timeout.aborted ? "timeout" : "error");
      }
      if (!res.ok) {
        logFailure(res.status, text);
        if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 400)
          throw new ProviderError("refused");
        if (res.status === 429) throw new ProviderError("busy");
        throw new ProviderError("error");
      }
      let body: z.infer<typeof OpenAiResponseSchema>;
      try {
        body = OpenAiResponseSchema.parse(JSON.parse(text));
      } catch {
        logFailure(res.status, text);
        throw new ProviderError("bad_answer");
      }
      const message = (body.choices[0] as (typeof body.choices)[number]).message;
      if (message.refusal) throw new ProviderError("declined");
      const plan = parsePlan(message.content ?? "");
      if (!plan) {
        logFailure(res.status, message.content);
        throw new ProviderError("bad_answer");
      }
      return plan;
    },
  };
}

/** A plan from JSON text, tolerating a fenced code block around it; null when it isn't one. */
export function parsePlan(text: string): AskPlan | null {
  const trimmed = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  try {
    // Providers often write null for optional fields they don't use; read those as absent.
    const json = JSON.parse(trimmed, (_key, value) => (value === null ? undefined : value));
    const parsed = AskPlanSchema.safeParse(json);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function createProvider(config: AiConfig | null): AskProvider | null {
  if (!config) return null;
  return config.provider === "anthropic" ? anthropicProvider(config) : openAiProvider(config);
}
