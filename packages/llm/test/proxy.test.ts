import { describe, expect, it } from "vitest";
import { ChatProxy, DEFAULT_PROXY_CONFIG, validateChatRequest } from "../src/proxy.ts";
import { fakeClock, jsonResponse, okCompletion } from "./helpers.ts";

const config = {
  ...DEFAULT_PROXY_CONFIG,
  apiKey: "gsk_serverkey_1234567890abcdefghij",
  perClientPerMinute: 2,
  dailyServerCalls: 3,
};
const goodRequest = {
  model: "allam-2-7b",
  messages: [{ role: "user", content: "hi" }],
  maxTokens: 99_999,
};

function post(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request("https://x.test/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function proxyWith(seen: string[] = []) {
  const fetch = (async (_url: string, init: RequestInit) => {
    seen.push((init.headers as Record<string, string>)["authorization"] ?? "");
    return jsonResponse(200, okCompletion("ok"));
  }) as unknown as typeof globalThis.fetch;
  return new ChatProxy(config, { fetch, now: () => 1_700_000_000_000, clock: fakeClock() });
}

describe("validateChatRequest", () => {
  it("clamps tokens and rejects unknown models and oversized input", () => {
    const ok = validateChatRequest(goodRequest, config);
    expect(typeof ok).toBe("object");
    if (typeof ok === "object") expect(ok.maxTokens).toBe(config.maxOutputTokens);
    expect(validateChatRequest({ ...goodRequest, model: "gpt-9" }, config)).toMatch(/not allowed/);
    expect(
      validateChatRequest(
        { ...goodRequest, messages: [{ role: "user", content: "x".repeat(30_000) }] },
        config,
      ),
    ).toMatch(/too long/);
    expect(
      validateChatRequest({ ...goodRequest, messages: [{ role: "tool", content: "x" }] }, config),
    ).toMatch(/role/);
  });
});

describe("ChatProxy", () => {
  it("answers health checks without revealing the key", async () => {
    const res = await proxyWith().handle(new Request("https://x.test/api/health"), "a");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body["serverKey"]).toBe(true);
    expect(JSON.stringify(body)).not.toContain("gsk_");
  });

  it("forwards with the server key and rate-limits each visitor", async () => {
    const seen: string[] = [];
    const proxy = proxyWith(seen);
    expect((await proxy.handle(post({ request: goodRequest }), "a")).status).toBe(200);
    expect((await proxy.handle(post({ request: goodRequest }), "a")).status).toBe(200);
    const third = await proxy.handle(post({ request: goodRequest }), "a");
    expect(third.status).toBe(429);
    expect(seen[0]).toBe(`Bearer ${config.apiKey}`);
  });

  it("enforces the daily server-key budget across visitors", async () => {
    const proxy = proxyWith();
    for (const who of ["a", "b", "c"])
      expect((await proxy.handle(post({ request: goodRequest }), who)).status).toBe(200);
    const res = await proxy.handle(post({ request: goodRequest }), "d");
    expect(res.status).toBe(429);
    expect(((await res.json()) as { error: string }).error).toMatch(/daily budget/);
  });

  it("uses a visitor's own key without counting it against the shared budget", async () => {
    const seen: string[] = [];
    const proxy = proxyWith(seen);
    const own = "gsk_visitorKeyABCDEFGHIJKLMNOPQRSTUV";
    for (let i = 0; i < 5; i++)
      expect(
        (await proxy.handle(post({ request: goodRequest }, { "x-groq-key": own }), "a")).status,
      ).toBe(200);
    expect(seen.every((h) => h === `Bearer ${own}`)).toBe(true);
    expect(
      (await proxy.handle(post({ request: goodRequest }, { "x-groq-key": "nope" }), "a")).status,
    ).toBe(400);
  });

  it("rejects bad routes, methods and bodies", async () => {
    const proxy = proxyWith();
    expect((await proxy.handle(new Request("https://x.test/api/other"), "a")).status).toBe(404);
    expect((await proxy.handle(new Request("https://x.test/api/chat"), "a")).status).toBe(405);
    expect(
      (
        await proxy.handle(
          new Request("https://x.test/api/chat", { method: "POST", body: "{" }),
          "a",
        )
      ).status,
    ).toBe(400);
  });
});
