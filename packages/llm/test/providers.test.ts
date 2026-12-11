import { describe, expect, it } from "vitest";
import { OpenAICompatClient, RouterClient, toWireBody } from "../src/groq.ts";
import { parseRateLimitMessage } from "../src/limiter.ts";
import { PROVIDERS } from "../src/providers.ts";
import { ProviderError } from "../src/types.ts";
import { fakeClock, jsonResponse, okCompletion } from "./helpers.ts";

const nimReq = {
  model: "nvidia/nemotron-3.5-bolt-e4b",
  messages: [{ role: "user" as const, content: "hi" }],
  maxTokens: 256,
};

describe("provider wire formats", () => {
  it("NIM: max_tokens and enable_thinking through chat_template_kwargs", () => {
    expect(
      toWireBody({ ...nimReq, reasoningEffort: "none", json: true }, PROVIDERS.nim),
    ).toMatchObject({
      max_tokens: 256,
      chat_template_kwargs: { enable_thinking: false },
    });
    expect(toWireBody({ ...nimReq, reasoningEffort: "default" }, PROVIDERS.nim)).toMatchObject({
      chat_template_kwargs: { enable_thinking: true },
    });
    // NIM JSON mode is not used: we parse JSON out of the text.
    expect(toWireBody({ ...nimReq, json: true }, PROVIDERS.nim)).not.toHaveProperty(
      "response_format",
    );
  });

  it("Google: reasoning_effort passes through, max_tokens field", () => {
    const body = toWireBody(
      { model: "gemini-3.5-flash-lite", messages: [], maxTokens: 64, reasoningEffort: "none" },
      PROVIDERS.google,
    );
    expect(body).toMatchObject({ max_tokens: 64, reasoning_effort: "none" });
  });

  it("reads Google's retry hints", () => {
    expect(parseRateLimitMessage("Resource exhausted. Please retry in 17.3s.").waitMs).toBe(17_300);
    expect(parseRateLimitMessage('"retryDelay": "8s"').waitMs).toBe(8000);
    expect(
      parseRateLimitMessage(
        "Quota exceeded for metric: generate_content_free_tier_requests, limit: GenerateRequestsPerDayPerProjectPerModel",
      ).kind,
    ).toBe("RPD");
  });
});

describe("OpenAICompatClient key rotation", () => {
  it("moves to the second key when the first is rate limited, without waiting", async () => {
    const clock = fakeClock();
    const auth: string[] = [];
    const replies = [
      () =>
        jsonResponse(429, [
          { error: { code: 429, message: "Too many requests", status: "RESOURCE_EXHAUSTED" } },
        ]),
      () => jsonResponse(200, okCompletion("ok")),
    ];
    const fetch = (async (_u: string, init: RequestInit) => {
      auth.push((init.headers as Record<string, string>)["authorization"] ?? "");
      return (replies.shift() as () => Response)();
    }) as unknown as typeof globalThis.fetch;
    const client = new OpenAICompatClient({
      provider: PROVIDERS.nim,
      apiKeys: ["nvapi-key-one-1234567890", "nvapi-key-two-1234567890"],
      fetch,
      clock,
    });
    const res = await client.complete(nimReq);
    expect(res.text).toBe("ok");
    expect(auth).toEqual(["Bearer nvapi-key-one-1234567890", "Bearer nvapi-key-two-1234567890"]);
    expect(clock.slept).toEqual([]);
  });

  it("backs off exponentially on 429 without a hint when there is one key", async () => {
    const clock = fakeClock();
    const replies = [
      () => jsonResponse(429, { error: { message: "slow down" } }),
      () => jsonResponse(429, { error: { message: "slow down" } }),
      () => jsonResponse(200, okCompletion("ok")),
    ];
    const fetch = (async () =>
      (replies.shift() as () => Response)()) as unknown as typeof globalThis.fetch;
    const client = new OpenAICompatClient({
      provider: PROVIDERS.google,
      apiKey: "AIza-test-key-1234567890",
      fetch,
      clock,
    });
    await client.complete({
      model: "gemini-3.5-flash-lite",
      messages: [{ role: "user", content: "x" }],
    });
    const sleeps = clock.slept.filter((ms) => ms >= 1000);
    expect(sleeps.length).toBeGreaterThanOrEqual(2);
    expect((sleeps[1] ?? 0) > (sleeps[0] ?? 0)).toBe(true);
  });

  it("retries a 503 'high demand' answer", async () => {
    const clock = fakeClock();
    const replies = [
      () =>
        jsonResponse(503, [
          { error: { code: 503, message: "high demand", status: "UNAVAILABLE" } },
        ]),
      () => jsonResponse(200, okCompletion("ok")),
    ];
    const fetch = (async () =>
      (replies.shift() as () => Response)()) as unknown as typeof globalThis.fetch;
    const client = new OpenAICompatClient({
      provider: PROVIDERS.google,
      apiKey: "AIza-test-key-1234567890",
      fetch,
      clock,
    });
    expect(
      (
        await client.complete({
          model: "gemini-3.5-flash-lite",
          messages: [{ role: "user", content: "x" }],
        })
      ).text,
    ).toBe("ok");
  });
});

describe("RouterClient", () => {
  it("sends each model to its provider and explains a missing key", async () => {
    const urls: string[] = [];
    const fetch = (async (u: string) => {
      urls.push(u);
      return jsonResponse(200, okCompletion("ok"));
    }) as unknown as typeof globalThis.fetch;
    const router = new RouterClient(
      { NVIDIA_API_KEY: "nvapi-key-one-1234567890", GROQ_API_KEY: "gsk_test_key_1234567890" },
      { fetch },
    );
    await router.complete(nimReq);
    await router.complete({ model: "allam-2-7b", messages: [{ role: "user", content: "x" }] });
    expect(urls).toEqual([
      "https://integrate.api.nvidia.com/v1/chat/completions",
      "https://api.groq.com/openai/v1/chat/completions",
    ]);
    await expect(
      router.complete({ model: "gemini-3.5-flash-lite", messages: [] }),
    ).rejects.toBeInstanceOf(ProviderError);
    expect(router.providers().sort()).toEqual(["groq", "nim"]);
  });
});

describe("request timeout", () => {
  it("abandons a request that never answers and retries it", async () => {
    let calls = 0;
    const fetch = (async (_u: string, init: RequestInit) => {
      calls++;
      if (calls === 1) {
        // Never answers: wait for the abort signal.
        return new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("timed out", "TimeoutError")),
          );
        });
      }
      return jsonResponse(200, okCompletion("late but fine"));
    }) as unknown as typeof globalThis.fetch;
    const client = new OpenAICompatClient({
      provider: PROVIDERS.nim,
      apiKey: "nvapi-key-one-1234567890",
      fetch,
      requestTimeoutMs: 50,
      clock: fakeClock(),
    });
    const res = await client.complete(nimReq);
    expect(res.text).toBe("late but fine");
    expect(calls).toBe(2);
  });
});
