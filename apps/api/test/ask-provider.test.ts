import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { AskPlan } from "@quackui/shared";
import {
  anthropicProvider,
  openAiProvider,
  ProviderError,
  parsePlan,
} from "../src/ask/provider.ts";
import type { AiConfig } from "../src/config.ts";
import { setLogLevel } from "../src/log.ts";

const PLAN: AskPlan = {
  answerable: true,
  title: "Revenue by region",
  explanation: "Total revenue in each region.",
  visual: "table",
  rows: ["d:a"],
  columns: [],
  measures: ["m:b"],
  filters: [],
  sort: [],
  calculations: [],
};
const REQUEST = { system: "sys", messages: [{ role: "user" as const, content: "q" }] };
const KEY = "sk-very-secret-key";

/** A stand-in provider: each test sets how it answers and reads what it got. */
let respond: (req: Request, body: Record<string, unknown>) => Response | Promise<Response>;
let seen: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
let server: ReturnType<typeof Bun.serve>;
let base = "";
beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const body = (await req.json()) as Record<string, unknown>;
      seen.push({ url: new URL(req.url).pathname, headers: req.headers, body });
      return respond(req, body);
    },
  });
  base = `http://127.0.0.1:${server.port}`;
});
afterAll(() => server.stop(true));

const config = (over: Partial<AiConfig> = {}): AiConfig => ({
  provider: "openai",
  model: "test-model",
  apiKey: KEY,
  baseUrl: `${base}/v1`,
  timeoutMs: 2000,
  ...over,
});
const fails = async (p: Promise<unknown>, kind: ProviderError["kind"]) => {
  const err = await p.then(
    () => null,
    (e) => e,
  );
  expect(err).toBeInstanceOf(ProviderError);
  expect(err.kind).toBe(kind);
  expect(String(err.message)).not.toContain(KEY);
  return err as ProviderError;
};
const never = () => new AbortController().signal;

describe("OpenAI-compatible provider", () => {
  test("sends a JSON-schema request and reads the plan", async () => {
    seen = [];
    respond = () => Response.json({ choices: [{ message: { content: JSON.stringify(PLAN) } }] });
    expect(await openAiProvider(config()).plan(REQUEST, never())).toEqual(PLAN);
    const [r] = seen;
    expect(r?.url).toBe("/v1/chat/completions");
    expect(r?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(r?.body.model).toBe("test-model");
    expect(r?.body.messages).toEqual([
      { role: "system", content: "sys" },
      { role: "user", content: "q" },
    ]);
    expect((r?.body.response_format as { type: string } | undefined)?.type).toBe("json_schema");
  });

  test("a keyless server gets no authorization header", async () => {
    seen = [];
    respond = () => Response.json({ choices: [{ message: { content: JSON.stringify(PLAN) } }] });
    await openAiProvider(config({ apiKey: null })).plan(REQUEST, never());
    expect(seen[0]?.headers.get("authorization")).toBeNull();
  });

  test("failures map to fixed messages without the key or the raw body", async () => {
    respond = () => new Response(`bad key ${KEY}`, { status: 401 });
    const refused = await fails(openAiProvider(config()).plan(REQUEST, never()), "refused");
    expect(refused.message).toBe(
      "The AI provider refused the request; check the API key and model",
    );
    respond = () => new Response("slow down", { status: 429 });
    await fails(openAiProvider(config()).plan(REQUEST, never()), "busy");
    respond = () => new Response("oops", { status: 500 });
    await fails(openAiProvider(config()).plan(REQUEST, never()), "error");
    respond = () => Response.json({ choices: [{ message: { content: "Sure! Here you go" } }] });
    await fails(openAiProvider(config()).plan(REQUEST, never()), "bad_answer");
    respond = () => Response.json({ choices: [{ message: { content: null, refusal: "no" } }] });
    await fails(openAiProvider(config()).plan(REQUEST, never()), "declined");
  });

  test("a key the provider echoes back is never logged, even at debug", async () => {
    const lines: string[] = [];
    const { log: out, error: err } = console;
    console.log = (...a: unknown[]) => lines.push(a.join(" "));
    console.error = (...a: unknown[]) => lines.push(a.join(" "));
    setLogLevel("debug");
    try {
      respond = () => new Response(`invalid key ${KEY}`, { status: 401 });
      await fails(openAiProvider(config()).plan(REQUEST, never()), "refused");
    } finally {
      setLogLevel("info");
      console.log = out;
      console.error = err;
    }
    expect(lines.join("\n")).toContain("[redacted]");
    expect(lines.join("\n")).not.toContain(KEY);
  });

  test("times out per attempt", async () => {
    respond = async () => {
      await Bun.sleep(500);
      return Response.json({});
    };
    const err = await fails(
      openAiProvider(config({ timeoutMs: 50 })).plan(REQUEST, never()),
      "timeout",
    );
    expect(err.message).toBe("The AI provider did not answer in time");
  });

  test("a cancelled question rethrows the abort, not a provider failure", async () => {
    respond = async () => {
      await Bun.sleep(500);
      return Response.json({});
    };
    const controller = new AbortController();
    const p = openAiProvider(config()).plan(REQUEST, controller.signal);
    setTimeout(() => controller.abort(), 20);
    const err = await p.catch((e) => e);
    expect(err).not.toBeInstanceOf(ProviderError);
  });
});

describe("Anthropic provider", () => {
  const message = (text: string, stop = "end_turn") =>
    Response.json({
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "claude-opus-5-5",
      content: [{ type: "text", text }],
      stop_reason: stop,
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  const anthropic = (over: Partial<AiConfig> = {}) =>
    anthropicProvider(
      config({ provider: "anthropic", model: "claude-opus-5-5", baseUrl: base, ...over }),
    );

  test("asks for structured output and reads the plan", async () => {
    seen = [];
    respond = () => message(JSON.stringify(PLAN));
    expect(await anthropic().plan(REQUEST, never())).toEqual(PLAN);
    const [r] = seen;
    expect(r?.url).toBe("/v1/messages");
    expect(r?.headers.get("authorization") ?? `Bearer ${r?.headers.get("x-api-key")}`).toBe(
      `Bearer ${KEY}`,
    );
    expect(r?.body.model).toBe("claude-opus-5-5");
    expect(r?.body.system).toBe("sys");
    expect((r?.body.output_config as { format: { type: string } } | undefined)?.format.type).toBe(
      "json_schema",
    );
    expect(r?.body.tool_choice).toBeUndefined();
  });

  test("refusals, bad answers and HTTP errors", async () => {
    respond = () => message("", "refusal");
    await fails(anthropic().plan(REQUEST, never()), "declined");
    respond = () => message("not json");
    await fails(anthropic().plan(REQUEST, never()), "bad_answer");
    respond = () =>
      Response.json(
        { type: "error", error: { type: "authentication_error", message: `invalid ${KEY}` } },
        { status: 401 },
      );
    await fails(anthropic().plan(REQUEST, never()), "refused");
    respond = () =>
      Response.json(
        { type: "error", error: { type: "rate_limit_error", message: "x" } },
        { status: 429 },
      );
    await fails(anthropic().plan(REQUEST, never()), "busy");
  });

  test("times out per attempt", async () => {
    respond = async () => {
      await Bun.sleep(500);
      return message(JSON.stringify(PLAN));
    };
    await fails(anthropic({ timeoutMs: 50 }).plan(REQUEST, never()), "timeout");
  });
});

test("parsePlan accepts a fenced block and refuses anything else", () => {
  expect(parsePlan(`\`\`\`json\n${JSON.stringify(PLAN)}\n\`\`\``)).toEqual(PLAN);
  expect(parsePlan("{}")).toBeNull();
  // Unused optional fields written as null are read as absent.
  const nulls = {
    ...PLAN,
    reason: null,
    chart: null,
    limit: null,
    filters: [{ field: "d:a", op: "eq", values: ["x"], ignoreCase: null }],
  };
  expect(parsePlan(JSON.stringify(nulls))).toEqual({
    ...PLAN,
    filters: [{ field: "d:a", op: "eq", values: ["x"] }],
  });
  expect(parsePlan("nope")).toBeNull();
});
