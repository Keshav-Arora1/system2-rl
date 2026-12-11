import { describe, expect, it } from "vitest";
import { GroqClient, toWireBody } from "../src/groq.ts";
import { ProviderError, QuotaExhaustedError } from "../src/types.ts";
import { fakeClock, jsonResponse, okCompletion } from "./helpers.ts";

function client(responses: Array<() => Response | Promise<Response>>, clock = fakeClock()) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (!next) throw new Error("no more scripted responses");
    return next();
  }) as unknown as typeof globalThis.fetch;
  return { groq: new GroqClient({ apiKey: "gsk_test_key_123456", fetch, clock }), calls, clock };
}

const request = {
  model: "qwen/qwen3.8-27b",
  messages: [{ role: "user" as const, content: "hi" }],
  maxTokens: 64,
};

describe("GroqClient", () => {
  it("parses content and token usage", async () => {
    const { groq, calls } = client([() => jsonResponse(200, okCompletion('{"moves": []}'))]);
    const res = await groq.complete(request);
    expect(res.text).toBe('{"moves": []}');
    expect(res.usage).toEqual({
      inputTokens: 120,
      cachedInputTokens: 0,
      outputTokens: 30,
      reasoningTokens: 7,
    });
    expect(res.requestId).toBe("req_test");
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers["authorization"]).toBe("Bearer gsk_test_key_123456");
    expect(calls[0]?.url).toBe("https://api.groq.com/openai/v1/chat/completions");
  });

  it("waits as long as a 429 says, then retries", async () => {
    const { groq, clock } = client([
      () =>
        jsonResponse(429, {
          error: {
            message:
              "Rate limit reached on output tokens per minute (OTPM): Limit 1000, Used 1000, Requested 10. Please try again in 11.1s.",
          },
        }),
      () => jsonResponse(200, okCompletion("ok")),
    ]);
    const res = await groq.complete(request);
    expect(res.text).toBe("ok");
    expect(clock.slept.some((ms) => ms >= 11_100)).toBe(true);
    expect(groq.limiter("qwen/qwen3.8-27b").limits.otpm).toBe(1000);
  });

  it("stops with QuotaExhaustedError when the wait is longer than allowed", async () => {
    const { groq } = client([
      () =>
        jsonResponse(429, {
          error: {
            message:
              "Rate limit reached on tokens per day (TPD): Limit 200000, Used 199999, Requested 900. Please try again in 7h12m.",
          },
        }),
    ]);
    await expect(groq.complete(request)).rejects.toBeInstanceOf(QuotaExhaustedError);
  });

  it("backs off and retries server errors", async () => {
    const { groq, clock } = client([
      () => jsonResponse(503, { error: { message: "over capacity" } }),
      () => jsonResponse(200, okCompletion("recovered")),
    ]);
    expect((await groq.complete(request)).text).toBe("recovered");
    expect(clock.slept.length).toBeGreaterThan(0);
  });

  it("returns the failed generation when provider JSON validation fails", async () => {
    const { groq } = client([
      () =>
        jsonResponse(400, {
          error: {
            message: "Failed to generate JSON",
            code: "json_validate_failed",
            failed_generation: '{"moves": [["move","A","table"],]}',
          },
        }),
    ]);
    const res = await groq.complete({ ...request, json: true });
    expect(res.finishReason).toBe("json_invalid");
    expect(res.text).toContain('"moves"');
  });

  it("explains a rejected key without echoing it", async () => {
    const { groq } = client([() => jsonResponse(401, { error: { message: "Invalid API Key" } })]);
    const err = await groq.complete(request).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(String((err as Error).message)).toContain("GROQ_API_KEY");
    expect(String((err as Error).message)).not.toContain("gsk_test_key_123456");
  });

  it("refuses to start without a key", () => {
    expect(() => new GroqClient({ apiKey: "" })).toThrow(/GROQ_API_KEY/);
  });
});

describe("toWireBody", () => {
  it("maps reasoning options per model family", () => {
    expect(
      toWireBody({ ...request, reasoningEffort: "none", reasoningFormat: "hidden", json: true }),
    ).toMatchObject({
      reasoning_effort: "none",
      reasoning_format: "hidden",
      response_format: { type: "json_object" },
      max_completion_tokens: 64,
    });
    const oss = toWireBody({
      model: "openai/gpt-oss-20b",
      messages: [],
      reasoningEffort: "low",
      reasoningFormat: "hidden",
    });
    expect(oss).toMatchObject({ reasoning_effort: "low", include_reasoning: false });
    expect(oss).not.toHaveProperty("reasoning_format");
    const allam = toWireBody({
      model: "allam-2-7b",
      messages: [],
      reasoningEffort: "low",
      reasoningFormat: "hidden",
    });
    expect(allam).not.toHaveProperty("reasoning_effort");
    expect(allam).not.toHaveProperty("include_reasoning");
  });

  it("drops efforts a model does not accept", () => {
    expect(
      toWireBody({ model: "openai/gpt-oss-20b", messages: [], reasoningEffort: "none" }),
    ).not.toHaveProperty("reasoning_effort");
  });
});
