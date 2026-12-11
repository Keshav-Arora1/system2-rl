import type { Clock } from "../src/limiter.ts";
import type { ChatClient, ChatRequest, ChatResponse } from "../src/types.ts";

/** A clock whose sleeps advance virtual time instantly. */
export function fakeClock(start = 1_700_000_000_000): Clock & { slept: number[]; t: number } {
  const clock = {
    t: start,
    slept: [] as number[],
    now: () => clock.t,
    sleep: async (ms: number) => {
      clock.slept.push(ms);
      clock.t += ms;
    },
  };
  return clock;
}

/** Returns scripted texts in order and records every request. */
export class ScriptedClient implements ChatClient {
  readonly requests: ChatRequest[] = [];
  readonly #texts: string[];
  constructor(texts: string[]) {
    this.#texts = [...texts];
  }
  async complete(req: ChatRequest): Promise<ChatResponse> {
    this.requests.push(req);
    const text = this.#texts.shift() ?? "";
    return {
      text,
      usage: { inputTokens: 100, cachedInputTokens: 0, outputTokens: 50, reasoningTokens: 10 },
      model: req.model,
      finishReason: "stop",
      latencyMs: 42,
      cached: false,
    };
  }
}

export function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

export function okCompletion(
  content: string,
  usage = { prompt_tokens: 120, completion_tokens: 30 },
): unknown {
  return {
    id: "req_test",
    model: "qwen/qwen3.8-27b",
    choices: [{ message: { content }, finish_reason: "stop" }],
    usage: { ...usage, completion_tokens_details: { reasoning_tokens: 7 } },
  };
}
